'use client';

import { useMemo } from 'react';
import { useMode } from '@/components/ModeProvider';
import { findBrand } from '@/lib/brands';
import { CATEGORIES } from '@/lib/categories';
import { localDayKey } from '@/lib/dates';
import { expandByCategory, isExpense, isSpendingCategory } from '@/lib/format';
import { ledgerIndex, monthAgg } from '@/lib/ledger-index';
import { isPaymentMonth, loanPayment, useLoans } from '@/lib/loans';
import { fxRateToKRW } from '@/lib/quotes';
import {
  chargeKRW,
  isActiveAt,
  monthlyKRW,
  occurrenceIn,
  runsInMonth,
  useAllRecurring,
} from '@/lib/recurring';
import { sameCharge, sameMerchant } from '@/lib/same-charge';
import { useAllTransactions } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { createRecordStore, readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { Budget, Loan, RecurringItem, Scope, Transaction } from '@/lib/types';

/**
 * Monthly limits per category, one set per ledger, stored together in one
 * record keyed by category id. The personal ledger has one more key, '_rest'
 * (그 외 전부): a single limit for every spending category without a budget
 * of its own — the user's own plan ended in "기타 20만", not in a list of
 * twelve small caps.
 */

/** Personal pseudo-key: one limit for every spending category without a budget of its own. */
export const REST_KEY = '_rest';
export const REST_NAME = '그 외 전부';

/** The plan the user wrote down before this app: 식비 50 · 데이트 50 · 통신 10 · 기타(그 외) 20. */
export const OLD_PLAN: Readonly<Record<string, number>> = Object.freeze({
  food: 500_000,
  date: 500_000,
  telecom: 100_000,
  [REST_KEY]: 200_000,
});

export type BudgetLine = {
  /** Category id, or REST_KEY. */
  key: string;
  name: string;
  limit: number;
  /** Spent this month, positive. */
  used: number;
};

const validLimit = (b: Budget | undefined): b is Budget =>
  !!b && typeof b.limit === 'number' && Number.isFinite(b.limit) && b.limit > 0;

/** Whether `key` can carry a budget in this ledger. */
export function isBudgetKey(key: string, scope: Scope): boolean {
  if (key === REST_KEY) return scope === 'personal';
  const c = CATEGORIES[key];
  return !!c && c.scope === scope && c.kind !== 'income' && isSpendingCategory(key);
}

/** One ledger's budgets out of the stored record (malformed limits dropped). */
export function budgetsFor(
  data: Readonly<Record<string, Budget>>,
  scope: Scope,
): Record<string, Budget> {
  const out: Record<string, Budget> = {};
  if (!data || typeof data !== 'object') return out;
  for (const [key, b] of Object.entries(data)) {
    if (isBudgetKey(key, scope) && validLimit(b)) out[key] = b;
  }
  return out;
}

// Category declaration order: the same order every list of categories uses.
const ORDER = new Map(Object.keys(CATEGORIES).map((id, i) => [id, i]));

/**
 * A ledger's budget lines for one month, in category order with '그 외 전부'
 * last. `byCat` is the month's spending per category (monthAgg(…).byCat).
 * '그 외 전부' counts the spending of every category that has no line of its
 * own, less `fixed` — charges already planned as 고정 (정기결제, 대출) — so a
 * car payment or a subscription does not use up the money left for the rest.
 */
export function budgetLines(
  budgets: Readonly<Record<string, Budget>>,
  byCat: ReadonlyMap<string, number>,
  scope: Scope,
  fixed?: ReadonlyMap<string, number>,
): BudgetLine[] {
  const own = budgetsFor(budgets, scope);
  const keys = Object.keys(own)
    .filter((k) => k !== REST_KEY)
    .sort((a, b) => (ORDER.get(a) ?? 0) - (ORDER.get(b) ?? 0));
  const spent = (cat: string) => {
    const v = byCat.get(cat) ?? 0;
    return Number.isFinite(v) && v > 0 ? v : 0;
  };
  const lines: BudgetLine[] = keys.map((key) => ({
    key,
    name: CATEGORIES[key]?.name ?? key,
    limit: own[key].limit,
    used: spent(key),
  }));
  const rest = own[REST_KEY];
  if (rest) {
    let used = 0;
    for (const cat of byCat.keys()) {
      if (own[cat] || !isSpendingCategory(cat)) continue;
      const planned = fixed?.get(cat) ?? 0;
      used += Math.max(0, spent(cat) - (Number.isFinite(planned) ? planned : 0));
    }
    lines.push({ key: REST_KEY, name: REST_NAME, limit: rest.limit, used });
  }
  return lines;
}

/**
 * Sum of limits — of budget lines, or of a stored budgets record (only the
 * given ledger's keys when `scope` is passed).
 */
export function budgetTotal(
  src: readonly BudgetLine[] | Readonly<Record<string, Budget>>,
  scope?: Scope,
): number {
  if (Array.isArray(src)) {
    return (src as readonly BudgetLine[]).reduce(
      (s, l) => s + (Number.isFinite(l.limit) && l.limit > 0 ? l.limit : 0),
      0,
    );
  }
  let sum = 0;
  for (const [key, b] of Object.entries(src as Record<string, Budget>)) {
    if (!validLimit(b)) continue;
    if (scope && !isBudgetKey(key, scope)) continue;
    sum += b.limit;
  }
  return sum;
}

/** What the lines have used. */
export const budgetUsed = (lines: readonly BudgetLine[]) => lines.reduce((s, l) => s + l.used, 0);

// ─── The month's plan ───

/** 'YYYY-MM' → [year, month index]; the current month when malformed. */
export function parseYm(ym: string): [number, number] {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) {
    const now = new Date();
    return [now.getFullYear(), now.getMonth()];
  }
  return [y, m - 1];
}

/** A 정기결제 that is spending: not money moved to my own account, not income, not a transfer. */
export const isFixedCost = (r: Pick<RecurringItem, 'toAcc' | 'cat'>) =>
  !r.toAcc && CATEGORIES[r.cat]?.kind !== 'income' && isSpendingCategory(r.cat);

/** Still running in that month: not cancelled or ended before its day there. */
export const activeIn = (r: RecurringItem, y: number, m: number) =>
  isActiveAt(r, occurrenceIn(r.day, y, m));

const finite = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

export type LoanCharge = {
  loan: Loan;
  /** Day of the month it posts. */
  day: number;
  /** What leaves: interest and principal in the personal ledger, the interest in the business one. */
  amount: number;
  /** The rows the app posts for it that month. */
  rowIds: [string, string];
};

/**
 * Payments of auto-paid loans that fall in the month — the ones the app posts
 * itself (auto payment on, an account and a payment day set, money still owed).
 */
export function loanCharges(loans: readonly Loan[], scope: Scope, ym: string): LoanCharge[] {
  const [y, m] = parseYm(ym);
  const last = new Date(y, m + 1, 0).getDate();
  const out: LoanCharge[] = [];
  for (const l of loans) {
    if (l.scope !== scope || !l.autoPayment || !l.linkedAccountId || !l.paymentDay) continue;
    if (!(l.remaining > 0) || !isPaymentMonth(l, y, m)) continue;
    const day = Math.min(Math.max(1, l.paymentDay), last);
    const due = new Date(y, m, day, 9);
    const key = localDayKey(due);
    if (l.startDate && key < l.startDate.slice(0, 10)) continue;
    if (l.dueDate && key > l.dueDate.slice(0, 10)) continue;
    const p = loanPayment(l, due);
    const amount = Math.round(
      finite(p.interest) + (scope === 'personal' ? finite(p.principal) : 0),
    );
    if (amount <= 0) continue;
    const id = `loan-${y}-${m}-${l.id}`;
    out.push({ loan: l, day, amount, rowIds: [id, `${id}-p`] });
  }
  return out;
}

export type MonthPlan = {
  /** 쓰는 돈: the budget lines' limits. */
  spend: number;
  /** 고정: 정기결제 (and auto-paid loan payments) not already capped by a line of their own. */
  fixed: number;
  /** 저축: 정기결제 that move money into my own accounts (적금 · 청약 · 공제). */
  saving: number;
  total: number;
};

/**
 * 한 달 계획 = 쓰는 돈 + 고정 + 저축. A yearly or dollar-priced item counts
 * its monthly share in won; an item whose category has a budget line of its
 * own is planned there, not counted twice. An auto-paid loan counts what it
 * takes in a month it pays — the whole instalment in the personal ledger,
 * where it is spending, only the interest in the business one.
 */
export function monthPlan(args: {
  budgets: Readonly<Record<string, Budget>>;
  scope: Scope;
  ym: string;
  items: readonly RecurringItem[];
  loans?: readonly Loan[];
  usdKrw?: number | null;
}): MonthPlan {
  const { budgets, scope, ym, items, loans = [], usdKrw } = args;
  const own = budgetsFor(budgets, scope);
  const spend = budgetTotal(own);
  const [y, m] = parseYm(ym);
  let fixed = 0;
  let saving = 0;
  for (const r of items) {
    if (r.scope !== scope || !activeIn(r, y, m)) continue;
    const amt = finite(monthlyKRW(r, usdKrw));
    if (r.toAcc) saving += amt;
    else if (isFixedCost(r) && !own[r.cat]) fixed += amt;
  }
  for (const c of loanCharges(loans, scope, ym)) fixed += c.amount;
  fixed = Math.round(fixed);
  saving = Math.round(saving);
  return { spend, fixed, saving, total: spend + fixed + saving };
}

// ─── Which of the month's charges were fixed ───

/** Rows of one ledger recorded in 'YYYY-MM' (local days). */
export function rowsOfMonth(tx: readonly Transaction[], scope: Scope, ym: string): Transaction[] {
  const out: Transaction[] = [];
  for (const t of tx) {
    if ((t.scope ?? 'personal') !== scope) continue;
    if (localDayKey(t.date).startsWith(ym)) out.push(t);
  }
  return out;
}

export type FixedMatch = {
  /** Spending that paid fixed charges, by category (splits under their own categories). */
  byCat: Map<string, number>;
  /** 정기결제 id → the row that paid it this month. */
  paid: Map<string, Transaction>;
};

// The generator's ids: `recur-<year>-<month index>-<item id>`, the deposit leg ending in '-in'.
const RECUR_ID = /^recur-\d{4}-\d{1,2}-(.+)$/;

/** A card charge of a 정기결제 drifts with the exchange rate and the bill, not by more than this. */
const closeTo = (amount: number, expected: number) =>
  Math.abs(amount - expected) <= Math.max(1_000, expected * 0.2);

/**
 * The month's fixed charges: rows the app posted itself (정기결제 · 대출 ·
 * 급여, flagged `recurring`), and card or typed rows that pay a 정기결제 at
 * about its amount — first rows named like an item (same shop or brand), then
 * rows only filed under its category, the closest amount winning. Each item
 * is paid by one row at most and each row pays one item.
 */
export function matchFixed(
  rows: readonly Transaction[],
  items: readonly RecurringItem[],
  ym: string,
  usdKrw?: number | null,
): FixedMatch {
  const byCat = new Map<string, number>();
  const paid = new Map<string, Transaction>();
  const taken = new Set<string>();
  const known = new Set(items.map((r) => r.id));
  const count = (t: Transaction) => {
    if (!isExpense(t)) return;
    for (const part of expandByCategory(t)) {
      byCat.set(part.cat, (byCat.get(part.cat) ?? 0) + Math.abs(part.amount));
    }
  };

  for (const t of rows) {
    if (!t.recurring) continue;
    taken.add(t.id);
    count(t);
    const id = RECUR_ID.exec(t.id)?.[1];
    if (id && t.amount < 0 && known.has(id)) paid.set(id, t);
  }

  const [y, m] = parseYm(ym);
  const open = items
    .filter(
      (r) =>
        !paid.has(r.id) &&
        !r.toAcc &&
        (r.mode ?? 'post') !== 'none' &&
        runsInMonth(r, m) &&
        activeIn(r, y, m),
    )
    .map((r) => ({ r, expected: chargeKRW(r, usdKrw), brand: findBrand(r.name)?.id }));
  const candidates = rows.filter((t) => !taken.has(t.id) && isExpense(t));

  // Two passes, so an item only filed alike never takes the row that names another item.
  for (const byName of [true, false]) {
    for (const { r, expected, brand } of open) {
      if (paid.has(r.id)) continue;
      let best: Transaction | null = null;
      let gap = Number.POSITIVE_INFINITY;
      for (const t of candidates) {
        if (taken.has(t.id)) continue;
        const g = Math.abs(-t.amount - expected);
        if (g >= gap || !closeTo(-t.amount, expected)) continue;
        const named =
          sameMerchant(t.merchant, r.name) || (!!brand && findBrand(t.merchant)?.id === brand);
        if (byName ? !named : !sameCharge(t, { merchant: r.name, cat: r.cat })) continue;
        best = t;
        gap = g;
      }
      if (!best) continue;
      taken.add(best.id);
      paid.set(r.id, best);
      count(best);
    }
  }
  return { byCat, paid };
}

/**
 * 나간 돈 of a month, to hold against the plan: spending, money moved into
 * savings ('saving' rows), and 정기결제 into my own accounts filed under
 * another category (a transfer leg, so not spending — but planned as 저축).
 */
export function monthOut(
  agg: { expense: number; saving: number },
  items: readonly RecurringItem[],
  paid: ReadonlyMap<string, Transaction>,
): number {
  let out = agg.expense + agg.saving;
  for (const r of items) {
    if (!r.toAcc) continue;
    const row = paid.get(r.id);
    if (row && row.amount < 0 && row.cat !== 'saving') out += -row.amount;
  }
  return out;
}

// ─── Store ───

const useBudgetsRecord = createRecordStore<Budget>(KEYS.budgets);

/**
 * The current ledger's budgets: its own categories' limits, plus '그 외 전부'
 * in the personal ledger.
 */
export function useBudgets() {
  const { data, ready, set: setRaw, remove } = useBudgetsRecord();
  const { mode } = useMode();
  const budgets = useMemo(() => budgetsFor(data, mode), [data, mode]);
  // Existing call sites use `set(catId, limit)` rather than (key, value).
  const set = (catId: string, limit: number) => setRaw(catId, { limit });
  return { budgets, ready, set, remove };
}

/**
 * Writes several limits in one go — a limit of 0 or less (or null) removes
 * the key — and returns the patch that puts back what was there, for undo.
 */
export function writeBudgets(
  patch: Readonly<Record<string, number | null>>,
): Record<string, number | null> {
  const raw = readStorageValue<unknown>(KEYS.budgets, {});
  const cur =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, Budget>) : {};
  const next: Record<string, Budget> = { ...cur };
  const undo: Record<string, number | null> = {};
  for (const [key, limit] of Object.entries(patch)) {
    undo[key] = validLimit(cur[key]) ? cur[key].limit : null;
    if (limit === null || !Number.isFinite(limit) || limit <= 0) delete next[key];
    else next[key] = { limit: Math.round(limit) };
  }
  writeStorageValue(KEYS.budgets, next);
  return undo;
}

/**
 * Everything a month's budget screen shows for one ledger: the lines, the
 * plan, what went out, and which 정기결제 were paid. Memoized on the stores'
 * arrays; the month's rows are found once per ledger change.
 */
export function useMonthBudget(scope: Scope, ym: string) {
  const { data, ready } = useBudgetsRecord();
  const { tx } = useAllTransactions();
  const { items: allItems } = useAllRecurring();
  const { items: allLoans } = useLoans();
  // The cached rate, read without subscribing: a quote tick need not redraw budgets.
  const usdKrw = fxRateToKRW('USD');

  const budgets = useMemo(() => budgetsFor(data, scope), [data, scope]);
  const items = useMemo(() => allItems.filter((r) => r.scope === scope), [allItems, scope]);
  const loans = useMemo(() => allLoans.filter((l) => l.scope === scope), [allLoans, scope]);
  const rows = useMemo(() => rowsOfMonth(tx, scope, ym), [tx, scope, ym]);
  const fixed = useMemo(() => matchFixed(rows, items, ym, usdKrw), [rows, items, ym, usdKrw]);
  const agg = monthAgg(ledgerIndex(tx), scope, ym);
  const lines = useMemo(
    () => budgetLines(budgets, agg.byCat, scope, fixed.byCat),
    [budgets, agg, scope, fixed],
  );
  const plan = useMemo(
    () => monthPlan({ budgets, scope, ym, items, loans, usdKrw }),
    [budgets, scope, ym, items, loans, usdKrw],
  );
  return {
    ready,
    budgets,
    lines,
    plan,
    /** 나간 돈: the month's spending plus what went into savings. */
    out: monthOut(agg, items, fixed.paid),
    /** Days of the month that have at least one row — thin capture makes every figure low. */
    days: agg.days,
    /** The month's spending per category. */
    byCat: agg.byCat,
    /** Of it, what paid fixed charges. */
    fixedByCat: fixed.byCat,
    items,
    loans,
    rows,
    paid: fixed.paid,
    usdKrw,
  };
}
