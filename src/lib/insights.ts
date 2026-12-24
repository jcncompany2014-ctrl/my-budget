'use client';

import { nextBill } from '@/lib/card-billing';
import { isIncomeCategory } from '@/lib/categories';
import { localDayKey } from '@/lib/dates';
import { expandByCategory, isExpense, isSpendingCategory } from '@/lib/format';
import { dayAgg, type LedgerIndex, monthAgg, monthKeyOffset } from '@/lib/ledger-index';
import { nextLoanDue, principalCategory } from '@/lib/loans';
import { chargeKRW, isActiveAt, occurrenceIn, runsInMonth } from '@/lib/recurring';
import type { Account, Loan, RecurringItem, Scope, Transaction } from '@/lib/types';

/** Bills: a fixed cost whatever the recurring flag says, and never a spending habit. */
export const BILL_CATS: ReadonlySet<string> = new Set([
  'subs',
  'telecom',
  'insurance',
  'loan_payment',
  'loan_principal',
]);

/** A habit is something seen in at least this many different weeks. */
const HABIT_WEEKS = 4;

/** Under this, a change is noise: '+69%' of 만원 is one coffee. */
const WORTH_SAYING = 20_000;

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
    if (deltaPct >= 30 && current - avg >= WORTH_SAYING) out.push({ cat, current, avg, deltaPct });
  }
  return out.sort((a, b) => b.deltaPct - a.deltaPct).slice(0, 3);
}

/**
 * Categories whose spending this month is well above the trailing average —
 * splits under their own categories — read from the ledger index, no pass
 * over the rows.
 */
export function anomaliesFromIndex(
  idx: LedgerIndex,
  scope: Scope,
  now: Date = new Date(),
): Anomaly[] {
  return anomaliesFrom(
    [-3, -2, -1, 0].map((k) => monthAgg(idx, scope, monthKeyOffset(k, now)).byCat),
  );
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

/** From the first month with anything in it: the empty ones before the ledger began are not zeros. */
export function sinceFirst<T>(months: readonly T[], filled: (m: T) => boolean): T[] {
  const first = months.findIndex(filled);
  return first < 0 ? [] : months.slice(first);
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
      share: number; // 0–1 of the category's spending that falls on this weekday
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
  const largest = new Map<string, number>();
  const bucketDays = new Map<string, Set<string>>();
  for (const t of recent) {
    const day = localDayKey(t.date);
    const w = new Date(t.date).getDay();
    weekdayTotals[w] += Math.abs(t.amount);
    for (const part of expandByCategory(t)) {
      const amt = Math.abs(part.amount);
      const key = `${w}:${part.cat}`;
      buckets.set(key, (buckets.get(key) ?? 0) + amt);
      sampleCounts.set(key, (sampleCounts.get(key) ?? 0) + 1);
      largest.set(key, Math.max(largest.get(key) ?? 0, amt));
      bucketDays.set(key, (bucketDays.get(key) ?? new Set<string>()).add(day));
      catTotals.set(part.cat, (catTotals.get(part.cat) ?? 0) + amt);
    }
  }

  // For each (weekday, cat) bucket, compare to that category's spending on other weekdays
  let bestBias: SpendingPattern | null = null;
  buckets.forEach((amtOnWeekday, key) => {
    const [wStr, cat] = key.split(':');
    const w = Number(wStr);
    const sample = sampleCounts.get(key) ?? 0;
    if (sample < 3 || BILL_CATS.has(cat)) return; // need enough recurrence
    // Three things bought on one Thursday are one Thursday: a habit takes weeks.
    if ((bucketDays.get(key)?.size ?? 0) < HABIT_WEEKS) return;
    // One big purchase is not a habit of that weekday.
    if ((largest.get(key) ?? 0) > amtOnWeekday / 2) return;
    const catTotal = catTotals.get(cat) ?? 0;
    const otherDaysAmt = catTotal - amtOnWeekday;
    const otherAvg = otherDaysAmt / 6;
    if (otherAvg < 1000) return;
    const ratio = amtOnWeekday / otherAvg;
    if (ratio < 1.6) return;
    if (!bestBias || (bestBias.kind === 'weekday-category' && ratio > bestBias.ratio)) {
      bestBias = {
        kind: 'weekday-category',
        weekday: w,
        cat,
        ratio,
        share: amtOnWeekday / catTotal,
        sample,
      };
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
  // Four weekends: one outing on two of them would speak for all of them.
  if (weekendDays >= 2 * HABIT_WEEKS && weekdayDays >= 5 * HABIT_WEEKS) {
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
  const biggest = [new Map<string, number>(), new Map<string, number>(), new Map<string, number>()];
  for (const t of recent) {
    const age = nowMs - new Date(t.date).getTime();
    const k = Math.min(2, Math.max(0, 2 - Math.floor(age / (30 * 86400000))));
    for (const part of expandByCategory(t)) {
      const amt = Math.abs(part.amount);
      bucket[k].set(part.cat, (bucket[k].get(part.cat) ?? 0) + amt);
      biggest[k].set(part.cat, Math.max(biggest[k].get(part.cat) ?? 0, amt));
    }
  }

  let bestTrend: SpendingPattern | null = null;
  // The first 30 days count only if they were recorded: a ledger begun inside
  // them holds a few days, and every category would seem to grow.
  const wholeWindow = firstTs - cutoff <= 7 * 86400000;
  if (wholeWindow)
    catTotals.forEach((total, cat) => {
      if (total < 30000 || BILL_CATS.has(cat)) return;
      const first = bucket[0].get(cat) ?? 0;
      const last = bucket[2].get(cat) ?? 0;
      if (first < 10000) return; // need baseline
      const deltaPct = Math.round(((last - first) / first) * 100);
      // One big purchase in the heavier month is not a trend either.
      const heavy = last > first ? 2 : 0;
      if ((biggest[heavy].get(cat) ?? 0) > Math.max(first, last) / 2) return;
      if (Math.abs(deltaPct) < 30 || Math.abs(last - first) < WORTH_SAYING) return;
      if (
        !bestTrend ||
        Math.abs(deltaPct) > Math.abs((bestTrend as { deltaPct: number }).deltaPct)
      ) {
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
  /** The account it moves through, when known. */
  acc?: string;
  /**
   * What it adds to 지출 once recorded, positive: 0 for card bills (their
   * charges were counted when made) and transfers into my own accounts (저축).
   */
  spend: number;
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
  const mainId = accounts.find((a) => a.scope === scope && a.main)?.id;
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
        acc: r.acc ?? mainId,
        spend: !r.toAcc && !isIncomeCategory(r.cat) && isSpendingCategory(r.cat) ? krw : 0,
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
          acc: l.linkedAccountId,
          spend:
            due.interest + (isSpendingCategory(principalCategory(l.scope)) ? due.principal : 0),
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
      acc: a.billingAccountId,
      spend: 0,
    });
  }

  for (const list of out.values()) list.sort((a, b) => a.amount - b.amount);
  return out;
}
