import { CATEGORIES, isRevenueCategory, isTransferCategory } from '@/lib/categories';
import { localDayKey } from '@/lib/dates';
import { expandByCategory, isExpense, isPersonalInflow, isSpendingCategory } from '@/lib/format';
import { sameMerchant } from '@/lib/same-charge';
import type { Transaction } from '@/lib/types';

/**
 * What one row does to its own ledger's month — the one rule behind home, the
 * list, the calendar, stats, the closing and the year.
 *
 * - Money back from a shop lowers the spending it came from; it is not income.
 * - The business ledger reads as its P&L does (lib/biz-pnl.ts): a sale given
 *   back lowers 매출, and 환급·이자 is neither 매출 nor 비용.
 */
export type Flow = {
  /** Spent; below zero when money came back. */
  spend: number;
  /** Personal: money in, 대표 보수 included. Business: 매출, below zero for a sale given back. */
  income: number;
  /** `spend` by category, splits under their own. */
  parts: { cat: string; amount: number }[];
};

type Row = Pick<Transaction, 'amount' | 'cat' | 'scope' | 'splits' | 'transferPairId'>;

const NONE: Flow = Object.freeze({ spend: 0, income: 0, parts: [] }) as Flow;

/** A personal category money is spent under: a plus there is money back. */
export const isPersonalSpending = (cat: string) => {
  const c = CATEGORIES[cat];
  return !!c && c.scope === 'personal' && c.kind !== 'income' && isSpendingCategory(cat);
};

const spent = (parts: Flow['parts']): Flow => ({
  spend: parts.reduce((s, p) => s + p.amount, 0),
  income: 0,
  parts,
});

export function flowOf(t: Row): Flow {
  if (t.scope === 'business') {
    // 채무만 and the other moves are out before their splits are read.
    if (t.transferPairId || isTransferCategory(t.cat)) return NONE;
    let income = 0;
    const parts: Flow['parts'] = [];
    for (const p of expandByCategory(t)) {
      if (!isSpendingCategory(p.cat)) continue;
      if (isRevenueCategory(p.cat)) income += p.amount;
      else if (CATEGORIES[p.cat]?.kind !== 'income') parts.push({ cat: p.cat, amount: -p.amount });
    }
    return { ...spent(parts), income };
  }
  if (isExpense(t)) {
    return spent(expandByCategory(t).map((p) => ({ cat: p.cat, amount: -p.amount })));
  }
  if (!isPersonalInflow(t)) return NONE;
  if (isPersonalSpending(t.cat)) {
    return spent(expandByCategory(t).map((p) => ({ cat: p.cat, amount: -p.amount })));
  }
  return { spend: 0, income: t.amount, parts: [] };
}

/**
 * Spending per category, money given back taken off, splits under their own
 * categories. The one definition behind budgets, alerts and rankings.
 */
export function spendByCategory(rows: readonly Row[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of rows) {
    for (const p of flowOf(t).parts) map.set(p.cat, (map.get(p.cat) ?? 0) + p.amount);
  }
  return map;
}

/** Spending per shop, money given back taken off; shops with nothing left are out. Largest first. */
export function spendByMerchant(
  rows: readonly (Row & { merchant: string })[],
): { name: string; total: number; count: number }[] {
  const map = new Map<string, { name: string; total: number; count: number }>();
  for (const t of rows) {
    const { spend } = flowOf(t);
    const name = t.merchant.trim();
    if (spend === 0 || !name) continue;
    const e = map.get(name.toLowerCase()) ?? { name, total: 0, count: 0 };
    e.total += spend;
    if (spend > 0) e.count += 1;
    map.set(name.toLowerCase(), e);
  }
  return [...map.values()].filter((e) => e.total > 0).sort((a, b) => b.total - a.total);
}

/** How long after a purchase its refund is still looked for. */
const REFUND_DAYS = 120;

/**
 * Where a personal 환급·환불 row belongs: the category of the charge it gives
 * back — the newest from the same shop before it, at least as large. Null
 * when nothing matches (a tax refund, a deposit returned): that is money in.
 */
export function refundedCategory(
  back: Pick<Transaction, 'merchant' | 'amount' | 'date'>,
  history: readonly Transaction[],
): string | null {
  if (!back.merchant.trim()) return null;
  const until = localDayKey(back.date);
  const from = new Date(back.date);
  from.setDate(from.getDate() - REFUND_DAYS);
  const since = localDayKey(from);
  let best: Transaction | null = null;
  for (const t of history) {
    if (t.scope === 'business' || !isExpense(t) || -t.amount < back.amount) continue;
    if (!isPersonalSpending(t.cat) || (best && t.date <= best.date)) continue;
    const day = localDayKey(t.date);
    if (day > until || day < since || !sameMerchant(t.merchant, back.merchant)) continue;
    best = t;
  }
  return best?.cat ?? null;
}
