import { isRevenueCategory } from '@/lib/categories';
import { localDayKey } from '@/lib/dates';
import { expandByCategory, isExpense, isIncome, isPersonalInflow } from '@/lib/format';
import type { Transaction } from '@/lib/types';

/** Money in for the row's own ledger: personal counts 대표 보수, business counts revenue. */
export const moneyIn = (t: Transaction) =>
  (t.scope ?? 'personal') === 'personal' ? isPersonalInflow(t) : isIncome(t);

/**
 * A sale given back: a business row under a sales category, money out. It
 * lowers 매출, as the P&L has it (lib/biz-pnl.ts) — it is not a cost.
 */
export const isSaleRefund = (t: Transaction) =>
  (t.scope ?? 'personal') === 'business' &&
  t.amount < 0 &&
  !t.transferPairId &&
  isRevenueCategory(t.cat);

/** Spending of the row's own ledger (지출 / 비용): a sale given back is not. */
const isCost = (t: Transaction) => isExpense(t) && !isSaleRefund(t);

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

export type MonthlyClosing = {
  year: number;
  month: number; // 0-based
  daysInMonth: number;
  /** Money in (personal) or 매출 (business, less sales given back — below 0 when refunds won). */
  income: number;
  expense: number;
  net: number;
  /** net / income; null when there was no income, and while the month runs. */
  savingsRate: number | null;
  /** The previous month's spending — up to the same day while this month runs (asOfDay). */
  prevExpense: number;
  /** Expense change vs previous month (%), null when prev month had none. */
  expenseDeltaPct: number | null;
  /**
   * The month still running: its figures go up to this day of it (a row dated
   * later, entered ahead, is not counted yet), and last month is compared up
   * to the same day, as the stats pace card does. Null once the month is over.
   */
  asOfDay: number | null;
  loggedDays: number;
  noSpendDays: number;
  avgDailySpend: number;
  topCategories: { cat: string; amount: number; prevAmount: number; deltaPct: number | null }[];
  biggest: { merchant: string; amount: number; date: string; cat: string } | null;
  favoriteMerchant: { merchant: string; visits: number; total: number } | null;
  peakWeekday: { label: string; avg: number } | null;
  txCount: number;
};

/** 'YYYY-MM' of a month (0-based `month`; it may run past 11 or below 0). */
export function monthKeyOf(year: number, month: number): string {
  const d = new Date(year, month, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** Rows of the month `key` ('YYYY-MM'), by local day — the day key of a row is cached. */
export const rowsOfMonth = (tx: readonly Transaction[], key: string) =>
  tx.filter((t) => localDayKey(t.date).startsWith(key));

/**
 * Everything the 월말 결산 page shows, computed from raw transactions.
 * `tx` should already be scoped to the current mode. While the month runs,
 * every figure goes up to today ('N일까지'), and last month up to the same day.
 */
export function monthlyClosing(
  tx: readonly Transaction[],
  year: number,
  month: number,
  now: Date = new Date(),
): MonthlyClosing {
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const isCurrent = now.getFullYear() === year && now.getMonth() === month;
  const isFuture = new Date(year, month, 1) > now;
  const elapsedDays = isFuture ? 0 : isCurrent ? now.getDate() : daysInMonth;
  const upTo = (rows: Transaction[], day: string | null) =>
    day === null ? rows : rows.filter((t) => localDayKey(t.date) <= day);
  // While the month runs: its rows up to today, last month's up to the same
  // day (its last day at most).
  const monthTx = upTo(
    rowsOfMonth(tx, monthKeyOf(year, month)),
    isCurrent ? localDayKey(now) : null,
  );
  const prevCmp = upTo(
    rowsOfMonth(tx, monthKeyOf(year, month - 1)),
    isCurrent
      ? localDayKey(
          new Date(year, month - 1, Math.min(now.getDate(), new Date(year, month, 0).getDate())),
        )
      : null,
  );

  const expenses = monthTx.filter(isCost);
  // Personal money in counts 대표 보수 (the owner lives on it); a 대납 settlement is not
  // income. A business sale given back comes off 매출.
  const income = monthTx.reduce((s, t) => (moneyIn(t) || isSaleRefund(t) ? s + t.amount : s), 0);
  const expense = expenses.reduce((s, t) => s + Math.abs(t.amount), 0);
  const net = income - expense;
  const prevExpense = prevCmp.filter(isCost).reduce((s, t) => s + Math.abs(t.amount), 0);

  // Days: logged = any transaction; no-spend = no expense (only count days that
  // have already happened, so the current month doesn't get free no-spend days).
  const loggedSet = new Set(monthTx.map((t) => localDayKey(t.date)));
  const spendByDay = new Map<string, number>();
  for (const t of expenses) {
    const k = localDayKey(t.date);
    spendByDay.set(k, (spendByDay.get(k) ?? 0) + Math.abs(t.amount));
  }
  let noSpendDays = 0;
  for (let d = 1; d <= elapsedDays; d++) {
    if (!spendByDay.has(localDayKey(new Date(year, month, d)))) noSpendDays += 1;
  }

  // Categories (split-aware), with previous-month comparison
  const catSum = (list: Transaction[]) => {
    const m = new Map<string, number>();
    for (const t of list) {
      if (!isCost(t)) continue;
      for (const s of expandByCategory(t)) m.set(s.cat, (m.get(s.cat) ?? 0) + Math.abs(s.amount));
    }
    return m;
  };
  const cats = catSum(monthTx);
  const prevCats = catSum(prevCmp);
  const topCategories = Array.from(cats.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([cat, amount]) => {
      const prevAmount = prevCats.get(cat) ?? 0;
      return {
        cat,
        amount,
        prevAmount,
        deltaPct: prevAmount > 0 ? Math.round(((amount - prevAmount) / prevAmount) * 100) : null,
      };
    });

  // Biggest single expense
  let biggest: MonthlyClosing['biggest'] = null;
  for (const t of expenses) {
    if (!biggest || Math.abs(t.amount) > biggest.amount) {
      biggest = { merchant: t.merchant, amount: Math.abs(t.amount), date: t.date, cat: t.cat };
    }
  }

  // Most visited merchant (expenses, ignoring auto-recurring rows)
  const visits = new Map<string, { merchant: string; visits: number; total: number }>();
  for (const t of expenses) {
    if (t.recurring) continue;
    const name = t.merchant.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const v = visits.get(key) ?? { merchant: name, visits: 0, total: 0 };
    v.visits += 1;
    v.total += Math.abs(t.amount);
    visits.set(key, v);
  }
  const favoriteMerchant =
    Array.from(visits.values()).sort((a, b) => b.visits - a.visits || b.total - a.total)[0] ?? null;

  // Peak weekday by average spend per occurrence of that weekday in the month
  const wdTotal = new Array<number>(7).fill(0);
  const wdCount = new Array<number>(7).fill(0);
  for (let d = 1; d <= elapsedDays; d++) {
    const date = new Date(year, month, d);
    wdCount[date.getDay()] += 1;
    wdTotal[date.getDay()] += spendByDay.get(localDayKey(date)) ?? 0;
  }
  let peakWeekday: MonthlyClosing['peakWeekday'] = null;
  for (let w = 0; w < 7; w++) {
    if (wdCount[w] === 0) continue;
    const avg = wdTotal[w] / wdCount[w];
    if (avg > 0 && (!peakWeekday || avg > peakWeekday.avg)) {
      peakWeekday = { label: WEEKDAYS[w], avg };
    }
  }

  return {
    year,
    month,
    daysInMonth,
    income,
    expense,
    net,
    // A rate of a part-month says nothing yet: the pay comes early, the spending all month.
    savingsRate: income > 0 && !isCurrent ? net / income : null,
    prevExpense,
    expenseDeltaPct:
      prevExpense > 0 ? Math.round(((expense - prevExpense) / prevExpense) * 100) : null,
    asOfDay: isCurrent ? now.getDate() : null,
    loggedDays: loggedSet.size,
    noSpendDays,
    avgDailySpend: elapsedDays > 0 ? expense / elapsedDays : 0,
    topCategories,
    biggest,
    favoriteMerchant,
    peakWeekday,
    txCount: monthTx.length,
  };
}

/** 'YYYY-MM' for the month before `now`. */
export function previousMonthKey(now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** Parse 'YYYY-MM' → { year, month(0-based) } or null. */
export function parseMonthKey(key: string): { year: number; month: number } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  if (month < 0 || month > 11) return null;
  return { year, month };
}
