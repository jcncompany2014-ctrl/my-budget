'use client';

import { nextBill } from '@/lib/card-billing';
import { isIncomeCategory } from '@/lib/categories';
import { localDayKey, todayKey } from '@/lib/dates';
import { expandByCategory, isExpense, spendByCategory } from '@/lib/format';
import { dayAgg, type LedgerIndex, monthAgg, monthKeyOffset } from '@/lib/ledger-index';
import { nextLoanDue } from '@/lib/loans';
import { chargeKRW, isActiveAt, occurrenceIn, runsInMonth } from '@/lib/recurring';
import type { Account, Loan, RecurringItem, Scope, Transaction } from '@/lib/types';

/* ─── Anomalies ───────────────────────────────────────────────────────── */

export type Anomaly = { cat: string; current: number; avg: number; deltaPct: number };

/**
 * `months`: spending per category for 3, 2 and 1 months ago, then this month.
 * A category is flagged when this month is ≥30% above its average over the
 * past months the ledger actually covers — dividing one month of history by 3
 * made a quieter month read as "+50% above usual".
 */
function anomaliesFrom(months: readonly ReadonlyMap<string, number>[]): Anomaly[] {
  const past = months.slice(0, 3);
  const covered = past.filter((m) => m.size > 0).length;
  if (covered === 0) return [];
  const cats = new Set<string>();
  for (const m of months) for (const cat of m.keys()) cats.add(cat);
  const out: Anomaly[] = [];
  for (const cat of cats) {
    const current = months[3]?.get(cat) ?? 0;
    const avg = past.reduce((s, m) => s + (m.get(cat) ?? 0), 0) / covered;
    if (avg < 10_000) continue; // tiny categories
    const deltaPct = Math.round(((current - avg) / avg) * 100);
    if (deltaPct >= 30 && current > 0) out.push({ cat, current, avg, deltaPct });
  }
  return out.sort((a, b) => b.deltaPct - a.deltaPct).slice(0, 3);
}

/** Categories whose spending this month is well above the trailing average — splits under their own categories. */
export function detectAnomalies(tx: readonly Transaction[], now: Date = new Date()): Anomaly[] {
  const thisMonth = now.getFullYear() * 12 + now.getMonth();
  const months = [0, 1, 2, 3].map(() => new Map<string, number>());
  for (const t of tx) {
    if (!isExpense(t)) continue;
    const day = localDayKey(t.date);
    const i = thisMonth - (Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1);
    if (i < 0 || i > 3) continue;
    const m = months[3 - i];
    for (const part of expandByCategory(t)) {
      m.set(part.cat, (m.get(part.cat) ?? 0) + Math.abs(part.amount));
    }
  }
  return anomaliesFrom(months);
}

/** The same, read from the ledger index — no pass over the rows. */
export function anomaliesFromIndex(
  idx: LedgerIndex,
  scope: Scope,
  now: Date = new Date(),
): Anomaly[] {
  return anomaliesFrom(
    [-3, -2, -1, 0].map((k) => monthAgg(idx, scope, monthKeyOffset(k, now)).byCat),
  );
}

/**
 * Single-transaction outlier detection.
 *
 * Per-category mean + stddev over the trailing 60 days; flags any tx where
 * |amount| is more than `threshold` standard deviations above the mean.
 * Only categories with at least `minSamples` recent transactions qualify so
 * a brand-new category doesn't read as outlier-by-default.
 *
 * Returns the most extreme outlier (highest z-score) only — UI surfaces it
 * one-at-a-time so the alert stays meaningful.
 */
export function detectOutlierTransaction(
  tx: Transaction[],
  opts: { threshold?: number; minSamples?: number; windowDays?: number } = {},
): { tx: Transaction; zScore: number; catAvg: number } | null {
  const threshold = opts.threshold ?? 3;
  const minSamples = opts.minSamples ?? 5;
  const windowDays = opts.windowDays ?? 60;

  const cutoff = Date.now() - windowDays * 86400000;
  const recent = tx.filter(
    (t) => new Date(t.date).getTime() >= cutoff && isExpense(t) && Math.abs(t.amount) > 0,
  );

  const byCat = new Map<string, Transaction[]>();
  for (const t of recent) {
    if (!byCat.has(t.cat)) byCat.set(t.cat, []);
    byCat.get(t.cat)?.push(t);
  }

  let best: { tx: Transaction; zScore: number; catAvg: number } | null = null;
  byCat.forEach((txs) => {
    if (txs.length < minSamples) return;
    const amounts = txs.map((t) => Math.abs(t.amount));
    const mean = amounts.reduce((s, a) => s + a, 0) / amounts.length;
    const variance = amounts.reduce((s, a) => s + (a - mean) ** 2, 0) / amounts.length;
    const std = Math.sqrt(variance);
    if (std < 1) return; // tiny variance — every tx looks the same; not informative
    for (const t of txs) {
      const z = (Math.abs(t.amount) - mean) / std;
      if (z >= threshold && (!best || z > best.zScore)) {
        best = { tx: t, zScore: z, catAvg: mean };
      }
    }
  });
  return best;
}

/**
 * Returns category buckets that crossed thresholds against budget map.
 * Threshold pct triggers (80, 100). Splits count under their own categories.
 */
export function budgetAlerts(tx: Transaction[], budgets: Record<string, { limit: number }>) {
  const monthKey = todayKey().slice(0, 7);
  const monthExpense = spendByCategory(tx.filter((t) => localDayKey(t.date).startsWith(monthKey)));
  const alerts: {
    cat: string;
    pct: number;
    used: number;
    limit: number;
    level: 'warn' | 'over';
  }[] = [];
  Object.entries(budgets).forEach(([cat, b]) => {
    if (b.limit <= 0) return;
    const used = monthExpense.get(cat) ?? 0;
    const pct = Math.round((used / b.limit) * 100);
    if (pct >= 100) alerts.push({ cat, pct, used, limit: b.limit, level: 'over' });
    else if (pct >= 80) alerts.push({ cat, pct, used, limit: b.limit, level: 'warn' });
  });
  return alerts;
}

/**
 * Weekly summary: this week-to-date vs the SAME elapsed span of last week.
 *
 * Monday-start week (Korean convention). Comparing a partial week against a
 * full previous week made every Monday read as "-90% vs 지난주"; now Wednesday
 * 3pm compares against last Monday → last Wednesday 3pm.
 */
export function weeklyDigest(tx: Transaction[], now: Date = new Date()) {
  const startOfWeek = new Date(now);
  startOfWeek.setHours(0, 0, 0, 0);
  const dow = (startOfWeek.getDay() + 6) % 7; // Mon=0 … Sun=6
  startOfWeek.setDate(startOfWeek.getDate() - dow);
  const lastWeekStart = new Date(startOfWeek);
  lastWeekStart.setDate(startOfWeek.getDate() - 7);
  const lastWeekSameSpanEnd = new Date(now);
  lastWeekSameSpanEnd.setDate(now.getDate() - 7);
  const thisWeek = sumExpense(tx, startOfWeek, new Date(now.getTime() + 1));
  const lastWeek = sumExpense(tx, lastWeekStart, lastWeekSameSpanEnd);
  const lastWeekFull = sumExpense(tx, lastWeekStart, startOfWeek);
  const delta = lastWeek > 0 ? Math.round(((thisWeek - lastWeek) / lastWeek) * 100) : 0;
  return { thisWeek, lastWeek, lastWeekFull, delta };
}

function sumExpense(tx: Transaction[], from: Date, to: Date) {
  return tx
    .filter((t) => {
      const d = new Date(t.date);
      return d >= from && d < to && isExpense(t);
    })
    .reduce((s, t) => s + Math.abs(t.amount), 0);
}

/* ─── Stats aggregates (all from the ledger index) ───────────────────── */

const dayKeyOf = (year: number, month: number, day: number) =>
  localDayKey(new Date(year, month, day));

/**
 * Month-to-date pace vs the same day-of-month last month (Copilot-style).
 * Returns cumulative daily series for both months for charting.
 */
export function monthPace(idx: LedgerIndex, scope: Scope, now: Date = new Date()) {
  const year = now.getFullYear();
  const month = now.getMonth();
  const today = now.getDate();
  const daysThis = new Date(year, month + 1, 0).getDate();
  const daysLast = new Date(year, month, 0).getDate();
  const cumulative = (m: number, days: number) => {
    const out: number[] = [];
    let s = 0;
    for (let d = 1; d <= days; d++) {
      s += dayAgg(idx, scope, dayKeyOf(year, m, d)).expense;
      out.push(s);
    }
    return out;
  };
  const thisCum = cumulative(month, today);
  const lastCum = cumulative(month - 1, daysLast);
  const thisToDate = thisCum[today - 1] ?? 0;
  const lastAtSameDay = lastCum[Math.min(today, daysLast) - 1] ?? 0;
  const lastTotal = lastCum[daysLast - 1] ?? 0;
  const diff = thisToDate - lastAtSameDay;
  const deltaPct = lastAtSameDay > 0 ? Math.round((diff / lastAtSameDay) * 100) : null;
  const projection = today > 0 ? Math.round((thisToDate / today) * daysThis) : 0;
  return {
    today,
    daysThis,
    daysLast,
    thisCum,
    lastCum,
    thisToDate,
    lastAtSameDay,
    lastTotal,
    diff,
    deltaPct,
    projection,
  };
}

export type WeekBar = { label: string; expense: number };
export type MonthBar = { ym: string; label: string; expense: number; inflow: number };

/** Spending per Monday-start week, oldest first: … '2주 전', '지난 주', '이번 주'. */
export function weekBars(idx: LedgerIndex, scope: Scope, now: Date = new Date(), count = 4) {
  const back = (now.getDay() + 6) % 7; // Mon=0 … Sun=6
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
  const out: WeekBar[] = [];
  for (let i = count - 1; i >= 0; i--) {
    let expense = 0;
    for (let d = 0; d < 7; d++) {
      expense += dayAgg(
        idx,
        scope,
        dayKeyOf(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7 * i + d),
      ).expense;
    }
    out.push({ label: i === 0 ? '이번 주' : i === 1 ? '지난 주' : `${i}주 전`, expense });
  }
  return out;
}

/** The last `count` months, oldest first; `inflow` includes 대표 보수 for the personal ledger. */
export function monthBars(
  idx: LedgerIndex,
  scope: Scope,
  now: Date = new Date(),
  count = 6,
): MonthBar[] {
  return Array.from({ length: count }, (_, k) => {
    const ym = monthKeyOffset(k - (count - 1), now);
    const m = monthAgg(idx, scope, ym);
    return { ym, label: `${Number(ym.slice(5))}월`, expense: m.expense, inflow: m.inflow };
  });
}

/** Spending per category, largest first. */
export function categoryShares(
  byCat: ReadonlyMap<string, number>,
): { cat: string; value: number }[] {
  return [...byCat]
    .filter(([, v]) => v > 0)
    .map(([cat, value]) => ({ cat, value }))
    .sort((a, b) => b.value - a.value);
}

/** What the stats screen charts — weeks, six months, this month's categories — from one index. */
export function statsAggregate(idx: LedgerIndex, scope: Scope, now: Date = new Date()) {
  return {
    weeks: weekBars(idx, scope, now),
    months: monthBars(idx, scope, now),
    categories: categoryShares(monthAgg(idx, scope, monthKeyOffset(0, now)).byCat),
  };
}

/* ─── Pattern detection (Insights 2.0) ────────────────────────────── */

const WEEKDAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];

export type SpendingPattern =
  | {
      kind: 'weekday-category';
      weekday: number; // 0 = 일요일
      cat: string;
      ratio: number; // weekday/avg of other days
      sample: number; // tx count in this weekday-category bucket
    }
  | {
      kind: 'weekend-vs-weekday';
      weekendAvg: number;
      weekdayAvg: number;
      deltaPct: number; // positive = weekend spends more
    }
  | {
      kind: 'category-trend';
      cat: string;
      firstMonthAvg: number;
      lastMonthAvg: number;
      deltaPct: number; // positive = increasing
    };

/**
 * Detect spending patterns over the trailing 90 days.
 *
 * Returns up to 3 most-notable findings:
 *   • A weekday bias — "매주 월요일 커피 많이"
 *   • Weekend vs weekday spending delta (only if >25% difference)
 *   • A category trend — "지난 3개월 식비 N% 증가"
 *
 * A split row counts each part under its own category.
 */
export function detectPatterns(
  tx: readonly Transaction[],
  now: Date = new Date(),
): SpendingPattern[] {
  const nowMs = now.getTime();
  const cutoff = nowMs - 90 * 86400000;
  const recent = tx.filter((t) => isExpense(t) && new Date(t.date).getTime() >= cutoff);
  if (recent.length < 10) return [];

  const findings: SpendingPattern[] = [];

  /* 1. Weekday × category bias */
  const buckets = new Map<string, number>(); // key: `${weekday}:${cat}` → total
  const weekdayTotals = new Array<number>(7).fill(0);
  const catTotals = new Map<string, number>();
  const sampleCounts = new Map<string, number>();
  for (const t of recent) {
    const w = new Date(t.date).getDay();
    weekdayTotals[w] += Math.abs(t.amount);
    for (const part of expandByCategory(t)) {
      const amt = Math.abs(part.amount);
      const key = `${w}:${part.cat}`;
      buckets.set(key, (buckets.get(key) ?? 0) + amt);
      sampleCounts.set(key, (sampleCounts.get(key) ?? 0) + 1);
      catTotals.set(part.cat, (catTotals.get(part.cat) ?? 0) + amt);
    }
  }

  // For each (weekday, cat) bucket, compare to that category's spending on other weekdays
  let bestBias: SpendingPattern | null = null;
  buckets.forEach((amtOnWeekday, key) => {
    const [wStr, cat] = key.split(':');
    const w = Number(wStr);
    const sample = sampleCounts.get(key) ?? 0;
    if (sample < 3) return; // need enough recurrence
    const catTotal = catTotals.get(cat) ?? 0;
    const otherDaysAmt = catTotal - amtOnWeekday;
    const otherAvg = otherDaysAmt / 6;
    if (otherAvg < 1000) return;
    const ratio = amtOnWeekday / otherAvg;
    if (ratio < 1.6) return;
    if (!bestBias || (bestBias.kind === 'weekday-category' && ratio > bestBias.ratio)) {
      bestBias = { kind: 'weekday-category', weekday: w, cat, ratio, sample };
    }
  });
  if (bestBias) findings.push(bestBias);

  /* 2. Weekend vs weekday — average spend per CALENDAR day (not per transaction).
     The window starts at the later of (90 days ago, first logged tx) so a user
     who started 3 weeks ago isn't diluted by 9 empty weeks. */
  const weekendTotal = weekdayTotals[0] + weekdayTotals[6];
  const weekdayTotal =
    weekdayTotals[1] + weekdayTotals[2] + weekdayTotals[3] + weekdayTotals[4] + weekdayTotals[5];
  const firstTs = Math.min(...recent.map((t) => new Date(t.date).getTime()));
  const windowStart = new Date(Math.max(cutoff, firstTs));
  windowStart.setHours(0, 0, 0, 0);
  let weekendDays = 0;
  let weekdayDays = 0;
  for (const d = new Date(windowStart); d.getTime() <= nowMs; d.setDate(d.getDate() + 1)) {
    const w = d.getDay();
    if (w === 0 || w === 6) weekendDays += 1;
    else weekdayDays += 1;
  }
  if (weekendDays >= 2 && weekdayDays >= 5) {
    const weekendAvg = weekendTotal / weekendDays;
    const weekdayAvg = weekdayTotal / weekdayDays;
    const base = weekdayAvg || 1;
    const deltaPct = Math.round(((weekendAvg - weekdayAvg) / base) * 100);
    if (Math.abs(deltaPct) >= 25 && weekendAvg > 1000 && weekdayAvg > 1000) {
      findings.push({ kind: 'weekend-vs-weekday', weekendAvg, weekdayAvg, deltaPct });
    }
  }

  /* 3. Category trend (90d / 3 months) */
  // Split into 3 ~30-day buckets and compare first vs last
  const bucket = [new Map<string, number>(), new Map<string, number>(), new Map<string, number>()];
  for (const t of recent) {
    const age = nowMs - new Date(t.date).getTime();
    const m = bucket[Math.min(2, Math.max(0, 2 - Math.floor(age / (30 * 86400000))))];
    for (const part of expandByCategory(t)) {
      m.set(part.cat, (m.get(part.cat) ?? 0) + Math.abs(part.amount));
    }
  }

  let bestTrend: SpendingPattern | null = null;
  catTotals.forEach((total, cat) => {
    if (total < 30000) return;
    const first = bucket[0].get(cat) ?? 0;
    const last = bucket[2].get(cat) ?? 0;
    if (first < 10000) return; // need baseline
    const deltaPct = Math.round(((last - first) / first) * 100);
    if (Math.abs(deltaPct) < 30) return;
    if (!bestTrend || Math.abs(deltaPct) > Math.abs((bestTrend as { deltaPct: number }).deltaPct)) {
      bestTrend = {
        kind: 'category-trend',
        cat,
        firstMonthAvg: first,
        lastMonthAvg: last,
        deltaPct,
      };
    }
  });
  if (bestTrend) findings.push(bestTrend);

  return findings.slice(0, 3);
}

export const WEEKDAY_LABEL = (w: number) => WEEKDAY_NAMES[w] ?? '?';

/* ─── Scheduled money (calendar) ─────────────────────────────────────── */

export type Scheduled = {
  id: string;
  name: string;
  /** Signed like a row: money out is negative. */
  amount: number;
  cat: string;
  kind: 'recurring' | 'loan' | 'card';
};

/**
 * What is due from today through `until`, per local day: 정기결제 the app
 * posts or a card pays (not ones bundled into another bill), loan payments
 * with a payment day, and each card's next bill (the amount the card company
 * announced for that day when it did). Nothing already posted, cancelled or
 * ended is listed.
 */
export function scheduledByDay(args: {
  recurring: readonly RecurringItem[];
  loans: readonly Loan[];
  accounts: readonly Account[];
  /** The full ledger — a card bill depends on its charges. */
  tx: readonly Transaction[];
  scope: Scope;
  now: Date;
  until: Date;
  usdKrw?: number | null;
}): Map<string, Scheduled[]> {
  const { recurring, loans, accounts, tx, scope, now, until, usdKrw } = args;
  const out = new Map<string, Scheduled[]>();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = until.getTime();
  const put = (date: Date, item: Scheduled) => {
    const key = localDayKey(date);
    const list = out.get(key);
    if (list) list.push(item);
    else out.set(key, [item]);
  };

  for (const r of recurring) {
    if (r.scope !== scope || (r.mode ?? 'post') === 'none') continue;
    const posted = r.postedThrough ? Date.parse(r.postedThrough) : 0;
    for (let k = 0; k < 14; k++) {
      const d = occurrenceIn(r.day, now.getFullYear(), now.getMonth() + k);
      if (d.getTime() > end) break;
      if (!runsInMonth(r, d.getMonth()) || d < startOfToday || d.getTime() <= posted) continue;
      if (!isActiveAt(r, d)) break;
      const krw = chargeKRW(r, usdKrw);
      if (!(krw > 0)) continue;
      put(d, {
        id: `r-${r.id}-${localDayKey(d)}`,
        name: r.name,
        amount: isIncomeCategory(r.cat) ? krw : -krw,
        cat: r.cat,
        kind: 'recurring',
      });
    }
  }

  for (const l of loans) {
    if (l.scope !== scope) continue;
    let at = now;
    for (let i = 0; i < 3; i++) {
      const due = nextLoanDue(l, at);
      if (!due || due.date.getTime() > end) break;
      const amount = due.interest + due.principal;
      if (amount > 0) {
        put(due.date, {
          id: `l-${l.id}-${localDayKey(due.date)}`,
          name: l.name,
          amount: -amount,
          cat: 'loan_payment',
          kind: 'loan',
        });
      }
      at = new Date(due.date.getFullYear(), due.date.getMonth(), due.date.getDate() + 1);
    }
  }

  for (const a of accounts) {
    if (a.scope !== scope) continue;
    const bill = nextBill(a, tx as Transaction[], now);
    if (!bill || bill.payDate.getTime() > end) continue;
    const announced =
      a.announcedBill && a.announcedBill.due === localDayKey(bill.payDate)
        ? a.announcedBill.amount
        : null;
    const amount = announced ?? bill.amount;
    if (!(amount > 0)) continue;
    put(bill.payDate, {
      id: `c-${a.id}`,
      name: `${a.name} 카드값`,
      amount: -amount,
      cat: 'transfer',
      kind: 'card',
    });
  }

  for (const list of out.values()) list.sort((a, b) => a.amount - b.amount);
  return out;
}
