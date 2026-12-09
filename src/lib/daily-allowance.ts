import { CATEGORIES } from '@/lib/categories';
import { isSpendingCategory } from '@/lib/format';
import { chargeKRW, isActiveAt, nextOccurrence, occurrenceIn, runsInMonth } from '@/lib/recurring';
import type { Budget, RecurringItem } from '@/lib/types';

/**
 * The home budget card: what each budget has used, what fixed charges are
 * still to come, and "오늘 쓸 수 있는 돈".
 */

/** Pseudo budget key '그 외 전부': spending in every category that has no budget of its own. */
export const REST = '_rest';

/**
 * Not taken in by '그 외 전부': a loan instalment is a commitment made long ago,
 * not spending a monthly budget can cap (비상금 counts it as a fixed cost).
 */
const REST_EXCLUDED = new Set(['loan_payment', 'loan_principal']);

const isPersonalCategory = (id: string) => {
  const c = CATEGORIES[id];
  return c ? c.scope === 'personal' : !id.startsWith('biz_');
};

/** Personal spending that a '그 외 전부' budget covers when the category has no budget of its own. */
export const coveredByRest = (cat: string) =>
  isSpendingCategory(cat) && !REST_EXCLUDED.has(cat) && isPersonalCategory(cat);

/** The personal budgets (and '그 외 전부') out of the budgets record, limits above zero only. */
export function personalBudgets(budgets: Readonly<Record<string, Budget>>): Record<string, Budget> {
  const out: Record<string, Budget> = {};
  for (const [key, b] of Object.entries(budgets)) {
    if (!b || !(b.limit > 0)) continue;
    if (key === REST || (isPersonalCategory(key) && isSpendingCategory(key))) out[key] = b;
  }
  return out;
}

/** Whether spending in `cat` counts against one of `budgets`. */
export const isBudgeted = (cat: string, budgets: Readonly<Record<string, Budget>>) =>
  !!budgets[cat] || (!!budgets[REST] && coveredByRest(cat));

/**
 * What each budget has used: its own category's spending, and for '그 외 전부'
 * everything it covers. `byCat` is spending per category (splits expanded).
 */
export function budgetUse(
  budgets: Readonly<Record<string, Budget>>,
  byCat: ReadonlyMap<string, number>,
): Map<string, number> {
  const used = new Map<string, number>();
  let rest = 0;
  for (const [cat, amount] of byCat) {
    if (budgets[cat]) used.set(cat, (used.get(cat) ?? 0) + amount);
    else if (coveredByRest(cat)) rest += amount;
  }
  for (const key of Object.keys(budgets)) {
    if (key === REST) used.set(REST, rest);
    else if (!used.has(key)) used.set(key, 0);
  }
  return used;
}

export type BudgetLine = { key: string; used: number; limit: number; over: boolean };

/**
 * Up to `max` budget lines for the home card: own budgets largest first and
 * '그 외 전부' last. When they don't all fit, the ones closest to (or past)
 * their limit are kept. Totals cover every budget, shown or not.
 */
export function budgetLines(
  budgets: Readonly<Record<string, Budget>>,
  byCat: ReadonlyMap<string, number>,
  max = 5,
): { lines: BudgetLine[]; used: number; limit: number } {
  const use = budgetUse(budgets, byCat);
  const all: BudgetLine[] = Object.entries(budgets).map(([key, b]) => {
    const used = use.get(key) ?? 0;
    return { key, used, limit: b.limit, over: used > b.limit };
  });
  const rest = all.find((l) => l.key === REST);
  const own = all.filter((l) => l.key !== REST);
  const slots = Math.max(0, max - (rest ? 1 : 0));
  const kept =
    own.length <= slots
      ? [...own]
      : [...own].sort((a, b) => b.used / b.limit - a.used / a.limit).slice(0, slots);
  kept.sort((a, b) => b.limit - a.limit);
  return {
    lines: rest && max > 0 ? [...kept, rest] : kept,
    used: all.reduce((s, l) => s + l.used, 0),
    limit: all.reduce((s, l) => s + l.limit, 0),
  };
}

/**
 * This month's 정기결제 in budgeted categories, for the daily allowance:
 * - `reserved`: not charged yet — today's counts until it is posted.
 * - `chargedToday`: posted earlier today. It was set aside when the day began
 *   and is now part of today's spending, so it must not read as overspending.
 * Bundled items (mode 'none') are never charged on their own; transfers (적금)
 * are not spending.
 */
export function fixedCosts(
  recurring: readonly RecurringItem[],
  budgets: Readonly<Record<string, Budget>>,
  today: Date,
  usdKrw?: number | null,
): { reserved: number; chargedToday: number } {
  const y = today.getFullYear();
  const m = today.getMonth();
  const dayStart = new Date(y, m, today.getDate()).getTime();
  const dayEnd = new Date(y, m, today.getDate() + 1).getTime();
  let reserved = 0;
  let chargedToday = 0;
  for (const r of recurring) {
    if (r.scope !== 'personal' || r.toAcc || (r.mode ?? 'post') === 'none') continue;
    if (!isBudgeted(r.cat, budgets)) continue;
    const next = nextOccurrence(r, today);
    if (next && next.getFullYear() === y && next.getMonth() === m) {
      reserved += chargeKRW(r, usdKrw);
      continue;
    }
    if (!runsInMonth(r, m) || !r.postedThrough) continue;
    const occ = occurrenceIn(r.day, y, m);
    const t = occ.getTime();
    if (t >= dayStart && t < dayEnd && isActiveAt(r, occ) && Date.parse(r.postedThrough) >= t) {
      chargedToday += chargeKRW(r, usdKrw);
    }
  }
  return { reserved, chargedToday };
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
 * Only categories that have a budget count — same scope as the home budget card.
 */
export function dailyAllowance(input: {
  budgetTotal: number;
  /** Spent this month in budgeted categories, before today. */
  spentBeforeToday: number;
  /** Spent today in budgeted categories. */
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
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const daysLeft = daysInMonth - now.getDate() + 1; // including today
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
