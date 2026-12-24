'use client';

import { useMemo } from 'react';
import { useAllAccounts } from '@/lib/accounts';
import { localDayKey } from '@/lib/dates';
import {
  buildOwnerLoanAdvance,
  buildOwnerLoanRepayment,
  isOwnerLoanDebt,
  isOwnerLoanReceivable,
  newOwnerLoanDebt,
  newOwnerLoanReceivable,
  type OwnerOwed,
  ownerLoanDebt,
  ownerLoanReceivable,
  ownerOwed,
} from '@/lib/owner-ledger';
import {
  buildSettlement,
  dueTotal,
  isDue,
  planPartialSettlement,
  splitPiecePatch,
} from '@/lib/reimburse';
import {
  addTransactions,
  allTransactions,
  patchTransactions,
  removeTransaction,
  removeTransactions,
  splitTransaction,
  updateTransaction,
  updateTransactions,
  useAllTransactions,
} from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { Account, Loan, Transaction } from '@/lib/types';

/** 사업 대납 not yet settled — the same amount is owed to me and owed by the business. */
export function useReimburseDue(): number {
  const { tx } = useAllTransactions();
  return useMemo(() => dueTotal(tx), [tx]);
}

/** Everything the business owes its owner: 대납 plus 사업자 대여금. */
export function useOwnerOwed(): OwnerOwed {
  const { tx } = useAllTransactions();
  const { accounts } = useAllAccounts();
  return useMemo(() => ownerOwed(tx, accounts), [tx, accounts]);
}

export type Recorded = {
  /** Rows written (the settlement or repayment rows). */
  rows: Transaction[];
  amount: number;
  /** Takes everything back out — balances, flags and loan included. */
  undo: () => void;
};

/**
 * Put a row cut in two by splitTransaction back together. Two writes whose
 * balance effects cancel out (an opening row moves nothing at all).
 */
function rejoin(restId: string, pieceId: string) {
  const cur = allTransactions();
  const rest = cur.find((t) => t.id === restId);
  const piece = cur.find((t) => t.id === pieceId);
  if (!rest || !piece || rest.reimburse !== piece.reimburse) return;
  removeTransaction(piece.id);
  updateTransaction(rest.id, { amount: rest.amount + piece.amount });
}

/**
 * 일부 돌려받기: the business paid back `amount`. The oldest 대납 rows are
 * settled first; the row where the money runs out is cut in two and only the
 * paid part is marked done. One settlement transfer carries the settled ids.
 * Null when nothing could be settled.
 */
export function settlePartially(args: {
  amount: number;
  from: Account;
  to: Account;
  date: string;
  seq?: string;
}): Recorded | null {
  const { from, to, date } = args;
  const seq = args.seq ?? Date.now().toString(36);
  const plan = planPartialSettlement(allTransactions().filter(isDue), args.amount);
  if (plan.settled <= 0) return null;

  let cut: [Transaction, Transaction] | null = null;
  if (plan.split) {
    cut = splitTransaction(plan.split.row.id, plan.split.part, splitPiecePatch(plan.split.row));
    if (!cut && plan.whole.length === 0) return null;
  }
  const rows = cut ? [...plan.whole, cut[1]] : plan.whole;
  const n = rows.length;
  const legs = buildSettlement({
    rows,
    from,
    to,
    date,
    seq,
    memo: cut ? `대납 일부 정산 (${n}건)` : `대납 ${n}건 정산`,
  });
  if (legs.length === 0) {
    if (cut) rejoin(cut[0].id, cut[1].id);
    return null;
  }
  addTransactions(legs);
  return {
    rows: legs,
    amount: dueTotal(rows),
    undo: () => {
      // Removing one leg takes its pair with it, and the rows are owed again.
      removeTransaction(legs[0].id);
      if (cut) rejoin(cut[0].id, cut[1].id);
    },
  };
}

/** 대납 정산 for the chosen rows, with an undo. */
export function settleRows(args: {
  rows: Transaction[];
  from: Account;
  to: Account;
  date: string;
  seq?: string;
}): Recorded | null {
  const legs = buildSettlement({ ...args, seq: args.seq ?? Date.now().toString(36) });
  if (legs.length === 0) {
    // What each side owes the other cancels out: settled without a transfer.
    const ids = args.rows.filter(isDue).map((t) => t.id);
    if (ids.length === 0) return null;
    patchTransactions(ids, { reimburse: 'done' });
    return { rows: [], amount: 0, undo: () => patchTransactions(ids, { reimburse: 'due' }) };
  }
  addTransactions(legs);
  return {
    rows: legs,
    amount: dueTotal(args.rows),
    undo: () => {
      removeTransaction(legs[0].id);
    },
  };
}

/**
 * 대여금 돌려받기 — the personal transfer pair and the business 원금 row in one
 * write; the undo removes all three (the loan's remaining comes back with it).
 *
 * Without a 사업자 대여금 (`receivable` — the money was lent before the app
 * kept one), it is made holding what the 대표 차입금 still owes, as the
 * business screens already count it, so the two sides stay equal; the undo
 * takes it out again if nothing else has used it.
 */
export function repayOwnerLoan(args: {
  amount: number;
  receivable?: Account;
  personal: Account;
  business: Account;
  loan: Loan;
  date: string;
  seq?: string;
}): Recorded | null {
  const seq = args.seq ?? Date.now().toString(36);
  const amount = Math.round(Math.abs(args.amount));
  if (!(amount > 0)) return null;
  let receivable = args.receivable;
  if (!receivable) {
    receivable = { ...newOwnerLoanReceivable(`acc-lent-${seq}`), balance: args.loan.remaining };
    // Before the rows, so its balance moves with them.
    writeStorageValue(KEYS.accounts, [
      ...readStorageValue<Account[]>(KEYS.accounts, []),
      receivable,
    ]);
  }
  const made = args.receivable ? undefined : receivable.id;
  const rows = buildOwnerLoanRepayment({ ...args, amount, receivable, seq });
  addTransactions(rows);
  return {
    rows,
    amount,
    undo: () => {
      removeTransactions(rows.map((t) => t.id));
      if (made && !allTransactions().some((t) => t.acc === made)) {
        writeStorageValue(
          KEYS.accounts,
          readStorageValue<Account[]>(KEYS.accounts, []).filter((a) => a.id !== made),
        );
      }
    },
  };
}

/**
 * 대여 — the owner lends the business `amount` out of `personal` into
 * `business`: the 사업자 대여금 and the 대표 차입금 both grow, in one write.
 * The pair is found whatever its balance (lending again after it was paid off
 * included); the first 대여 creates it. The undo removes the rows, and what
 * it created if nothing else uses it.
 */
export function lendToBusiness(args: {
  amount: number;
  personal: Account;
  business: Account;
  date: string;
  seq?: string;
  memo?: string;
}): Recorded | null {
  const seq = args.seq ?? Date.now().toString(36);
  const amount = Math.round(Math.abs(args.amount));
  if (!(amount > 0)) return null;

  const accounts = readStorageValue<Account[]>(KEYS.accounts, []);
  const loans = readStorageValue<Loan[]>(KEYS.loans, []);
  let receivable = ownerLoanReceivable(accounts) ?? accounts.find(isOwnerLoanReceivable);
  let loan = ownerLoanDebt(loans) ?? loans.find(isOwnerLoanDebt);
  // Before the rows, so the new balances move with them.
  const madeAccount = !receivable;
  if (!receivable) {
    // A 대표 차입금 already owed (lent before the app kept a 사업자 대여금) is
    // where the new account starts, so the two sides stay equal (see repayOwnerLoan).
    receivable = {
      ...newOwnerLoanReceivable(`acc-lent-${seq}`),
      balance: Math.max(0, loan?.remaining ?? 0),
    };
    writeStorageValue(KEYS.accounts, [...accounts, receivable]);
  }
  const madeLoan = !loan;
  if (!loan) {
    loan = newOwnerLoanDebt(`loan-${seq}`, localDayKey(args.date));
    writeStorageValue(KEYS.loans, [...loans, loan]);
  }
  const rows = buildOwnerLoanAdvance({ ...args, amount, receivable, loan, seq });
  addTransactions(rows);
  const receivableId = receivable.id;
  const loanId = loan.id;
  return {
    rows,
    amount,
    undo: () => {
      removeTransactions(rows.map((t) => t.id));
      const unused = (id: string) => !allTransactions().some((t) => t.acc === id);
      if (madeAccount && unused(receivableId)) {
        writeStorageValue(
          KEYS.accounts,
          readStorageValue<Account[]>(KEYS.accounts, []).filter((a) => a.id !== receivableId),
        );
      }
      if (madeLoan) {
        const now = readStorageValue<Loan[]>(KEYS.loans, []);
        const left = now.find((l) => l.id === loanId);
        if (left && left.remaining === 0) {
          writeStorageValue(
            KEYS.loans,
            now.filter((l) => l.id !== loanId),
          );
        }
      }
    },
  };
}

export type Reopened = {
  /** What became of the payment: taken out, made smaller, or none listed the row (older data). */
  transfer: 'removed' | 'shrunk' | 'none';
  /** The settlement transfer before and after, in won. */
  from: number;
  to: number;
  /** Other rows owed again with it — the ones a payment taken out had also settled. */
  others: number;
  undo: () => void;
};

/**
 * 정산 완료 · 되돌리기: a settled 대납 row is owed again — and the money the
 * business paid for it goes back too, or it would be owed (and paid) twice.
 * The settlement transfer shrinks by this row only: what it paid for anything
 * else — other rows, a row since deleted — stays paid. Only when nothing would
 * be left of it (it settled this row alone, or was re-priced below it) is the
 * transfer taken out, and every other row it listed is owed again with it
 * (`others`). A row no transfer lists (data from before settlements recorded
 * their rows) only flips back. Null unless the row is settled.
 */
export function reopenSettled(id: string): Reopened | null {
  const cur = allTransactions();
  const row = cur.find((t) => t.id === id);
  if (!row || row.reimburse !== 'done') return null;
  const out = cur.find((t) => t.settles?.includes(id));
  if (!out?.settles) {
    updateTransaction(id, { reimburse: 'due' });
    return {
      transfer: 'none',
      from: 0,
      to: 0,
      others: 0,
      undo: () => updateTransaction(id, { reimburse: 'done' }),
    };
  }
  const from = Math.abs(out.amount);
  const shrunk = out.amount - row.amount;
  if (shrunk === 0 || shrunk > 0 !== out.amount > 0) {
    // Nothing would be left of the payment: it goes, and what else it settled is owed again.
    const listed = new Set(out.settles);
    const others = cur.filter(
      (t) => t.id !== id && listed.has(t.id) && t.reimburse === 'done',
    ).length;
    const removed = removeTransaction(out.id);
    return {
      transfer: 'removed',
      from,
      to: 0,
      others,
      undo: () => addTransactions(removed),
    };
  }
  const settles = out.settles.filter((x) => x !== id);
  const memo = out.memo?.replace(/\d+건/, `${settles.length}건`);
  updateTransactions([
    [out.id, { amount: shrunk, settles, memo }],
    [id, { reimburse: 'due' }],
  ]);
  return {
    transfer: 'shrunk',
    from,
    to: Math.abs(shrunk),
    others: 0,
    undo: () =>
      updateTransactions([
        [out.id, { amount: out.amount, settles: out.settles, memo: out.memo }],
        [id, { reimburse: 'done' }],
      ]),
  };
}
