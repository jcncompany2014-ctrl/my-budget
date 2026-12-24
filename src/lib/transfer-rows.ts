import type { Transaction } from './types';

/**
 * A move between two of my accounts is written as two rows. A list shows it
 * once: the row that left stays and the one that arrived is folded into it,
 * when both are in the same list and nothing separates them (same day).
 */
export function foldTransfers(rows: readonly Transaction[]): {
  rows: Transaction[];
  /** id of the row shown → the arriving row folded into it. */
  into: ReadonlyMap<string, Transaction>;
} {
  const out = new Map<string, Transaction>();
  let paired = false;
  for (const t of rows) {
    if (!t.transferPairId) continue;
    paired = true;
    if (t.amount < 0) out.set(t.transferPairId, t);
  }
  if (!paired) return { rows: rows as Transaction[], into: new Map() };
  const into = new Map<string, Transaction>();
  const kept = rows.filter((t) => {
    if (!t.transferPairId || t.amount <= 0) return true;
    const from = out.get(t.transferPairId);
    if (!from || from.amount !== -t.amount || from.date !== t.date || into.has(from.id))
      return true;
    into.set(from.id, t);
    return false;
  });
  return { rows: kept, into };
}

/** "카드대금 → 아멕스 그린" as its two halves: what it was, and the account on the other side. */
export function splitTransferName(name: string): {
  title: string;
  other: string;
  out: boolean;
} | null {
  const m = /^(.*?)\s*([→←])\s*(.+)$/.exec(name.trim());
  return m ? { title: m[1].trim(), other: m[3].trim(), out: m[2] === '→' } : null;
}
