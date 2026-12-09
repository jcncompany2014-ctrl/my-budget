import { beforeEach, describe, expect, it, vi } from 'vitest';
import { withAccountEdit } from '@/lib/accounts';
import {
  type BalanceCheck,
  balanceCheck,
  correctionAmount,
  correctionRow,
  editedFields,
  savedAccount,
  shownFigure,
  storedBalance,
} from '@/lib/balance-check';
import { ownerOwed } from '@/lib/owner-ledger';
import { loansBesideOwner, ownerOwedLine } from '@/lib/receivables';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Loan, Transaction } from '@/lib/types';

const acc = (extra: Partial<Account> = {}): Account => ({
  id: 'kb',
  name: '국민',
  bank: 'KB국민은행',
  type: 'bank',
  balance: 1_000_000,
  color: '#000',
  scope: 'personal',
  ...extra,
});

/** The figure the wallet's sheet opens with, typed back unchanged: whole won with its sign. */
const typedBack = (a: Account) => {
  const f = shownFigure(a);
  return f.neg ? -f.won : f.won;
};

const now = new Date(2026, 11, 9, 10);

describe('잔액 보정 in the wallet — the same check as the 돈 점검', () => {
  it('맞아요 stamps checkedAt and keeps the earlier stamp for undo', () => {
    const prev = new Date(2026, 10, 1).toISOString();
    expect(balanceCheck(acc({ checkedAt: prev }), null, now)).toEqual({
      row: null,
      stamp: { checkedAt: now.toISOString() },
      unstamp: { checkedAt: prev },
    });
    // Never checked before: undo takes the stamp away again.
    expect(balanceCheck(acc(), null, now).unstamp).toEqual({ checkedAt: undefined });
  });

  it('a different figure is one 잔액 보정 row, stamped the same way', () => {
    const prev = '2026-11-01T00:00:00.000Z';
    const a = acc({ checkedAt: prev });
    const check = balanceCheck(a, correctionRow(a, storedBalance(a, 987_700), now), now);
    expect(check.row).toMatchObject({
      amount: -12_300,
      cat: 'adjust',
      merchant: '잔액 보정',
      memo: '1,000,000 → 987,700',
      acc: 'kb',
      scope: 'personal',
      date: now.toISOString(),
    });
    expect(check.stamp).toEqual({ checkedAt: now.toISOString() });
    expect(check.unstamp).toEqual({ checkedAt: prev });
  });

  it('opening the sheet and changing nothing is no correction, whatever the sign', () => {
    const cases = [
      acc({ balance: 1_234_567.4 }), // cents the bank's screen does not show
      acc({ balance: 1_000.5 }), // printed 1,001
      acc({ balance: -1_000.5 }), // printed −1,001
      acc({ type: 'card', balance: -1_000.5 }),
      acc({ balance: -120_000 }), // 마이너스 통장
      acc({ type: 'card', balance: -300_000 }), // a card owes
      acc({ type: 'card', balance: 5_000 }), // a card in credit after a refund
      acc({ type: 'card', balance: 0 }),
    ];
    for (const a of cases) {
      const actual = storedBalance(a, typedBack(a));
      expect(correctionAmount(a, actual)).toBe(0);
      expect(correctionRow(a, actual, now)).toBeNull();
    }
    expect(shownFigure(acc({ type: 'card', balance: -300_000 }))).toEqual({
      won: 300_000,
      neg: false,
    });
    expect(shownFigure(acc({ type: 'card', balance: 5_000 }))).toEqual({ won: 5_000, neg: true });
    expect(shownFigure(acc({ balance: -120_000 }))).toEqual({ won: 120_000, neg: true });
  });

  it('a card is typed as what it owes; a 마이너스 account keeps both signs in the memo', () => {
    const card = acc({ id: 'card', type: 'card', balance: -300_000 });
    expect(correctionRow(card, storedBalance(card, 320_000), now)?.amount).toBe(-20_000);
    // Typed as − (in credit): the card is owed nothing and holds 5,000.
    expect(correctionRow(card, storedBalance(card, -5_000), now)?.amount).toBe(305_000);
    const minus = acc({ balance: -120_000 });
    expect(correctionRow(minus, storedBalance(minus, 30_000), now)).toMatchObject({
      amount: 150_000,
      memo: '−120,000 → 30,000',
    });
    // A figure that prints the same to the won is no correction; one that prints
    // differently is corrected by the exact difference.
    expect(correctionAmount(acc({ balance: 1_000.4 }), 1_000)).toBe(0);
    expect(correctionAmount(acc({ balance: 1_000.4 }), 1_001)).toBe(0.6);
    expect(correctionAmount(acc({ balance: 1_000.5 }), 1_000)).toBe(-0.5);
    expect(correctionAmount(acc({ balance: 0 }), 0)).toBe(0);
  });

  describe('written to the stores', () => {
    beforeEach(() => {
      vi.resetModules();
    });

    const put = (key: string, value: unknown) =>
      window.localStorage.setItem(key, JSON.stringify(value));
    const stored = () =>
      (JSON.parse(window.localStorage.getItem(KEYS.accounts) ?? '[]') as Account[]).find(
        (a) => a.id === 'kb',
      );
    const rows = () =>
      JSON.parse(window.localStorage.getItem(KEYS.transactions) ?? '[]') as Transaction[];

    /** What the wallet's sheet writes: the row, then the stamp. The returned undo reverses both. */
    async function writer() {
      const storage = await import('@/lib/storage');
      const accounts = await import('@/lib/accounts');
      return (check: BalanceCheck) => {
        if (check.row) storage.addTransactions([check.row]);
        accounts.updateAccount('kb', check.stamp);
        return () => {
          if (check.row) storage.removeTransaction(check.row.id);
          accounts.updateAccount('kb', check.unstamp);
        };
      };
    }

    it('a correction moves the balance and stamps it; undo puts both back', async () => {
      const prev = '2026-11-01T00:00:00.000Z';
      const a = acc({ checkedAt: prev });
      put(KEYS.accounts, [a]);
      put(KEYS.transactions, []);
      const write = await writer();
      const undo = write(balanceCheck(a, correctionRow(a, storedBalance(a, 987_700), now), now));
      // The stamp lands on the corrected balance — it does not write the old one back.
      expect(stored()).toMatchObject({ balance: 987_700, checkedAt: now.toISOString() });
      expect(rows()).toHaveLength(1);
      undo();
      expect(stored()).toMatchObject({ balance: 1_000_000, checkedAt: prev });
      expect(rows()).toHaveLength(0);
    });

    it('맞아요 only stamps; undoing a first check leaves no stamp', async () => {
      put(KEYS.accounts, [acc()]);
      put(KEYS.transactions, []);
      const write = await writer();
      const undo = write(balanceCheck(acc(), null, now));
      expect(stored()).toMatchObject({ balance: 1_000_000, checkedAt: now.toISOString() });
      expect(rows()).toHaveLength(0);
      undo();
      expect(stored()?.checkedAt).toBeUndefined();
      expect(stored()?.balance).toBe(1_000_000);
    });
  });
});

describe("the owner's loan to the business, shown once", () => {
  const receivable = acc({
    id: 'lend',
    name: '사업자 대여금',
    bank: '빌려준 돈',
    type: 'receivable',
    balance: 3_150_000,
  });
  const loan = (extra: Partial<Loan>): Loan => ({
    id: 'ceo',
    name: '대표 차입금',
    emoji: '',
    scope: 'business',
    lender: '대표',
    principal: 3_150_000,
    remaining: 3_150_000,
    rate: 0,
    termMonths: 0,
    startDate: '2026-01-01',
    dueDate: '',
    color: '#000',
    ...extra,
  });
  const ceo = loan({});
  const bank = loan({ id: 'ibk', name: '운전자금', lender: '기업은행', remaining: 20_000_000 });
  // A business cost paid from the personal account (사업 대납), not yet settled.
  const paidForBusiness: Transaction = {
    id: 'r1',
    date: new Date(2026, 10, 10).toISOString(),
    amount: -120_000,
    cat: 'shopping',
    merchant: '오피스디포',
    acc: 'kb',
    scope: 'personal',
    reimburse: 'due',
  };

  it('while the personal 사업자 대여금 is open, the business 대표 차입금 sits in 대표에게 갚을 돈', () => {
    const owed = ownerOwed([paidForBusiness], [receivable, acc()]);
    expect(owed).toEqual({ reimburse: 120_000, loans: 3_150_000, total: 3_270_000 });
    expect(ownerOwedLine(owed)).toBe('대여금 315만 · 대납 12만');
    const split = loansBesideOwner([bank, ceo], owed);
    expect(split.listed.map((l) => l.id)).toEqual(['ibk']);
    // Moved from 대출 잔액 into 대표에게 갚을 돈 — net worth still counts it once.
    expect(split.inOwner).toBe(3_150_000);
  });

  it('without the personal side the loan stays a row of its own', () => {
    const owed = ownerOwed([paidForBusiness], [acc()]);
    expect(loansBesideOwner([bank, ceo], owed)).toEqual({ listed: [bank, ceo], inOwner: 0 });
    expect(ownerOwedLine(owed)).toBe('대납 12만');
    // A personal loan is never the owner's.
    const personal = loan({ id: 'p', scope: 'personal', name: '신용대출', lender: '국민' });
    expect(loansBesideOwner([personal], { loans: 3_150_000 }).listed).toEqual([personal]);
  });
});

describe('the accounts editor', () => {
  it('writes only what the sheet changed — a check or a notice meanwhile stays', () => {
    const opened = acc();
    const patch = editedFields(
      opened,
      savedAccount({ ...opened, name: '국민 주거래', main: true }),
    );
    expect(patch).toEqual({ name: '국민 주거래', main: true });
    // Nothing about the balance or checkedAt: the store's own values are kept.
    expect('balance' in patch).toBe(false);
    expect('checkedAt' in patch).toBe(false);
    // Clearing a field is a change too.
    expect(editedFields(acc({ target: 5_000_000 }), acc())).toEqual({ target: undefined });
  });

  it('turning 주거래 on takes it off the other accounts of that ledger', () => {
    const list = [
      acc({ id: 'kb', main: true }),
      acc({ id: 'toss' }),
      acc({ id: 'biz', scope: 'business', main: true }),
    ];
    const patch = editedFields(list[1], savedAccount({ ...list[1], main: true }));
    const next = withAccountEdit(list, 'toss', patch);
    expect(next.filter((a) => a.main).map((a) => a.id)).toEqual(['toss', 'biz']);
  });

  it('drops what the final kind does not have', () => {
    const bank = acc({
      main: true,
      savingsTarget: true,
      locked: true,
      maturity: '2030-01-01',
      target: 5_000_000,
    });
    const asCard = savedAccount({ ...bank, type: 'card', balance: -10_000 });
    expect(asCard.main).toBeUndefined();
    expect(asCard.savingsTarget).toBeUndefined();
    expect(asCard.locked).toBeUndefined();
    expect(asCard.maturity).toBeUndefined();
    expect(asCard.target).toBeUndefined();
    // A locked flag left on cash would hide it from 바로 쓸 돈.
    expect(savedAccount({ ...bank, type: 'cash' }).locked).toBeUndefined();
    // The seed wallets are cash and 주거래: that stays.
    expect(savedAccount(acc({ type: 'cash', main: true })).main).toBe(true);
    // Investment keeps 묶인 돈 and its target.
    expect(savedAccount({ ...bank, type: 'investment' })).toMatchObject({
      locked: true,
      maturity: '2030-01-01',
      target: 5_000_000,
    });

    const lent = acc({
      type: 'receivable',
      lentAt: '2025-06-20',
      promisedAt: '2027-01-31',
      ownerLoan: false,
    });
    expect(savedAccount(lent)).toMatchObject({
      lentAt: '2025-06-20',
      promisedAt: '2027-01-31',
      ownerLoan: false,
    });
    const asBank = savedAccount({ ...lent, type: 'bank' });
    expect([asBank.lentAt, asBank.promisedAt, asBank.ownerLoan]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);

    // Billing only on a card with a payment day.
    const card = acc({ type: 'card', balance: 0, billingAccountId: 'kb', autoBilling: true });
    expect(savedAccount(card).billingAccountId).toBeUndefined();
    expect(savedAccount(card).autoBilling).toBeUndefined();
    expect(savedAccount({ ...card, billingDay: 14 })).toMatchObject({
      billingDay: 14,
      billingAccountId: 'kb',
      autoBilling: true,
    });
  });
});
