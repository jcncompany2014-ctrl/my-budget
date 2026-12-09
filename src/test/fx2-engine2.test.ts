import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasCategoryIcon } from '@/components/icons/CategoryIcon';
import { loanCharges, matchFixed, monthRows, rowsOfMonth } from '@/lib/budgets';
import { nextBill } from '@/lib/card-billing';
import { CATEGORIES, expenseCategoriesByScope } from '@/lib/categories';
import { isExpense } from '@/lib/format';
import { ledgerIndex, monthAgg } from '@/lib/ledger-index';
import { interestCategory, loanPayment, nextLoanDue, termsMissing } from '@/lib/loans';
import { editedTransfer } from '@/lib/recurring';
import { KEYS } from '@/lib/storage-keys';
import type { Account, LineOfCredit, Loan, RecurringItem, Scope, Transaction } from '@/lib/types';
import { VAT_INPUT_CATS } from '@/lib/vat';

// The generators read and write rows through the transactions singleton, which
// caches the ledger per module instance: every test imports them afresh.

const put = <T>(key: string, value: T) => window.localStorage.setItem(key, JSON.stringify(value));
const read = <T>(key: string, fallback: T): T => {
  const raw = window.localStorage.getItem(key);
  return raw ? (JSON.parse(raw) as T) : fallback;
};
const txs = () => read<Transaction[]>(KEYS.transactions, []);
const iso = (y: number, m: number, d: number, h = 9, min = 0) =>
  new Date(y, m, d, h, min).toISOString();

const account = (id: string, balance: number, extra: Partial<Account> = {}): Account => ({
  id,
  name: id,
  bank: '',
  type: 'bank',
  balance,
  color: '#000',
  scope: 'personal',
  ...extra,
});

const row = (extra: Partial<Transaction> = {}): Transaction => ({
  id: 'r',
  date: iso(2026, 10, 10, 12),
  amount: -10_000,
  cat: 'food',
  merchant: 'x',
  acc: 'kb',
  scope: 'personal',
  ...extra,
});

const loanOf = (extra: Partial<Loan> = {}): Loan => ({
  id: 'car',
  name: '자동차 할부',
  emoji: '',
  scope: 'personal',
  lender: '한빛캐피탈',
  principal: 20_000_000,
  remaining: 10_000_000,
  rate: 6,
  termMonths: 60,
  monthlyPayment: 300_000,
  startDate: '2024-12-01',
  dueDate: '2029-12-01',
  color: '#000',
  autoPayment: true,
  paymentDay: 1,
  linkedAccountId: 'kb',
  postedThrough: iso(2026, 10, 1, 12),
  ...extra,
});

const item = (extra: Partial<RecurringItem> = {}): RecurringItem => ({
  id: 'mgmt',
  name: '관리비',
  emoji: '',
  amount: 150_000,
  day: 25,
  cat: 'living',
  scope: 'personal',
  acc: 'kb',
  postedThrough: iso(2026, 10, 25, 12),
  ...extra,
});

/** Seeds the items, accounts and ledger, then runs the 정기결제 generator at `at`. */
async function runRecurring(
  items: RecurringItem[],
  tx: Transaction[],
  at: Date,
  accounts: Account[] = [account('kb', 1_000_000, { main: true })],
) {
  put(KEYS.recurring, items);
  put(KEYS.accounts, accounts);
  put(KEYS.transactions, tx);
  vi.setSystemTime(at);
  (await import('@/lib/auto-recurring')).ensureAutoRecurring();
}

/** Seeds the loans, accounts and ledger, then runs the loan generator at `at`. */
async function runLoans(loans: Loan[], tx: Transaction[], at: Date, accounts?: Account[]) {
  put(KEYS.loans, loans);
  put(KEYS.accounts, accounts ?? [account('kb', 5_000_000, { main: true })]);
  put(KEYS.transactions, tx);
  vi.setSystemTime(at);
  (await import('@/lib/auto-loan-payment')).ensureAutoLoanPayment();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
});
afterEach(() => {
  vi.useRealTimers();
});

// ─── 1 · A payment belongs to the month its id names ───

describe('budget status · a payment debited across the month’s edge', () => {
  it('G1 · a saving due 12/2 the bank took on 11/30 is paid in December, not November', async () => {
    const saving = item({
      id: 'yd',
      name: '청년도약계좌',
      amount: 700_000,
      day: 2,
      cat: 'saving',
      toAcc: 'sav',
      postedThrough: iso(2026, 10, 2, 12),
    });
    await runRecurring(
      [saving],
      [
        row({
          id: 'ntf-yd',
          date: iso(2026, 10, 30, 10),
          amount: -700_000,
          cat: 'etc',
          merchant: '청년도약계좌',
          source: 'notification',
        }),
      ],
      new Date(2026, 11, 2, 10),
      [account('kb', 2_000_000, { main: true }), account('sav', 0)],
    );
    // The 11/30 debit became December's payment and keeps its date.
    const out = txs().find((t) => t.id === 'recur-2026-11-yd');
    expect(out?.date).toBe(iso(2026, 10, 30, 10));

    const dec = monthRows(txs(), 'personal', '2026-12');
    expect(dec.rows).toEqual([]);
    expect(matchFixed(dec.rows, [saving], '2026-12', undefined, dec.edge).paid.get('yd')?.id).toBe(
      'recur-2026-11-yd',
    );
    // November holds it by date, but it is not November's payment.
    const nov = monthRows(txs(), 'personal', '2026-11');
    expect(nov.rows.map((t) => t.id)).toContain('recur-2026-11-yd');
    expect(matchFixed(nov.rows, [saving], '2026-11', undefined, nov.edge).paid.has('yd')).toBe(
      false,
    );
    // Given edge rows, even none, the ids decide.
    expect(
      matchFixed(rowsOfMonth(txs(), 'personal', '2026-11'), [saving], '2026-11', undefined, []).paid
        .size,
    ).toBe(0);
  });

  it('without its edge rows (home, 돈 점검), a month is paid by the payment dated in it, as before', () => {
    // Due on the 1st, and always taken on the last day of the month before.
    const bill = item({ day: 1 });
    const tx = [
      row({
        id: 'recur-2026-10-mgmt',
        date: iso(2026, 9, 31),
        amount: -150_000,
        cat: 'living',
        recurring: true,
      }),
      row({
        id: 'recur-2026-11-mgmt',
        date: iso(2026, 10, 30),
        amount: -150_000,
        cat: 'living',
        recurring: true,
      }),
      // Filed alike, about the bill's size: a purchase, never its payment.
      row({ id: 'shop', date: iso(2026, 10, 12, 12), amount: -140_000, cat: 'living' }),
    ];
    const asBefore = matchFixed(rowsOfMonth(tx, 'personal', '2026-11'), [bill], '2026-11');
    expect(asBefore.paid.get('mgmt')?.id).toBe('recur-2026-11-mgmt');
    expect(asBefore.rows.map((t) => t.id)).toEqual(['recur-2026-11-mgmt']);
    // With them, November is paid by the payment its id names.
    const nov = monthRows(tx, 'personal', '2026-11');
    const exact = matchFixed(nov.rows, [bill], '2026-11', undefined, nov.edge);
    expect(exact.paid.get('mgmt')?.id).toBe('recur-2026-10-mgmt');
    expect(exact.rows.map((t) => t.id)).toEqual(['recur-2026-11-mgmt']);
  });

  it('G2 · a loan due 12/1 the bank took on 11/30 shows as paid in December', async () => {
    await runLoans(
      [loanOf()],
      [
        row({
          id: 'ntf-car',
          date: iso(2026, 10, 30, 10),
          amount: -300_000,
          cat: 'etc',
          merchant: '한빛캐피탈',
          source: 'notification',
        }),
      ],
      new Date(2026, 11, 1, 10),
    );
    const [charge] = loanCharges(read<Loan[]>(KEYS.loans, []), 'personal', '2026-12');
    expect(charge.rowIds).toEqual(['loan-2026-11-car', 'loan-2026-11-car-p']);
    const dec = monthRows(txs(), 'personal', '2026-12');
    const ids = new Set([...dec.rows, ...dec.edge].map((t) => t.id));
    expect(charge.rowIds.every((id) => ids.has(id))).toBe(true);
    // No row was posted for it a second time.
    expect(txs()).toHaveLength(2);
  });

  it('edge rows are only the app’s payments within 3 days of the month', () => {
    const tx = [
      row({ id: 'a', date: iso(2026, 10, 28, 12), recurring: true }),
      row({ id: 'b', date: iso(2026, 10, 27, 12), recurring: true }),
      row({ id: 'c', date: iso(2026, 10, 30, 12) }),
      row({ id: 'd', date: iso(2027, 0, 3, 12), recurring: true }),
      row({ id: 'e', date: iso(2026, 11, 15, 12), recurring: true, scope: 'business' }),
    ];
    const m = monthRows(tx, 'personal', '2026-12');
    expect(m.rows).toEqual([]);
    expect(m.edge.map((t) => t.id)).toEqual(['a', 'd']);
  });
});

// ─── 2 · 대출 이자 of the business ledger ───

describe('F2 · business interest has its own category', () => {
  it('대출 이자, a cost, not 매입 VAT, with an icon', () => {
    expect(CATEGORIES.biz_interest).toMatchObject({
      id: 'biz_interest',
      name: '대출 이자',
      scope: 'business',
    });
    expect(CATEGORIES.biz_interest.kind).toBeUndefined();
    expect(hasCategoryIcon('biz_interest')).toBe(true);
    expect(VAT_INPUT_CATS.has('biz_interest')).toBe(false);
    expect(expenseCategoriesByScope('business').map((c) => c.id)).toContain('biz_interest');
    expect(isExpense(row({ cat: 'biz_interest', scope: 'business' }))).toBe(true);
    expect(interestCategory('business')).toBe('biz_interest');
    expect(interestCategory('personal')).toBe('loan_payment');
  });

  it('a business loan’s recorded payment is adopted under it; an old row stays 대출 이자', async () => {
    const biz = (id: string, extra: Partial<Loan> = {}) =>
      loanOf({ id, scope: 'business', linkedAccountId: 'ibk', ...extra });
    await runLoans(
      [biz('a'), biz('b', { paymentDay: 20, postedThrough: iso(2026, 10, 20, 12) })],
      [
        row({
          id: 'ntf-a',
          date: iso(2026, 11, 1, 8),
          amount: -300_000,
          cat: 'biz_etc',
          merchant: '한빛캐피탈',
          acc: 'ibk',
          scope: 'business',
          source: 'notification',
        }),
        // Filed before biz_interest existed.
        row({
          id: 'loan-2026-11-b',
          date: iso(2026, 11, 20),
          amount: -50_000,
          cat: 'loan_payment',
          acc: 'ibk',
          scope: 'business',
          recurring: true,
        }),
      ],
      new Date(2026, 11, 20, 10),
      [account('ibk', 5_000_000, { main: true, scope: 'business' })],
    );
    const cats = Object.fromEntries(txs().map((t) => [t.id, t.cat]));
    expect(cats).toEqual({
      'loan-2026-11-a': 'biz_interest',
      'loan-2026-11-a-p': 'biz_loan_principal',
      'loan-2026-11-b': 'loan_payment',
    });
  });

  it('a business 마이너스 통장’s interest is filed under it', async () => {
    const line: LineOfCredit = {
      id: 'loc',
      name: '사업자 마이너스',
      emoji: '',
      scope: 'business',
      bank: '',
      limit: 30_000_000,
      used: 12_000_000,
      rate: 6,
      interestDay: 25,
      linkedAccountId: 'ibk',
      autoInterest: true,
      postedThrough: iso(2026, 10, 25, 12),
      color: '#000',
    };
    put(KEYS.creditLines, [line]);
    put(KEYS.accounts, [account('ibk', 1_000_000, { scope: 'business' })]);
    put(KEYS.transactions, []);
    vi.setSystemTime(new Date(2026, 11, 25, 10));
    (await import('@/lib/auto-credit-line')).ensureAutoCreditLine();
    expect(txs().map((t) => [t.id, t.cat])).toEqual([['loc-2026-11-loc', 'biz_interest']]);
  });
});

// ─── 3 · The 대표 차입금 has no due day ───

describe('C78 · the owner’s loan never shows as a payment due', () => {
  it('loanCharges leaves it out, by flag or by name', () => {
    const owner = loanOf({ id: 'own', name: '대표 차입금', scope: 'business', ownerLoan: true });
    const byName = loanOf({ id: 'own2', name: '대표 차입금', lender: '대표', scope: 'business' });
    const bank = loanOf({ id: 'bank', scope: 'business' });
    expect(loanCharges([owner, byName, bank], 'business', '2026-12').map((c) => c.loan.id)).toEqual(
      ['bank'],
    );
    expect(nextLoanDue(owner, new Date(2026, 11, 1))).toBeNull();
  });
});

// ─── 4 · A rate of 0 is entered ───

describe('termsMissing · a finite rate of 0 or more and a payment day', () => {
  it('0% is an interest-free loan; no rate, a negative one or no day is missing', () => {
    expect(termsMissing({ rate: 0, paymentDay: 10 })).toBe(false);
    expect(termsMissing({ rate: 4.5, paymentDay: 10 })).toBe(false);
    expect(termsMissing({ rate: Number.NaN, paymentDay: 10 })).toBe(true);
    expect(termsMissing({ rate: undefined as unknown as number, paymentDay: 10 })).toBe(true);
    expect(termsMissing({ rate: -1, paymentDay: 10 })).toBe(true);
    expect(termsMissing({ rate: 0, paymentDay: undefined })).toBe(true);
  });

  it('a 0% loan’s next payment is its principal; one with no rate works out to no amount', () => {
    const free = loanOf({ rate: 0, monthlyPayment: 250_000, postedThrough: undefined });
    expect(nextLoanDue(free, new Date(2026, 11, 5))).toMatchObject({
      interest: 0,
      principal: 250_000,
    });
    // UpcomingRecurring lists a loan only when what it posts is more than 0.
    const unknown = loanOf({ rate: Number.NaN, monthlyPayment: undefined });
    const p = loanPayment(unknown, new Date(2026, 11, 1, 9));
    expect(p.interest + p.principal > 0).toBe(false);
  });

  // A rate field left blank is NaN, which is stored as null.
  const blank = () => loanOf({ rate: null as unknown as number });

  it('a blank rate is no rate — never worked out as 0%', () => {
    expect(termsMissing(blank())).toBe(true);
    const p = loanPayment(blank(), new Date(2026, 11, 1, 9));
    expect(p.interest + p.principal > 0).toBe(false);
    const due = nextLoanDue(blank(), new Date(2026, 11, 5));
    expect(due && due.interest + due.principal > 0).toBe(false);
    expect(loanCharges([blank()], 'personal', '2027-01')).toEqual([]);
  });

  it('auto payment waits for a rate — nothing posted, the cursor kept — then pays', async () => {
    await runLoans([blank()], [], new Date(2026, 11, 1, 10));
    expect(txs()).toEqual([]);
    expect(read<Loan[]>(KEYS.loans, [])[0]).toMatchObject({
      remaining: 10_000_000,
      postedThrough: iso(2026, 10, 1, 12),
    });

    vi.resetModules();
    await runLoans([loanOf()], [], new Date(2026, 11, 1, 10));
    expect(txs().map((t) => [t.id, t.amount])).toEqual([
      ['loan-2026-11-car', -50_000],
      ['loan-2026-11-car-p', -250_000],
    ]);
  });
});

// ─── 5 · A card is paid from its own ledger ───

describe('auto card payment · a 결제 계좌 in the other ledger', () => {
  const card = (extra: Partial<Account> = {}) =>
    account('bcard', -200_000, {
      type: 'card',
      scope: 'business',
      billingDay: 14,
      autoBilling: true,
      billingAccountId: 'kb',
      billingPostedThrough: iso(2026, 10, 16, 10),
      ...extra,
    });

  it('pays nothing: the bill stays due and the cursor waits', async () => {
    put(KEYS.accounts, [account('kb', 2_000_000, { main: true }), card()]);
    put(KEYS.transactions, []);
    vi.setSystemTime(new Date(2026, 11, 14, 10));
    const { ensureAutoCardPayment } = await import('@/lib/auto-card-payment');
    ensureAutoCardPayment();
    expect(txs()).toEqual([]);
    const now = read<Account[]>(KEYS.accounts, []);
    expect(now.find((a) => a.id === 'bcard')?.billingPostedThrough).toBe(iso(2026, 10, 16, 10));
    expect(now.find((a) => a.id === 'kb')?.balance).toBe(2_000_000);
    // Two days on it is still the bill to pay, today.
    expect(nextBill(card(), [], new Date(2026, 11, 16, 10))?.daysUntil).toBe(0);

    // Once a 결제 계좌 of its own ledger is picked, the bill is paid.
    put(KEYS.accounts, [
      account('kb', 2_000_000, { main: true }),
      account('ibk', 1_000_000, { scope: 'business' }),
      card({ billingAccountId: 'ibk' }),
    ]);
    ensureAutoCardPayment();
    expect(txs().map((t) => [t.id, t.acc, t.transferCrossMode])).toEqual([
      ['cardpay-2026-11-bcard', 'ibk', false],
      ['cardpay-2026-11-bcard-in', 'bcard', false],
    ]);
  });

  // Saved before the two ledgers: no scope, which the accounts store reads as personal.
  const noScope = undefined as unknown as Scope;

  it.each([
    ['its 결제 계좌', noScope, 'personal' as Scope],
    ['the card', 'personal' as Scope, noScope],
    ['both', noScope, noScope],
  ])('a personal card’s bill is paid with %s saved without a ledger', async (_, payer, own) => {
    put(KEYS.accounts, [
      account('kb', 2_000_000, { main: true, scope: payer }),
      card({ scope: own }),
    ]);
    put(KEYS.transactions, []);
    vi.setSystemTime(new Date(2026, 11, 14, 10));
    (await import('@/lib/auto-card-payment')).ensureAutoCardPayment();
    expect(txs().map((t) => [t.id, t.acc, t.amount, t.cat, t.scope])).toEqual([
      ['cardpay-2026-11-bcard', 'kb', -200_000, 'transfer', 'personal'],
      ['cardpay-2026-11-bcard-in', 'bcard', 200_000, 'transfer', 'personal'],
    ]);
    const cursor = read<Account[]>(KEYS.accounts, []).find((a) => a.id === 'bcard');
    expect(cursor?.billingPostedThrough).toBe(new Date(2026, 11, 14, 10).toISOString());
  });

  it('a business card is not paid from one saved without a ledger (personal)', async () => {
    put(KEYS.accounts, [account('kb', 2_000_000, { main: true, scope: noScope }), card()]);
    put(KEYS.transactions, []);
    vi.setSystemTime(new Date(2026, 11, 14, 10));
    (await import('@/lib/auto-card-payment')).ensureAutoCardPayment();
    expect(txs()).toEqual([]);
  });
});

// ─── 6 · An adopted row filed only as 기타 takes the item's category ───

describe('정기결제 adoption · the category', () => {
  it('기타 or nothing becomes the item’s; a category picked by hand stays', async () => {
    await runRecurring(
      [
        item(),
        item({ id: 'ins', name: '한빛보험', amount: 50_000, cat: 'insurance' }),
        item({ id: 'gym', name: '동네헬스', amount: 70_000, cat: 'culture' }),
      ],
      [
        row({
          id: 'n1',
          date: iso(2026, 11, 25, 8),
          amount: -150_000,
          cat: 'etc',
          merchant: '관리비',
        }),
        row({
          id: 'n2',
          date: iso(2026, 11, 25, 8),
          amount: -50_000,
          cat: 'health',
          merchant: '한빛보험',
        }),
        row({
          id: 'n3',
          date: iso(2026, 11, 25, 8),
          amount: -70_000,
          cat: '',
          merchant: '동네헬스',
        }),
      ],
      new Date(2026, 11, 25, 10),
    );
    const cats = Object.fromEntries(txs().map((t) => [t.id, t.cat]));
    expect(cats).toEqual({
      'recur-2026-11-mgmt': 'living',
      'recur-2026-11-ins': 'health',
      'recur-2026-11-gym': 'culture',
    });
  });
});

// ─── 7 · The editor never saves a transfer that waits ───

describe('recurring editor · 입금 계좌', () => {
  const accounts = [
    account('kb', 0, { main: true }),
    account('sav', 0),
    account('ibk', 0, { scope: 'business' }),
  ];

  it('one gone, or the paying account itself, holds the save until another is picked', () => {
    const draft = (toAcc?: string) => ({ scope: 'personal' as Scope, toAcc });
    expect(editedTransfer(draft('gone'), 'kb', accounts)).toEqual({
      toAcc: undefined,
      waits: true,
    });
    expect(editedTransfer(draft('kb'), 'kb', accounts)).toEqual({ toAcc: undefined, waits: true });
    // No account of its own: the ledger's main one pays.
    expect(editedTransfer(draft('kb'), undefined, accounts)).toEqual({
      toAcc: undefined,
      waits: true,
    });
    expect(editedTransfer(draft('sav'), 'kb', accounts)).toEqual({ toAcc: 'sav', waits: false });
    // The other ledger's account still exists: the generator posts it.
    expect(editedTransfer(draft('ibk'), 'kb', accounts)).toEqual({ toAcc: 'ibk', waits: false });
    expect(editedTransfer(draft(), 'kb', accounts)).toEqual({ toAcc: undefined, waits: false });
  });
});

// ─── 8 · Loan twins across a month's end ───

describe('C02 · several loans, one debit', () => {
  const pair = () => [
    loanOf({ id: 'a', paymentDay: 30, postedThrough: iso(2026, 9, 30, 12) }),
    loanOf({ id: 'b', paymentDay: 1, postedThrough: iso(2026, 10, 1, 12) }),
  ];
  const debit = (extra: Partial<Transaction> = {}) =>
    row({
      id: 'ntf-b',
      date: iso(2026, 11, 1, 8, 30),
      amount: -300_000,
      cat: 'loan_payment',
      merchant: '대출 원리금',
      source: 'notification',
      ...extra,
    });

  it('a debit is the payment it is closest to, not the older one a day away', async () => {
    await runLoans(pair(), [debit()], new Date(2026, 11, 1, 10));
    const ids = txs()
      .map((t) => [t.id, t.date, t.source ?? 'app'])
      .sort();
    expect(ids).toEqual([
      ['loan-2026-10-a', iso(2026, 10, 30), 'app'],
      ['loan-2026-10-a-p', iso(2026, 10, 30), 'app'],
      ['loan-2026-11-b', iso(2026, 11, 1, 8, 30), 'notification'],
      ['loan-2026-11-b-p', iso(2026, 11, 1, 8, 30), 'app'],
    ]);
  });

  it('equally close to two payments, it is the older one’s', async () => {
    const loans = [
      loanOf({ id: 'a', paymentDay: 30, postedThrough: iso(2026, 9, 30, 12) }),
      loanOf({ id: 'b', paymentDay: 2, postedThrough: iso(2026, 10, 2, 12) }),
    ];
    await runLoans(loans, [debit({ date: iso(2026, 11, 1, 9) })], new Date(2026, 11, 2, 10));
    expect(txs().find((t) => t.id === 'loan-2026-10-a')?.source).toBe('notification');
    expect(txs().find((t) => t.id === 'loan-2026-11-b')?.source).toBeUndefined();
  });

  it('the principal split off a notice is the app’s, not a notice of its own', async () => {
    await runLoans([loanOf()], [debit({ id: 'ntf-car' })], new Date(2026, 11, 1, 10));
    const piece = txs().find((t) => t.id === 'loan-2026-11-car-p');
    expect(piece).toMatchObject({ amount: -250_000, cat: 'loan_principal', recurring: true });
    expect(piece?.source).toBeUndefined();
    expect(txs().find((t) => t.id === 'loan-2026-11-car')?.source).toBe('notification');
  });
});

// ─── 9 · A bill that moves is matched by category only to the bank's own record ───

describe('정기결제 · a bill that moves, matched by its category', () => {
  const bill = () => item({ day: 25 });
  const notice = (extra: Partial<Transaction> = {}) =>
    row({
      id: 'ntf-m',
      date: iso(2026, 11, 25, 8),
      amount: -152_300,
      cat: 'living',
      merchant: '한빛아파트관리사무소',
      source: 'notification',
      ...extra,
    });
  const logged = (raw: string) =>
    put(KEYS.inboxLog, [
      { id: 'm', at: iso(2026, 11, 25, 8), raw, status: 'added', summary: '', txId: 'ntf-m' },
    ]);

  it('a 체크카드 purchase filed alike is not the bill', async () => {
    logged('KB국민체크(5678)승인 홍*동 152,300원 12/25 08:00 한빛아파트관리사무소');
    await runRecurring([bill()], [notice()], new Date(2026, 11, 25, 10));
    expect(
      txs()
        .map((t) => [t.id, t.amount])
        .sort(),
    ).toEqual([
      ['ntf-m', -152_300],
      ['recur-2026-11-mgmt', -150_000],
    ]);
  });

  it('the bank’s 출금 notice is', async () => {
    logged('[KB]12/25 08:00 123***456 출금 152,300 잔액 1,000,000 한빛아파트관리사무소');
    await runRecurring([bill()], [notice()], new Date(2026, 11, 25, 10));
    expect(txs().map((t) => [t.id, t.amount])).toEqual([['recur-2026-11-mgmt', -152_300]]);
  });

  it('a row with no notice behind it in the log is not', async () => {
    await runRecurring([bill()], [notice()], new Date(2026, 11, 25, 10));
    expect(
      txs()
        .map((t) => t.id)
        .sort(),
    ).toEqual(['ntf-m', 'recur-2026-11-mgmt']);
  });

  it('a row marked as the bank’s own notice is, once its log entry is gone', async () => {
    await runRecurring([bill()], [notice({ noticeSender: 'bank' })], new Date(2026, 11, 25, 10));
    expect(txs().map((t) => [t.id, t.amount])).toEqual([['recur-2026-11-mgmt', -152_300]]);
  });
});

// ─── 11 · A row is in one of the two ledgers ───

describe('scope · anything not the business ledger’s is personal', () => {
  it('ledgerIndex counts a row of an unknown scope as personal', () => {
    const tx = [
      row({ id: 'x', scope: 'other' as Scope, amount: -10_000 }),
      row({ id: 'y', scope: undefined, amount: -5_000 }),
      row({ id: 'z', scope: 'business', amount: -1_000, cat: 'biz_etc' }),
    ];
    const idx = ledgerIndex(tx);
    expect(monthAgg(idx, 'personal', '2026-11').expense).toBe(15_000);
    expect(monthAgg(idx, 'business', '2026-11').expense).toBe(1_000);
  });

  it('the store reads a row of an unknown scope as personal', async () => {
    put(KEYS.transactions, [
      row({ id: 'x', scope: 'other' as Scope }),
      row({ id: 'y', scope: undefined }),
      row({ id: 'z', scope: 'business' }),
    ]);
    const { allTransactions } = await import('@/lib/storage');
    expect(allTransactions().map((t) => [t.id, t.scope])).toEqual([
      ['x', 'personal'],
      ['y', 'personal'],
      ['z', 'business'],
    ]);
  });
});
