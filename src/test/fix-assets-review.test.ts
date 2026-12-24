import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isLocked } from '@/lib/account-kinds';
import { CATEGORIES, isRevenueCategory } from '@/lib/categories';
import { fmtShort } from '@/lib/format';
import { tradeOf, valueTradeOf } from '@/lib/investments';
import { savedLoan } from '@/lib/loan-edit';
import { computeSkeleton } from '@/lib/money-skeleton';
import { DEFAULT_PRINCIPLES } from '@/lib/principles';
import { dueTotal } from '@/lib/reimburse';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Loan, RecurringItem, Transaction } from '@/lib/types';

/**
 * The 자산 package's second round: what the review of the first fixes found
 * (C66/C69 tiles, BACKLOG5 past loans, C16 rows that come back, C06 trades,
 * C28 names, C72 names). Each fails on the code before this round.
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

const put = (key: string, value: unknown) =>
  window.localStorage.setItem(key, JSON.stringify(value));
const read = <T>(key: string): T => JSON.parse(window.localStorage.getItem(key) ?? 'null') as T;
const rowsById = () => new Map(read<Transaction[]>(KEYS.transactions).map((t) => [t.id, t]));

// Wednesday Dec 9 2026, noon.
const TODAY = new Date(2026, 11, 9, 12);

describe('C66 / C69 — the wallet’s 받을 돈 tiles are home’s rows', () => {
  it('빌려준 돈 and 사업이 갚을 돈 read what home reads, and the tiles still add up', async () => {
    const accounts = [
      account('kb', 'bank', 2_000_000, { main: true }),
      account('friend', 'receivable', 300_000, { lentAt: '2026-10-01' }),
      // Paid back past zero: money I owe back, in neither of home's rows.
      account('over', 'receivable', -20_000),
      account('lent-biz', 'receivable', 5_000_000, { name: '사업자 대여금' }),
      account('deposit', 'receivable', 10_000_000, { scope: 'business', name: '임대 보증금' }),
    ];
    const tx = [
      row('due', { amount: -120_000, cat: 'biz_meal', scope: 'business', reimburse: 'due' }),
    ];
    const { computeNetWorth, receivableParts } = await import('@/lib/net-worth');
    const personal = accounts.filter((a) => a.scope === 'personal');
    const parts = receivableParts(personal, dueTotal(tx));
    expect(parts).toEqual({ lent: 300_000, business: 5_120_000, other: -20_000 });

    const home = computeSkeleton({
      tx,
      accounts,
      recurring: [],
      loans: [],
      investmentValueOf: (a) => a.balance,
      principles: DEFAULT_PRINCIPLES,
      today: TODAY,
    }).rows;
    expect(home.find((r) => r.id === 'owner')?.value).toBe(fmtShort(parts.business));
    expect(home.find((r) => r.id === 'receivable')?.value).toBe(`${fmtShort(parts.lent)} · 1명`);

    // The old single tile showed all of it as 받을 돈, matching neither row.
    const nw = computeNetWorth({
      accounts: personal,
      investments: [],
      loans: [],
      creditLines: [],
      quotes: {},
      owedToMe: dueTotal(tx),
    });
    expect(parts.lent + parts.business + parts.other).toBe(nw.receivable);
  });
});

describe('BACKLOG5 — money lent earlier is not taken out twice', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('a loan from before the balance was last confirmed is not offered', async () => {
    const { canLendFrom, confirmedDays } = await import('@/lib/account-move');
    const kb = account('kb', 'bank', 700_000, {
      checkedAt: new Date(2026, 11, 5, 9).toISOString(),
    });
    const toss = account('toss', 'bank', 400_000);
    const fixed = row('corr', {
      date: new Date(2026, 11, 3, 10).toISOString(),
      amount: -5_000,
      cat: 'adjust',
      merchant: '잔액 보정',
      acc: 'toss',
    });
    const confirmed = confirmedDays([kb, toss], [fixed, row('food', { acc: 'toss' })]);
    expect(confirmed.get('kb')).toBe('2026-12-05');
    expect(confirmed.get('toss')).toBe('2026-12-03');

    const today = '2026-12-09';
    // Lent on 12/1: both balances were confirmed since, already without it.
    expect(canLendFrom('2026-12-01', confirmed.get('kb'), today)).toBe(false);
    expect(canLendFrom('2026-12-01', confirmed.get('toss'), today)).toBe(false);
    // Lent on 12/4: toss was last confirmed before it and still has the money.
    expect(canLendFrom('2026-12-04', confirmed.get('kb'), today)).toBe(false);
    expect(canLendFrom('2026-12-04', confirmed.get('toss'), today)).toBe(true);
    // Never confirmed: only money lent today.
    expect(canLendFrom('2026-12-04', undefined, today)).toBe(false);
    expect(canLendFrom(today, undefined, today)).toBe(true);
    expect(canLendFrom(undefined, undefined, today)).toBe(true);
  });

  it('the transfer it records can be taken back', async () => {
    const kb = account('kb', 'bank', 1_000_000);
    put(KEYS.accounts, [kb]);
    put(KEYS.transactions, []);
    const { addLentAccount } = await import('@/lib/account-move');
    const undo = addLentAccount(
      account('friend', 'receivable', 300_000),
      kb,
      '2026-12-09T03:00:00.000Z',
    );
    expect(read<Account[]>(KEYS.accounts).map((a) => a.balance)).toEqual([700_000, 300_000]);
    expect(undo).toBeTypeOf('function');
    undo?.();
    expect(read<Account[]>(KEYS.accounts)).toEqual([kb]);
    expect(read<Transaction[]>(KEYS.transactions)).toEqual([]);
  });
});

describe('C16 — rows that move to the other ledger, and back', () => {
  beforeEach(() => {
    vi.resetModules();
    put(KEYS.investments, []);
    put(KEYS.recurring, []);
  });

  it('a transfer without its other leg stays a transfer, and no income becomes 매출', async () => {
    const kb = account('kb', 'bank', 2_000_000);
    put(KEYS.accounts, [kb]);
    const rows = [
      row('in', { amount: 500_000, cat: 'transfer', merchant: '이체 입금' }),
      row('save', { amount: -200_000, cat: 'saving', merchant: '적금 납입' }),
      row('lone', { amount: -100_000, cat: 'transfer', transferPairId: 'gone' }),
      row('interest', { amount: 1_200, cat: 'interest', merchant: '예금이자' }),
      row('salary', { amount: 3_000_000, cat: 'salary', merchant: '급여' }),
      row('principal', { amount: -500_000, cat: 'loan_principal', merchant: '대출 원금' }),
      row('interest-paid', { amount: -40_000, cat: 'loan_payment', merchant: '대출 이자' }),
      row('refund', { amount: 15_000, cat: 'food', merchant: '가게 환불' }),
      row('split', {
        amount: -50_000,
        splits: [
          { cat: 'food', amount: 30_000 },
          { cat: 'cafe', amount: 20_000 },
        ],
      }),
    ];
    put(KEYS.transactions, rows);
    const { moveAccountToLedger } = await import('@/lib/account-move');

    expect(moveAccountToLedger('kb', 'business')?.moved).toBe(rows.length);
    const there = rowsById();
    expect(there.get('in')).toMatchObject({ scope: 'business', cat: 'biz_transfer' });
    expect(there.get('save')).toMatchObject({ scope: 'business', cat: 'biz_transfer' });
    expect(there.get('lone')).toMatchObject({ scope: 'business', cat: 'biz_transfer' });
    expect(there.get('interest')).toMatchObject({ scope: 'business', cat: 'biz_nonop' });
    expect(there.get('salary')).toMatchObject({ scope: 'business', cat: 'biz_nonop' });
    // Repaying principal is no business cost; interest is that ledger's 대출 이자.
    expect(there.get('principal')).toMatchObject({ scope: 'business', cat: 'biz_loan_principal' });
    expect(there.get('interest-paid')).toMatchObject({ scope: 'business', cat: 'biz_interest' });
    expect(there.get('refund')).toMatchObject({ scope: 'business', cat: 'biz_etc' });
    expect(there.get('split')?.splits?.map((s) => s.cat)).toEqual(['biz_etc', 'biz_etc']);
    expect([...there.values()].some((t) => isRevenueCategory(t.cat))).toBe(false);

    // Moved back: every row is filed as it was.
    expect(moveAccountToLedger('kb', 'personal')?.moved).toBe(rows.length);
    const back = read<Transaction[]>(KEYS.transactions);
    expect(back).toEqual(rows);
  });

  it('a business 통장 moved to me keeps no business category', async () => {
    put(KEYS.accounts, [account('biz', 'bank', 5_000_000, { scope: 'business' })]);
    const own = (id: string, extra: Partial<Transaction>) =>
      row(id, { acc: 'biz', scope: 'business', ...extra });
    put(KEYS.transactions, [
      own('sale', { amount: 800_000, cat: 'biz_sales_card', merchant: '카드 매출' }),
      own('nonop', { amount: 2_000, cat: 'biz_nonop', merchant: '예금이자' }),
      own('cost', { amount: -30_000, cat: 'biz_packaging', merchant: '포장재' }),
      own('principal', { amount: -1_000_000, cat: 'biz_loan_principal', merchant: '대출 원금' }),
      own('lone', { amount: -100_000, cat: 'biz_transfer', merchant: '이체' }),
    ]);
    const { moveAccountToLedger } = await import('@/lib/account-move');

    moveAccountToLedger('biz', 'personal');
    const there = rowsById();
    expect(there.get('sale')).toMatchObject({ scope: 'personal', cat: 'income' });
    expect(there.get('nonop')).toMatchObject({ scope: 'personal', cat: 'income' });
    expect(there.get('principal')).toMatchObject({ scope: 'personal', cat: 'loan_principal' });
    expect(there.get('lone')).toMatchObject({ scope: 'personal', cat: 'transfer' });
    const cost = there.get('cost') as Transaction;
    expect(cost.scope).toBe('personal');
    expect(CATEGORIES[cost.cat]?.scope).toBe('personal');
  });

  it('a 대납 row moved out and back is owed again', async () => {
    const due = row('due', {
      amount: -1_500_000,
      cat: 'biz_capex',
      merchant: '포장기계',
      acc: 'amex',
      scope: 'business',
      reimburse: 'due',
    });
    put(KEYS.accounts, [account('amex', 'card', -1_500_000)]);
    put(KEYS.transactions, [due]);
    const { moveAccountToLedger } = await import('@/lib/account-move');

    moveAccountToLedger('amex', 'business');
    expect(rowsById().get('due')?.reimburse).toBeUndefined();
    moveAccountToLedger('amex', 'personal');
    expect(read<Transaction[]>(KEYS.transactions)).toEqual([due]);
  });

  it('the legs of other transfers, the 정기결제 and the cards it paid go with it', async () => {
    const kb = account('kb', 'bank', 1_000_000);
    const save = account('save', 'bank', 200_000);
    const card = account('samsung', 'card', -40_000, {
      billingDay: 14,
      billingAccountId: 'save',
      autoBilling: true,
      billingPostedThrough: '2026-11-14T00:00:00.000Z',
    });
    put(KEYS.accounts, [kb, save, card]);
    // A 저축 entry: the out leg filed as 저축, the deposit leg a plain 이체.
    const legs = [
      row('s-out', { amount: -200_000, cat: 'saving', transferPairId: 'p', transferTo: 'save' }),
      row('s-in', {
        amount: 200_000,
        cat: 'transfer',
        acc: 'save',
        transferPairId: 'p',
        transferTo: 'kb',
      }),
    ];
    put(KEYS.transactions, legs);
    const item = (id: string, acc: string, cat: string): RecurringItem => ({
      id,
      name: id,
      emoji: '',
      amount: 50_000,
      day: 20,
      cat,
      scope: 'personal',
      acc,
    });
    const items = [item('fee', 'save', 'living'), item('phone', 'kb', 'telecom')];
    put(KEYS.recurring, items);
    const { moveAccountToLedger } = await import('@/lib/account-move');
    const { billingLinkMissing } = await import('@/lib/accounts');

    const move = moveAccountToLedger('save', 'business');
    const there = rowsById();
    expect(there.get('s-in')).toMatchObject({ scope: 'business', cat: 'biz_transfer' });
    expect(there.get('s-out')).toMatchObject({ scope: 'personal', cat: 'saving' });
    // Paid from it: posted in the business ledger, under a business category.
    const recurring = read<RecurringItem[]>(KEYS.recurring);
    expect(recurring[0].scope).toBe('business');
    expect(CATEGORIES[recurring[0].cat]?.scope).toBe('business');
    expect(recurring[1]).toEqual(items[1]);
    // The personal card is no longer paid from it automatically, and asks for a 결제 계좌.
    const accounts = read<Account[]>(KEYS.accounts);
    const samsung = accounts.find((a) => a.id === 'samsung') as Account;
    expect(samsung.autoBilling).toBeUndefined();
    expect(samsung.billingPostedThrough).toBeUndefined();
    expect(billingLinkMissing(samsung, accounts)).toBe(true);

    move?.undo();
    expect(read<Account[]>(KEYS.accounts)).toEqual([kb, save, card]);
    expect(read<Transaction[]>(KEYS.transactions)).toEqual(legs);
    expect(read<RecurringItem[]>(KEYS.recurring)).toEqual(items);
  });
});

describe('C06 — what a holding’s edit takes from 예수금', () => {
  it('a buy without an average before, or with the average left as it was, is at today’s price', () => {
    const opts = { costRate: 1, priceKRW: 70_000 };
    // No average stored: the old shares were not bought now.
    expect(
      tradeOf(
        { shares: 10, avgPrice: undefined, currentValue: 700_000 },
        { shares: 15, avgPrice: 950_000 / 15 },
        opts,
      ),
    ).toEqual({ kind: 'buy', amount: 350_000 });
    // The average left as it was says nothing about this buy.
    expect(
      tradeOf(
        { shares: 10, avgPrice: 60_000, currentValue: 700_000 },
        { shares: 15, avgPrice: 60_000 },
        opts,
      ),
    ).toEqual({ kind: 'buy', amount: 350_000 });
    // No price either: at the average.
    expect(
      tradeOf(
        { shares: 10, avgPrice: 60_000, currentValue: 0 },
        { shares: 15, avgPrice: 60_000 },
        { costRate: 1, priceKRW: null },
      ),
    ).toEqual({ kind: 'buy', amount: 300_000 });
  });

  it('a 펀드 · 기타 holding offers its new 평가액 as money put in or taken out', () => {
    expect(valueTradeOf(1_000_000, 1_500_000)).toEqual({ kind: 'buy', amount: 500_000 });
    expect(valueTradeOf(1_000_000, 800_000)).toEqual({ kind: 'sell', amount: 200_000 });
    expect(valueTradeOf(1_000_000, 1_000_000)).toBeNull();
  });
});

describe('C28 — money kept at hand is never locked by its name', () => {
  const item = (over: Partial<RecurringItem>): RecurringItem => ({
    id: 'r',
    name: '비상금 저축',
    emoji: '',
    amount: 300_000,
    day: 25,
    cat: 'subs',
    scope: 'personal',
    acc: 'kb',
    toAcc: 'rainy',
    ...over,
  });

  it('비상금 저축 and a 파킹통장 stay spendable; 적금 still locks', () => {
    const rainy = account('rainy', 'bank', 3_000_000, { name: '비상금 통장' });
    expect(isLocked(rainy, [item({})])).toBe(false);
    expect(isLocked(rainy, [item({ cat: 'saving' })])).toBe(false);
    const parking = account('rainy', 'bank', 1_000_000, { name: '파킹통장' });
    expect(isLocked(parking, [item({ name: '매달 저축', cat: 'saving' })])).toBe(false);
    // '저축' alone says nothing; 적금 does.
    const plain = account('rainy', 'bank', 500_000, { name: '자유 통장' });
    expect(isLocked(plain, [item({ name: '자유 저축' })])).toBe(false);
    expect(isLocked(plain, [item({ name: '자유적금' })])).toBe(true);
    // The user's own word still wins.
    expect(isLocked({ ...rainy, locked: true }, [])).toBe(true);
  });
});

describe('C72 — a name never erases a loan’s terms', () => {
  const now = new Date(2026, 11, 9, 10);
  const loan = (extra: Partial<Loan>): Loan => ({
    id: 'loan',
    name: '대표자금 대출',
    emoji: '',
    scope: 'business',
    lender: '은행',
    principal: 30_000_000,
    remaining: 28_000_000,
    rate: 4.5,
    termMonths: 36,
    startDate: '2026-06-10',
    dueDate: '2029-06-10',
    color: '#000',
    autoPayment: true,
    paymentDay: 10,
    linkedAccountId: 'kb',
    postedThrough: '2026-11-10T00:00:00.000Z',
    ...extra,
  });

  it('only a loan marked as 대표 차입금 loses them', () => {
    const named = loan({});
    expect(savedLoan(named, { creating: false, wasAuto: true, now })).toEqual(named);
    expect(
      savedLoan(loan({ ownerLoan: true }), { creating: false, wasAuto: true, now }),
    ).toMatchObject({
      rate: 0,
      termMonths: 0,
      autoPayment: undefined,
      postedThrough: undefined,
      dueDate: '2029-06-10',
    });
  });
});
