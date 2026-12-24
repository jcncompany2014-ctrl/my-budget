import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installmentPlan, installmentProgress, nextBill } from '@/lib/card-billing';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Loan, Scope, Transaction } from '@/lib/types';

/*
 * fx2-owner2: loan rows the engine adopted, the detail screen's 할부 and 복사,
 * /transfer's owner-loan rules, 정산 취소, and the 대표 차입금 on /reimburse.
 */

const put = (key: string, value: unknown) =>
  window.localStorage.setItem(key, JSON.stringify(value));
const get = <T>(key: string, fallback: T): T => {
  const raw = window.localStorage.getItem(key);
  return raw ? (JSON.parse(raw) as T) : fallback;
};
const rows = () => get<Transaction[]>(KEYS.transactions, []);
const accounts = () => get<Account[]>(KEYS.accounts, []);
const balance = (id: string) => accounts().find((a) => a.id === id)?.balance;
const loanOf = (id: string) => get<Loan[]>(KEYS.loans, []).find((l) => l.id === id);
const iso = (y: number, m: number, d: number, h = 9, min = 0) =>
  new Date(y, m, d, h, min).toISOString();

const acc = (over: Partial<Account> & { id: string; scope: Scope }): Account => ({
  name: over.id,
  bank: '',
  type: 'bank',
  balance: 0,
  color: '#000',
  ...over,
});

// ─── 1 · loan rows the engine adopted ───

describe('a recorded loan payment the engine adopted moves its loan like one it posted', () => {
  const car = (extra: Partial<Loan> = {}): Loan => ({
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
  const parts = (interest: number, principal: number) => [
    { cat: 'loan_payment', amount: -interest },
    { cat: 'loan_principal', amount: -principal },
  ];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.setSystemTime(new Date(2026, 11, 17, 10));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The bank's debit on the payment day, adopted by the engine. */
  async function adopt(row: Transaction) {
    put(KEYS.loans, [car()]);
    put(KEYS.accounts, [acc({ id: 'kb', scope: 'personal', balance: 1_640_000, main: true })]);
    put(KEYS.transactions, [row]);
    (await import('@/lib/auto-loan-payment')).ensureAutoLoanPayment();
    expect(loanOf('car')?.remaining).toBe(11_700_000);
    return import('@/lib/storage');
  }

  it('a row split by hand: deleting it gives back its 원금 part, the undo takes it again, a re-price moves the difference', async () => {
    const storage = await adopt(notice({ cat: 'loan_payment', splits: parts(60_000, 300_000) }));
    expect(rows().map((t) => t.id)).toEqual(['loan-2026-11-car']);

    const removed = storage.removeTransaction('loan-2026-11-car');
    expect(loanOf('car')?.remaining).toBe(12_000_000);
    expect(balance('kb')).toBe(2_000_000);

    storage.addTransactions(removed);
    expect(loanOf('car')?.remaining).toBe(11_700_000);
    expect(balance('kb')).toBe(1_640_000);

    storage.updateTransaction('loan-2026-11-car', {
      amount: -380_000,
      splits: parts(60_000, 320_000),
    });
    expect(loanOf('car')?.remaining).toBe(11_680_000);
    expect(balance('kb')).toBe(1_620_000);
  });

  it('the 원금 piece split off a recorded payment: re-priced, deleted and restored like a posted one', async () => {
    const storage = await adopt(notice());
    expect(rows().find((t) => t.id === 'loan-2026-11-car-p')).toMatchObject({
      amount: -300_000,
      cat: 'loan_principal',
    });
    storage.updateTransaction('loan-2026-11-car-p', { amount: -250_000 });
    expect(loanOf('car')?.remaining).toBe(11_750_000);
    const removed = storage.removeTransaction('loan-2026-11-car-p');
    expect(loanOf('car')?.remaining).toBe(12_000_000);
    storage.addTransactions(removed);
    expect(loanOf('car')?.remaining).toBe(11_750_000);
  });

  it('re-filed away from 대출 원금 the loan gets it back; filed back, it is taken again', async () => {
    await adopt(notice());
    const { editPrincipal } = await import('@/lib/tx-effects');
    const piece = rows().find((t) => t.id === 'loan-2026-11-car-p') as Transaction;
    const refiled = { ...piece, cat: 'etc' };

    editPrincipal([[piece, refiled]]);
    expect(loanOf('car')?.remaining).toBe(12_000_000);
    editPrincipal([[refiled, piece]]);
    expect(loanOf('car')?.remaining).toBe(11_700_000);

    // 원금 moved between the parts of a row split by hand, the total the same.
    const split = { ...notice({ splits: parts(60_000, 300_000) }), id: 'loan-2026-11-car' };
    editPrincipal([[split, { ...split, splits: parts(100_000, 260_000) }]]);
    expect(loanOf('car')?.remaining).toBe(11_740_000);
  });

  it('its 원금 is never offered as 사업 대납 — filed as a business cost it would give the principal back', async () => {
    await adopt(notice({ cat: 'loan_payment' }));
    const { canReimburse, toBusinessPatch } = await import('@/lib/reimburse');
    const { editPrincipal } = await import('@/lib/tx-effects');
    const piece = rows().find((t) => t.id === 'loan-2026-11-car-p') as Transaction;
    const interest = rows().find((t) => t.id === 'loan-2026-11-car') as Transaction;
    expect(canReimburse(piece, accounts())).toBe(false);
    // What the flag would do once category edits move loans: the payment made, the loan back up.
    editPrincipal([[piece, { ...piece, ...toBusinessPatch(piece, []) }]]);
    expect(loanOf('car')?.remaining).toBe(12_000_000);
    // The interest is a cost like any other; a row split by hand only with its 원금 out.
    expect(canReimburse(interest, accounts())).toBe(true);
    const split = { ...interest, splits: parts(60_000, 300_000) };
    expect(canReimburse(split, accounts())).toBe(false);
    const noPrincipal = [
      { cat: 'loan_payment', amount: -60_000 },
      { cat: 'etc', amount: -300_000 },
    ];
    expect(canReimburse({ ...split, splits: noPrincipal }, accounts())).toBe(true);
    // Typed by hand, it never moved a loan.
    expect(canReimburse({ ...piece, id: 'tn-1' }, accounts())).toBe(true);
  });

  it('the engine renaming a recorded row, or a sync keeping a row as history, moves nothing', async () => {
    await adopt(notice());
    const { editPrincipal } = await import('@/lib/tx-effects');
    const piece = rows().find((t) => t.id === 'loan-2026-11-car-p') as Transaction;
    editPrincipal([[notice(), { ...notice(), id: 'loan-2026-11-car-p', cat: 'loan_principal' }]]);
    editPrincipal([[piece, { ...piece, opening: true }]]);
    editPrincipal([[{ ...piece, opening: true }, piece]]);
    expect(loanOf('car')?.remaining).toBe(11_700_000);
  });

  it('what a row moved its loan by', async () => {
    const { principalOf } = await import('@/lib/loan-principal');
    const row = (over: Partial<Transaction> & { id: string }): Transaction => ({
      date: iso(2026, 11, 17),
      amount: -360_000,
      cat: 'loan_payment',
      merchant: '',
      acc: 'kb',
      scope: 'personal',
      ...over,
    });
    expect(principalOf(row({ id: 'loan-2026-11-car-p', cat: 'loan_principal' }))).toBe(-360_000);
    expect(principalOf(row({ id: 'loan-2026-11-car' }))).toBe(0);
    expect(principalOf(row({ id: 'loan-2026-11-car', splits: parts(60_000, 300_000) }))).toBe(
      -300_000,
    );
    // Not the app's own loan row, or history only: it never moved a loan.
    expect(principalOf(row({ id: 'tn1', cat: 'loan_principal' }))).toBe(0);
    expect(
      principalOf(row({ id: 'loan-2026-11-car-p', cat: 'loan_principal', opening: true })),
    ).toBe(0);
    // A 대여 raises the 대표 차입금.
    expect(
      principalOf(
        row({ id: 'loan-lend-s1-loan-owner', amount: 500_000, cat: 'biz_loan_principal' }),
      ),
    ).toBe(500_000);
  });
});

// ─── 2 · 할부 on the detail screen ───

describe('할부 changed on the detail screen counts paid parts to the next payment', () => {
  it('saves firstDue with the parts already paid, as the add screen does', async () => {
    const { installmentToSave } = await import('@/lib/tx-effects');
    const card = acc({
      id: 'card',
      scope: 'personal',
      type: 'card',
      balance: -500_000,
      billingDay: 14,
    });
    const now = new Date(2026, 11, 9, 12);
    const saved = installmentToSave(card, { months: 10, paidBefore: 5 }, now);
    expect(saved).toEqual(installmentPlan(card, 10, 5, now));
    expect(saved).toEqual({ months: 10, paidBefore: 5, firstDue: '2026-12' });
    // A purchase made months ago bills its next part, not everything left.
    const row: Transaction = {
      id: 'tn-old',
      date: iso(2026, 5, 10, 12),
      amount: -1_000_000,
      cat: 'living',
      merchant: '가전',
      acc: 'card',
      scope: 'personal',
      installment: saved,
    };
    expect(nextBill(card, [row], now)).toMatchObject({ amount: 100_000, installmentLeft: 400_000 });

    expect(installmentToSave(card, { months: 3 }, now)).toEqual({ months: 3 });
    expect(installmentToSave(card, undefined, now)).toBeUndefined();
  });
});

describe('할부 changed again months later starts from the parts paid by then', () => {
  const card = acc({
    id: 'card',
    scope: 'personal',
    type: 'card',
    balance: -333_333,
    billingDay: 14,
  });
  const oct = new Date(2026, 9, 5, 12);
  const dec = new Date(2026, 11, 20, 12);
  const opening: Transaction = {
    id: 'open-tv',
    date: oct.toISOString(),
    amount: -1_000_000,
    cat: 'living',
    merchant: '가전',
    acc: 'card',
    scope: 'personal',
    opening: true,
  };

  it('10개월·5회 saved in October, made 12개월 in December: 4 parts left, not 7', async () => {
    const { installmentToSave, paidSoFar, samePlan } = await import('@/lib/tx-effects');
    const october = installmentToSave(card, { months: 10, paidBefore: 5 }, oct);
    expect(october).toEqual({ months: 10, paidBefore: 5, firstDue: '2026-10' });
    const row = { ...opening, installment: october };
    expect(installmentProgress(card, row, dec)?.left).toBe(2);

    // The sheet opens on 8회: five before October, then October, November and December.
    const shown = paidSoFar(card, row, dec);
    expect(shown).toBe(8);
    // 12개월 picked; the sheet keeps the count under the new months.
    const saved = installmentToSave(
      card,
      { months: 12, paidBefore: Math.min(shown, 11) },
      dec,
      october,
    );
    expect(saved).toEqual({ months: 12, paidBefore: 8, firstDue: '2027-01' });
    const after = { ...row, installment: saved };
    expect(installmentProgress(card, after, dec)).toMatchObject({ left: 4, leftAmount: 333_333 });
    // January's bill takes one part and leaves three.
    expect(nextBill(card, [after], dec)).toMatchObject({
      amount: 83_333,
      installmentLeft: 250_000,
    });
    expect(samePlan(october, saved)).toBe(false);
  });

  it('a row saved before the payment month was kept counts from its own bill, then from the next payment', async () => {
    const { installmentToSave, paidSoFar } = await import('@/lib/tx-effects');
    // 5 parts before the October purchase's own bill (November).
    const row = { ...opening, installment: { months: 10, paidBefore: 5 } };
    expect(installmentProgress(card, row, dec)?.left).toBe(3);
    expect(paidSoFar(card, row, dec)).toBe(7);
    const saved = installmentToSave(card, { months: 12, paidBefore: 7 }, dec, row.installment);
    expect(installmentProgress(card, { ...row, installment: saved }, dec)?.left).toBe(5);
  });

  it('with no payment day, a count left as it was keeps the payment it was counted to', async () => {
    const { installmentToSave, paidSoFar } = await import('@/lib/tx-effects');
    const noDay = { ...card, billingDay: undefined };
    const was = { months: 10, paidBefore: 5, firstDue: '2026-10' };
    expect(paidSoFar(noDay, { ...opening, installment: was }, dec)).toBe(5);
    expect(installmentToSave(noDay, { months: 12, paidBefore: 5 }, dec, was)).toEqual({
      months: 12,
      paidBefore: 5,
      firstDue: '2026-10',
    });
    // A count typed again is as of now.
    expect(installmentToSave(noDay, { months: 12, paidBefore: 6 }, dec, was)).toEqual({
      months: 12,
      paidBefore: 6,
      firstDue: '2027-01',
    });
  });

  it('saves only a plan that changed', async () => {
    const { samePlan } = await import('@/lib/tx-effects');
    expect(samePlan({ months: 10 }, { months: 10 })).toBe(true);
    expect(samePlan(undefined, { months: 1 })).toBe(true);
    expect(samePlan({ months: 10, paidBefore: 5, firstDue: '2026-10' }, { months: 10 })).toBe(
      false,
    );
    expect(
      samePlan(
        { months: 10, paidBefore: 5, firstDue: '2026-10' },
        { months: 10, paidBefore: 5, firstDue: '2026-12' },
      ),
    ).toBe(false);
    expect(samePlan({ months: 6 }, undefined)).toBe(false);
  });
});

// ─── 3 · 복사 ───

describe('복사 is a purchase typed by hand just now', () => {
  const now = new Date(2026, 11, 9, 12, 30);
  const original: Transaction = {
    id: 'tn-old',
    date: iso(2026, 10, 1, 12),
    createdAt: iso(2026, 10, 1, 12),
    amount: -18_500,
    cat: 'food',
    merchant: '배민',
    acc: 'card',
    scope: 'personal',
  };
  const notice = (over: Partial<Transaction>): Transaction => ({
    id: 'ntf-9',
    date: new Date(2026, 11, 9, 12, 5).toISOString(),
    amount: -18_500,
    cat: 'food',
    merchant: '배민',
    acc: 'card',
    scope: 'personal',
    source: 'notification',
    ...over,
  });

  it('is stamped with when it was saved', async () => {
    const { copyAsNew } = await import('@/lib/tx-effects');
    expect(copyAsNew(original, now).createdAt).toBe(now.toISOString());
  });

  it('asks first when a card notice may have recorded it — on its account, within the hour', async () => {
    const { copyAsNew, copyTwin } = await import('@/lib/tx-effects');
    const copy = copyAsNew(original, now);
    // Filed in the other ledger, but on the same card: found by the account.
    const there = notice({ scope: 'business' });
    expect(copyTwin([original, there], original, copy)?.id).toBe('ntf-9');
    // Earlier than the hour: a payment of its own.
    const before = notice({ date: new Date(2026, 11, 9, 10, 0).toISOString() });
    expect(copyTwin([original, before], original, copy)).toBeUndefined();
    // Copying the notice itself: that row is the one picked, not a twin.
    const self = notice({});
    expect(copyTwin([self], self, copyAsNew(self, now))).toBeUndefined();
  });
});

// ─── 4 · /transfer and 정산 취소 ───

const lent = acc({
  id: 'lent',
  scope: 'personal',
  type: 'receivable',
  name: '사업자 대여금',
  balance: 3_000_000,
});
const kb = acc({ id: 'kb', scope: 'personal', name: '주거래', balance: 1_000_000 });
const biz = acc({ id: 'biz', scope: 'business', name: '사업통장', balance: 5_000_000 });
const ownerLoan: Loan = {
  id: 'loan-owner',
  name: '대표 차입금',
  emoji: '',
  scope: 'business',
  lender: '대표',
  principal: 3_000_000,
  remaining: 3_000_000,
  rate: 0,
  termMonths: 12,
  startDate: '2026-07-01',
  dueDate: '2027-06-30',
  color: '#000',
};

describe('/transfer and the owner loan', () => {
  it('never offers the 사업자 대여금 for a plain transfer — a friend’s loan still is', async () => {
    const { plainTransferAccounts } = await import('@/lib/owner-ledger');
    const friend = acc({ id: 'friend', scope: 'personal', type: 'receivable', name: '친구' });
    const flagged = acc({
      id: 'flagged',
      scope: 'personal',
      type: 'receivable',
      name: '빌려준 돈',
      ownerLoan: true,
    });
    expect(plainTransferAccounts([kb, lent, friend, flagged, biz]).map((a) => a.id)).toEqual([
      'kb',
      'friend',
      'biz',
    ]);
  });

  it('unpicked, personal → business cash is what the last such move was', async () => {
    const { lendsByDefault } = await import('@/lib/owner-ledger');
    const lend: Transaction = {
      id: 'loan-lend-s1-loan-owner',
      date: iso(2026, 7, 1),
      amount: 3_000_000,
      cat: 'biz_loan_principal',
      merchant: '대표 차입',
      acc: 'biz',
      scope: 'business',
    };
    const capital: Transaction = {
      id: 'tn-c1-b',
      date: iso(2026, 9, 1),
      amount: 1_000_000,
      cat: 'biz_capital',
      merchant: '출자',
      acc: 'biz',
      scope: 'business',
      transferPairId: 'xfer-c1',
      transferTo: 'kb',
    };
    // One 대여, then 출자 since: 출자.
    expect(lendsByDefault([lend, capital], [kb, lent, biz], [ownerLoan])).toBe(false);
    // 대여 last: 대여.
    expect(lendsByDefault([capital, { ...lend, date: iso(2026, 10, 1) }], [kb, biz], [])).toBe(
      true,
    );
    // Neither on record: 대여 while an owner loan is owed something…
    expect(lendsByDefault([], [kb, lent, biz], [])).toBe(true);
    expect(lendsByDefault([], [kb, biz], [ownerLoan])).toBe(true);
    // …not for one paid off.
    expect(
      lendsByDefault([], [kb, { ...lent, balance: 0 }, biz], [{ ...ownerLoan, remaining: 0 }]),
    ).toBe(false);
  });
});

const card = acc({ id: 'card', scope: 'personal', type: 'card', balance: -300_000 });
const mine = acc({ id: 'mine', scope: 'personal', balance: 0 });
const bizBank = acc({ id: 'bizbank', scope: 'business', balance: 1_000_000 });
const due = (id: string, amount: number): Transaction => ({
  id,
  date: new Date(2026, 10, 10, 12).toISOString(),
  amount,
  cat: 'biz_etc',
  merchant: '오피스디포',
  acc: 'card',
  scope: 'business',
  reimburse: 'due',
});

describe('the next transfer out of the business does not start as a 대납 정산', () => {
  it('a settlement is not where the last transfer went', async () => {
    const { defaultTransferTarget } = await import('@/lib/owner-ledger');
    const { buildTransferLegs } = await import('@/lib/transfers');
    const { buildSettlement } = await import('@/lib/reimburse');
    const save = acc({ id: 'bizsave', scope: 'business' });
    const plain = buildTransferLegs({
      fromAcc: bizBank,
      toAcc: save,
      amount: 100_000,
      date: iso(2026, 10, 1),
      seq: 'p1',
    });
    const settled = buildSettlement({
      rows: [due('r1', -30_000)],
      from: bizBank,
      to: mine,
      date: iso(2026, 10, 20),
      seq: 's9',
    });
    expect(defaultTransferTarget([...plain, ...settled], [bizBank, save, mine], 'bizbank')).toBe(
      'bizsave',
    );
  });
});

describe('정산 취소 takes back this row only — or says what else is owed again', () => {
  beforeEach(() => {
    vi.resetModules();
    put(KEYS.accounts, [card, mine, bizBank]);
  });

  async function settledTogether(seq: string) {
    put(KEYS.transactions, [due('r1', -30_000), due('r2', -20_000)]);
    const reimburse = await import('@/lib/use-reimburse');
    const storage = await import('@/lib/storage');
    reimburse.settleRows({
      rows: [due('r1', -30_000), due('r2', -20_000)],
      from: bizBank,
      to: mine,
      date: new Date(2026, 10, 20).toISOString(),
      seq,
    });
    expect(balance('bizbank')).toBe(950_000);
    return { ...reimburse, ...storage };
  }

  it('settled with a row since deleted: the payment shrinks by this row, what paid for the other stays', async () => {
    const { reopenSettled, removeTransaction } = await settledTogether('s3');
    removeTransaction('r1');
    const r = reopenSettled('r2');
    expect(r).toMatchObject({ transfer: 'shrunk', from: 50_000, to: 30_000, others: 0 });
    expect(rows().find((t) => t.id === 'settle-s3-a')).toMatchObject({
      amount: -30_000,
      settles: ['r1'],
    });
    expect(rows().find((t) => t.id === 'r2')?.reimburse).toBe('due');
    expect(balance('bizbank')).toBe(970_000);
    expect(balance('mine')).toBe(30_000);

    r?.undo();
    expect(rows().find((t) => t.id === 'settle-s3-a')).toMatchObject({
      amount: -50_000,
      settles: ['r1', 'r2'],
    });
    expect(rows().find((t) => t.id === 'r2')?.reimburse).toBe('done');
    expect(balance('bizbank')).toBe(950_000);
  });

  it('a payment re-priced below the row goes, and the rows owed again with it are counted', async () => {
    const { reopenSettled, updateTransaction } = await settledTogether('s4');
    updateTransaction('settle-s4-a', { amount: -15_000 });
    const r = reopenSettled('r1');
    expect(r).toMatchObject({ transfer: 'removed', from: 15_000, to: 0, others: 1 });
    expect(rows().map((t) => [t.id, t.reimburse])).toEqual([
      ['r1', 'due'],
      ['r2', 'due'],
    ]);
    expect(balance('bizbank')).toBe(1_000_000);

    r?.undo();
    expect(rows().filter((t) => t.reimburse === 'done')).toHaveLength(2);
    expect(balance('bizbank')).toBe(985_000);
  });
});

// ─── 5 · the 대표 차입금 with no 사업자 대여금 ───

describe('the 대표 차입금 is owed and repaid even with no 사업자 대여금 account', () => {
  beforeEach(() => {
    vi.resetModules();
    put(KEYS.accounts, [kb, biz]);
    put(KEYS.loans, [ownerLoan]);
    put(KEYS.transactions, []);
  });

  it('counted by the business screens’ rule: the 대여금, else the loan — never both', async () => {
    const { ownerOwed } = await import('@/lib/owner-ledger');
    expect(ownerOwed([], [kb, biz], [ownerLoan])).toEqual({
      reimburse: 0,
      loans: 3_000_000,
      total: 3_000_000,
    });
    expect(ownerOwed([], [kb, { ...lent, balance: 1_000_000 }], [ownerLoan]).loans).toBe(1_000_000);
    expect(ownerOwed([], [kb, { ...lent, balance: 0 }], [ownerLoan]).loans).toBe(0);
    // Asked without the loans (the personal screens), as before.
    expect(ownerOwed([], [kb, biz]).loans).toBe(0);
  });

  it('a repayment makes the 사업자 대여금 the loan mirrors, moves both ledgers, and the undo takes it all back', async () => {
    const { repayOwnerLoan } = await import('@/lib/use-reimburse');
    const { computeNetWorth } = await import('@/lib/net-worth');
    const { ownerOwed } = await import('@/lib/owner-ledger');
    const bizNet = () =>
      computeNetWorth({
        accounts: accounts().filter((a) => a.scope === 'business'),
        investments: [],
        loans: get<Loan[]>(KEYS.loans, []),
        creditLines: [],
        quotes: {},
      }).net;
    const before = bizNet();

    const done = repayOwnerLoan({
      amount: 1_000_000,
      personal: kb,
      business: biz,
      loan: ownerLoan,
      date: iso(2026, 11, 9, 12),
      seq: 'r9',
    });
    expect(done?.rows).toHaveLength(3);
    expect(accounts().find((a) => a.id === 'acc-lent-r9')).toMatchObject({
      type: 'receivable',
      scope: 'personal',
      ownerLoan: true,
      balance: 2_000_000,
    });
    expect(balance('kb')).toBe(2_000_000);
    expect(balance('biz')).toBe(4_000_000);
    expect(loanOf('loan-owner')?.remaining).toBe(2_000_000);
    expect(bizNet()).toBe(before);
    expect(ownerOwed([], accounts(), get<Loan[]>(KEYS.loans, [])).loans).toBe(2_000_000);

    done?.undo();
    expect(accounts().map((a) => a.id)).toEqual(['kb', 'biz']);
    expect(balance('kb')).toBe(1_000_000);
    expect(balance('biz')).toBe(5_000_000);
    expect(loanOf('loan-owner')?.remaining).toBe(3_000_000);
    expect(rows()).toEqual([]);
  });

  it('is bounded by the loan alone', async () => {
    const { ownerRepaymentProblem } = await import('@/lib/owner-ledger');
    const base = { loan: ownerLoan, business: biz, personal: kb };
    expect(ownerRepaymentProblem({ ...base, amount: 3_000_000 })).toBeNull();
    expect(ownerRepaymentProblem({ ...base, amount: 3_500_000 })).toBe(
      '대표 차입금 남은 300만보다 많아요',
    );
  });

  it('a 대여 on top makes the 사업자 대여금 start from what the loan already owes', async () => {
    const { lendToBusiness } = await import('@/lib/use-reimburse');
    const { isOwnerLoanReceivable, ownerOwed } = await import('@/lib/owner-ledger');
    const owed = () => ownerOwed([], accounts(), get<Loan[]>(KEYS.loans, [])).loans;
    expect(owed()).toBe(3_000_000);

    const done = lendToBusiness({
      amount: 1_000_000,
      personal: kb,
      business: biz,
      date: iso(2026, 11, 9, 12),
      seq: 'l9',
    });
    expect(accounts().find(isOwnerLoanReceivable)?.balance).toBe(4_000_000);
    expect(loanOf('loan-owner')?.remaining).toBe(4_000_000);
    expect(owed()).toBe(4_000_000);

    done?.undo();
    expect(accounts().map((a) => a.id)).toEqual(['kb', 'biz']);
    expect(loanOf('loan-owner')?.remaining).toBe(3_000_000);
    expect(owed()).toBe(3_000_000);
  });
});
