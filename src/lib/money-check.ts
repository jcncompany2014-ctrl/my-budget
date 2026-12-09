'use client';

import { isSpendable } from '@/lib/account-kinds';
import { checkableAccounts } from '@/lib/balance-check';
import { CATEGORIES, isIncomeCategory } from '@/lib/categories';
import { parseMonthKey } from '@/lib/closing';
import { localDayKey } from '@/lib/dates';
import { moneyBySelf, type SelfId } from '@/lib/five-selves';
import { fmtShort, isSpendingCategory } from '@/lib/format';
import { averageMonthlySpend, ledgerIndex, monthAgg, monthKeyOffset } from '@/lib/ledger-index';
import type { NetWorthHistory } from '@/lib/net-worth-history';
import { isFriendReceivable, ownerOwed } from '@/lib/owner-ledger';
import { type Principles, readPrinciples } from '@/lib/principles';
import { fxRateToKRW } from '@/lib/quotes';
import { isActiveAt, monthlyKRW } from '@/lib/recurring';
import { allTransactions } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { createListStore, readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { Account, Budget, RecurringItem, Scope, Transaction } from '@/lib/types';

/**
 * Monthly 돈 점검 — one record per month, frozen when the check is done (or
 * written automatically from day 8 when it was skipped, so every month keeps
 * its figures). The figures are a MoneySnapshot, built by buildMoneySnapshot.
 */

export type BudgetLine = { cat: string; limit: number; used: number };

export type MoneySnapshot = {
  v: 1;
  /** 'YYYY-MM' the figures are about. */
  ym: string;
  /** 들어온 돈: personal income plus 대표 보수 (a 대납 settlement is not income). */
  inflow: number;
  /** 쓴 돈: personal spending. */
  spent: number;
  /** 저축: money moved into savings. */
  saving: number;
  /** Days with at least one personal row, of the days of the month that had passed. */
  days: { logged: number; of: number };
  /** Personal net worth from the daily history: the close before the month and its last day. */
  netWorth: { start: number | null; end: number | null; change: number | null };
  /** 바로 쓸 돈: spendable personal bank/cash balances when the figures were taken. */
  spendable: number;
  /** 비상금 in months of spending; `estimated` when the spending average could not be trusted. */
  emergency: { months: number | null; estimated: boolean };
  /** Budget results; the line '_rest' is spending in categories without a budget of their own. */
  budgets: BudgetLine[];
  /** Active subscription-like 정기결제, a month's worth; `cancelled` — names cancelled since the month began. */
  subs: { monthly: number; count: number; cancelled: string[] };
  /** Money lent to friends and others (receivables that are not the owner's loan to the business). */
  lent: { count: number; total: number };
  /** What the business owes its owner. */
  owed: { reimburse: number; loans: number; total: number };
  /** 대납 settlements made that month. */
  settled: number;
  /** Charges at betting or crypto shops that month (다짐). */
  pledge: number;
  /** Money by self (lib/five-selves.ts); only selves with an amount. */
  selves: { id: SelfId; amount: number }[];
  /** Rows recorded from card notices that month (both ledgers). */
  notif: number;
  /** Rows of any kind that month (both ledgers). */
  rows: number;
};

export type MoneyCheck = {
  /** 'YYYY-MM' of the month the check is about. */
  id: string;
  /** When it was done (ISO). */
  doneAt: string;
  /** Written automatically because the check was skipped. */
  auto?: boolean;
  /** Balances confirmed in the check, of how many offered. */
  checked: number;
  total: number;
  /** A MoneySnapshot (read it through snapshotOf). */
  snapshot: unknown;
  /** The twice-a-year 반기 점검 (보험 · 세금 · 고정비 · 대출 · 카드 · 빌려준 돈) was done too. */
  review?: boolean;
};

/** Three years of months. */
export const KEEP_CHECKS = 36;

/** Budget key for "everything without a budget of its own". */
export const REST_KEY = '_rest';

const isCheckRecord = (c: unknown): c is MoneyCheck =>
  !!c &&
  typeof c === 'object' &&
  typeof (c as MoneyCheck).id === 'string' &&
  /^\d{4}-\d{2}$/.test((c as MoneyCheck).id);

export const useMoneyChecks = createListStore<MoneyCheck>(KEYS.moneyChecks, [], {
  validate: (data) => (Array.isArray(data) ? data.filter(isCheckRecord) : null),
});

export function readMoneyChecks(): MoneyCheck[] {
  const data = readStorageValue<unknown>(KEYS.moneyChecks, []);
  return Array.isArray(data) ? data.filter(isCheckRecord) : [];
}

export function checkFor(checks: readonly MoneyCheck[], ym: string): MoneyCheck | undefined {
  return checks.find((c) => c.id === ym);
}

/** Done by the user (an automatic record means the check was skipped). */
export const isDone = (c: MoneyCheck | undefined): boolean => !!c && !c.auto;

/** The record's figures, or null when it holds none this version can read. */
export function snapshotOf(c: MoneyCheck | undefined): MoneySnapshot | null {
  const s = c?.snapshot as Partial<MoneySnapshot> | undefined;
  if (!s || typeof s !== 'object' || s.v !== 1 || typeof s.ym !== 'string') return null;
  const objects = [s.days, s.netWorth, s.emergency, s.subs, s.lent, s.owed];
  const complete =
    objects.every((o) => !!o && typeof o === 'object') &&
    Array.isArray(s.budgets) &&
    Array.isArray(s.selves) &&
    Array.isArray(s.subs?.cancelled);
  return complete ? (s as MoneySnapshot) : null;
}

/**
 * The month a check is about: last month during the first week (its books
 * have just closed), this month after that. A valid `ym` that is not in the
 * future wins.
 */
export function checkMonthKey(now: Date = new Date(), ym?: string | null): string {
  const current = monthKeyOffset(0, now);
  if (ym && parseMonthKey(ym) && ym <= current) return ym;
  return now.getDate() <= 7 ? monthKeyOffset(-1, now) : current;
}

/** '11월', or '2025년 11월' outside the current year. */
export function monthLabel(ym: string, now: Date = new Date()): string {
  const p = parseMonthKey(ym);
  if (!p) return ym;
  return p.year === now.getFullYear() ? `${p.month + 1}월` : `${p.year}년 ${p.month + 1}월`;
}

/* ─── Pieces of the snapshot ─────────────────────────────────────────── */

const isPersonalBudget = (cat: string) =>
  cat === REST_KEY || (isSpendingCategory(cat) && CATEGORIES[cat]?.scope !== 'business');

/**
 * Budget results per line. A category's line is its own spending (splits
 * under their own categories); the '_rest' line is everything spent in
 * categories without a budget of their own.
 */
export function budgetLines(
  budgets: Readonly<Record<string, Budget>>,
  byCat: ReadonlyMap<string, number>,
): BudgetLine[] {
  const own = Object.entries(budgets).filter(
    ([cat, b]) => cat !== REST_KEY && isPersonalBudget(cat) && b?.limit > 0,
  );
  const lines: BudgetLine[] = own.map(([cat, b]) => ({
    cat,
    limit: b.limit,
    used: Math.round(byCat.get(cat) ?? 0),
  }));
  const rest = budgets[REST_KEY];
  if (rest && rest.limit > 0) {
    const covered = new Set(own.map(([cat]) => cat));
    let used = 0;
    for (const [cat, v] of byCat) if (!covered.has(cat) && cat !== REST_KEY) used += v;
    lines.push({ cat: REST_KEY, limit: rest.limit, used: Math.round(used) });
  }
  return lines;
}

export const budgetLabel = (cat: string) =>
  cat === REST_KEY ? '나머지' : (CATEGORIES[cat]?.name ?? cat);

/** What the user plans to spend a month: the spending cap, else the personal budgets' total. */
export function plannedMonthlySpend(
  principles: Pick<Principles, 'spendCap'>,
  budgets: Readonly<Record<string, Budget>>,
): number {
  if (principles.spendCap > 0) return principles.spendCap;
  let sum = 0;
  for (const [cat, b] of Object.entries(budgets)) {
    if (isPersonalBudget(cat) && b?.limit > 0) sum += b.limit;
  }
  return sum;
}

/**
 * 비상금 in months: spendable personal money ÷ average monthly spending over
 * months whose records look complete. When no month qualifies (card capture
 * was down) the user's own plan stands in and the figure is an estimate
 * (추정); with neither there is no figure ('—').
 */
export function emergencyMonths(
  spendable: number,
  avgSpend: number | null,
  planned: number,
): { months: number | null; estimated: boolean } {
  const round = (x: number) => Math.round(x * 10) / 10;
  if (avgSpend !== null && avgSpend > 0) {
    return { months: round(Math.max(0, spendable) / avgSpend), estimated: false };
  }
  if (planned > 0) return { months: round(Math.max(0, spendable) / planned), estimated: true };
  return { months: null, estimated: false };
}

/**
 * Net worth at the start and end of a month from the daily history: the last
 * value before the month (else its first day with one) and the last value in
 * it. No change is claimed from a single reading.
 */
export function netWorthChange(
  history: NetWorthHistory,
  scope: Scope,
  ym: string,
): MoneySnapshot['netWorth'] {
  const series = history[scope] ?? {};
  const first = `${ym}-01`;
  let before: string | null = null;
  const inMonth: string[] = [];
  for (const day of Object.keys(series)) {
    if (day.startsWith(ym)) inMonth.push(day);
    else if (day < first && (before === null || day > before)) before = day;
  }
  inMonth.sort();
  const end = inMonth.length > 0 ? series[inMonth[inMonth.length - 1]] : null;
  const start = before !== null ? series[before] : inMonth.length > 0 ? series[inMonth[0]] : null;
  const enough = before !== null ? inMonth.length > 0 : inMonth.length > 1;
  return {
    start: start ?? null,
    end: end ?? null,
    change: enough && start != null && end != null ? end - start : null,
  };
}

/** 구독-like 정기결제: the 구독 category, or anything a card pays or another bill carries. Savings transfers are not. */
export const isSubscriptionLike = (r: RecurringItem) =>
  !r.toAcc && (r.cat === 'subs' || r.mode === 'card' || r.mode === 'none');

const monthStart = (ym: string) => {
  const p = parseMonthKey(ym);
  return p ? new Date(p.year, p.month, 1) : new Date(Number.NaN);
};

export function subscriptionSummary(
  recurring: readonly RecurringItem[],
  ym: string,
  now: Date,
  usdKrw?: number | null,
): MoneySnapshot['subs'] {
  const since = monthStart(ym).getTime();
  let monthly = 0;
  let count = 0;
  const cancelled: string[] = [];
  for (const r of recurring) {
    if (!isSubscriptionLike(r)) continue;
    if (isActiveAt(r, now)) {
      monthly += monthlyKRW(r, usdKrw);
      count += 1;
    } else if (r.cancelledAt && Date.parse(r.cancelledAt) >= since) {
      cancelled.push(r.name);
    }
  }
  return { monthly: Math.round(monthly), count, cancelled };
}

/**
 * Betting and crypto-exchange shops — the 다짐 to stay away from them. Names
 * only, so a 코인노래방 or a 경정비 shop is not caught.
 */
export const PLEDGE_MERCHANT =
  /스포츠\s?토토|betman|베트맨|배트맨|마사회|렛츠런|경마|경륜|카지노|강원랜드|바카라|파워볼|업비트|upbit|두나무|빗썸|bithumb|코인원|coinone|코빗|korbit|고팍스|gopax|바이낸스|binance|바이비트|bybit|비트겟|bitget/i;

export type SnapshotInput = {
  ym: string;
  now: Date;
  /** The store's full array (both ledgers), so the ledger index is shared. */
  tx: readonly Transaction[];
  accounts: readonly Account[];
  recurring: readonly RecurringItem[];
  budgets: Readonly<Record<string, Budget>>;
  principles: Principles;
  history: NetWorthHistory;
  usdKrw?: number | null;
};

/** Everything the 돈 점검 shows for month `ym`, as one plain object to freeze. */
export function buildMoneySnapshot(input: SnapshotInput): MoneySnapshot {
  const { ym, now, tx, accounts, recurring, budgets, principles, history, usdKrw } = input;
  const idx = ledgerIndex(tx);
  const personal = monthAgg(idx, 'personal', ym);
  const business = monthAgg(idx, 'business', ym);

  const p = parseMonthKey(ym);
  const daysInMonth = p ? new Date(p.year, p.month + 1, 0).getDate() : 0;
  const current = monthKeyOffset(0, now);
  const of = ym < current ? daysInMonth : ym === current ? now.getDate() : 0;

  // Spending average as of the month's end (or now, for the month still running).
  const next = p ? new Date(p.year, p.month + 1, 1) : now;
  const avg = averageMonthlySpend(idx, 'personal', { today: next < now ? next : now });
  const spendable = accounts.reduce(
    (s, a) => (a.scope === 'personal' && isSpendable(a, recurring) ? s + a.balance : s),
    0,
  );

  const lentAccounts = accounts.filter(
    (a) => a.scope === 'personal' && isFriendReceivable(a) && a.balance > 0,
  );

  let settled = 0;
  let pledge = 0;
  for (const t of tx) {
    if (t.amount >= 0 || !localDayKey(t.date).startsWith(ym)) continue;
    // The outgoing leg of a 대납 settlement (the business paying me back).
    if (t.transferPairId?.startsWith('settle-')) settled += 1;
    if (PLEDGE_MERCHANT.test(t.merchant ?? '')) pledge += 1;
  }

  const owed = ownerOwed(tx, accounts);
  return {
    v: 1,
    ym,
    inflow: Math.round(personal.inflow),
    spent: Math.round(personal.expense),
    saving: Math.round(personal.saving),
    days: { logged: Math.min(personal.days, of), of },
    netWorth: netWorthChange(history, 'personal', ym),
    spendable: Math.round(spendable),
    emergency: emergencyMonths(
      spendable,
      avg?.avg ?? null,
      plannedMonthlySpend(principles, budgets),
    ),
    budgets: budgetLines(budgets, personal.byCat),
    subs: subscriptionSummary(recurring, ym, now, usdKrw),
    lent: {
      count: lentAccounts.length,
      total: Math.round(lentAccounts.reduce((s, a) => s + a.balance, 0)),
    },
    owed: {
      reimburse: Math.round(owed.reimburse),
      loans: Math.round(owed.loans),
      total: Math.round(owed.total),
    },
    settled,
    pledge,
    selves: moneyBySelf(personal.byCat, business.expense),
    notif: personal.notif + business.notif,
    rows: personal.count + business.count,
  };
}

/** Fewer than half of the month's days have a row — the month's figures are short. */
export const thinCapture = (s: Pick<MoneySnapshot, 'days'>) =>
  s.days.of > 0 && s.days.logged / s.days.of < 0.5;

export type SummaryRow = { key: string; label: string; value: string; sub?: string };

/** The summary as label/value pairs — the same lines on the check and the 결산. */
export function summaryRows(s: MoneySnapshot): SummaryRow[] {
  const won = (n: number) => `${fmtShort(n)}원`;
  const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtShort(Math.abs(n))}원`;
  const rows: SummaryRow[] = [
    { key: 'inflow', label: '들어온 돈', value: won(s.inflow), sub: '보수 포함' },
    {
      key: 'spent',
      label: '쓴 돈',
      value: won(s.spent),
      sub: thinCapture(s) ? `${s.days.logged}/${s.days.of}일 기록` : undefined,
    },
    { key: 'saving', label: '저축', value: won(s.saving) },
    {
      key: 'net',
      label: '순자산 변화',
      value: s.netWorth.change === null ? '—' : signed(s.netWorth.change),
      sub: s.netWorth.end !== null ? won(s.netWorth.end) : undefined,
    },
    {
      key: 'emergency',
      label: '비상금',
      value: s.emergency.months === null ? '—' : `${s.emergency.months.toFixed(1)}개월`,
      sub: s.emergency.estimated ? '추정' : `바로 쓸 돈 ${won(s.spendable)}`,
    },
    {
      key: 'subs',
      label: '구독',
      value: `월 ${won(s.subs.monthly)}`,
      sub: `${s.subs.count}개${s.subs.cancelled.length > 0 ? ` · 해지 ${s.subs.cancelled.length}` : ''}`,
    },
    { key: 'lent', label: '받을 돈', value: won(s.lent.total), sub: `${s.lent.count}건` },
    { key: 'owed', label: '사업이 갚을 돈', value: won(s.owed.total) },
    { key: 'settled', label: '대납 정산', value: `${s.settled}건` },
  ];
  if (s.pledge > 0) rows.push({ key: 'pledge', label: '다짐', value: `${s.pledge}건` });
  return rows;
}

/* ─── Records ─────────────────────────────────────────────────────────── */

/** `checks` with `record` in place of any record for its month, oldest dropped past `keep`. */
export function withCheck(
  checks: readonly MoneyCheck[],
  record: MoneyCheck,
  keep = KEEP_CHECKS,
): MoneyCheck[] {
  return [...checks.filter((c) => c.id !== record.id), record]
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(-keep);
}

/** From the 8th, last month without any record is due an automatic one. */
export function autoCheckDue(now: Date, checks: readonly MoneyCheck[]): string | null {
  if (now.getDate() < 8) return null;
  const ym = monthKeyOffset(-1, now);
  return checkFor(checks, ym) ? null : ym;
}

/** The automatic record for a skipped check, or null when none is due. */
export function autoCheckRecord(
  now: Date,
  checks: readonly MoneyCheck[],
  data: Omit<SnapshotInput, 'ym' | 'now'>,
): MoneyCheck | null {
  const ym = autoCheckDue(now, checks);
  if (!ym) return null;
  return {
    id: ym,
    doneAt: now.toISOString(),
    auto: true,
    checked: 0,
    total: checkableAccounts(data.accounts, data.recurring).length,
    snapshot: buildMoneySnapshot({ ...data, ym, now }),
  };
}

function withScope<T extends { scope: Scope }>(list: unknown): T[] {
  if (!Array.isArray(list)) return [];
  return (list as T[]).map((x) => (x.scope ? x : { ...x, scope: 'personal' as Scope }));
}

function readSnapshotData(): Omit<SnapshotInput, 'ym' | 'now'> {
  const raw = readStorageValue<Record<string, Budget> | null>(KEYS.budgets, {}) ?? {};
  // As useBudgets reads them: a cap on a transfer-like category is never used up.
  const budgets: Record<string, Budget> = {};
  for (const [cat, b] of Object.entries(raw)) {
    if (isSpendingCategory(cat) && b && typeof b.limit === 'number') budgets[cat] = b;
  }
  return {
    tx: allTransactions(),
    accounts: withScope<Account>(readStorageValue<unknown>(KEYS.accounts, [])),
    recurring: withScope<RecurringItem>(readStorageValue<unknown>(KEYS.recurring, [])),
    budgets,
    principles: readPrinciples(),
    history: readStorageValue<NetWorthHistory>(KEYS.netWorthHistory, {}) ?? {},
    usdKrw: fxRateToKRW('USD'),
  };
}

/**
 * Run from app maintenance: from the 8th, when last month has no record, its
 * figures are written quietly as an automatic one. Cheap when nothing is due.
 */
export function ensureMonthlySnapshot(now: Date = new Date()): void {
  if (typeof window === 'undefined') return;
  try {
    const checks = readMoneyChecks();
    if (!autoCheckDue(now, checks)) return;
    const record = autoCheckRecord(now, checks, readSnapshotData());
    if (record) writeStorageValue(KEYS.moneyChecks, withCheck(checks, record));
  } catch {
    // Never in the way of the app starting; the next launch tries again.
  }
}

/* ─── 반기 점검 ───────────────────────────────────────────────────────── */

/** The months of the twice-a-year 보험 · 세금 · 고정비 점검. */
export const isReviewMonth = (p: Pick<Principles, 'reviewMonths'>, ym: string) =>
  p.reviewMonths.includes(Number(ym.slice(5, 7)));

/** A deadline on a Saturday or Sunday moves to the Monday after. */
function rollWeekend(d: Date): Date {
  const w = d.getDay();
  if (w === 6) d.setDate(d.getDate() + 2);
  else if (w === 0) d.setDate(d.getDate() + 1);
  return d;
}

/** Next 부가세 확정신고 (1/25 · 7/25) and 종합소득세 (5/31) deadlines, weekends rolled forward. */
export function nextTaxDates(now: Date = new Date()): { vat: Date; income: Date } {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const next = (dates: [number, number][]) => {
    for (let y = now.getFullYear(); y <= now.getFullYear() + 1; y++) {
      for (const [m, d] of dates) {
        const due = rollWeekend(new Date(y, m - 1, d));
        if (due >= today) return due;
      }
    }
    return rollWeekend(new Date(now.getFullYear() + 2, dates[0][0] - 1, dates[0][1]));
  };
  return {
    vat: next([
      [1, 25],
      [7, 25],
    ]),
    income: next([[5, 31]]),
  };
}

/** A year of fixed costs: running 정기결제 other than savings transfers and income. */
export function yearlyFixedCosts(
  recurring: readonly RecurringItem[],
  now: Date,
  usdKrw?: number | null,
): { personal: number; business: number; total: number } {
  let personal = 0;
  let business = 0;
  for (const r of recurring) {
    if (r.toAcc || isIncomeCategory(r.cat) || !isActiveAt(r, now)) continue;
    const year = monthlyKRW(r, usdKrw) * 12;
    if (r.scope === 'business') business += year;
    else personal += year;
  }
  return {
    personal: Math.round(personal),
    business: Math.round(business),
    total: Math.round(personal + business),
  };
}
