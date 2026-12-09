'use client';

import { useMemo } from 'react';
import { useAllAccounts } from '@/lib/accounts';
import { buildOwnerLoanRepayment, type OwnerOwed, ownerOwed } from '@/lib/owner-ledger';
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
  removeTransaction,
  removeTransactions,
  splitTransaction,
  updateTransaction,
  useAllTransactions,
} from '@/lib/storage';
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
  if (legs.length === 0) return null;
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
 */
export function repayOwnerLoan(args: {
  amount: number;
  receivable: Account;
  personal: Account;
  business: Account;
  loan: Loan;
  date: string;
  seq?: string;
}): Recorded | null {
  const rows = buildOwnerLoanRepayment({ ...args, seq: args.seq ?? Date.now().toString(36) });
  if (rows.length === 0) return null;
  addTransactions(rows);
  return {
    rows,
    amount: Math.round(Math.abs(args.amount)),
    undo: () => {
      removeTransactions(rows.map((t) => t.id));
    },
  };
}
