import { describe, expect, it } from 'vitest';
import {
  cashflowByMonth,
  cashNet,
  dipLine,
  forecastBusiness,
  isBusinessCash,
} from '@/lib/biz-forecast';
import type { Account, Loan, RecurringItem, Transaction } from '@/lib/types';

const acc = (over: Partial<Account> & { id: string }): Account => ({
  name: over.id,
  bank: '',
  type: 'bank',
  balance: 0,
  color: '#000',
  scope: 'business',
  ...over,
});

const item = (over: Partial<RecurringItem> & { id: string; day: number; amount: number }) =>
  ({
    name: over.id,
    emoji: '',
    cat: 'biz_rent',
    scope: 'business',
    ...over,
  }) as RecurringItem;

const today = new Date(2026, 11, 9, 14); // 12/9
const bank = acc({ id: 'ibk', name: '기업은행', balance: 5_000_000, main: true });
const second = acc({ id: 'nh', name: '농협 사업자', balance: 1_000_000 });
const umbrella = acc({ id: 'yu', name: '노란우산 공제', balance: 600_000 });
const mine = acc({ id: 'kb', name: '국민', scope: 'personal', balance: 9_000_000 });

const fixed = [
  item({ id: 'rent', name: '임대료', day: 10, amount: 1_000_000 }),
  item({ id: 'util', name: '관리비', day: 15, amount: 300_000, cat: 'biz_utility' }),
  item({ id: 'cloud', name: '클라우드', day: 23, amount: 200_000, cat: 'biz_cloud' }),
  item({ id: 'pack', name: '포장재', day: 30, amount: 500_000, cat: 'biz_packaging' }),
];

const run = (over: Partial<Parameters<typeof forecastBusiness>[0]> = {}) =>
  forecastBusiness({
    accounts: [bank, second, umbrella, mine],
    recurring: fixed,
    loans: [],
    tx: [],
    today,
    buffer: 3_700_000,
    ...over,
  });

const at = (f: ReturnType<typeof run>, date: string) =>
  f.points.find((p) => p.date === date)?.balance;

describe('business cash forecast', () => {
  it('counts business bank and cash only — not 공제 savings or personal money', () => {
    expect(isBusinessCash(bank, [])).toBe(true);
    expect(isBusinessCash(umbrella, [])).toBe(false);
    expect(isBusinessCash(mine, [])).toBe(false);
    expect(run().start).toBe(6_000_000);
  });

  it('takes fixed costs out on their days, every month in the window', () => {
    const f = run();
    expect(f.points).toHaveLength(61);
    expect(f.points[0]).toEqual({ date: '2026-12-09', balance: 6_000_000 });
    expect(at(f, '2026-12-10')).toBe(5_000_000);
    expect(at(f, '2026-12-15')).toBe(4_700_000);
    expect(at(f, '2026-12-23')).toBe(4_500_000);
    expect(at(f, '2026-12-30')).toBe(4_000_000);
    // January again, and February's 임대료 on 2/7 is outside 60 days (2/7 is day 60).
    expect(at(f, '2027-01-10')).toBe(3_000_000);
    expect(f.events.filter((e) => e.name === '임대료').map((e) => e.date)).toEqual([
      '2026-12-10',
      '2027-01-10',
    ]);
  });

  it('finds the first day under the buffer and what caused it', () => {
    const f = run();
    // 4,000,000 after 12/30; 1/10 임대료 takes it to 3,000,000 < 3,700,000.
    expect(f.firstBelowBuffer).toEqual({ date: '2027-01-10', balance: 3_000_000, cause: '임대료' });
    expect(dipLine(f, 3_700_000)).toEqual({
      text: '1/10 임대료 나가면 300만 남아요',
      danger: true,
    });
    // Already under the buffer: the line is about going under zero.
    const low = run({ accounts: [acc({ id: 'ibk', balance: 1_200_000, main: true })] });
    expect(low.firstBelowZero).toMatchObject({ date: '2026-12-15', cause: '관리비' });
    expect(dipLine(low, 3_700_000).text).toBe('12/15 관리비 나가면 10만 모자라요');
  });

  it('skips what has been posted, cancelled or bundled, and assumes no money in', () => {
    const f = run({
      recurring: [
        item({
          id: 'a',
          name: '임대료',
          day: 1,
          amount: 1_000_000,
          postedThrough: today.toISOString(),
        }),
        item({
          id: 'b',
          name: '해지',
          day: 20,
          amount: 50_000,
          cancelledAt: '2026-12-01T00:00:00Z',
        }),
        item({ id: 'c', name: '묶음', day: 20, amount: 50_000, mode: 'none' }),
        item({ id: 'sub', name: '구독 매출', day: 20, amount: 900_000, cat: 'biz_sales_sub' }),
        item({ id: 'mine', name: '개인', day: 20, amount: 70_000, scope: 'personal' }),
      ],
    });
    // 12/1 was posted already; 1/1 and 2/1 are still to come.
    expect(f.events.map((e) => [e.name, e.date, e.amount])).toEqual([
      ['임대료', '2027-01-01', -1_000_000],
      ['임대료', '2027-02-01', -1_000_000],
    ]);
    const assumed = run({
      recurring: [
        item({ id: 'sub', name: '구독 매출', day: 20, amount: 900_000, cat: 'biz_sales_sub' }),
      ],
      includeAssumed: true,
    });
    expect(assumed.events.map((e) => [e.date, e.amount])).toEqual([
      ['2026-12-20', 900_000],
      ['2027-01-20', 900_000],
    ]);
  });

  it('a transfer between business accounts moves nothing; one out of them is an outflow', () => {
    const f = run({
      recurring: [
        item({
          id: 'move',
          name: '이동',
          day: 12,
          amount: 300_000,
          acc: 'ibk',
          toAcc: 'nh',
          cat: 'biz_transfer',
        }),
        item({
          id: 'yu',
          name: '노란우산',
          day: 12,
          amount: 50_000,
          acc: 'ibk',
          toAcc: 'yu',
          cat: 'biz_transfer',
        }),
      ],
    });
    expect(f.events.map((e) => [e.name, e.amount])).toEqual([
      ['노란우산', -50_000],
      ['노란우산', -50_000],
    ]);
  });

  it('counts loans with known terms, never the owner loan, and lists the ones without', () => {
    const base: Loan = {
      id: 'loan-nh',
      name: 'NH 사업자대출',
      emoji: '',
      scope: 'business',
      lender: 'NH',
      principal: 40_000_000,
      remaining: 40_000_000,
      rate: 3.9,
      termMonths: 60,
      startDate: '2026-11-20',
      dueDate: '2031-11-20',
      color: '#000',
    };
    const owner: Loan = {
      ...base,
      id: 'loan-owner',
      name: '대표 차입금',
      lender: '대표',
      paymentDay: 31,
    };
    const f = run({ recurring: [], loans: [base, owner] });
    expect(f.events).toEqual([]);
    expect(f.unknown.map((l) => l.id)).toEqual(['loan-nh']);

    const quarterly = {
      ...base,
      paymentDay: 20,
      paymentEveryMonths: 3,
      paymentAnchor: '2027-01-20',
      graceUntil: '2028-11-20',
    };
    const g = run({ recurring: [], loans: [quarterly, owner] });
    expect(g.events).toEqual([
      expect.objectContaining({ date: '2027-01-20', amount: -390_000, kind: 'loan' }),
    ]);
  });

  it('takes a business card bill out of the account that pays it', () => {
    const card = acc({
      id: 'bc',
      name: '사업카드',
      type: 'card',
      balance: -400_000,
      billingDay: 14,
      billingAccountId: 'ibk',
    });
    const f = run({ accounts: [bank, card], recurring: [] });
    expect(f.events).toEqual([
      expect.objectContaining({ date: '2026-12-14', amount: -400_000, kind: 'card' }),
    ]);
  });

  it('takes the 부가세 out on its due date only when it is payable', () => {
    const sales: Transaction = {
      id: 's',
      date: new Date(2026, 10, 3, 12).toISOString(),
      amount: 11_000_000,
      cat: 'biz_sales_card',
      merchant: '토스페이먼츠',
      acc: 'ibk',
      scope: 'business',
    };
    const f = run({ recurring: [], tx: [sales] });
    expect(f.events).toEqual([
      expect.objectContaining({ date: '2027-01-25', amount: -1_000_000, kind: 'vat' }),
    ]);
    const prepaid = run({ recurring: [], tx: [sales], vatPrepaid: { '2026-2': 400_000 } });
    expect(prepaid.events[0].amount).toBe(-600_000);
    const capex: Transaction = { ...sales, id: 'c', amount: -22_000_000, cat: 'biz_capex' };
    expect(run({ recurring: [], tx: [sales, capex] }).events).toEqual([]);
  });
});

describe('cash flow by month', () => {
  it('splits business cash into 영업 · 투자 · 재무 and nets the transfers', () => {
    const accounts = [
      bank,
      second,
      umbrella,
      mine,
      acc({ id: 'dep', name: '임차보증금', type: 'receivable' }),
    ];
    const d = new Date(2026, 10, 5, 12).toISOString();
    const r = (
      over: Partial<Transaction> & { id: string; amount: number; cat: string },
    ): Transaction => ({
      date: d,
      merchant: 'x',
      acc: 'ibk',
      scope: 'business',
      ...over,
    });
    const m = cashflowByMonth(
      [
        r({ id: '1', amount: 300_000, cat: 'biz_sales_sub' }),
        r({ id: '2', amount: -1_000_000, cat: 'biz_rent' }),
        r({ id: '3', amount: -7_000_000, cat: 'biz_capex' }),
        r({
          id: '4',
          amount: -10_000_000,
          cat: 'biz_deposit',
          transferPairId: 'p',
          transferTo: 'dep',
        }),
        r({
          id: '4b',
          amount: 10_000_000,
          cat: 'biz_transfer',
          transferPairId: 'p',
          transferTo: 'ibk',
          acc: 'dep',
        }),
        r({
          id: '5',
          amount: 15_000_000,
          cat: 'biz_capital',
          transferPairId: 'q',
          transferTo: 'kb',
        }),
        r({
          id: '6',
          amount: -1_000_000,
          cat: 'biz_owner_draw',
          transferPairId: 'w',
          transferTo: 'kb',
        }),
        r({ id: '7', amount: -500_000, cat: 'biz_loan_principal' }),
        r({
          id: '8',
          amount: -200_000,
          cat: 'biz_transfer',
          transferPairId: 'm',
          transferTo: 'nh',
        }),
        r({
          id: '8b',
          amount: 200_000,
          cat: 'biz_transfer',
          transferPairId: 'm',
          transferTo: 'ibk',
          acc: 'nh',
        }),
        r({ id: '9', amount: -50_000, cat: 'biz_transfer', transferPairId: 'y', transferTo: 'yu' }),
        // A 대납 on a personal card is not business cash.
        r({ id: '10', amount: -99_000, cat: 'biz_purchase', acc: 'kb', reimburse: 'due' }),
      ],
      accounts,
      [],
    ).get('2026-11');
    expect(m).toEqual({
      operatingIn: 300_000,
      operatingOut: 1_000_000,
      investing: -17_000_000,
      capital: 15_000_000,
      loans: -500_000,
      owner: -1_000_000,
      transfers: -50_000,
    });
    expect(m && cashNet(m)).toBe(
      300_000 - 1_000_000 - 17_000_000 + 15_000_000 - 500_000 - 1_000_000 - 50_000,
    );
  });
});
