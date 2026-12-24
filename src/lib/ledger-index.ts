import { localDayKey } from '@/lib/dates';
import { flowOf } from '@/lib/flow';
import type { Scope, Transaction } from '@/lib/types';

/**
 * One pass over the ledger that every summary on screen reads from.
 *
 * Home used to scan the whole transaction list ten-plus times per render, each
 * pass parsing dates. This index walks it once per ledger change and is
 * cached per transactions array: the storage singleton hands out the same
 * array until a write, and every write produces a new one, so a WeakMap keyed
 * by the array is invalidated exactly when it should be.
 *
 * Pass the store's full array (useAllTransactions().tx / allTransactions()),
 * not a filtered copy — a fresh filter result would defeat the cache.
 */

export type DayAgg = {
  /** Spending less money given back (flowOf); below zero on a day of refunds only. */
  expense: number;
  /** Money in, 대표 보수 included — for the business ledger, 매출. */
  inflow: number;
  count: number;
};

export type MonthAgg = {
  /** Spending less money given back (flowOf). Business: the P&L's costs. */
  expense: number;
  /** Personal: money in, 대표 보수 included. Business: 매출, less sales given back. */
  inflow: number;
  /** Money moved into savings ('saving' outflows), positive. */
  saving: number;
  /** Spending per category, splits counted under their own categories, less money given back. */
  byCat: Map<string, number>;
  /** Rows of any kind. */
  count: number;
  /** Rows recorded from card notices. */
  notif: number;
  /** Distinct days that have at least one row. */
  days: number;
};

type ScopeIndex = {
  months: Map<string, MonthAgg>;
  days: Map<string, DayAgg>;
};

export type LedgerIndex = Record<Scope, ScopeIndex>;

const cache = new WeakMap<readonly Transaction[], LedgerIndex>();

const emptyMonth = (): MonthAgg => ({
  expense: 0,
  inflow: 0,
  saving: 0,
  byCat: new Map(),
  count: 0,
  notif: 0,
  days: 0,
});

const emptyDay = (): DayAgg => ({ expense: 0, inflow: 0, count: 0 });

export const EMPTY_MONTH: Readonly<MonthAgg> = Object.freeze(emptyMonth());
export const EMPTY_DAY: Readonly<DayAgg> = Object.freeze(emptyDay());

export function ledgerIndex(tx: readonly Transaction[]): LedgerIndex {
  const hit = cache.get(tx);
  if (hit) return hit;
  const idx: LedgerIndex = {
    personal: { months: new Map(), days: new Map() },
    business: { months: new Map(), days: new Map() },
  };
  for (const t of tx) {
    // Anything not the business ledger's is mine, as the store reads it (storage normalize).
    const scope: Scope = t.scope === 'business' ? 'business' : 'personal';
    const s = idx[scope];
    const day = localDayKey(t.date);
    const ym = day.slice(0, 7);

    let m = s.months.get(ym);
    if (!m) {
      m = emptyMonth();
      s.months.set(ym, m);
    }
    let d = s.days.get(day);
    if (!d) {
      d = emptyDay();
      s.days.set(day, d);
      m.days += 1;
    }

    m.count += 1;
    d.count += 1;
    if (t.source === 'notification') m.notif += 1;

    const flow = flowOf(t);
    m.expense += flow.spend;
    d.expense += flow.spend;
    m.inflow += flow.income;
    d.inflow += flow.income;
    for (const part of flow.parts) {
      m.byCat.set(part.cat, (m.byCat.get(part.cat) ?? 0) + part.amount);
    }
    if (t.cat === 'saving' && t.amount < 0) m.saving -= t.amount;
  }
  // A month that got back more than it spent: the rest is money in, not negative spending.
  for (const m of idx.personal.months.values()) {
    if (m.expense >= 0) continue;
    m.inflow -= m.expense;
    m.expense = 0;
  }
  cache.set(tx, idx);
  return idx;
}

/** A month's totals ('YYYY-MM'); an empty, frozen record when nothing happened. */
export function monthAgg(idx: LedgerIndex, scope: Scope, ym: string): Readonly<MonthAgg> {
  return idx[scope].months.get(ym) ?? EMPTY_MONTH;
}

/** A day's totals ('YYYY-MM-DD'). */
export function dayAgg(idx: LedgerIndex, scope: Scope, day: string): Readonly<DayAgg> {
  return idx[scope].days.get(day) ?? EMPTY_DAY;
}

/** 'YYYY-MM' of the month `offset` months from `today` (negative = past). */
export function monthKeyOffset(offset: number, today = new Date()): string {
  const d = new Date(today.getFullYear(), today.getMonth() + offset, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

const daysIn = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m, 0).getDate();
};

/**
 * Average monthly spending over the most recent complete months whose records
 * look complete — at least `minCoverage` of their days have a row. Months
 * recorded while card capture was down would otherwise drag the average to
 * near zero and turn "months of runway" into nonsense. Looks back at most
 * `lookback` months for up to `want` good ones. Null when none qualify.
 */
export function averageMonthlySpend(
  idx: LedgerIndex,
  scope: Scope,
  opts: { want?: number; lookback?: number; minCoverage?: number; today?: Date } = {},
): { avg: number; months: string[] } | null {
  const { want = 3, lookback = 6, minCoverage = 0.5, today = new Date() } = opts;
  const used: string[] = [];
  let sum = 0;
  for (let k = 1; k <= lookback && used.length < want; k++) {
    const ym = monthKeyOffset(-k, today);
    const m = idx[scope].months.get(ym);
    if (!m || m.days / daysIn(ym) < minCoverage) continue;
    used.push(ym);
    sum += m.expense;
  }
  return used.length > 0 ? { avg: sum / used.length, months: used } : null;
}
