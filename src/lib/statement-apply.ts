import { findAccount, updateAccount } from '@/lib/accounts';
import type { StatementWrite } from '@/lib/statement-plan';
import {
  addTransactions,
  allTransactions,
  removeTransactions,
  updateTransactions,
} from '@/lib/storage';
import type { Transaction } from '@/lib/types';

/** Write what a statement brought to the ledger. Returns how to take all of it back. */
export function applyStatement(accountId: string, w: StatementWrite): () => void {
  const byId = new Map(allTransactions().map((t) => [t.id, t]));
  // Each edited field as it was, one that was not there included.
  const back: Array<[string, Partial<Transaction>]> = [];
  for (const [id, patch] of w.edits) {
    const t = byId.get(id);
    if (!t) continue;
    back.push([
      id,
      Object.fromEntries(Object.keys(patch).map((k) => [k, t[k as keyof Transaction]])),
    ]);
  }
  const checkedAt = findAccount(accountId)?.checkedAt;

  if (w.edits.length > 0) updateTransactions(w.edits);
  const removed = w.remove.length > 0 ? removeTransactions(w.remove) : [];
  addTransactions(w.add);
  if (w.checkedAt) updateAccount(accountId, { checkedAt: w.checkedAt });

  return () => {
    // The links first: a row that became one side of a transfer must not go with the other.
    if (back.length > 0) updateTransactions([...back].reverse());
    removeTransactions(w.add.map((t) => t.id));
    addTransactions(removed);
    if (w.checkedAt) updateAccount(accountId, { checkedAt });
  };
}
