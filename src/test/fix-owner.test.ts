import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installmentProgress, nextBill } from '@/lib/card-billing';
import { isHistoryOnly } from '@/lib/integrity';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Loan, RecurringItem, Scope, Transaction } from '@/lib/types';

/*
 * The owner package: money between the owner and the business, transfers,
 * 대납 정산, and the transaction detail / edit screens' rules.
 */

const acc = (over: Partial<Account> & { id: string; scope: Scope }): Account => ({
  name: over.id,
  bank: '',
  type: 'bank',
  balance: 0,
  color: '#000',
  ...over,
});

const put = (key: string, value: unknown) =>
  window.localStorage.setItem(key, JSON.stringify(value));
const get = <T>(key: string, fallback: T): T => {
  const raw = window.localStorage.getItem(key);
  return raw ? (JSON.parse(raw) as T) : fallback;
};
const rows = () => get<Transaction[]>(KEYS.transactions, []);
const balance = (id: string) => get<Account[]>(KEYS.accounts, []).find((a) => a.id === id)?.balance;
const loanOf = (id: string) => get<Loan[]>(KEYS.loans, []).find((l) => l.id === id);

// ─── The owner's loan to the business ───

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
const old: Transaction = {
  id: 'old',
  date: '2026-11-01T03:00:00.000Z',
  amount: -10_000,
  cat: 'food',
  merchant: '식당',
  acc: 'kb',
  scope: 'personal',
};

const state = () => ({
  lent: balance('lent'),
  kb: balance('kb'),
  biz: balance('biz'),
  loan: loanOf('loan-owner')?.remaining,
});
const START = { lent: 3_000_000, kb: 1_000_000, biz: 5_000_000, loan: 3_000_000 };

async function netWorths() {
  const { computeNetWorth } = await import('@/lib/net-worth');
  const net = (scope: Scope) =>
    computeNetWorth({
      accounts: get<Account[]>(KEYS.accounts, []).filter((a) => a.scope === scope),
      investments: [],
      loans: get<Loan[]>(KEYS.loans, []).filter((l) => l.scope === scope),
      creditLines: [],
      quotes: {},
    }).net;
  return { personal: net('personal'), business: net('business') };
}

describe('대여금 돌려받기 is one move in two ledgers: delete or re-price one row, all three follow', () => {
  beforeEach(() => {
    vi.resetModules();
    put(KEYS.accounts, [lent, kb, biz]);
    put(KEYS.loans, [ownerLoan]);
    put(KEYS.transactions, [old]);
  });

  const repay = async (amount = 1_000_000) => {
    const { repayOwnerLoan } = await import('@/lib/use-reimburse');
    const done = repayOwnerLoan({
      amount,
      receivable: lent,
      personal: kb,
      business: biz,
      loan: ownerLoan,
      date: '2026-12-01T03:00:00.000Z',
      seq: 'r1',
    });
    if (!done) throw new Error('repayment not recorded');
    expect(done.rows).toHaveLength(3);
    expect(state()).toEqual({ lent: 2_000_000, kb: 2_000_000, biz: 4_000_000, loan: 2_000_000 });
    return done.rows;
  };

  it('deleting the business row (the one 정산 내역 links to) takes the personal pair with it — and undo brings all three back', async () => {
    const [, , bizRow] = await repay();
    const storage = await import('@/lib/storage');
    const removed = storage.removeTransaction(bizRow.id);
    expect(removed.map((t) => t.id).sort()).toEqual([
      'loan-repay-r1-loan-owner',
      'tn-r1-a',
      'tn-r1-b',
    ]);
    expect(rows().map((t) => t.id)).toEqual(['old']);
    expect(state()).toEqual(START);

    storage.addTransactions(removed);
    expect(state()).toEqual({ lent: 2_000_000, kb: 2_000_000, biz: 4_000_000, loan: 2_000_000 });
  });

  it('deleting a personal leg takes the business row with it', async () => {
    const [, intoBank] = await repay();
    const storage = await import('@/lib/storage');
    expect(storage.removeTransaction(intoBank.id)).toHaveLength(3);
    expect(rows().map((t) => t.id)).toEqual(['old']);
    expect(state()).toEqual(START);
  });

  it('a bulk delete of the business row alone (내역 선택 삭제) takes the whole repayment', async () => {
    const [, , bizRow] = await repay();
    const storage = await import('@/lib/storage');
    expect(storage.removeTransactions([bizRow.id, 'old'])).toHaveLength(4);
    expect(rows()).toEqual([]);
    expect(state()).toEqual({ ...START, kb: 1_010_000 });
  });

  it('re-pricing either side re-prices all three, and the loan follows the receivable', async () => {
    const [outOfLent, intoBank, bizRow] = await repay();
    const storage = await import('@/lib/storage');

    storage.updateTransaction(bizRow.id, { amount: -800_000 });
    expect(state()).toEqual({ lent: 2_200_000, kb: 1_800_000, biz: 4_200_000, loan: 2_200_000 });

    storage.updateTransaction(intoBank.id, { amount: 600_000 });
    expect(state()).toEqual({ lent: 2_400_000, kb: 1_600_000, biz: 4_400_000, loan: 2_400_000 });
    const byId = new Map(rows().map((t) => [t.id, t]));
    expect(byId.get(outOfLent.id)?.amount).toBe(-600_000);
    expect(byId.get(bizRow.id)?.amount).toBe(-600_000);

    // Deleting it afterwards still puts everything back.
    storage.removeTransaction(outOfLent.id);
    expect(state()).toEqual(START);
  });

  it('a date change moves all three', async () => {
    const [, , bizRow] = await repay();
    const storage = await import('@/lib/storage');
    storage.updateTransaction(bizRow.id, { date: '2026-11-28T03:00:00.000Z' });
    const dates = rows()
      .filter((t) => t.id !== 'old')
      .map((t) => t.date);
    expect(new Set(dates)).toEqual(new Set(['2026-11-28T03:00:00.000Z']));
  });

  it('a plain transfer still deletes only its own pair', async () => {
    await repay();
    const { buildTransferLegs } = await import('@/lib/transfers');
    const storage = await import('@/lib/storage');
    const legs = buildTransferLegs({
      fromAcc: kb,
      toAcc: acc({ id: 'cash', scope: 'personal', type: 'cash' }),
      amount: 50_000,
      date: '2026-12-02T03:00:00.000Z',
      seq: 'p9',
    });
    storage.addTransactions(legs);
    expect(storage.removeTransaction(legs[0].id).map((t) => t.id)).toEqual(['tn-p9-a', 'tn-p9-b']);
    expect(rows()).toHaveLength(4);
  });

  it('a remote edit takes the whole move out — or, keeping balances, only the rows it names', async () => {
    const [, intoBank, bizRow] = await repay();
    const { applyRemoteOp } = await import('@/lib/cloud-sync');
    const after = { lent: 2_000_000, kb: 2_000_000, biz: 4_000_000, loan: 2_000_000 };

    // Kept as history: no balance and no loan moves, and the other ledger stays.
    expect(applyRemoteOp({ type: 'tx.remove', ids: [intoBank.id], keepBalances: true })).toBe('ok');
    expect(rows().map((t) => t.id)).toEqual([bizRow.id, 'old']);
    expect(state()).toEqual(after);
    expect(applyRemoteOp({ type: 'tx.remove', ids: [bizRow.id], keepBalances: true })).toBe('ok');
    expect(rows().map((t) => t.id)).toEqual(['old']);
    expect(state()).toEqual(after);
  });

  it('a remote remove of the business row puts all four figures back', async () => {
    const [, , bizRow] = await repay();
    const { applyRemoteOp } = await import('@/lib/cloud-sync');
    expect(applyRemoteOp({ type: 'tx.remove', ids: [bizRow.id] })).toBe('ok');
    expect(rows().map((t) => t.id)).toEqual(['old']);
    expect(state()).toEqual(START);
  });
});

describe('대여: money lent to the business raises 사업자 대여금 and 대표 차입금 together', () => {
  beforeEach(() => {
    vi.resetModules();
    put(KEYS.accounts, [lent, kb, biz]);
    put(KEYS.loans, [ownerLoan]);
    put(KEYS.transactions, [old]);
  });

  it('keeps both net worths, is no 출자 or income, lets the business repay it — and undo puts it all back', async () => {
    const before = await netWorths();
    const { lendToBusiness } = await import('@/lib/use-reimburse');
    const done = lendToBusiness({
      amount: 5_000_000,
      personal: kb,
      business: biz,
      date: '2026-12-03T03:00:00.000Z',
      seq: 'l1',
    });
    expect(done?.amount).toBe(5_000_000);
    expect(state()).toEqual({ lent: 8_000_000, kb: -4_000_000, biz: 10_000_000, loan: 8_000_000 });
    expect(loanOf('loan-owner')?.principal).toBe(8_000_000);
    expect(await netWorths()).toEqual(before);

    const written = rows().filter((t) => t.id !== 'old');
    expect(written).toHaveLength(3);
    const bizRow = written.find((t) => t.scope === 'business');
    expect(bizRow).toMatchObject({ acc: 'biz', amount: 5_000_000, cat: 'biz_loan_principal' });
    const { isIncome, isExpense } = await import('@/lib/format');
    for (const t of written) {
      expect(t.cat).not.toBe('biz_capital');
      expect(isIncome(t) || isExpense(t)).toBe(false);
    }

    const { ownerOwed, ownerRepaymentProblem } = await import('@/lib/owner-ledger');
    const accounts = get<Account[]>(KEYS.accounts, []);
    expect(ownerOwed(rows(), accounts).loans).toBe(8_000_000);
    expect(
      ownerRepaymentProblem({
        amount: 8_000_000,
        receivable: accounts.find((a) => a.id === 'lent'),
        loan: loanOf('loan-owner'),
        business: accounts.find((a) => a.id === 'biz'),
        personal: accounts.find((a) => a.id === 'kb'),
      }),
    ).toBeNull();

    done?.undo();
    expect(rows().map((t) => t.id)).toEqual(['old']);
    expect(state()).toEqual(START);
    expect(loanOf('loan-owner')?.principal).toBe(3_000_000);
  });

  it('deleting a 대여 later (any of its rows) lowers both sides again; re-pricing moves the loan by the difference', async () => {
    const { lendToBusiness } = await import('@/lib/use-reimburse');
    const done = lendToBusiness({
      amount: 2_000_000,
      personal: kb,
      business: biz,
      date: '2026-12-03T03:00:00.000Z',
      seq: 'l2',
    });
    const bizRow = done?.rows.find((t) => t.scope === 'business') as Transaction;
    const storage = await import('@/lib/storage');
    storage.updateTransaction(bizRow.id, { amount: 1_500_000 });
    expect(state()).toEqual({ lent: 4_500_000, kb: -500_000, biz: 6_500_000, loan: 4_500_000 });
    expect(loanOf('loan-owner')?.principal).toBe(4_500_000);

    const personalLeg = done?.rows.find((t) => t.scope === 'personal') as Transaction;
    expect(storage.removeTransaction(personalLeg.id)).toHaveLength(3);
    expect(state()).toEqual(START);
    expect(loanOf('loan-owner')?.principal).toBe(3_000_000);
  });

  it('re-pricing a 대여 after the business paid most of the loan back still moves it by the difference', async () => {
    const { lendToBusiness, repayOwnerLoan } = await import('@/lib/use-reimburse');
    const done = lendToBusiness({
      amount: 2_000_000,
      personal: kb,
      business: biz,
      date: '2026-12-03T03:00:00.000Z',
      seq: 'l4',
    });
    repayOwnerLoan({
      amount: 4_500_000,
      receivable: lent,
      personal: kb,
      business: biz,
      loan: ownerLoan,
      date: '2026-12-04T03:00:00.000Z',
      seq: 'r4',
    });
    expect(state()).toEqual({ lent: 500_000, kb: 3_500_000, biz: 2_500_000, loan: 500_000 });

    const bizRow = done?.rows.find((t) => t.scope === 'business') as Transaction;
    const storage = await import('@/lib/storage');
    storage.updateTransaction(bizRow.id, { amount: 2_500_000 });
    expect(state()).toEqual({ lent: 1_000_000, kb: 3_000_000, biz: 3_000_000, loan: 1_000_000 });
    expect(loanOf('loan-owner')?.principal).toBe(5_500_000);
  });

  it('with no 사업자 대여금 or 대표 차입금 yet, creates both — and the undo removes them again', async () => {
    put(KEYS.accounts, [kb, biz]);
    put(KEYS.loans, []);
    const { lendToBusiness } = await import('@/lib/use-reimburse');
    const { isOwnerLoanDebt, isOwnerLoanReceivable } = await import('@/lib/owner-ledger');
    const done = lendToBusiness({
      amount: 1_000_000,
      personal: kb,
      business: biz,
      date: '2026-12-03T03:00:00.000Z',
      seq: 'l3',
    });
    const receivable = get<Account[]>(KEYS.accounts, []).find(isOwnerLoanReceivable);
    const loan = get<Loan[]>(KEYS.loans, []).find(isOwnerLoanDebt);
    expect(receivable).toMatchObject({ scope: 'personal', type: 'receivable', balance: 1_000_000 });
    expect(loan).toMatchObject({ scope: 'business', principal: 1_000_000, remaining: 1_000_000 });
    expect(balance('kb')).toBe(0);
    expect(balance('biz')).toBe(6_000_000);

    done?.undo();
    expect(get<Account[]>(KEYS.accounts, []).map((a) => a.id)).toEqual(['kb', 'biz']);
    expect(get<Loan[]>(KEYS.loans, [])).toEqual([]);
    expect(state()).toMatchObject({ kb: 1_000_000, biz: 5_000_000 });
  });

  it('/transfer names it', async () => {
    const { TRANSFER_KIND_LABEL, transferKind } = await import('@/lib/transfers');
    expect(TRANSFER_KIND_LABEL.lend).toBe('대여 (돌려받을 돈)');
    // The accounts alone still say 출자; 대여 is the owner's choice on top.
    expect(transferKind(kb, biz)).toBe('capital');
  });

  it('deleting a 대여 the business paid back in part, then 되돌리기: 대표 차입금 and 사업자 대여금 land where they were', async () => {
    // A new owner loan, as on a first 대여.
    put(KEYS.accounts, [kb, biz]);
    put(KEYS.loans, []);
    const { lendToBusiness, repayOwnerLoan } = await import('@/lib/use-reimburse');
    const { isOwnerLoanDebt, isOwnerLoanReceivable } = await import('@/lib/owner-ledger');
    const storage = await import('@/lib/storage');
    const done = lendToBusiness({
      amount: 5_000_000,
      personal: kb,
      business: biz,
      date: '2026-12-03T03:00:00.000Z',
      seq: 'l5',
    });
    const receivable = () => get<Account[]>(KEYS.accounts, []).find(isOwnerLoanReceivable);
    const loan = () => get<Loan[]>(KEYS.loans, []).find(isOwnerLoanDebt);
    const both = () => ({ lent: receivable()?.balance, loan: loan()?.remaining });
    repayOwnerLoan({
      amount: 3_000_000,
      receivable: receivable() as Account,
      personal: kb,
      business: biz,
      loan: loan() as Loan,
      date: '2026-12-05T03:00:00.000Z',
      seq: 'r5',
    });
    expect(both()).toEqual({ lent: 2_000_000, loan: 2_000_000 });

    const bizRow = done?.rows.find((t) => t.scope === 'business') as Transaction;
    const removed = storage.removeTransaction(bizRow.id);
    expect(removed).toHaveLength(3);
    // The business paid back 3,000,000 of a loan that is no longer there — on both sides.
    expect(both()).toEqual({ lent: -3_000_000, loan: -3_000_000 });

    storage.addTransactions(removed);
    expect(both()).toEqual({ lent: 2_000_000, loan: 2_000_000 });
    expect(loan()?.principal).toBe(5_000_000);
    expect(balance('biz')).toBe(7_000_000);
    expect(balance('kb')).toBe(-1_000_000);

    // Deleted for good and entered again at the right amount: still one figure on both sides.
    storage.removeTransaction(bizRow.id);
    lendToBusiness({
      amount: 4_000_000,
      personal: kb,
      business: biz,
      date: '2026-12-03T03:00:00.000Z',
      seq: 'l6',
    });
    expect(both()).toEqual({ lent: 1_000_000, loan: 1_000_000 });
    expect(loan()?.principal).toBe(4_000_000);
  });

  it('a bank loan is still never taken below zero', async () => {
    const bank: Loan = {
      ...ownerLoan,
      id: 'nh',
      name: 'NH 운전자금',
      lender: 'NH',
      remaining: 100_000,
    };
    put(KEYS.loans, [bank]);
    const { movePrincipal } = await import('@/lib/tx-effects');
    const row: Transaction = {
      ...old,
      id: 'loan-2026-12-nh',
      amount: -300_000,
      cat: 'biz_loan_principal',
      acc: 'biz',
      scope: 'business',
    };
    movePrincipal([row], -1);
    expect(loanOf('nh')?.remaining).toBe(0);
  });
});

describe('/transfer after a 대여 starts on the business account, never on the 사업자 대여금 alone', () => {
  beforeEach(() => {
    vi.resetModules();
    put(KEYS.accounts, [lent, kb, biz]);
    put(KEYS.loans, [ownerLoan]);
    put(KEYS.transactions, [old]);
  });

  const bizSub = acc({ id: 'biz2', scope: 'business', name: '사업 보조', balance: 0 });
  const wallet = acc({ id: 'wallet', scope: 'personal', type: 'cash', name: '현금' });

  it('the next transfer out of the account that lent goes to the business account the 대여 paid into', async () => {
    put(KEYS.accounts, [lent, kb, biz, bizSub, wallet]);
    const { lendToBusiness } = await import('@/lib/use-reimburse');
    const { defaultTransferTarget, isOwnerLoanReceivable } = await import('@/lib/owner-ledger');
    const { lastTransferTarget } = await import('@/lib/default-account');
    const { transferKind } = await import('@/lib/transfers');
    lendToBusiness({
      amount: 1_000_000,
      personal: kb,
      business: bizSub,
      date: '2026-12-03T03:00:00.000Z',
      seq: 'l7',
    });
    const accounts = get<Account[]>(KEYS.accounts, []);
    // The 대여's personal leg ends on the receivable — a plain transfer there is half a 대여.
    expect(lastTransferTarget(rows(), accounts, 'kb')).toBe('lent');
    const to = defaultTransferTarget(rows(), accounts, 'kb');
    expect(to).toBe('biz2');
    const target = accounts.find((a) => a.id === to) as Account;
    expect(isOwnerLoanReceivable(target)).toBe(false);
    // Personal cash → business cash with an owner loan open: /transfer offers it as 대여.
    expect(transferKind(kb, target)).toBe('capital');

    // That business account gone: the business main account.
    const without = accounts.filter((a) => a.id !== 'biz2');
    expect(defaultTransferTarget(rows(), without, 'kb')).toBe('biz');
  });

  it('a plain last transfer is still the default, and nothing but my own cash starts a 대여', async () => {
    const amex = acc({ id: 'amex', scope: 'personal', type: 'card', name: '카드' });
    put(KEYS.accounts, [lent, kb, biz, wallet, amex]);
    const { buildTransferLegs } = await import('@/lib/transfers');
    const { defaultTransferTarget } = await import('@/lib/owner-ledger');
    const storage = await import('@/lib/storage');
    const accounts = [lent, kb, biz, wallet, amex];
    storage.addTransactions(
      buildTransferLegs({
        fromAcc: kb,
        toAcc: wallet,
        amount: 50_000,
        date: '2026-12-04T03:00:00.000Z',
        seq: 'p7',
      }),
    );
    expect(defaultTransferTarget(rows(), accounts, 'kb')).toBe('wallet');

    // A card's last transfer went into the 사업자 대여금 (by hand): no default at all.
    storage.addTransactions(
      buildTransferLegs({
        fromAcc: amex,
        toAcc: lent,
        amount: 20_000,
        date: '2026-12-05T03:00:00.000Z',
        seq: 'p8',
      }),
    );
    expect(defaultTransferTarget(rows(), accounts, 'amex')).toBe('');
  });
});

// ─── 대납 정산 ───

const card = acc({ id: 'card', scope: 'personal', type: 'card', balance: -300_000 });
const mine = acc({ id: 'mine', scope: 'personal', balance: 0 });
const bizBank = acc({ id: 'bizbank', scope: 'business', balance: 1_000_000 });
const due = (id: string, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
  id,
  date: new Date(2026, 10, 10, 12).toISOString(),
  amount,
  cat: 'biz_etc',
  merchant: '오피스디포',
  acc: 'card',
  scope: 'business',
  reimburse: 'due',
  ...extra,
});

describe('정산 완료 · 되돌리기 takes the payment back too', () => {
  beforeEach(() => {
    vi.resetModules();
    put(KEYS.accounts, [card, mine, bizBank]);
  });

  it('a row settled on its own: the settlement transfer goes, both balances come back; undo settles it again', async () => {
    put(KEYS.transactions, [due('r1', -50_000)]);
    const { settleRows, reopenSettled } = await import('@/lib/use-reimburse');
    const { dueTotal } = await import('@/lib/reimburse');
    settleRows({
      rows: [due('r1', -50_000)],
      from: bizBank,
      to: mine,
      date: new Date(2026, 10, 20).toISOString(),
      seq: 's1',
    });
    expect(balance('bizbank')).toBe(950_000);

    const r = reopenSettled('r1');
    expect(r).toMatchObject({ transfer: 'removed', from: 50_000, to: 0 });
    expect(rows().map((t) => [t.id, t.reimburse])).toEqual([['r1', 'due']]);
    expect(dueTotal(rows())).toBe(50_000);
    expect(balance('bizbank')).toBe(1_000_000);
    expect(balance('mine')).toBe(0);

    r?.undo();
    expect(rows().find((t) => t.id === 'r1')?.reimburse).toBe('done');
    expect(rows().filter((t) => t.transferPairId === 'settle-s1')).toHaveLength(2);
    expect(balance('bizbank')).toBe(950_000);
    expect(balance('mine')).toBe(50_000);
  });

  it('a row settled with others: the transfer shrinks by this row only, and undo restores it', async () => {
    put(KEYS.transactions, [due('r1', -30_000), due('r2', -20_000)]);
    const { settleRows, reopenSettled } = await import('@/lib/use-reimburse');
    const { dueTotal } = await import('@/lib/reimburse');
    const storage = await import('@/lib/storage');
    settleRows({
      rows: [due('r1', -30_000), due('r2', -20_000)],
      from: bizBank,
      to: mine,
      date: new Date(2026, 10, 20).toISOString(),
      seq: 's2',
    });

    const r = reopenSettled('r2');
    expect(r).toMatchObject({ transfer: 'shrunk', from: 50_000, to: 30_000 });
    const legs = rows().filter((t) => t.transferPairId === 'settle-s2');
    expect(legs.map((t) => t.amount).sort((a, b) => a - b)).toEqual([-30_000, 30_000]);
    expect(legs.find((t) => t.amount < 0)?.settles).toEqual(['r1']);
    expect(legs.every((t) => t.memo === '대납 1건 정산')).toBe(true);
    expect(dueTotal(rows())).toBe(20_000);
    expect(balance('bizbank')).toBe(970_000);
    expect(balance('mine')).toBe(30_000);

    r?.undo();
    const back = rows().filter((t) => t.transferPairId === 'settle-s2');
    expect(back.find((t) => t.amount < 0)).toMatchObject({
      amount: -50_000,
      settles: ['r1', 'r2'],
    });
    expect(dueTotal(rows())).toBe(0);
    expect(balance('bizbank')).toBe(950_000);
    expect(balance('mine')).toBe(50_000);

    // Deleting the settlement afterwards re-opens both, as before.
    storage.removeTransaction('settle-s2-a');
    expect(dueTotal(rows())).toBe(50_000);
  });

  it('a done row no settlement lists (older data) only flips back', async () => {
    put(KEYS.transactions, [due('r1', -50_000, { reimburse: 'done' })]);
    const { reopenSettled } = await import('@/lib/use-reimburse');
    const r = reopenSettled('r1');
    expect(r).toMatchObject({ transfer: 'none' });
    expect(rows()[0].reimburse).toBe('due');
    expect(balance('bizbank')).toBe(1_000_000);
    r?.undo();
    expect(rows()[0].reimburse).toBe('done');
  });
});

describe('/reimburse: money goes only to and from money that can be spent', () => {
  it('받을 내 계좌 leaves out locked savings, receivables and cards', async () => {
    const { payoutAccounts } = await import('@/lib/reimburse');
    const accounts = [
      acc({ id: 'main', scope: 'personal' }),
      acc({ id: 'wallet', scope: 'personal', type: 'cash' }),
      acc({ id: 'youth', scope: 'personal', locked: true }),
      acc({ id: 'fixed', scope: 'personal', maturity: '2030-01-01' }),
      acc({ id: 'sub', scope: 'personal' }),
      acc({ id: 'friend', scope: 'personal', type: 'receivable' }),
      acc({ id: 'amex', scope: 'personal', type: 'card' }),
      acc({ id: 'bizmain', scope: 'business' }),
    ];
    const recurring = [
      { id: 'x', toAcc: 'sub', cat: 'saving', scope: 'personal' } as RecurringItem,
    ];
    expect(payoutAccounts(accounts, recurring, 'personal').map((a) => a.id)).toEqual([
      'main',
      'wallet',
    ]);
    expect(payoutAccounts(accounts, recurring, 'business').map((a) => a.id)).toEqual(['bizmain']);
  });

  it('a repayment the bank already made is not refused because the app balance is behind', async () => {
    const { overdrawMessage, ownerRepaymentProblem } = await import('@/lib/owner-ledger');
    const behind = { ...biz, balance: 1_700_000 };
    const base = { receivable: lent, loan: ownerLoan, business: behind, personal: kb };
    expect(ownerRepaymentProblem({ ...base, amount: 3_000_000 })).toBeNull();
    // Still said — as a warning beside the button.
    expect(overdrawMessage(behind, 3_000_000)).toBe('정산 후 사업통장 잔액 −130만');
  });
});

// ─── The detail and edit screens ───

describe('복사 is a new purchase made now', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('a row kept as history (opening) is copied as one that moves its balance', async () => {
    const amex = acc({ id: 'amex', scope: 'personal', type: 'card', balance: -100_000 });
    const kept: Transaction = {
      id: 'tn-remote',
      date: new Date(2026, 11, 1, 12).toISOString(),
      amount: -50_000,
      cat: 'living',
      merchant: '마트',
      acc: 'amex',
      scope: 'personal',
      opening: true,
      hasReceipt: true,
    };
    put(KEYS.accounts, [amex]);
    put(KEYS.transactions, [kept]);
    const { copyAsNew } = await import('@/lib/tx-effects');
    const storage = await import('@/lib/storage');
    const copy = copyAsNew(kept, new Date(2026, 11, 9, 12));
    expect(isHistoryOnly(copy)).toBe(false);
    expect(copy.hasReceipt).toBeUndefined();
    expect(copy.id).not.toBe(kept.id);

    storage.addTransactions([copy]);
    expect(balance('amex')).toBe(-150_000);
    storage.updateTransaction(copy.id, { amount: -60_000 });
    expect(balance('amex')).toBe(-160_000);
    storage.removeTransaction(copy.id);
    expect(balance('amex')).toBe(-100_000);
  });

  it('a 할부 copy starts at part 1: the next bill does not change and all its parts are left', async () => {
    const amex = acc({
      id: 'amex',
      scope: 'personal',
      type: 'card',
      balance: -700_000,
      billingDay: 14,
    });
    const statement: Transaction = {
      id: 'imp-x-1',
      date: new Date(2026, 7, 20, 12).toISOString(),
      amount: -1_000_000,
      cat: 'living',
      merchant: '가전',
      acc: 'amex',
      scope: 'personal',
      installment: { months: 10, paidBefore: 3 },
    };
    const now = new Date(2026, 11, 9, 12);
    const { copyAsNew } = await import('@/lib/tx-effects');
    const copy = copyAsNew(statement, now);
    expect(copy.installment).toEqual({ months: 10 });
    const before = nextBill(amex, [statement], now);
    const withCopy = nextBill({ ...amex, balance: -1_700_000 }, [statement, copy], now);
    expect(withCopy?.amount).toBe(before?.amount);
    expect(installmentProgress(amex, copy, now)?.left).toBe(10);
  });
});

describe('계좌 on the detail and edit screens: one rule', () => {
  const accounts = [
    acc({ id: 'amex', scope: 'personal', type: 'card' }),
    acc({ id: 'main', scope: 'personal' }),
    acc({ id: 'friend', scope: 'personal', type: 'receivable' }),
    acc({ id: 'friend2', scope: 'personal', type: 'receivable' }),
    lent,
    acc({ id: 'bizcard', scope: 'business', type: 'card' }),
    acc({ id: 'bizbank', scope: 'business' }),
    acc({ id: 'deposit', scope: 'business', type: 'receivable' }),
    acc({ id: 'deposit2', scope: 'business', type: 'receivable' }),
  ];
  const legOn = (account: string): Transaction => ({
    ...old,
    id: `tn-${account}-b`,
    acc: account,
    amount: 10_000,
    cat: 'transfer',
    transferPairId: `xfer-${account}`,
  });

  it('a 대납 row stays on my own accounts — the business ones would leave it owed for its own payment', async () => {
    const { accountChoices } = await import('@/lib/tx-effects');
    const row = due('d1', -30_000, { acc: 'amex' });
    expect(accountChoices(row, accounts).map((a) => a.id)).toEqual(['amex', 'main']);
  });

  it('a business row stays in the business ledger, off the receivables', async () => {
    const { accountChoices } = await import('@/lib/tx-effects');
    const cost: Transaction = { ...due('b1', -10_000), acc: 'bizcard', reimburse: undefined };
    expect(accountChoices(cost, accounts).map((a) => a.id)).toEqual(['bizcard', 'bizbank']);
  });

  it('a transfer leg can move to another receivable of its ledger — never onto or off the 사업자 대여금', async () => {
    const { accountChoices } = await import('@/lib/tx-effects');
    // Which friend the money went to, corrected without deleting the transfer.
    expect(accountChoices(legOn('friend'), accounts).map((a) => a.id)).toEqual([
      'amex',
      'main',
      'friend',
      'friend2',
    ]);
    expect(accountChoices(legOn('deposit'), accounts).map((a) => a.id)).toEqual([
      'bizcard',
      'bizbank',
      'deposit',
      'deposit2',
    ]);
    // The receivable side of a 대여 or 대여금 돌려받기: its business side would not follow.
    expect(accountChoices(legOn('lent'), accounts).map((a) => a.id)).toEqual(['lent']);
    // Its bank side keeps the usual choices (sent from another of my accounts, say).
    expect(
      accountChoices({ ...legOn('main'), transferTo: 'lent' }, accounts).map((a) => a.id),
    ).toEqual(['amex', 'main', 'friend', 'friend2']);
  });
});

describe('a 할부 대납 paid back in part keeps one plan on the card', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  const amex = acc({ id: 'amex', scope: 'personal', type: 'card', billingDay: 14 });
  const purchase = (amount: number, months: number): Transaction => ({
    id: 'buy',
    date: new Date(2026, 9, 21, 14).toISOString(),
    amount: -amount,
    cat: 'biz_capex',
    merchant: '포장기계',
    acc: 'amex',
    scope: 'business',
    installment: { months },
    reimburse: 'due',
  });
  // Every payment from the first part to well past the last.
  const payDays = Array.from({ length: 9 }, (_, k) => new Date(2026, 10 + k, 10, 12));

  async function splitAndCompare(total: number, months: number, paid: number, tolerance: number) {
    const card = { ...amex, balance: -total };
    put(KEYS.accounts, [card, mine, bizBank]);
    put(KEYS.transactions, [purchase(total, months)]);
    const before = rows();
    const { settlePartially } = await import('@/lib/use-reimburse');
    const done = settlePartially({
      amount: paid,
      from: bizBank,
      to: mine,
      date: new Date(2026, 10, 30, 12).toISOString(),
      seq: 'part',
    });
    expect(done?.amount).toBe(paid);
    const after = rows();
    const plans = after.filter((t) => t.acc === 'amex');
    expect(plans).toHaveLength(2);
    // Prorated: both pieces keep the purchase's date and plan; the amounts add up to it.
    for (const t of plans) {
      expect(t.installment).toEqual({ months });
      expect(t.date).toBe(before[0].date);
    }
    expect(plans.reduce((s, t) => s + t.amount, 0)).toBe(-total);
    expect(balance('amex')).toBe(-total);

    for (const now of payDays) {
      const a = nextBill(card, before, now);
      const b = nextBill(card, after, now);
      expect(Math.abs((b?.amount ?? 0) - (a?.amount ?? 0))).toBeLessThanOrEqual(tolerance);
      expect(Math.abs((b?.installmentLeft ?? 0) - (a?.installmentLeft ?? 0))).toBeLessThanOrEqual(
        tolerance,
      );
      const left = (txs: Transaction[]) =>
        txs.reduce((s, t) => s + (installmentProgress(card, t, now)?.leftAmount ?? 0), 0);
      expect(Math.abs(left(after) - left(before))).toBeLessThanOrEqual(tolerance);
    }
    // Once every part is billed, nothing is left either way.
    const end = payDays[payDays.length - 1];
    expect(nextBill(card, after, end)?.installmentLeft).toBe(0);
    return after;
  }

  it('the card bills and 할부 left are exactly those of the whole purchase', async () => {
    await splitAndCompare(1_920_000, 6, 320_000, 0);
  });

  it('odd amounts stay within a won of the whole purchase, and add up to it', async () => {
    await splitAndCompare(1_000_000, 3, 500_001, 1);
  });

  it('the pieces are one purchase: a 할부 change on one is a change on all', async () => {
    const after = await splitAndCompare(1_920_000, 6, 320_000, 0);
    const { splitFamily } = await import('@/lib/reimburse');
    const rest = after.find((t) => t.id === 'buy') as Transaction;
    const piece = after.find((t) => t.id !== 'buy' && t.acc === 'amex') as Transaction;
    expect(
      splitFamily(rest, after)
        .map((t) => t.id)
        .sort(),
    ).toEqual([piece.id, 'buy'].sort());
    expect(
      splitFamily(piece, after)
        .map((t) => t.id)
        .sort(),
    ).toEqual([piece.id, 'buy'].sort());
    const other: Transaction = { ...purchase(10_000, 2), id: 'buy2' };
    expect(splitFamily(other, [...after, other]).map((t) => t.id)).toEqual(['buy2']);
  });
});

describe('/transfer: a transfer is stamped when it is saved', () => {
  it('an untouched date is the moment of saving, even past midnight; a picked other day is kept', async () => {
    const { stampAt } = await import('@/lib/transfers');
    const opened = new Date(2026, 11, 9, 23, 50);
    const saved = new Date(2026, 11, 10, 0, 5);
    expect(stampAt(opened, false, saved)).toEqual(saved);
    expect(stampAt(new Date(2026, 11, 10, 9, 0), true, saved)).toEqual(saved);
    const yesterday = new Date(2026, 11, 8, 23, 50);
    expect(stampAt(yesterday, true, saved)).toEqual(yesterday);
  });
});
