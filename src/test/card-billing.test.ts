import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  announcedAmount,
  billAmount,
  billMonthOf,
  cycleBoundary,
  defaultCycleStart,
  installmentProgress,
  nextBill,
  payDateOf,
  shortfalls,
} from '@/lib/card-billing';
import { isExpense, isIncome } from '@/lib/format';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Transaction } from '@/lib/types';

const account = (id: string, extra: Partial<Account> = {}): Account => ({
  id,
  name: id,
  bank: '',
  type: 'bank',
  balance: 0,
  color: '#000',
  scope: 'personal',
  ...extra,
});
const card = (extra: Partial<Account> = {}) =>
  account('card', { type: 'card', billingDay: 14, balance: -500_000, ...extra });
const charge = (day: Date, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
  id: `c-${day.getTime()}-${amount}`,
  date: day.toISOString(),
  amount: -amount,
  cat: 'living',
  merchant: '가게',
  acc: 'card',
  scope: 'personal',
  ...extra,
});
const ymd = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

describe('billing cycle', () => {
  it('follows the issuers’ table when no start day is given', () => {
    expect(defaultCycleStart(14)).toBe(1);
    expect(defaultCycleStart(25)).toBe(12);
    expect(defaultCycleStart(5)).toBe(22);
    expect(defaultCycleStart(1)).toBe(18);
  });

  it('a payment covers the period that closed most recently before it', () => {
    // 14일 결제 ← 전월 1일~말일
    expect(ymd(cycleBoundary(new Date(2026, 11, 14, 9), 1))).toBe('2026-12-1');
    // 25일 결제 ← 전월 12일~당월 11일
    expect(ymd(cycleBoundary(new Date(2026, 11, 25, 9), 12))).toBe('2026-12-12');
    // 1일 결제 ← 전전월 18일~전월 17일
    expect(ymd(cycleBoundary(new Date(2026, 11, 1, 9), 18))).toBe('2026-11-18');
  });

  it('clamps the 31st to shorter months', () => {
    expect(ymd(payDateOf(31, new Date(2027, 1, 10), 0))).toBe('2027-2-28');
  });
});

describe('nextBill', () => {
  it('before the payment day: everything outstanding except what was charged since the period closed', () => {
    const now = new Date(2026, 10, 10, 12);
    const txs = [charge(new Date(2026, 10, 3), 40_000), charge(new Date(2026, 9, 20), 100_000)];
    const bill = nextBill(card(), txs, now);
    // The 14th is a Saturday: the money leaves on Monday the 16th.
    expect(bill).toMatchObject({ daysUntil: 6, amount: 460_000, closed: true });
    expect(ymd(bill!.payDate)).toBe('2026-11-16');
  });

  it('after the payment day: next month’s bill, still growing', () => {
    const now = new Date(2026, 10, 20, 12);
    const bill = nextBill(card({ balance: -120_000 }), [], now);
    expect(ymd(bill!.payDate)).toBe('2026-12-14');
    expect(bill).toMatchObject({ amount: 120_000, closed: false });
  });

  it('on the payment day, once it has been posted, it is next month’s', () => {
    // A Monday: a weekend payment day would move to the Monday after.
    const now = new Date(2026, 11, 14, 15);
    const open = nextBill(card(), [], now);
    expect(open).toMatchObject({ daysUntil: 0 });
    const posted = nextBill(card({ billingPostedThrough: now.toISOString() }), [], now);
    expect(ymd(posted!.payDate)).toBe('2027-1-14');
  });

  it('a refund since the close does not raise the bill; a payment to the card is not a charge', () => {
    const now = new Date(2026, 10, 10, 12);
    const txs = [
      charge(new Date(2026, 10, 2), 50_000),
      charge(new Date(2026, 10, 4), -20_000),
      charge(new Date(2026, 10, 5), -300_000, { transferPairId: 'x' }),
    ];
    expect(billAmount(card(), txs, new Date(2026, 10, 14, 9), now)).toBe(470_000);
  });

  it('is null without a payment day', () => {
    expect(nextBill(card({ billingDay: undefined }), [])).toBeNull();
    expect(nextBill(account('bank', { billingDay: 14 }), [])).toBeNull();
  });
});

describe('할부', () => {
  const month = (d: Date) => d.getFullYear() * 12 + d.getMonth();

  it('a charge belongs to the first payment whose period closes after it — at month ends too', () => {
    // 14일 결제, 전월 1일~말일
    const c14 = card();
    expect(billMonthOf(c14, new Date(2026, 10, 30, 23, 59))).toBe(month(new Date(2026, 11, 1)));
    expect(billMonthOf(c14, new Date(2026, 11, 1, 0, 1))).toBe(month(new Date(2027, 0, 1)));
    // 25일 결제, 전월 12일~당월 11일
    const c25 = card({ billingDay: 25 });
    expect(billMonthOf(c25, new Date(2026, 11, 11, 23, 59))).toBe(month(new Date(2026, 11, 1)));
    expect(billMonthOf(c25, new Date(2026, 11, 12, 0, 0))).toBe(month(new Date(2027, 0, 1)));
    // 31일 결제 (2월은 28일), 이용기간 18일부터
    const c31 = card({ billingDay: 31 });
    expect(billMonthOf(c31, new Date(2027, 1, 17, 23, 0))).toBe(month(new Date(2027, 1, 1)));
    expect(billMonthOf(c31, new Date(2027, 1, 18, 0, 30))).toBe(month(new Date(2027, 2, 1)));
    // 1일 결제: 전전월 18일~전월 17일
    const c1 = card({ billingDay: 1 });
    expect(billMonthOf(c1, new Date(2026, 10, 20))).toBe(month(new Date(2027, 0, 1)));
  });

  it('a new 3-month purchase bills a third on each of its payments', () => {
    const buy = charge(new Date(2026, 10, 15, 12), 300_000, { installment: { months: 3 } });
    const meal = charge(new Date(2026, 10, 10, 12), 50_000);
    const txs = [buy, meal];

    // 11/20: the November period is still open; the 12/14 bill takes one part.
    const dec = nextBill(card({ balance: -350_000 }), txs, new Date(2026, 10, 20, 12));
    expect(dec).toMatchObject({ amount: 150_000, installmentLeft: 200_000, closed: false });
    expect(ymd(dec!.payDate)).toBe('2026-12-14');

    // After paying 150,000 in December: January takes the second part only.
    const jan = new Date(2027, 0, 14, 9);
    expect(billAmount(card({ balance: -200_000 }), txs, jan, new Date(2027, 0, 5))).toBe(100_000);
    // …and February the last.
    const feb = new Date(2027, 1, 14, 9);
    expect(billAmount(card({ balance: -100_000 }), txs, feb, new Date(2027, 1, 5))).toBe(100_000);
  });

  it('a 31st-day card bills the parts on Feb 28, then Mar 31', () => {
    const buy = charge(new Date(2027, 0, 20, 12), 200_000, { installment: { months: 2 } });
    const feb = nextBill(card({ billingDay: 31, balance: -200_000 }), [buy], new Date(2027, 1, 20));
    // Feb 28, 2027 is a Sunday: that bill is paid on Monday, Mar 1.
    expect(ymd(feb!.payDate)).toBe('2027-3-1');
    expect(feb).toMatchObject({ amount: 100_000, installmentLeft: 100_000, closed: true });
    const mar = new Date(2027, 2, 31, 9);
    expect(
      billAmount(card({ billingDay: 31, balance: -100_000 }), [buy], mar, new Date(2027, 2, 20)),
    ).toBe(100_000);
  });

  it('parts add up to the purchase exactly', () => {
    const buy = charge(new Date(2026, 10, 15, 12), 100_000, { installment: { months: 3 } });
    const parts: number[] = [];
    let balance = -100_000;
    for (let k = 0; k < 3; k++) {
      const pay = new Date(2026, 11 + k, 14, 9);
      const part = billAmount(card({ balance }), [buy], pay, new Date(2026, 11 + k, 5));
      parts.push(part);
      balance += part;
    }
    expect(parts).toEqual([33_333, 33_334, 33_333]);
    expect(balance).toBe(0);
  });

  it('an instalment bought after the period closed is not in this bill at all', () => {
    const now = new Date(2026, 11, 5, 12);
    const buy = charge(new Date(2026, 11, 3, 12), 600_000, { installment: { months: 6 } });
    // 200,000 left from November + the new purchase.
    const bill = nextBill(card({ balance: -800_000 }), [buy], now);
    expect(bill).toMatchObject({ amount: 200_000, installmentLeft: 600_000, closed: true });
  });

  it('an opening row picks up after the parts already paid', () => {
    // 10개월 중 3회 냄: 7 parts (1,120,000) are in the balance; the next bill takes one.
    const open = charge(new Date(2026, 10, 14, 12), 1_600_000, {
      id: 'reimb-open-test',
      opening: true,
      scope: 'business',
      reimburse: 'due',
      installment: { months: 10, paidBefore: 3 },
    });
    const c = card({ balance: -1_120_000 });
    const now = new Date(2026, 10, 20, 12);
    expect(nextBill(c, [open], now)).toMatchObject({ amount: 160_000, installmentLeft: 960_000 });
    expect(installmentProgress(c, open, now)).toEqual({
      months: 10,
      left: 7,
      part: 160_000,
      leftAmount: 1_120_000,
    });
    // A plain row has no progress.
    expect(installmentProgress(c, charge(now, 1_000), now)).toBeNull();
  });

  it('일시불 and refunds are billed as before', () => {
    const now = new Date(2026, 10, 10, 12);
    const one = charge(new Date(2026, 10, 3), 40_000, { installment: { months: 1 } });
    expect(billAmount(card(), [one], new Date(2026, 10, 14, 9), now)).toBe(460_000);
  });
});

describe('announced bill', () => {
  const announce = (due: string, amount: number) =>
    card({ announcedBill: { amount, due, at: '2026-12-05T03:00:00.000Z' } });

  it('the card company’s figure wins within 3 days of the payment day, and its date is shown', () => {
    const c = announce('2026-12-15', 777_000);
    const now = new Date(2026, 11, 6, 12);
    const bill = nextBill(c, [], now);
    expect(bill).toMatchObject({ amount: 777_000, announced: true, closed: true });
    expect(ymd(bill!.payDate)).toBe('2026-12-15');
    expect(billAmount(c, [], new Date(2026, 11, 14, 9), now)).toBe(777_000);
  });

  it('is ignored for another payment day', () => {
    const c = announce('2026-12-20', 777_000);
    expect(announcedAmount(c, new Date(2026, 11, 14, 9))).toBeNull();
    expect(nextBill(c, [], new Date(2026, 11, 6, 12))).toMatchObject({
      amount: 500_000,
      announced: false,
    });
  });

  it('a due day moved past the usual one keeps this month’s bill open until then', () => {
    const c = announce('2026-12-16', 420_000);
    const bill = nextBill(c, [], new Date(2026, 11, 15, 12));
    expect(ymd(bill!.payDate)).toBe('2026-12-16');
    expect(bill).toMatchObject({ amount: 420_000, daysUntil: 1 });
  });
});

describe('shortfalls', () => {
  it('adds up what leaves each account, soonest first', () => {
    const accounts = [account('kb', { balance: 500_000 }), account('kakao', { balance: 900_000 })];
    const short = shortfalls(
      [
        { accountId: 'kb', amount: 459_285, daysUntil: 0 },
        { accountId: 'kb', amount: 700_000, daysUntil: 17 },
        { accountId: 'kakao', amount: 100_000, daysUntil: 3 },
      ],
      accounts,
    );
    expect(short.get('kb')).toEqual({ short: 659_285, daysUntil: 17 });
    expect(short.has('kakao')).toBe(false);
  });
});

describe('ensureAutoCardPayment', () => {
  const put = <T>(key: string, value: T) => window.localStorage.setItem(key, JSON.stringify(value));
  const read = <T>(key: string): T => JSON.parse(window.localStorage.getItem(key) ?? '[]') as T;
  const accounts = () => read<Account[]>(KEYS.accounts);
  const txs = () => read<Transaction[]>(KEYS.transactions);
  const auto = { autoBilling: true, billingAccountId: 'kb' };

  // The generator reads and writes rows through the transactions singleton,
  // which caches the ledger per module instance: each test gets a fresh one.
  let ensureAutoCardPayment: () => void;
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    ({ ensureAutoCardPayment } = await import('@/lib/auto-card-payment'));
  });

  it('only stamps a card the first time it is seen', () => {
    vi.setSystemTime(new Date(2026, 10, 14, 15));
    put(KEYS.accounts, [account('kb', { balance: 3_000_000, main: true }), card(auto)]);
    ensureAutoCardPayment();
    expect(txs()).toHaveLength(0);
    expect(accounts().find((a) => a.id === 'card')?.billingPostedThrough).toBeTruthy();
  });

  it('on the payment day moves the closed period’s bill from the bank to the card, once', () => {
    vi.setSystemTime(new Date(2026, 10, 14, 15));
    put(KEYS.accounts, [account('kb', { balance: 3_000_000, main: true }), card(auto)]);
    ensureAutoCardPayment();

    // 500,000 outstanding from November; 80,000 charged on Dec 3 belongs to the next bill.
    put(KEYS.transactions, [charge(new Date(2026, 11, 3), 80_000)]);
    put(
      KEYS.accounts,
      accounts().map((a) => (a.id === 'card' ? { ...a, balance: -580_000 } : a)),
    );

    vi.setSystemTime(new Date(2026, 11, 14, 10));
    ensureAutoCardPayment();
    ensureAutoCardPayment();

    const legs = txs().filter((t) => t.transferPairId);
    expect(legs).toHaveLength(2);
    expect(legs.map((t) => [t.acc, t.amount]).sort()).toEqual(
      [
        ['card', 500_000],
        ['kb', -500_000],
      ].sort(),
    );
    // Paying the card is neither spending nor income.
    expect(legs.some(isExpense)).toBe(false);
    expect(legs.some(isIncome)).toBe(false);
    expect(accounts().find((a) => a.id === 'kb')?.balance).toBe(2_500_000);
    expect(accounts().find((a) => a.id === 'card')?.balance).toBe(-80_000);
  });

  it('pays only the 할부 part due, writing the rows before the balances', () => {
    vi.setSystemTime(new Date(2026, 10, 14, 15));
    put(KEYS.accounts, [account('kb', { balance: 3_000_000, main: true }), card(auto)]);
    ensureAutoCardPayment();

    put(KEYS.transactions, [
      charge(new Date(2026, 10, 15, 12), 300_000, { installment: { months: 3 } }),
      charge(new Date(2026, 10, 10, 12), 50_000),
    ]);
    put(
      KEYS.accounts,
      accounts().map((a) => (a.id === 'card' ? { ...a, balance: -350_000 } : a)),
    );

    vi.setSystemTime(new Date(2026, 11, 14, 10));
    ensureAutoCardPayment();
    expect(accounts().find((a) => a.id === 'kb')?.balance).toBe(2_850_000);
    expect(accounts().find((a) => a.id === 'card')?.balance).toBe(-200_000);
    expect(accounts().find((a) => a.id === 'card')?.billingPostedThrough).toBeTruthy();
  });

  it('switching auto payment off forgets the cursor', () => {
    vi.setSystemTime(new Date(2026, 10, 14, 15));
    put(KEYS.accounts, [account('kb', { balance: 1 }), card(auto)]);
    ensureAutoCardPayment();
    put(
      KEYS.accounts,
      accounts().map((a) => (a.id === 'card' ? { ...a, autoBilling: false } : a)),
    );
    ensureAutoCardPayment();
    expect(accounts().find((a) => a.id === 'card')?.billingPostedThrough).toBeUndefined();
  });
});
