'use client';

import { checkableAccounts } from '@/lib/balance-check';
import { budgetsFor, monthBudgetLines, REST_KEY, REST_NAME } from '@/lib/budgets';
import { CATEGORIES, isIncomeCategory } from '@/lib/categories';
import { parseMonthKey } from '@/lib/closing';
import { localDayKey } from '@/lib/dates';
import { emergencyFund } from '@/lib/emergency';
import { moneyBySelf, type SelfId } from '@/lib/five-selves';
import { fmtShort } from '@/lib/format';
import { ledgerIndex, monthAgg, monthKeyOffset } from '@/lib/ledger-index';
import type { NetWorthHistory } from '@/lib/net-worth-history';
import { isFriendReceivable, ownerOwed } from '@/lib/owner-ledger';
import { pledgeKeyword } from '@/lib/pledge';
import { type Principles, readPrinciples } from '@/lib/principles';
import { fxRateToKRW } from '@/lib/quotes';
import { isActiveAt, monthlyKRW } from '@/lib/recurring';
import { allTransactions } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { createListStore, readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { TaxpayerType } from '@/lib/taxpayer';
import type { Account, Budget, RecurringItem, Scope, Transaction } from '@/lib/types';
import { upcomingVatPeriod } from '@/lib/vat';

/**
 * Monthly 돈 점검 — one record per month, frozen when the check is done (or
 * written automatically from day 8 when it was skipped, so every month keeps
 * its figures). The figures are a MoneySnapshot, built by buildMoneySnapshot.
 * A month is checked once it is over; the month still running only has its
 * balances confirmed. The 반기 점검 is kept on last month's record (withReview).
 */

/** A budget line as a snapshot keeps it: lib/budgets.ts BudgetLine, `cat` being its key. */
export type SnapshotBudgetLine = { cat: string; limit: number; used: number };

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
  /**
   * 바로 쓸 돈 when the figures were taken: spendable personal bank/cash
   * balances less what personal cards owe (lib/emergency.ts).
   */
  spendable: number;
  /** 비상금 in months of spending; `estimated` when the spending average could not be trusted. */
  emergency: { months: number | null; estimated: boolean };
  /** The month's budget lines (lib/budgets.ts monthBudgetLines); '_rest' is 그 외 전부. */
  budgets: SnapshotBudgetLine[];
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

/**
 * Saved before its month was over — an earlier screen let '점검 끝' close the
 * month still running. Such a record holds part of a month: it is not the
 * month's check, and its figures are not the month's.
 */
export function savedEarly(c: Pick<MoneyCheck, 'id' | 'doneAt'>): boolean {
  const p = parseMonthKey(c.id);
  const at = typeof c.doneAt === 'string' ? Date.parse(c.doneAt) : Number.NaN;
  return !!p && Number.isFinite(at) && at < new Date(p.year, p.month + 1, 1).getTime();
}

/** Done by the user (an automatic record means the check was skipped; a part-month is not done). */
export const isDone = (c: MoneyCheck | undefined): boolean => !!c && !c.auto && !savedEarly(c);

/** The record's figures when they are the month's: done or automatic, not saved before it ended. */
export const frozenSnapshot = (c: MoneyCheck | undefined): MoneySnapshot | null =>
  c && !savedEarly(c) ? snapshotOf(c) : null;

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
 * The days of the month last month's 돈 점검 is offered: the check day
 * (principles.checkDay, 1–28) and the six after it, within the month — days
 * 1–7 with the check on the 1st.
 */
export function checkWindow(checkDay: number, now: Date): { from: number; to: number } {
  const from = Math.min(28, Math.max(1, Math.round(checkDay) || 1));
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return { from, to: Math.min(from + 6, last) };
}

/**
 * The month a check is about: last month until its check week is over (its
 * books have just closed — checkWindow of `checkDay`), this month after that.
 * A valid `ym` that is not in the future wins.
 */
export function checkMonthKey(now: Date = new Date(), ym?: string | null, checkDay = 1): string {
  const current = monthKeyOffset(0, now);
  if (ym && parseMonthKey(ym) && ym <= current) return ym;
  return now.getDate() <= checkWindow(checkDay, now).to ? monthKeyOffset(-1, now) : current;
}

/** '11월', or '2025년 11월' outside the current year. */
export function monthLabel(ym: string, now: Date = new Date()): string {
  const p = parseMonthKey(ym);
  if (!p) return ym;
  return p.year === now.getFullYear() ? `${p.month + 1}월` : `${p.year}년 ${p.month + 1}월`;
}

/* ─── Pieces of the snapshot ─────────────────────────────────────────── */

/** A budget line's name, as every screen shows it. */
export const budgetLabel = (cat: string) =>
  cat === REST_KEY ? REST_NAME : (CATEGORIES[cat]?.name ?? cat);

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

/**
 * The 구독 as of `now` — the moment the check reads them: what runs, and what
 * was cancelled since the month began (a 해지 made during the check included).
 */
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

/** Betting and crypto-exchange shops (lib/pledge.ts) — the same list home's 다짐 uses. */
export { PLEDGE_MERCHANT } from '@/lib/pledge';

export type SnapshotInput = {
  ym: string;
  now: Date;
  /**
   * When the 구독 part is taken; `now` when not given. The check screen moves
   * it to a 해지 made while it is open, so the figures include it.
   */
  subsAt?: Date;
  /** The store's full array (both ledgers), so the ledger index is shared. */
  tx: readonly Transaction[];
  accounts: readonly Account[];
  /** Both ledgers' 정기결제. */
  recurring: readonly RecurringItem[];
  /** The budgets record; only the personal lines count, whichever ledger is on screen. */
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

  // Home's 비상금, its spending average as of the month's end (or now, for the month still running).
  const next = p ? new Date(p.year, p.month + 1, 1) : now;
  const fund = emergencyFund({
    idx,
    accounts,
    recurring,
    budgets,
    principles,
    today: next < now ? next : now,
  });

  const lentAccounts = accounts.filter(
    (a) => a.scope === 'personal' && isFriendReceivable(a) && a.balance > 0,
  );

  let settled = 0;
  let pledge = 0;
  // The month's personal money-out rows, for the budget lines: a row that is
  // not money out never pays a fixed charge, so the lines match rowsOfMonth's.
  const outRows: Transaction[] = [];
  for (const t of tx) {
    if (t.amount >= 0 || !localDayKey(t.date).startsWith(ym)) continue;
    if ((t.scope ?? 'personal') === 'personal') outRows.push(t);
    // The outgoing leg of a 대납 settlement (the business paying me back).
    if (t.transferPairId?.startsWith('settle-')) settled += 1;
    // Personal rows only, as home's 다짐 row counts them.
    if (pledgeKeyword(t)) pledge += 1;
  }
  const { lines } = monthBudgetLines({
    budgets,
    scope: 'personal',
    ym,
    byCat: personal.byCat,
    rows: outRows,
    items: recurring,
    usdKrw,
  });

  const owed = ownerOwed(tx, accounts);
  return {
    v: 1,
    ym,
    inflow: Math.round(personal.inflow),
    spent: Math.round(personal.expense),
    saving: Math.round(personal.saving),
    days: { logged: Math.min(personal.days, of), of },
    netWorth: netWorthChange(history, 'personal', ym),
    spendable: Math.round(fund.spendable),
    emergency: { months: fund.months, estimated: fund.months !== null && fund.estimated },
    budgets: lines.map((l) => ({ cat: l.key, limit: l.limit, used: Math.round(l.used) })),
    subs: subscriptionSummary(recurring, ym, input.subsAt ?? now, usdKrw),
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
    // Friends only, as home's row and /receivables say it; 받을 돈 on 자산 also counts the business.
    { key: 'lent', label: '빌려준 돈', value: won(s.lent.total), sub: `${s.lent.count}건` },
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

/**
 * A month before last month, checked late: the figures read off balances
 * (바로 쓸 돈, 비상금, 구독, 빌려준 돈, 사업이 갚을 돈) stay as `stored` kept
 * them — today's balances say nothing about that month. The ledger's figures
 * are counted again.
 */
export function pastMonthSnapshot(live: MoneySnapshot, stored: MoneySnapshot): MoneySnapshot {
  return {
    ...live,
    spendable: stored.spendable,
    emergency: stored.emergency,
    subs: stored.subs,
    lent: stored.lent,
    owed: stored.owed,
  };
}

/** Whether month `ym` has a row in either ledger. */
function hasRows(tx: readonly Transaction[], ym: string): boolean {
  const idx = ledgerIndex(tx);
  return monthAgg(idx, 'personal', ym).count + monthAgg(idx, 'business', ym).count > 0;
}

/**
 * From the 8th, last month is due an automatic record when it has none, or
 * only one saved before the month was over (its figures are a part-month).
 */
export function autoCheckDue(now: Date, checks: readonly MoneyCheck[]): string | null {
  if (now.getDate() < 8) return null;
  const ym = monthKeyOffset(-1, now);
  const c = checkFor(checks, ym);
  return !c || savedEarly(c) ? ym : null;
}

/**
 * The automatic record for a skipped check, or null when none is due — or
 * when the month has no row at all (a new install has nothing to keep). A
 * 반기 점검 marked on the record it replaces stays marked.
 */
export function autoCheckRecord(
  now: Date,
  checks: readonly MoneyCheck[],
  data: Omit<SnapshotInput, 'ym' | 'now'>,
): MoneyCheck | null {
  const ym = autoCheckDue(now, checks);
  if (!ym || !hasRows(data.tx, ym)) return null;
  return {
    id: ym,
    doneAt: now.toISOString(),
    auto: true,
    checked: 0,
    total: checkableAccounts(data.accounts, data.recurring).length,
    snapshot: buildMoneySnapshot({ ...data, ym, now }),
    ...(checkFor(checks, ym)?.review ? { review: true } : {}),
  };
}

function withScope<T extends { scope: Scope }>(list: unknown): T[] {
  if (!Array.isArray(list)) return [];
  return (list as T[]).map((x) => (x.scope ? x : { ...x, scope: 'personal' as Scope }));
}

function readSnapshotData(): Omit<SnapshotInput, 'ym' | 'now'> {
  const raw = readStorageValue<Record<string, Budget> | null>(KEYS.budgets, {}) ?? {};
  return {
    tx: allTransactions(),
    accounts: withScope<Account>(readStorageValue<unknown>(KEYS.accounts, [])),
    recurring: withScope<RecurringItem>(readStorageValue<unknown>(KEYS.recurring, [])),
    // As the check screen reads them (useLedgerBudgets('personal')).
    budgets: budgetsFor(raw, 'personal'),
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
    const ym = autoCheckDue(now, checks);
    // Nothing recorded that month: no record, and nothing else read.
    if (!ym || !hasRows(allTransactions(), ym)) return;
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

/**
 * Whether this half's 반기 점검 is done, as of `now`: marked on this month's
 * or last month's record, or on any record during this month.
 */
export function reviewDone(checks: readonly MoneyCheck[], now: Date): boolean {
  const ym = monthKeyOffset(0, now);
  const lastYm = monthKeyOffset(-1, now);
  return checks.some((c) => {
    if (c.review !== true) return false;
    if (c.id === ym || c.id === lastYm) return true;
    return typeof c.doneAt === 'string' && localDayKey(c.doneAt).slice(0, 7) === ym;
  });
}

/**
 * `checks` with the 반기 점검 marked done. It is kept on last month's record:
 * that month is over, so the review never needs '점검 끝' and never closes the
 * month still running. Without a record for last month, its automatic record
 * is written now and carries the mark.
 */
export function withReview(
  checks: readonly MoneyCheck[],
  now: Date,
  data: Omit<SnapshotInput, 'ym' | 'now'>,
): MoneyCheck[] {
  const ym = monthKeyOffset(-1, now);
  const c = checkFor(checks, ym);
  if (c) return withCheck(checks, { ...c, review: true });
  return withCheck(checks, {
    id: ym,
    doneAt: now.toISOString(),
    auto: true,
    checked: 0,
    total: checkableAccounts(data.accounts, data.recurring).length,
    snapshot: buildMoneySnapshot({ ...data, ym, now }),
    review: true,
  });
}

/** A deadline on a Saturday or Sunday moves to the Monday after. */
function rollWeekend(d: Date): Date {
  const w = d.getDay();
  if (w === 6) d.setDate(d.getDate() + 2);
  else if (w === 0) d.setDate(d.getDate() + 1);
  return d;
}

/**
 * Next 부가세 확정신고 (일반: 1/25 · 7/25; 간이: 1/25 only — its 7/25 is a
 * 예정부과) and 종합소득세 (5/31) deadlines, weekends rolled forward.
 */
export function nextTaxDates(
  now: Date = new Date(),
  taxpayer: TaxpayerType = 'general',
): { vat: Date; income: Date } {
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
  const vat = upcomingVatPeriod(now, taxpayer).due;
  return {
    vat: new Date(vat.getFullYear(), vat.getMonth(), vat.getDate()),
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
