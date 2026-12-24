import { isFixedCost } from '@/lib/budgets';
import { localDayKey } from '@/lib/dates';
import { chargeKRW, isActiveAt, modeOf, occurrenceIn, runsInMonth } from '@/lib/recurring';
import type { RecurringItem, Transaction } from '@/lib/types';

/**
 * "오늘 쓸 수 있는 돈" on the home budget card. The budget lines themselves
 * come from lib/budgets.ts (monthBudgetLines), the same ones every screen shows.
 */

/**
 * This month's personal 정기결제 that will use up a budget line, for the
 * daily allowance. Only items whose category has a line of its own (`own`)
 * count: a charge under '그 외 전부' is planned as 고정 and left out of that
 * line, so setting it aside as well would count it twice.
 * - `reserved`: not posted yet — set aside until it is: today's and later
 *   ones, and a card-paid one whose day has passed until its row arrives (its
 *   cursor `postedThrough` moves then, or three days on). Bundled items
 *   (mode 'none') never are.
 * - `chargedToday`: paid by a row dated today. It was set aside when the day
 *   began and is now part of today's spending, so it must not read as
 *   overspending.
 * `paid` is matchFixed(…).paid for the month; amounts are chargeKRW (dollar
 * items at `usdKrw`).
 */
export function fixedCosts(args: {
  items: readonly RecurringItem[];
  /** Category ids with a budget line of their own. */
  own: ReadonlySet<string>;
  paid: ReadonlyMap<string, Transaction>;
  today: Date;
  usdKrw?: number | null;
}): { reserved: number; chargedToday: number } {
  const { items, own, paid, today, usdKrw } = args;
  const y = today.getFullYear();
  const m = today.getMonth();
  const startOfToday = new Date(y, m, today.getDate()).getTime();
  const day = localDayKey(today);
  let reserved = 0;
  let chargedToday = 0;
  for (const r of items) {
    if (r.scope !== 'personal' || !isFixedCost(r) || !own.has(r.cat)) continue;
    const mode = modeOf(r);
    if (mode === 'none' || !runsInMonth(r, m)) continue;
    const occ = occurrenceIn(r.day, y, m);
    if (!isActiveAt(r, occ)) continue;
    const amount = chargeKRW(r, usdKrw);
    if (!(amount > 0)) continue;
    const row = paid.get(r.id);
    if (row) {
      if (localDayKey(row.date) === day) chargedToday += amount;
      continue;
    }
    const at = occ.getTime();
    const cursor = r.postedThrough ? Date.parse(r.postedThrough) : Number.NaN;
    // Settled: posted, found on the card, or given up on three days after its day.
    if (cursor >= at) continue;
    // Today's or later: still to come. A card charge already due waits for its
    // row — the cursor says it has not come; without a cursor nothing says so.
    if (at >= startOfToday || (mode === 'card' && Number.isFinite(cursor))) reserved += amount;
  }
  return { reserved, chargedToday };
}

/** The days left in the month of `now`, today included — every 'N일 남음' reads this. */
export function daysLeftInMonth(now: Date = new Date()): number {
  return new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() - now.getDate() + 1;
}

/**
 * "오늘 쓸 수 있는 돈" — Toss / 하루가계부-style daily allowance.
 *
 * The allowance is fixed at the START of today: what's left of the monthly
 * budget (excluding today's spending, and after setting aside the fixed
 * charges still to come this month) divided evenly across the remaining days
 * including today. Spending during the day then eats into that fixed number, so
 * the figure doesn't jump around every time you log a coffee — or when a 정기결제
 * that was set aside is posted.
 *
 * Every amount is what the budget lines count (lib/budgets.ts budgetLines).
 */
export function dailyAllowance(input: {
  budgetTotal: number;
  /** Used by the budget lines this month, before today. */
  spentBeforeToday: number;
  /** Used by the budget lines today. */
  spentToday: number;
  /** Fixed charges in budgeted categories still to come this month (today's until charged). */
  reserved?: number;
  /** Fixed charges posted earlier today — part of `spentToday`, set aside when the day began. */
  chargedToday?: number;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const reserved = Math.max(0, input.reserved ?? 0);
  const chargedToday = Math.max(0, input.chargedToday ?? 0);
  const daysLeft = daysLeftInMonth(now);
  const remainingAtStartOfDay =
    input.budgetTotal - input.spentBeforeToday - reserved - chargedToday;
  const todayAllowance =
    remainingAtStartOfDay > 0 ? Math.floor(remainingAtStartOfDay / daysLeft) : 0;
  const todayLeft = todayAllowance - Math.max(0, input.spentToday - chargedToday);
  return {
    todayAllowance,
    todayLeft,
    daysLeft,
    /** Monthly budget already exhausted before today started. */
    exhausted: remainingAtStartOfDay <= 0,
    /** Fixed charges set aside before dividing (고정비 … 빼고). */
    setAside: reserved + chargedToday,
  };
}

/** Closer than this to an even pace is "on it": a coffee either way says nothing. */
const PACE_SLACK = 10_000;

/**
 * The month's budget against an even daily pace, as of the end of today:
 * where the "오늘" mark sits on the bar, and how much less (+) or more (−)
 * than that has been used.
 */
export function budgetPace(used: number, limit: number, now: Date = new Date()) {
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const mark = now.getDate() / days;
  const ahead = Math.round(limit * mark - used);
  return {
    /** 0–1, where today falls in the month. */
    mark,
    ahead,
    state: Math.abs(ahead) < PACE_SLACK ? 'even' : ahead > 0 ? 'under' : 'over',
  } as const;
}
