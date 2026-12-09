import { isExpense, isIncome } from '@/lib/format';
import { atItemPrice, sameShop } from '@/lib/subscriptions';
import type { RecurringItem, Scope, Transaction } from '@/lib/types';

export type TxTemplate = {
  merchant: string;
  amount: number; // absolute
  cat: string;
  count: number;
  lastUsed: string; // ISO
  /** Account the most recent matching row used. */
  acc?: string;
};

/**
 * Smart templates — habitual (merchant, category) pairs mined from history,
 * each with its most common amount. Zero setup: "스타벅스 4,500" appears after
 * the third visit and becomes a 2-tap entry (chip → 저장).
 *
 * Only what is typed by hand: rows a card notice recorded, rows the app posted
 * itself, and a 정기결제's own charge (its shop at its price) record themselves
 * — a chip for them would only invite a second copy.
 */
export function deriveTemplates(
  history: Transaction[],
  opts: {
    scope: Scope;
    kind: 'expense' | 'income';
    limit?: number;
    minCount?: number;
    windowDays?: number;
    now?: Date;
    /** 정기결제 items; their shop at their price never becomes a template. */
    recurring?: readonly Pick<RecurringItem, 'name' | 'scope' | 'amount' | 'usd'>[];
  },
): TxTemplate[] {
  const limit = opts.limit ?? 6;
  const minCount = opts.minCount ?? 3;
  const cutoff = (opts.now ?? new Date()).getTime() - (opts.windowDays ?? 120) * 86400000;
  const matchesKind = opts.kind === 'expense' ? isExpense : isIncome;
  const registered = (opts.recurring ?? []).filter((r) => r.scope === opts.scope && r.name.trim());

  type Group = {
    merchant: string;
    cat: string;
    count: number;
    lastUsed: string;
    acc: string;
    amounts: Map<number, { n: number; last: string }>;
  };
  const groups = new Map<string, Group>();

  for (const t of history) {
    if ((t.scope ?? 'personal') !== opts.scope) continue;
    if (t.recurring || t.source === 'notification') continue;
    if (!matchesKind(t)) continue;
    const merchant = t.merchant.trim();
    if (!merchant) continue;
    if (new Date(t.date).getTime() < cutoff) continue;

    const key = `${merchant.toLowerCase()}\u0000${t.cat}`;
    let g = groups.get(key);
    if (!g) {
      g = { merchant, cat: t.cat, count: 0, lastUsed: t.date, acc: t.acc, amounts: new Map() };
      groups.set(key, g);
    }
    g.count += 1;
    if (t.date > g.lastUsed) {
      g.lastUsed = t.date;
      g.merchant = merchant; // keep the most recent spelling
      g.acc = t.acc;
    }
    const amt = Math.abs(t.amount);
    const a = g.amounts.get(amt);
    if (a) {
      a.n += 1;
      if (t.date > a.last) a.last = t.date;
    } else {
      g.amounts.set(amt, { n: 1, last: t.date });
    }
  }

  const out: TxTemplate[] = [];
  for (const g of groups.values()) {
    if (g.count < minCount) continue;
    // Most frequent amount; ties go to the most recently used one.
    let best: { amt: number; n: number; last: string } | null = null;
    for (const [amt, v] of g.amounts) {
      if (!best || v.n > best.n || (v.n === best.n && v.last > best.last)) {
        best = { amt, n: v.n, last: v.last };
      }
    }
    if (!best) continue;
    // A 정기결제 hides its own charge, not every purchase at its shop (쿠팡 와우 ·
    // a 쿠팡 order). Checked per shop: a handful of groups against a handful of items.
    const amt = best.amt;
    if (registered.some((r) => sameShop(g.merchant, r.name) && atItemPrice(r, amt))) continue;
    out.push({
      merchant: g.merchant,
      amount: best.amt,
      cat: g.cat,
      count: g.count,
      lastUsed: g.lastUsed,
      acc: g.acc,
    });
  }

  return out
    .sort((a, b) => b.count - a.count || b.lastUsed.localeCompare(a.lastUsed))
    .slice(0, limit);
}
