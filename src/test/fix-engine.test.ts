import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  billAmount,
  installmentPlan,
  installmentProgress,
  nextBill,
  payDayOf,
} from '@/lib/card-billing';
import { fmtShort, isExpense } from '@/lib/format';
import { interestCategory } from '@/lib/loans';
import {
  FALLBACK_USD_KRW,
  postingHourPassed,
  resumeCursor,
  savingCat,
  transferWaits,
} from '@/lib/recurring';
import { KEYS } from '@/lib/storage-keys';
import type { Account, LineOfCredit, Loan, RecurringItem, Transaction } from '@/lib/types';

// The generators read and write rows through the transactions singleton, which
// caches the ledger per module instance: every test imports them afresh.

const put = <T>(key: string, value: T) => window.localStorage.setItem(key, JSON.stringify(value));
const read = <T>(key: string, fallback: T): T => {
  const raw = window.localStorage.getItem(key);
  return raw ? (JSON.parse(raw) as T) : fallback;
};
const txs = () => read<Transaction[]>(KEYS.transactions, []);
const accountsNow = () => read<Account[]>(KEYS.accounts, []);
const balance = (id: string) => accountsNow().find((a) => a.id === id)?.balance;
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

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('C02 · a loan payment the ledger already records is re-filed, not posted again', () => {
  const loan = (extra: Partial<Loan> = {}): Loan => ({
    id: 'car',
    name: '자동차 할부',
    emoji: '',
    scope: 'personal',
    lender: '한빛캐피탈',
    principal: 20_000_000,
    remaining: 12_000_000,
    rate: 6,
    termMonths: 60,
    monthlyPayment: 360_000,
    startDate: '2024-12-17',
    dueDate: '2029-12-17',
    color: '#000',
    autoPayment: true,
    paymentDay: 17,
    linkedAccountId: 'kb',
    postedThrough: iso(2026, 10, 17, 12),
    ...extra,
  });
  const notice = (extra: Partial<Transaction> = {}): Transaction => ({
    id: 'ntf-1',
    date: iso(2026, 11, 17, 8),
    amount: -360_000,
    cat: 'etc',
    merchant: '한빛캐피탈',
    acc: 'kb',
    scope: 'personal',
    source: 'notification',
    ...extra,
  });
  const loans = () => read<Loan[]>(KEYS.loans, []);

  it('the bank’s debit becomes the 이자 and 원금 rows, and the loan drops once', async () => {
    put(KEYS.loans, [loan()]);
    put(KEYS.accounts, [account('kb', 1_640_000, { main: true })]);
    put(KEYS.transactions, [notice()]);
    put(KEYS.inboxLog, [
      { id: '1', at: iso(2026, 11, 17, 8), raw: '', status: 'added', summary: '', txId: 'ntf-1' },
    ]);
    vi.setSystemTime(new Date(2026, 11, 17, 10));
    const { ensureAutoLoanPayment } = await import('@/lib/auto-loan-payment');
    ensureAutoLoanPayment();

    // The payment's own rows, out of the notice: what the app would have posted, at the bank's figure.
    expect(txs().map((t) => t.id)).toEqual(['loan-2026-11-car-p', 'loan-2026-11-car']);
    expect(balance('kb')).toBe(1_640_000);
    const interest = txs().find((t) => t.id === 'loan-2026-11-car');
    expect(interest).toMatchObject({
      amount: -60_000,
      cat: 'loan_payment',
      recurring: true,
      source: 'notification',
    });
    expect(txs().find((t) => t.id === 'loan-2026-11-car-p')).toMatchObject({
      amount: -300_000,
      cat: 'loan_principal',
      recurring: true,
      merchant: '한빛캐피탈',
      acc: 'kb',
      date: notice().date,
    });
    expect(isExpense(interest as Transaction)).toBe(true);
    expect(loans()[0].remaining).toBe(11_700_000);
    expect(loans()[0].postedThrough).toBe(iso(2026, 11, 17, 10));
    // The inbox entry that recorded it points at it still.
    expect(read<{ txId?: string }[]>(KEYS.inboxLog, [])[0].txId).toBe('loan-2026-11-car');

    // Again — and on a launch whose cursor was lost: found by its id, nothing more.
    ensureAutoLoanPayment();
    put(KEYS.loans, [loan({ remaining: 11_700_000 })]);
    vi.resetModules();
    (await import('@/lib/auto-loan-payment')).ensureAutoLoanPayment();
    expect(txs()).toHaveLength(2);
    expect(balance('kb')).toBe(1_640_000);
    expect(loans()[0].remaining).toBe(11_700_000);
  });

  it('the 고정·저축 card finds the payment, and deleting its 원금 gives it back to the loan', async () => {
    put(KEYS.loans, [loan()]);
    put(KEYS.accounts, [account('kb', 1_640_000, { main: true })]);
    put(KEYS.transactions, [notice()]);
    vi.setSystemTime(new Date(2026, 11, 17, 10));
    (await import('@/lib/auto-loan-payment')).ensureAutoLoanPayment();

    const { loanCharges } = await import('@/lib/budgets');
    const ids = new Set(txs().map((t) => t.id));
    const [charge] = loanCharges(loans(), 'personal', '2026-12');
    expect(charge.rowIds.some((id) => ids.has(id))).toBe(true);

    const storage = await import('@/lib/storage');
    storage.removeTransaction('loan-2026-11-car-p');
    expect(loans()[0].remaining).toBe(12_000_000);
    expect(balance('kb')).toBe(1_940_000);
  });

  it('restoring a copy made before it was re-filed counts the debit once', async () => {
    put(KEYS.loans, [loan()]);
    put(KEYS.accounts, [account('kb', 1_640_000, { main: true })]);
    put(KEYS.transactions, [notice()]);
    vi.setSystemTime(new Date(2026, 11, 17, 10));
    const { exportAll, applyBackup } = await import('@/lib/backup');
    // The auto backup runs just before the generators.
    const copy = JSON.parse(JSON.stringify(exportAll()));
    const { ensureAutoLoanPayment } = await import('@/lib/auto-loan-payment');
    ensureAutoLoanPayment();

    applyBackup(copy);
    expect(txs().map((t) => [t.id, t.amount])).toEqual([['ntf-1', -360_000]]);
    expect(balance('kb')).toBe(1_640_000);
    vi.resetModules();
    (await import('@/lib/auto-loan-payment')).ensureAutoLoanPayment();
    expect(txs().reduce((s, t) => s + t.amount, 0)).toBe(-360_000);
    expect(balance('kb')).toBe(1_640_000);
    expect(loans()[0].remaining).toBe(11_700_000);
  });

  it('two loans due a day apart: each debit goes to the loan it is closest to', async () => {
    const a = loan({ id: 'a', name: '자동차 할부', paymentDay: 14, monthlyPayment: 460_000 });
    const b = loan({ id: 'b', name: '오토론', paymentDay: 15, monthlyPayment: 440_000 });
    put(KEYS.loans, [
      { ...b, remaining: 10_000_000, postedThrough: iso(2026, 10, 15, 12) },
      { ...a, remaining: 10_000_000, postedThrough: iso(2026, 10, 14, 12) },
    ]);
    put(KEYS.accounts, [account('kb', 2_000_000, { main: true })]);
    put(KEYS.transactions, [notice({ id: 'ntf-a', date: iso(2026, 11, 14, 8), amount: -460_000 })]);
    vi.setSystemTime(new Date(2026, 11, 15, 10));
    (await import('@/lib/auto-loan-payment')).ensureAutoLoanPayment();

    const at = (id: string) => txs().find((t) => t.id === id)?.amount;
    // A's own debit, re-filed as A's payment.
    expect([at('loan-2026-11-a'), at('loan-2026-11-a-p')]).toEqual([-50_000, -410_000]);
    expect(txs().find((t) => t.id === 'loan-2026-11-a')?.date).toBe(iso(2026, 11, 14, 8));
    // B's not in yet: posted on its day.
    expect([at('loan-2026-11-b'), at('loan-2026-11-b-p')]).toEqual([-50_000, -390_000]);
    expect(balance('kb')).toBe(2_000_000 - 440_000);
    expect(loans().map((l) => [l.id, l.remaining])).toEqual([
      ['b', 9_610_000],
      ['a', 9_590_000],
    ]);
  });

  it('a business quarter’s interest debit, a day late, settles the quarter as interest', async () => {
    put(KEYS.loans, [
      loan({
        id: 'ops',
        name: '운영자금 대출',
        scope: 'business',
        lender: '은행',
        principal: 30_000_000,
        remaining: 30_000_000,
        rate: 4,
        monthlyPayment: undefined,
        startDate: '2025-12-20',
        dueDate: '2030-12-20',
        paymentEveryMonths: 3,
        paymentAnchor: '2026-12-20',
        graceUntil: '2027-12-20',
        paymentDay: 20,
        linkedAccountId: 'biz',
        postedThrough: iso(2026, 10, 30),
      }),
    ]);
    put(KEYS.accounts, [account('biz', 700_000, { scope: 'business', main: true })]);
    put(KEYS.transactions, [
      notice({
        id: 'ntf-q',
        date: iso(2026, 11, 21, 8, 30),
        amount: -300_000,
        cat: 'biz_etc',
        merchant: '은행 대출이자',
        acc: 'biz',
        scope: 'business',
      }),
    ]);
    vi.setSystemTime(new Date(2026, 11, 21, 10));
    const { ensureAutoLoanPayment } = await import('@/lib/auto-loan-payment');
    ensureAutoLoanPayment();

    expect(txs()).toHaveLength(1);
    expect(txs()[0]).toMatchObject({
      id: 'loan-2026-11-ops',
      amount: -300_000,
      cat: interestCategory('business'),
      recurring: true,
    });
    expect(balance('biz')).toBe(700_000);
    expect(loans()[0].remaining).toBe(30_000_000);
    const { loanCharges } = await import('@/lib/budgets');
    expect(loanCharges(loans(), 'business', '2026-12')[0].rowIds).toContain('loan-2026-11-ops');
  });

  it('a same-sized row that is not the loan, or a debit days off, leaves the payment to post', async () => {
    put(KEYS.loans, [loan()]);
    put(KEYS.accounts, [account('kb', 2_000_000, { main: true })]);
    put(KEYS.transactions, [
      notice({ id: 'shop', merchant: '가구점', cat: 'living' }),
      notice({ id: 'early', date: iso(2026, 11, 12, 8) }),
      notice({ id: 'small', amount: -200_000, date: iso(2026, 11, 16, 8) }),
    ]);
    vi.setSystemTime(new Date(2026, 11, 17, 10));
    const { ensureAutoLoanPayment } = await import('@/lib/auto-loan-payment');
    ensureAutoLoanPayment();

    const posted = txs()
      .filter((t) => t.id.startsWith('loan-'))
      .map((t) => [t.id, t.amount])
      .sort();
    expect(posted).toEqual([
      ['loan-2026-11-car', -60_000],
      ['loan-2026-11-car-p', -300_000],
    ]);
    expect(
      txs()
        .filter((t) => !t.id.startsWith('loan-'))
        .map((t) => [t.id, t.amount, !!t.recurring])
        .sort(),
    ).toEqual([
      ['early', -360_000, false],
      ['shop', -360_000, false],
      ['small', -200_000, false],
    ]);
    expect(balance('kb')).toBe(1_640_000);
  });
});

describe('C78 · the 대표 차입금 never pays itself', () => {
  it('no 상환 rows and no cursor move — it is repaid through 정산', async () => {
    const owner: Loan = {
      id: 'owner',
      name: '대표 차입금',
      emoji: '',
      scope: 'business',
      lender: '대표',
      principal: 3_000_000,
      remaining: 3_000_000,
      rate: 0,
      termMonths: 12,
      monthlyPayment: 250_000,
      startDate: '2026-01-10',
      dueDate: '2027-01-10',
      color: '#000',
      autoPayment: true,
      paymentDay: 10,
      linkedAccountId: 'biz',
      postedThrough: iso(2026, 10, 10, 12),
    };
    put(KEYS.loans, [owner]);
    put(KEYS.accounts, [account('biz', 1_000_000, { scope: 'business' })]);
    put(KEYS.transactions, []);
    vi.setSystemTime(new Date(2026, 11, 10, 10));
    const { ensureAutoLoanPayment } = await import('@/lib/auto-loan-payment');
    ensureAutoLoanPayment();
    expect(txs()).toHaveLength(0);
    expect(balance('biz')).toBe(1_000_000);
    expect(read<Loan[]>(KEYS.loans, [])).toEqual([owner]);

    // The flag decides when it is set.
    put(KEYS.loans, [{ ...owner, ownerLoan: false }]);
    ensureAutoLoanPayment();
    expect(txs().map((t) => [t.id, t.amount])).toEqual([['loan-2026-11-owner', -250_000]]);

    // Nor is it shown as a payment coming up.
    const { nextLoanDue } = await import('@/lib/loans');
    expect(nextLoanDue(owner, new Date(2026, 11, 1))).toBeNull();
    expect(nextLoanDue({ ...owner, ownerLoan: false }, new Date(2026, 11, 1))).toMatchObject({
      daysUntil: 9,
      principal: 250_000,
    });
  });
});

const recurringItem = (extra: Partial<RecurringItem> = {}): RecurringItem => ({
  id: 'kt',
  name: 'KT',
  emoji: '',
  amount: 100_000,
  day: 25,
  cat: 'telecom',
  scope: 'personal',
  acc: 'kb',
  postedThrough: iso(2026, 10, 25, 12),
  ...extra,
});
const bankRow = (extra: Partial<Transaction> = {}): Transaction => ({
  id: 'ntf-kt',
  date: iso(2026, 11, 25, 8),
  amount: -98_760,
  cat: 'telecom',
  merchant: 'KT',
  acc: 'kb',
  scope: 'personal',
  source: 'notification',
  ...extra,
});
/** Seeds the items, accounts and ledger, then runs the generator on Dec 25 at 10:00. */
async function runRecurring(
  items: RecurringItem[],
  tx: Transaction[],
  accounts: Account[] = [account('kb', 1_000_000, { main: true })],
) {
  put(KEYS.recurring, items);
  put(KEYS.accounts, accounts);
  put(KEYS.transactions, tx);
  vi.setSystemTime(new Date(2026, 11, 25, 10));
  const { ensureAutoRecurring } = await import('@/lib/auto-recurring');
  ensureAutoRecurring();
  return ensureAutoRecurring;
}
const postedRecur = () =>
  txs()
    .filter((t) => t.id.startsWith('recur-'))
    .map((t) => [t.id, t.amount]);
const cursorOf = (id: string) =>
  read<RecurringItem[]>(KEYS.recurring, []).find((r) => r.id === id)?.postedThrough;

/** Rows the generator wrote or took over this run: [id, amount], ids sorted. */
const recurRows = () =>
  txs()
    .filter((t) => t.id.startsWith('recur-'))
    .map((t) => [t.id, t.amount, t.source ?? 'app'])
    .sort();

describe('C03 · a 정기결제 the ledger already records is not posted again', () => {
  it('a bill that moves: the notice within 10% settles the day and becomes its payment', async () => {
    await runRecurring([recurringItem()], [bankRow()]);
    expect(txs()).toHaveLength(1);
    expect(txs()[0]).toMatchObject({
      id: 'recur-2026-11-kt',
      amount: -98_760,
      recurring: true,
      source: 'notification',
    });
    expect(balance('kb')).toBe(1_000_000);
    expect(cursorOf('kt')).toBe(iso(2026, 11, 25, 10));
  });

  it('at least ±1,000원 for a small bill; far off is another charge', async () => {
    await runRecurring(
      [
        recurringItem({ id: 'gas', name: '도시가스', amount: 8_000, cat: 'living' }),
        recurringItem({ id: 'water', name: '수도요금', amount: 30_000, cat: 'living' }),
      ],
      [
        bankRow({ id: 'n1', merchant: '도시가스', cat: 'living', amount: -8_900 }),
        bankRow({ id: 'n2', merchant: '수도요금', cat: 'living', amount: -21_000 }),
      ],
    );
    expect(recurRows()).toEqual([
      ['recur-2026-11-gas', -8_900, 'notification'],
      ['recur-2026-11-water', -30_000, 'app'],
    ]);
    expect(txs().find((t) => t.id === 'n2')?.recurring).toBeUndefined();
  });

  it('rows at the price are taken first, so a bill that moves never takes another item’s row', async () => {
    await runRecurring(
      [
        recurringItem({ id: 'ins-a', name: '화재보험 A', amount: 100_000, cat: 'insurance' }),
        recurringItem({ id: 'ins-b', name: '화재보험 B', amount: 95_000, cat: 'insurance' }),
      ],
      [bankRow({ id: 'n-b', merchant: '화재보험', cat: 'insurance', amount: -95_000 })],
    );
    expect(recurRows()).toEqual([
      ['recur-2026-11-ins-a', -100_000, 'app'],
      ['recur-2026-11-ins-b', -95_000, 'notification'],
    ]);
  });

  it('a dollar price: compared in dollars when the row has them, else within 7% in won', async () => {
    const usd = (id: string, acc: string) =>
      recurringItem({ id, name: 'ChatGPT', amount: 28_000, usd: 20, cat: 'subs', acc });
    const expected = Math.round(20 * FALLBACK_USD_KRW);
    await runRecurring(
      [usd('g1', 'a1'), usd('g2', 'a2'), usd('g3', 'a3')],
      [
        bankRow({
          id: 'r1',
          acc: 'a1',
          merchant: 'OPENAI *CHATGPT',
          cat: 'subs',
          amount: -27_100,
          fxAmount: 20.3,
          fxCurrency: 'USD',
        }),
        bankRow({ id: 'r2', acc: 'a2', merchant: 'ChatGPT', cat: 'subs', amount: -29_800 }),
        bankRow({ id: 'r3', acc: 'a3', merchant: 'ChatGPT', cat: 'subs', amount: -30_500 }),
      ],
      [account('a1', 0, { main: true }), account('a2', 0), account('a3', 0)],
    );
    expect(recurRows()).toEqual([
      ['recur-2026-11-g1', -27_100, 'notification'],
      ['recur-2026-11-g2', -29_800, 'notification'],
      ['recur-2026-11-g3', -expected, 'app'],
    ]);
    expect(txs().find((t) => t.id === 'r3')?.recurring).toBeUndefined();
  });

  it('a purchase filed alike near the price is not the bill: 관리비 still posts', async () => {
    const item = recurringItem({ id: 'mgmt', name: '관리비', amount: 150_000, cat: 'living' });
    const typed = (id: string, merchant: string, amount: number) =>
      bankRow({
        id,
        merchant,
        cat: 'living',
        amount,
        date: iso(2026, 11, 23, 15),
        source: undefined,
      });
    await runRecurring(
      [item],
      [typed('ikea', '이케아', -139_000), typed('shop', '가구 할인매장', -141_000)],
    );
    expect(recurRows()).toEqual([['recur-2026-11-mgmt', -150_000, 'app']]);
    expect(balance('kb')).toBe(850_000);
  });

  it('the bank’s own record of a bill that moves, filed alike, settles it under any name', async () => {
    const item = recurringItem({ id: 'mgmt', name: '관리비', amount: 150_000, cat: 'living' });
    // The bank's own 출금 notice recorded it (fx2-engine2: the import log says which notice).
    put(KEYS.inboxLog, [
      {
        id: 'm',
        at: iso(2026, 11, 25, 8),
        raw: '[KB]12/25 08:00 123***456 출금 152,300 잔액 1,000,000 한빛아파트관리사무소',
        status: 'added',
        summary: '',
        txId: 'ntf-m',
      },
    ]);
    await runRecurring(
      [item],
      [bankRow({ id: 'ntf-m', merchant: '한빛아파트관리사무소', cat: 'living', amount: -152_300 })],
    );
    expect(recurRows()).toEqual([['recur-2026-11-mgmt', -152_300, 'notification']]);
    expect(balance('kb')).toBe(1_000_000);
  });

  it('a statement row settles it too, and stays history under the payment’s id', async () => {
    const item = recurringItem({ id: 'mgmt', name: '관리비', amount: 150_000, cat: 'living' });
    const row = bankRow({
      id: 'imp-1',
      merchant: '한빛아파트관리사무소',
      cat: 'living',
      amount: -152_300,
      source: undefined,
    });
    await runRecurring([item], [row]);
    expect(txs()).toHaveLength(1);
    expect(txs()[0]).toMatchObject({
      id: 'recur-2026-11-mgmt',
      amount: -152_300,
      recurring: true,
      opening: true,
    });
    expect(balance('kb')).toBe(1_000_000);
    // Its amount was in the balance before it was recorded: taking it out moves nothing.
    (await import('@/lib/storage')).removeTransaction('recur-2026-11-mgmt');
    expect(balance('kb')).toBe(1_000_000);
  });

  it('an item with no account of its own never takes another shop’s card charge', async () => {
    // 멜론 is paid from the main account; 티빙's card charge is 티빙's.
    const melon = recurringItem({
      id: 'melon',
      name: '멜론',
      amount: 13_500,
      cat: 'subs',
      acc: undefined,
    });
    const tving = recurringItem({
      id: 'tving',
      name: '티빙',
      amount: 13_900,
      cat: 'subs',
      acc: 'card',
      mode: 'card',
    });
    await runRecurring(
      [melon, tving],
      [bankRow({ id: 'ntf-t', merchant: '티빙', cat: 'subs', acc: 'card', amount: -13_900 })],
      [account('kb', 1_000_000, { main: true }), account('card', -13_900, { type: 'card' })],
    );
    expect(recurRows()).toEqual([['recur-2026-11-melon', -13_500, 'app']]);
    expect(balance('kb')).toBe(986_500);
    expect(cursorOf('tving')).toBe(iso(2026, 11, 25));
    expect(txs().find((t) => t.id === 'ntf-t')?.recurring).toBeUndefined();
  });

  it('a row taken by one bill stays that bill’s: the next bill days later still posts', async () => {
    const mgmt = recurringItem({
      id: 'mgmt',
      name: '관리비',
      amount: 150_000,
      cat: 'living',
      day: 24,
    });
    const gas = recurringItem({
      id: 'gas',
      name: '도시가스',
      amount: 145_000,
      cat: 'living',
      day: 26,
    });
    put(KEYS.recurring, [
      { ...mgmt, postedThrough: iso(2026, 10, 24, 12) },
      { ...gas, postedThrough: iso(2026, 10, 26, 12) },
    ]);
    put(KEYS.accounts, [account('kb', 1_000_000, { main: true })]);
    put(KEYS.transactions, [
      bankRow({
        id: 'ntf-m',
        merchant: '관리비',
        cat: 'living',
        amount: -150_000,
        date: iso(2026, 11, 24, 8),
      }),
    ]);
    vi.setSystemTime(new Date(2026, 11, 24, 10));
    const { ensureAutoRecurring } = await import('@/lib/auto-recurring');
    ensureAutoRecurring();
    vi.setSystemTime(new Date(2026, 11, 26, 10));
    ensureAutoRecurring();

    expect(recurRows()).toEqual([
      ['recur-2026-11-gas', -145_000, 'app'],
      ['recur-2026-11-mgmt', -150_000, 'notification'],
    ]);
    expect(balance('kb')).toBe(855_000);
  });
});

describe('BACKLOG2 · a savings transfer already recorded as the 출금', () => {
  it('becomes the pair’s out-leg: only the deposit is posted', async () => {
    const item = recurringItem({
      id: 'sv',
      name: '정기적금',
      amount: 300_000,
      cat: 'saving',
      toAcc: 'save',
    });
    const out = bankRow({
      id: 'ntf-sv',
      date: iso(2026, 11, 25, 8, 30),
      merchant: '정기적금',
      cat: 'saving',
      amount: -300_000,
    });
    const accounts = [
      account('kb', 1_700_000, { main: true }),
      account('save', 1_000_000, { name: '적금 통장' }),
    ];
    await runRecurring([item], [out], accounts);

    expect(txs()).toHaveLength(2);
    expect(txs().find((t) => t.id === 'recur-2026-11-sv')).toMatchObject({
      amount: -300_000,
      acc: 'kb',
      cat: 'saving',
      recurring: true,
      transferPairId: 'recur-2026-11-sv',
      transferTo: 'save',
    });
    expect(txs().find((t) => t.id === 'recur-2026-11-sv-in')).toMatchObject({
      amount: 300_000,
      acc: 'save',
      date: out.date,
      transferPairId: 'recur-2026-11-sv',
      transferTo: 'kb',
    });
    expect(balance('kb')).toBe(1_700_000);
    expect(balance('save')).toBe(1_300_000);
    expect(txs().some(isExpense)).toBe(false);
    // The 고정·저축 card counts it as paid.
    const { matchFixed } = await import('@/lib/budgets');
    expect(matchFixed(txs(), [item], '2026-12').paid.has('sv')).toBe(true);

    // A launch whose cursor was lost finds the pair, and posts nothing more.
    put(KEYS.recurring, [item]);
    vi.resetModules();
    (await import('@/lib/auto-recurring')).ensureAutoRecurring();
    expect(txs()).toHaveLength(2);
    expect(balance('save')).toBe(1_300_000);
  });

  it('a withdrawal out of the savings account itself is not its 출금', async () => {
    const item = recurringItem({
      id: 'sv',
      name: '정기적금',
      amount: 300_000,
      cat: 'saving',
      acc: undefined,
      toAcc: 'save',
    });
    const fromSavings = bankRow({
      id: 'ntf-out',
      acc: 'save',
      merchant: '정기적금',
      cat: 'saving',
      amount: -300_000,
    });
    const accounts = [
      account('kb', 1_000_000, { main: true }),
      account('save', 700_000, { name: '적금 통장' }),
    ];
    await runRecurring([item], [fromSavings], accounts);
    expect(txs().find((t) => t.id === 'ntf-out')?.transferPairId).toBeUndefined();
    expect(postedRecur().sort()).toEqual([
      ['recur-2026-11-sv', -300_000],
      ['recur-2026-11-sv-in', 300_000],
    ]);
    expect(balance('kb')).toBe(700_000);
    expect(balance('save')).toBe(1_000_000);
  });
});

describe('C58 · a transfer whose 입금 계좌 is the paying account, or gone, waits', () => {
  it('into the account it leaves: nothing posts, the cursor stays', async () => {
    const item = recurringItem({
      id: 'sv',
      name: '정기적금',
      amount: 300_000,
      cat: 'saving',
      acc: undefined,
      toAcc: 'kb',
    });
    await runRecurring([item], []);
    expect(txs()).toHaveLength(0);
    expect(balance('kb')).toBe(1_000_000);
    expect(cursorOf('sv')).toBe(item.postedThrough);
  });

  it('into an account that is gone: it waits, then posts the pair once set again', async () => {
    const item = recurringItem({
      id: 'sv',
      name: '정기적금',
      amount: 300_000,
      cat: 'saving',
      toAcc: 'gone',
    });
    const accounts = [
      account('kb', 1_000_000, { main: true }),
      account('save', 0, { name: '적금 통장' }),
    ];
    const run = await runRecurring([item], [], accounts);
    expect(txs()).toHaveLength(0);
    expect(cursorOf('sv')).toBe(item.postedThrough);

    put(KEYS.recurring, [{ ...item, toAcc: 'save' }]);
    run();
    expect(postedRecur().sort()).toEqual([
      ['recur-2026-11-sv', -300_000],
      ['recur-2026-11-sv-in', 300_000],
    ]);
    expect(balance('kb')).toBe(700_000);
    expect(balance('save')).toBe(300_000);
  });

  it('transferWaits: what the list flags is what the generator holds back', () => {
    const accounts = [
      account('kb', 0, { main: true }),
      account('save', 0),
      account('biz', 0, { scope: 'business', main: true }),
    ];
    const item = (extra: Partial<RecurringItem>) => recurringItem({ acc: undefined, ...extra });
    expect(transferWaits(item({ toAcc: 'save' }), accounts)).toBe(false);
    expect(transferWaits(item({ toAcc: 'gone' }), accounts)).toBe(true);
    // No account of its own: it leaves the ledger's main account.
    expect(transferWaits(item({ toAcc: 'kb' }), accounts)).toBe(true);
    expect(transferWaits(item({ toAcc: 'kb', scope: 'business' }), accounts)).toBe(false);
    expect(transferWaits(item({ toAcc: undefined }), accounts)).toBe(false);
  });
});

describe('C28 · a transfer into savings left on 구독 is filed as 저축', () => {
  it('its out-leg posts as 저축; a plain transfer keeps its category', async () => {
    const accounts = [
      account('kb', 1_000_000, { main: true }),
      account('save', 0, { name: '청약 통장' }),
      account('kakao', 0, { name: '카카오뱅크' }),
    ];
    await runRecurring(
      [
        recurringItem({ id: 'sv', name: '주택청약', amount: 20_000, cat: 'subs', toAcc: 'save' }),
        recurringItem({ id: 'mv', name: '생활비', amount: 200_000, cat: 'subs', toAcc: 'kakao' }),
      ],
      [],
      accounts,
    );
    const out = (id: string) => txs().find((t) => t.id === `recur-2026-11-${id}`);
    expect(out('sv')?.cat).toBe('saving');
    expect(out('mv')?.cat).toBe('subs');
  });

  it('savingCat: by the item’s name or the account; a category picked by hand stands', () => {
    const plain = account('x', 0, { name: '카카오뱅크' });
    const me = { scope: 'personal' as const };
    expect(savingCat({ ...me, cat: 'subs', name: '청년도약' }, plain)).toBe('saving');
    expect(savingCat({ ...me, cat: 'subs', name: '생활비' }, { ...plain, name: '적금' })).toBe(
      'saving',
    );
    expect(savingCat({ ...me, cat: 'subs', name: '생활비' }, { ...plain, locked: true })).toBe(
      'saving',
    );
    expect(
      savingCat({ ...me, cat: 'subs', name: '생활비' }, { ...plain, maturity: '2028-01-31' }),
    ).toBe('saving');
    expect(
      savingCat({ ...me, cat: 'subs', name: '생활비' }, { ...plain, name: '적금', locked: false }),
    ).toBe('subs');
    expect(savingCat({ ...me, cat: 'subs', name: '생활비' }, plain)).toBe('subs');
    expect(savingCat({ ...me, cat: 'subs', name: '적금' }, undefined)).toBe('subs');
    expect(savingCat({ ...me, cat: 'insurance', name: '적금' }, plain)).toBe('insurance');
    expect(savingCat({ scope: 'business', cat: 'biz_etc', name: '공제' }, plain)).toBe('biz_etc');
  });
});

describe('C22 · a 정기결제 recorded again starts from now', () => {
  const base: RecurringItem = recurringItem({
    id: 'gym',
    name: '헬스장',
    amount: 50_000,
    day: 5,
    cat: 'health',
    postedThrough: iso(2026, 8, 1, 0),
  });
  const now = new Date(2026, 11, 9, 12);

  it('out of 기록 안 함 or back from 해지: stamped; anything else keeps its cursor', () => {
    const none: RecurringItem = { ...base, mode: 'none' };
    expect(resumeCursor(none, { ...none, mode: 'post' }, now).postedThrough).toBe(
      now.toISOString(),
    );
    expect(resumeCursor(none, { ...none, mode: undefined }, now).postedThrough).toBe(
      now.toISOString(),
    );
    const cancelled: RecurringItem = { ...base, cancelledAt: iso(2026, 8, 20) };
    expect(
      resumeCursor(cancelled, { ...cancelled, cancelledAt: undefined }, now).postedThrough,
    ).toBe(now.toISOString());

    expect(resumeCursor(none, none, now).postedThrough).toBe(base.postedThrough);
    expect(
      resumeCursor(cancelled, { ...cancelled, cancelledAt: undefined, mode: 'none' }, now)
        .postedThrough,
    ).toBe(base.postedThrough);
    const card: RecurringItem = { ...base, mode: 'card' };
    expect(resumeCursor(card, { ...card, mode: 'post' }, now).postedThrough).toBe(
      base.postedThrough,
    );
    const ended: RecurringItem = { ...base, until: '2026-09-30' };
    expect(resumeCursor(ended, { ...ended, until: undefined }, now).postedThrough).toBe(
      base.postedThrough,
    );
  });

  it('switched to 자동이체 on 12/9, it posts from January — not October to December', async () => {
    const none: RecurringItem = { ...base, mode: 'none' };
    const ensure = await runRecurring([resumeCursor(none, { ...none, mode: 'post' }, now)], []);
    expect(txs()).toHaveLength(0);
    vi.setSystemTime(new Date(2027, 0, 5, 10));
    ensure();
    expect(postedRecur()).toEqual([['recur-2027-0-gym', -50_000]]);
  });
});

describe('C55 · opened before 09:00, back after it', () => {
  it('today’s posting hour since the last run makes the generators due again', () => {
    const day = (h: number, m = 0) => new Date(2026, 11, 14, h, m);
    expect(postingHourPassed(day(8, 20).getTime(), day(13))).toBe(true);
    expect(postingHourPassed(day(8, 20).getTime(), day(8, 50))).toBe(false);
    expect(postingHourPassed(day(9, 30).getTime(), day(13))).toBe(false);
    expect(postingHourPassed(day(9).getTime(), day(13))).toBe(false);
    expect(postingHourPassed(new Date(2026, 11, 13, 22).getTime(), day(9))).toBe(true);
  });
});

describe('C56 · a card payment leaves on the day the card company takes it', () => {
  const card = (extra: Partial<Account> = {}): Account =>
    account('card', -500_000, {
      type: 'card',
      billingDay: 12,
      autoBilling: true,
      billingAccountId: 'kb',
      billingPostedThrough: iso(2026, 10, 12, 12),
      ...extra,
    });
  const seed = (c: Account, kb = 2_000_000) => {
    put(KEYS.accounts, [account('kb', kb, { main: true }), c]);
    put(KEYS.transactions, []);
  };
  const legs = () => txs().map((t) => [t.id, t.date]);

  it('a Saturday payment day is paid on Monday, and shown as Monday', async () => {
    seed(card());
    const bill = nextBill(card(), [], new Date(2026, 11, 11, 12));
    expect(bill).toMatchObject({ daysUntil: 3, amount: 500_000 });
    expect(bill?.payDate.toISOString()).toBe(iso(2026, 11, 14));

    const { ensureAutoCardPayment } = await import('@/lib/auto-card-payment');
    vi.setSystemTime(new Date(2026, 11, 12, 10));
    ensureAutoCardPayment();
    vi.setSystemTime(new Date(2026, 11, 14, 8));
    ensureAutoCardPayment();
    expect(txs()).toHaveLength(0);
    expect(balance('kb')).toBe(2_000_000);

    vi.setSystemTime(new Date(2026, 11, 14, 10));
    ensureAutoCardPayment();
    expect(legs()).toEqual([
      ['cardpay-2026-11-card', iso(2026, 11, 14)],
      ['cardpay-2026-11-card-in', iso(2026, 11, 14)],
    ]);
    expect(balance('kb')).toBe(1_500_000);
  });

  it('a payment day the card company moved is paid on that day', async () => {
    seed(
      card({
        billingDay: 14,
        billingPostedThrough: iso(2026, 10, 16, 10),
        announcedBill: { amount: 480_000, due: '2026-12-15', at: iso(2026, 11, 5, 12) },
      }),
    );
    const { ensureAutoCardPayment } = await import('@/lib/auto-card-payment');
    vi.setSystemTime(new Date(2026, 11, 14, 10));
    ensureAutoCardPayment();
    expect(txs()).toHaveLength(0);

    vi.setSystemTime(new Date(2026, 11, 15, 10));
    ensureAutoCardPayment();
    expect(legs()).toEqual([
      ['cardpay-2026-11-card', iso(2026, 11, 15)],
      ['cardpay-2026-11-card-in', iso(2026, 11, 15)],
    ]);
    expect(balance('kb')).toBe(1_520_000);
  });

  it('a bill settled on its weekend day before this change is not paid again on Monday', async () => {
    seed(card({ billingDay: 14, billingPostedThrough: iso(2026, 10, 14, 15) }));
    vi.setSystemTime(new Date(2026, 10, 16, 10));
    (await import('@/lib/auto-card-payment')).ensureAutoCardPayment();
    expect(txs()).toHaveLength(0);
  });

  it('payDayOf: Saturday and Sunday move to Monday, weekdays stay', () => {
    const c = card();
    expect(payDayOf(c, new Date(2026, 11, 12, 9)).toISOString()).toBe(iso(2026, 11, 14));
    expect(payDayOf(c, new Date(2026, 11, 20, 9)).toISOString()).toBe(iso(2026, 11, 21));
    expect(payDayOf(c, new Date(2026, 11, 17, 9)).toISOString()).toBe(iso(2026, 11, 17));
  });
});

describe('C70 · an auto payment whose account is gone keeps its bill due', () => {
  it('a card: no payment, no cursor move, still shown as due; linked again, it is paid', async () => {
    const c = account('card', -500_000, {
      type: 'card',
      billingDay: 14,
      autoBilling: true,
      billingAccountId: 'gone',
      billingPostedThrough: iso(2026, 10, 16, 10),
    });
    put(KEYS.accounts, [account('kb', 2_000_000, { main: true }), c]);
    put(KEYS.transactions, []);
    const { ensureAutoCardPayment } = await import('@/lib/auto-card-payment');
    vi.setSystemTime(new Date(2026, 11, 14, 10));
    ensureAutoCardPayment();
    expect(txs()).toHaveLength(0);
    const stored = accountsNow().find((a) => a.id === 'card') as Account;
    expect(stored.billingPostedThrough).toBe(c.billingPostedThrough);

    const bill = nextBill(stored, [], new Date(2026, 11, 16, 12));
    expect(bill).toMatchObject({ daysUntil: 0, amount: 500_000 });
    expect(bill?.payDate.toISOString()).toBe(iso(2026, 11, 14));

    put(
      KEYS.accounts,
      accountsNow().map((a) => (a.id === 'card' ? { ...a, billingAccountId: 'kb' } : a)),
    );
    vi.setSystemTime(new Date(2026, 11, 16, 10));
    ensureAutoCardPayment();
    expect(txs().map((t) => [t.id, t.amount, t.date])).toEqual([
      ['cardpay-2026-11-card', -500_000, iso(2026, 11, 14)],
      ['cardpay-2026-11-card-in', 500_000, iso(2026, 11, 14)],
    ]);
    expect(balance('kb')).toBe(1_500_000);
  });

  it('a 마이너스 통장: no interest row and no cursor move until it is linked again', async () => {
    const line: LineOfCredit = {
      id: 'l1',
      name: '마통',
      emoji: '',
      scope: 'personal',
      bank: '',
      limit: 50_000_000,
      used: 12_000_000,
      rate: 6,
      interestDay: 5,
      linkedAccountId: 'gone',
      autoInterest: true,
      color: '#000',
      postedThrough: iso(2026, 10, 14, 15),
    };
    put(KEYS.creditLines, [line]);
    put(KEYS.accounts, [account('main', 1_000_000)]);
    put(KEYS.transactions, []);
    const { ensureAutoCreditLine } = await import('@/lib/auto-credit-line');
    vi.setSystemTime(new Date(2026, 11, 5, 10));
    ensureAutoCreditLine();
    expect(txs()).toHaveLength(0);
    expect(read<LineOfCredit[]>(KEYS.creditLines, [])[0].postedThrough).toBe(line.postedThrough);

    put(KEYS.creditLines, [{ ...line, linkedAccountId: 'main' }]);
    vi.setSystemTime(new Date(2026, 11, 6, 10));
    ensureAutoCreditLine();
    expect(txs().map((t) => [t.id, t.amount, t.date])).toEqual([
      ['loc-2026-11-l1', -60_000, iso(2026, 11, 5)],
    ]);
    expect(balance('main')).toBe(940_000);
  });
});

describe('F4 · card payment legs say whether they cross ledgers', () => {
  // A bill is paid from the card's own ledger (fx2-engine2): a business card whose
  // 결제 계좌 is personal waits, as billingLinkMissing shows it.
  it('false within one ledger — never left out; a card paid from the other ledger waits', async () => {
    const auto = {
      type: 'card' as const,
      billingDay: 14,
      autoBilling: true,
      billingAccountId: 'kb',
      billingPostedThrough: iso(2026, 10, 16, 10),
    };
    put(KEYS.accounts, [
      account('kb', 2_000_000, { main: true }),
      account('card', -100_000, auto),
      account('bcard', -200_000, { ...auto, scope: 'business' }),
    ]);
    put(KEYS.transactions, []);
    vi.setSystemTime(new Date(2026, 11, 14, 10));
    (await import('@/lib/auto-card-payment')).ensureAutoCardPayment();
    expect(txs().map((t) => t.id)).toEqual(['cardpay-2026-11-card', 'cardpay-2026-11-card-in']);
    for (const t of txs()) expect(t.transferCrossMode).toBe(false);
  });
});

describe('C23 · an announced bill paid early by hand is not paid again', () => {
  const card = (balance: number) =>
    account('card', balance, {
      type: 'card',
      billingDay: 14,
      autoBilling: true,
      billingAccountId: 'kb',
      billingPostedThrough: iso(2026, 10, 16, 10),
      announcedBill: { amount: 500_000, due: '2026-12-14', at: iso(2026, 11, 5, 12) },
    });
  const paid = (amount: number): Transaction[] => [
    {
      id: 'tn-1',
      date: iso(2026, 11, 10, 12),
      amount: -amount,
      cat: 'transfer',
      merchant: '카드대금',
      acc: 'kb',
      scope: 'personal',
      transferPairId: 'tn-1',
      transferTo: 'card',
    },
    {
      id: 'tn-1-in',
      date: iso(2026, 11, 10, 12),
      amount,
      cat: 'transfer',
      merchant: '카드대금',
      acc: 'card',
      scope: 'personal',
      transferPairId: 'tn-1',
      transferTo: 'kb',
    },
  ];

  it('paid in full: nothing is due, nothing posts', async () => {
    put(KEYS.accounts, [account('kb', 1_500_000, { main: true }), card(0)]);
    put(KEYS.transactions, paid(500_000));
    expect(nextBill(card(0), paid(500_000), new Date(2026, 11, 11, 12))).toMatchObject({
      amount: 0,
      announced: true,
    });
    vi.setSystemTime(new Date(2026, 11, 14, 10));
    (await import('@/lib/auto-card-payment')).ensureAutoCardPayment();
    expect(txs()).toHaveLength(2);
    expect(balance('kb')).toBe(1_500_000);
    expect(balance('card')).toBe(0);
  });

  it('paid in part: the rest is paid', async () => {
    put(KEYS.accounts, [account('kb', 1_800_000, { main: true }), card(-300_000)]);
    put(KEYS.transactions, paid(200_000));
    expect(
      billAmount(card(-300_000), paid(200_000), new Date(2026, 11, 14, 9), new Date(2026, 11, 11)),
    ).toBe(300_000);
    vi.setSystemTime(new Date(2026, 11, 14, 10));
    (await import('@/lib/auto-card-payment')).ensureAutoCardPayment();
    expect(balance('kb')).toBe(1_500_000);
    expect(balance('card')).toBe(0);
  });
});

describe('C39 · a 잔액 보정 on the card belongs to the bill being paid', () => {
  const card = (balance: number) => account('card', balance, { type: 'card', billingDay: 14 });
  const row = (amount: number, cat: string, d = 3): Transaction => ({
    id: `${cat}-${amount}`,
    date: iso(2026, 11, d, 12),
    amount,
    cat,
    merchant: '가게',
    acc: 'card',
    scope: 'personal',
  });

  it('a correction made after the period closed is in this bill, either way', () => {
    const payDay = new Date(2026, 11, 14, 9);
    const now = new Date(2026, 11, 5, 12);
    expect(billAmount(card(-620_000), [row(-120_000, 'adjust')], payDay, now)).toBe(620_000);
    expect(
      billAmount(card(-430_000), [row(120_000, 'adjust'), row(-50_000, 'food', 4)], payDay, now),
    ).toBe(380_000);
  });
});

describe('C35 · 이미 낸 회차 counts from when it is set', () => {
  it('a back-dated statement row bills its next part, not all that is left', () => {
    const c = account('card', -500_000, { type: 'card', billingDay: 14 });
    const now = new Date(2026, 11, 9, 12);
    const plan = installmentPlan(c, 10, 5, now);
    expect(plan).toEqual({ months: 10, paidBefore: 5, firstDue: '2026-12' });
    const row: Transaction = {
      id: 'imp-1',
      date: iso(2026, 5, 10, 12),
      amount: -1_000_000,
      cat: 'living',
      merchant: '가전',
      acc: 'card',
      scope: 'personal',
      installment: plan,
    };
    expect(nextBill(c, [row], now)).toMatchObject({ amount: 100_000, installmentLeft: 400_000 });
    expect(installmentProgress(c, row, now)).toMatchObject({ months: 10, left: 5 });
  });

  it('an opening row on a 25th-day card bills its next part on this month’s payment', () => {
    const c = account('card', -600_000, { type: 'card', billingDay: 25 });
    const set = new Date(2026, 10, 14, 12);
    const plan = installmentPlan(c, 10, 4, set);
    expect(plan.firstDue).toBe('2026-11');
    const row: Transaction = {
      id: 'reimb-open-1',
      opening: true,
      date: set.toISOString(),
      amount: -1_000_000,
      cat: 'living',
      merchant: '가전',
      acc: 'card',
      scope: 'personal',
      installment: plan,
    };
    expect(nextBill(c, [row], new Date(2026, 10, 20, 12))).toMatchObject({
      amount: 100_000,
      installmentLeft: 500_000,
    });
  });

  it('nothing paid yet: there is no count to fix', () => {
    const c = account('card', 0, { type: 'card', billingDay: 14 });
    expect(installmentPlan(c, 3, 0)).toEqual({ months: 3 });
  });
});

describe('C57 · fmtShort keeps the sign at every size', () => {
  it('below 1만 too', () => {
    expect(fmtShort(-5_000)).toBe('-5,000');
    expect(fmtShort(-50_000)).toBe('-5만');
    expect(fmtShort(-1_234_567)).toBe('-123만');
    expect(fmtShort(-150_000_000)).toBe('-1.5억');
    expect(fmtShort(5_000)).toBe('5,000');
    expect(fmtShort(-0.4)).toBe('0');
  });
});
