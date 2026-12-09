import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pnlByMonth } from '@/lib/biz-pnl';
import { CATEGORIES } from '@/lib/categories';
import { isSpendingCategory } from '@/lib/format';
import { KEYS } from '@/lib/storage-keys';
import type { Account, LineOfCredit, Loan, RecurringItem, Transaction } from '@/lib/types';

/**
 * 자산 package, fx2 round: a ledger move and the loans and 마이너스 통장 paid
 * from the account (C16-loans), the rows at its edges (refunds, 설비 · 보증금),
 * money lent the day a balance was confirmed, the 예수금 check that starts
 * empty, 목표 금액 only for investment accounts, an owner loan repaid past
 * zero, and the auto payments that wait for an account. Each fails on the code
 * before this round.
 */

const account = (
  id: string,
  type: Account['type'],
  balance: number,
  extra: Partial<Account> = {},
): Account => ({
  id,
  name: id,
  bank: '',
  type,
  balance,
  color: '#000',
  scope: 'personal',
  ...extra,
});

const row = (id: string, extra: Partial<Transaction>): Transaction => ({
  id,
  date: '2026-12-02T03:00:00.000Z',
  amount: -10_000,
  cat: 'food',
  merchant: '가게',
  acc: 'kb',
  scope: 'personal',
  ...extra,
});

const loan = (id: string, extra: Partial<Loan> = {}): Loan => ({
  id,
  name: id,
  emoji: '',
  scope: 'personal',
  lender: '은행',
  principal: 10_000_000,
  remaining: 8_000_000,
  rate: 4.5,
  termMonths: 60,
  startDate: '2025-01-10',
  dueDate: '2030-01-10',
  color: '#000',
  ...extra,
});

const line = (id: string, extra: Partial<LineOfCredit> = {}): LineOfCredit => ({
  id,
  name: id,
  emoji: '',
  scope: 'personal',
  bank: '은행',
  limit: 10_000_000,
  used: 2_000_000,
  rate: 6,
  color: '#000',
  ...extra,
});

const put = (key: string, value: unknown) =>
  window.localStorage.setItem(key, JSON.stringify(value));
const read = <T>(key: string): T => JSON.parse(window.localStorage.getItem(key) ?? 'null') as T;
const rowsById = () => new Map(read<Transaction[]>(KEYS.transactions).map((t) => [t.id, t]));

describe('C16-loans — a move leaves no auto payment across the ledgers', () => {
  beforeEach(() => {
    vi.resetModules();
    put(KEYS.investments, []);
    put(KEYS.recurring, [] satisfies RecurringItem[]);
    put(KEYS.transactions, []);
  });

  it('loans and 마이너스 통장 paid from the moved account stop paying on their own; undo puts them back', async () => {
    const kb = account('kb', 'bank', 1_000_000);
    const toss = account('toss', 'bank', 500_000);
    put(KEYS.accounts, [kb, toss]);
    const loans = [
      loan('car', {
        linkedAccountId: 'kb',
        autoPayment: true,
        paymentDay: 25,
        postedThrough: '2026-11-25T00:00:00.000Z',
      }),
      // A business loan paid from kb: once kb is the business's, it is paid from its own ledger.
      loan('shop', { scope: 'business', linkedAccountId: 'kb', autoPayment: true, paymentDay: 10 }),
      loan('home', { linkedAccountId: 'toss', autoPayment: true, paymentDay: 5 }),
    ];
    const lines = [
      line('minus', {
        linkedAccountId: 'kb',
        autoInterest: true,
        interestDay: 25,
        postedThrough: '2026-11-25T00:00:00.000Z',
      }),
      line('other', { linkedAccountId: 'toss', autoInterest: true, interestDay: 1 }),
    ];
    put(KEYS.loans, loans);
    put(KEYS.creditLines, lines);
    const { moveAccountToLedger } = await import('@/lib/account-move');
    const { linkMissing } = await import('@/lib/accounts');

    const move = moveAccountToLedger('kb', 'business');
    const accounts = read<Account[]>(KEYS.accounts);
    const [car, shop, home] = read<Loan[]>(KEYS.loans);
    expect(car.autoPayment).toBeUndefined();
    // The link stays, flagged: the list asks for an account of the loan's own ledger.
    expect(car.linkedAccountId).toBe('kb');
    expect(linkMissing(car, accounts)).toBe(true);
    expect(shop).toEqual(loans[1]);
    expect(linkMissing(shop, accounts)).toBe(false);
    expect(home).toEqual(loans[2]);
    const [minus, other] = read<LineOfCredit[]>(KEYS.creditLines);
    expect(minus.autoInterest).toBeUndefined();
    expect(minus.postedThrough).toBeUndefined();
    expect(linkMissing(minus, accounts)).toBe(true);
    expect(other).toEqual(lines[1]);

    move?.undo();
    expect(read<Loan[]>(KEYS.loans)).toEqual(loans);
    expect(read<LineOfCredit[]>(KEYS.creditLines)).toEqual(lines);
    expect(read<Account[]>(KEYS.accounts)).toEqual([kb, toss]);
  });

  it('an 출금 계좌 that is gone or in the other ledger is missing; none set is not', async () => {
    const { linkMissing } = await import('@/lib/accounts');
    const accounts = [account('kb', 'bank', 0), account('biz', 'bank', 0, { scope: 'business' })];
    expect(linkMissing(loan('a', { linkedAccountId: 'kb' }), accounts)).toBe(false);
    expect(linkMissing(loan('b', { linkedAccountId: 'deleted' }), accounts)).toBe(true);
    expect(linkMissing(loan('c', { linkedAccountId: 'biz' }), accounts)).toBe(true);
    expect(linkMissing(line('d', { scope: 'business', linkedAccountId: 'biz' }), accounts)).toBe(
      false,
    );
    expect(linkMissing(line('e', { scope: 'business', linkedAccountId: 'kb' }), accounts)).toBe(
      true,
    );
    expect(linkMissing(loan('f'), accounts)).toBe(false);
  });
});

describe('C16-refile-edges — a refund and 설비 · 보증금 on a move', () => {
  beforeEach(() => {
    vi.resetModules();
    put(KEYS.investments, []);
    put(KEYS.recurring, []);
    put(KEYS.loans, []);
    put(KEYS.creditLines, []);
  });

  it('a refund moved to the business nets against the cost it refunds', async () => {
    put(KEYS.accounts, [account('kb', 'bank', 1_000_000)]);
    const rows = [
      row('buy', { amount: -120_000, cat: 'shopping', merchant: '포장 박스몰' }),
      row('back', {
        date: '2026-12-04T03:00:00.000Z',
        amount: 20_000,
        cat: 'refund',
        merchant: '포장 박스몰',
      }),
    ];
    put(KEYS.transactions, rows);
    const { moveAccountToLedger } = await import('@/lib/account-move');

    moveAccountToLedger('kb', 'business');
    const there = rowsById();
    const buy = there.get('buy') as Transaction;
    const back = there.get('back') as Transaction;
    expect(back.scope).toBe('business');
    expect(back.cat).toBe(buy.cat);
    expect(back.amount).toBe(20_000);
    expect(CATEGORIES[back.cat]?.kind).not.toBe('income');
    // 100,000 of cost, not 120,000 of cost and 20,000 of 영업외 수익.
    const m = pnlByMonth([...there.values()]).get('2026-12');
    expect((m?.cogs ?? 0) + (m?.fixed ?? 0) + (m?.variable ?? 0)).toBe(100_000);
    expect(m?.nonop).toBe(0);

    moveAccountToLedger('kb', 'personal');
    expect(read<Transaction[]>(KEYS.transactions)).toEqual(rows);
  });

  it('설비 · 보증금 paid out of a business 통장 moved to me are spending there', async () => {
    put(KEYS.accounts, [
      account('biz', 'bank', 5_000_000, { scope: 'business' }),
      account('rent', 'receivable', 3_000_000, { scope: 'business' }),
    ]);
    const own = (id: string, extra: Partial<Transaction>) =>
      row(id, { acc: 'biz', scope: 'business', ...extra });
    const rows = [
      own('machine', { amount: -1_500_000, cat: 'biz_capex', merchant: '포장기계' }),
      own('deposit', { amount: -2_000_000, cat: 'biz_deposit', merchant: '창고 보증금' }),
      // 보증금 that came back: no spending.
      own('returned', { amount: 500_000, cat: 'biz_deposit', merchant: '보증금 반환' }),
      // A 보증금 sent to a 받을 돈 account: money moved between two accounts.
      own('leg-out', {
        amount: -3_000_000,
        cat: 'biz_deposit',
        merchant: '임대 보증금',
        transferPairId: 'dep',
        transferTo: 'rent',
      }),
      own('leg-in', {
        amount: 3_000_000,
        cat: 'biz_transfer',
        merchant: '임대 보증금',
        acc: 'rent',
        transferPairId: 'dep',
        transferTo: 'biz',
      }),
    ];
    put(KEYS.transactions, rows);
    const { moveAccountToLedger } = await import('@/lib/account-move');

    moveAccountToLedger('biz', 'personal');
    const there = rowsById();
    for (const id of ['machine', 'deposit']) {
      const t = there.get(id) as Transaction;
      expect(t.scope).toBe('personal');
      expect(isSpendingCategory(t.cat)).toBe(true);
      expect(CATEGORIES[t.cat]?.scope).toBe('personal');
      expect(CATEGORIES[t.cat]?.kind).not.toBe('income');
    }
    expect(there.get('returned')).toMatchObject({ scope: 'personal', cat: 'transfer' });
    expect(there.get('leg-out')).toMatchObject({ scope: 'personal', cat: 'transfer' });

    moveAccountToLedger('biz', 'business');
    expect(read<Transaction[]>(KEYS.transactions)).toEqual(rows);
  });
});

describe('BACKLOG5-same-day — money lent today, a balance confirmed today', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('a balance confirmed earlier today may already be without it', async () => {
    const { canLendFrom, confirmedDays } = await import('@/lib/account-move');
    const today = '2026-12-09';
    const kb = account('kb', 'bank', 700_000, {
      // Lent in the morning, checked in the afternoon.
      checkedAt: new Date(2026, 11, 9, 15).toISOString(),
    });
    const toss = account('toss', 'bank', 400_000, {
      checkedAt: new Date(2026, 11, 8, 21).toISOString(),
    });
    const hana = account('hana', 'bank', 300_000);
    const fixed = row('corr', {
      date: new Date(2026, 11, 9, 10).toISOString(),
      amount: -300_000,
      cat: 'adjust',
      merchant: '잔액 보정',
      acc: 'hana',
    });
    const confirmed = confirmedDays([kb, toss, hana], [fixed]);

    expect(canLendFrom(today, confirmed.get('kb'), today)).toBe(false);
    // A 잔액 보정 today is a confirmation too.
    expect(canLendFrom(today, confirmed.get('hana'), today)).toBe(false);
    // No date is money lent now.
    expect(canLendFrom(undefined, confirmed.get('kb'), today)).toBe(false);
    // Confirmed yesterday, or never: money lent today is still in it.
    expect(canLendFrom(today, confirmed.get('toss'), today)).toBe(true);
    expect(canLendFrom(today, undefined, today)).toBe(true);
    expect(canLendFrom(undefined, undefined, today)).toBe(true);
  });
});

describe('C06-deposit-prefill — an unconfirmed 예수금 is typed, not tapped', () => {
  it('the field starts empty until the 예수금 was confirmed once', async () => {
    const { depositStartsBlank } = await import('@/lib/net-worth');
    // The C06 case: the account's whole value typed before its holdings were linked.
    const old = account('sec', 'investment', 6_000_000);
    expect(depositStartsBlank(old, true)).toBe(true);
    expect(depositStartsBlank({ ...old, depositConfirmed: true }, true)).toBe(false);
    // Nothing to count twice.
    expect(depositStartsBlank({ ...old, balance: 0 }, true)).toBe(false);
    // No holdings, or no investment account: the plain 잔액 check.
    expect(depositStartsBlank(old, false)).toBe(false);
    expect(depositStartsBlank(account('kb', 'bank', 6_000_000), false)).toBe(false);
  });
});

describe('C81 — 목표 금액 is for investment accounts', () => {
  it('a business 통장 or 현금 no longer offers one; 사업 여유비 is in 원칙', async () => {
    const { offersTarget } = await import('@/lib/account-kinds');
    expect(offersTarget(account('biz', 'bank', 0, { scope: 'business' }))).toBe(false);
    expect(offersTarget(account('till', 'cash', 0, { scope: 'business' }))).toBe(false);
    expect(offersTarget(account('kb', 'bank', 0))).toBe(false);
    expect(offersTarget(account('sec', 'investment', 0))).toBe(true);
    expect(offersTarget(account('biz-sec', 'investment', 0, { scope: 'business' }))).toBe(true);
  });
});

describe('owner loan — repaid past zero', () => {
  it('reads as 초과 상환, not as debt, and never as more than 100% repaid', async () => {
    const { loanProgress } = await import('@/lib/loan-edit');
    expect(loanProgress({ principal: 5_000_000, remaining: -1_000_000 })).toEqual({
      owed: 0,
      over: 1_000_000,
      paid: 6_000_000,
      pct: 100,
    });
    expect(loanProgress({ principal: 5_000_000, remaining: 2_000_000 })).toEqual({
      owed: 2_000_000,
      over: 0,
      paid: 3_000_000,
      pct: 60,
    });
    expect(loanProgress({ principal: 0, remaining: 0 })).toEqual({
      owed: 0,
      over: 0,
      paid: 0,
      pct: 0,
    });
  });
});
