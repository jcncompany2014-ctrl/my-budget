import { localDayKey } from '@/lib/dates';
import { type Flow, flowOf } from '@/lib/flow';
import type { Transaction } from '@/lib/types';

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

  // One rule for what a row does to the month (lib/flow.ts): a refund lowers what it
  // came back from, 대표 보수 is money in, a 대납 settlement is neither.
  const flows = monthTx.map((t) => [t, flowOf(t)] as const);
  const spent = flows.reduce((s, [, f]) => s + f.spend, 0);
  const cameIn = flows.reduce((s, [, f]) => s + f.income, 0);
  // A personal month that got back more than it spent: the rest is money in (ledger index).
  const over = spent < 0 && (monthTx[0]?.scope ?? 'personal') === 'personal' ? -spent : 0;
  const expense = spent + over;
  const income = cameIn + over;
  const net = income - expense;
  const prevFlows = prevCmp.map(flowOf);
  const prevExpense = Math.max(
    0,
    prevFlows.reduce((s, f) => s + f.spend, 0),
  );
  const expenses = flows.flatMap(([t, f]) => (f.spend > 0 ? [t] : []));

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
  const catSum = (list: readonly Flow[]) => {
    const m = new Map<string, number>();
    for (const f of list) for (const p of f.parts) m.set(p.cat, (m.get(p.cat) ?? 0) + p.amount);
    return m;
  };
  const cats = catSum(flows.map(([, f]) => f));
  const prevCats = catSum(prevFlows);
  const topCategories = Array.from(cats.entries())
    .filter(([, v]) => v > 0)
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
