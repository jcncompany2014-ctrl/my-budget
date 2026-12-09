'use client';

import { classifyBayes, getBayesModel } from '@/lib/bayes';
import { suggestCategory } from '@/lib/categories';
import { isExpense, isIncome } from '@/lib/format';
import type { Scope, Transaction } from '@/lib/types';

const BAYES_MIN_HISTORY = 10;
const BAYES_MIN_CONFIDENCE = 0.1;
/** Amounts a typical-amount hint is taken from — the latest rows, so a price change shows. */
const RECENT_AMOUNTS = 20;

/** Money out (a negative amount) or money in (a positive one). */
export type Direction = 'expense' | 'income';

type Votes = Map<string, number>;

/** Everything the ledger says about one merchant name (lowercased, as typed). */
export type MerchantEntry = {
  /** Rows under this name in the ledger. */
  count: number;
  /**
   * Recency-weighted category votes — every row, then money out and money in
   * apart. Each category is in the order it first appears.
   */
  votes: { all: Votes; expense: Votes; income: Votes };
  /** Positions of its rows in the history array, oldest position first. */
  rows: number[];
  /** Account and date of the latest row. */
  acc: string;
  lastDate: string;
  /** Median-ready amounts, filled the first time they are asked for. */
  recent?: Partial<Record<Direction | 'all', number[]>>;
};

export type MerchantIndex = Map<string, MerchantEntry>;

/**
 * One pass over a history array, cached per array (the store hands out a new
 * array on every change) and per ledger. Every lookup the entry screens make
 * on each keystroke — category, typical amount — is then one map read instead
 * of a scan of every row.
 */
const indexCache = new WeakMap<readonly Transaction[], Map<Scope, MerchantIndex>>();

/** 180-day decay, never below 0.2 — a merchant re-filed last week outvotes five months ago. */
function recency(date: string, now: number): number {
  const ageDays = (now - new Date(date).getTime()) / 86400000;
  return Math.max(0.2, Math.exp(-ageDays / 180));
}

const vote = (votes: Votes, cat: string, w: number) => votes.set(cat, (votes.get(cat) ?? 0) + w);

export function merchantIndex(history: readonly Transaction[], scope: Scope): MerchantIndex {
  let perScope = indexCache.get(history);
  if (!perScope) {
    perScope = new Map();
    indexCache.set(history, perScope);
  }
  const cached = perScope.get(scope);
  if (cached) return cached;

  const index: MerchantIndex = new Map();
  const now = Date.now();
  for (let i = 0; i < history.length; i++) {
    const t = history[i];
    if ((t.scope ?? 'personal') !== scope) continue;
    const key = t.merchant.toLowerCase();
    let e = index.get(key);
    if (!e) {
      e = {
        count: 0,
        votes: { all: new Map(), expense: new Map(), income: new Map() },
        rows: [],
        acc: t.acc,
        lastDate: t.date,
      };
      index.set(key, e);
    }
    const w = recency(t.date, now);
    e.count++;
    e.rows.push(i);
    vote(e.votes.all, t.cat, w);
    if (t.amount < 0) vote(e.votes.expense, t.cat, w);
    else if (t.amount > 0) vote(e.votes.income, t.cat, w);
    if (t.date > e.lastDate) {
      e.lastDate = t.date;
      e.acc = t.acc;
    }
  }
  perScope.set(scope, index);
  return index;
}

/** The ledger's entry for a merchant name, if it has one. */
export function lookupMerchant(
  merchant: string,
  scope: Scope,
  history: readonly Transaction[],
): MerchantEntry | undefined {
  const m = merchant.trim().toLowerCase();
  return m ? merchantIndex(history, scope).get(m) : undefined;
}

/** The category with the most votes; on a tie the one that appeared first. */
function topVote(votes: Votes): string | null {
  let best: string | null = null;
  let max = 0;
  for (const [cat, w] of votes) {
    if (w > max) {
      max = w;
      best = cat;
    }
  }
  return best;
}

const inDirection = (t: Transaction, kind?: Direction) =>
  !kind || (kind === 'expense' ? t.amount < 0 : t.amount > 0);

/**
 * Names that contain the input or are contained in it — over the index's
 * names, not its rows. Their rows are then voted on in ledger order, exactly
 * as a scan of every row would.
 */
function fuzzyCategory(
  lower: string,
  index: MerchantIndex,
  history: readonly Transaction[],
  kind?: Direction,
): string | null {
  const rows: number[] = [];
  for (const [name, e] of index) {
    // A row without a name says nothing about this one.
    if (!name) continue;
    if (name.includes(lower) || lower.includes(name)) for (const i of e.rows) rows.push(i);
  }
  if (rows.length === 0) return null;
  rows.sort((a, b) => a - b);
  const now = Date.now();
  const votes: Votes = new Map();
  for (const i of rows) {
    const t = history[i];
    if (inDirection(t, kind)) vote(votes, t.cat, recency(t.date, now));
  }
  return topVote(votes);
}

/** Categories the ledger has used for money moving one way — what Bayes may answer with. */
const directionCats = new WeakMap<MerchantIndex, Record<Direction, Set<string>>>();
function catsUsed(index: MerchantIndex, kind: Direction): Set<string> {
  let cats = directionCats.get(index);
  if (!cats) {
    cats = { expense: new Set(), income: new Set() };
    for (const e of index.values()) {
      for (const c of e.votes.expense.keys()) cats.expense.add(c);
      for (const c of e.votes.income.keys()) cats.income.add(c);
    }
    directionCats.set(index, cats);
  }
  return cats[kind];
}

/**
 * Resolve a category for the given merchant. Layered strategy, fastest +
 * highest-confidence signals first:
 *
 *   1. Exact merchant match in history → recency-weighted vote.
 *   2. Naive Bayes over the user's history (≥10 txs) — generalizes to
 *      unseen merchants that share tokens with seen ones (e.g. a new
 *      branch of a known chain).
 *   3. Fuzzy contains match.
 *   4. Built-in merchant→category heuristic table.
 *
 * `kind` keeps the answer on the same side as the amount: money in at a shop
 * votes with the rows that came in there (refunds), not with its purchases.
 */
export function autoCategorize(
  merchant: string,
  scope: Scope,
  history: readonly Transaction[],
  kind?: Direction,
): string | null {
  const m = merchant.trim();
  if (!m) return null;

  const lower = m.toLowerCase();
  const index = merchantIndex(history, scope);
  const exact = index.get(lower);
  if (exact) {
    const cat = topVote(kind ? exact.votes[kind] : exact.votes.all);
    if (cat) return cat;
  }

  // Naive Bayes — only if there's enough signal to be worth training
  if (history.length >= BAYES_MIN_HISTORY) {
    const model = getBayesModel(history, scope);
    const result = classifyBayes(m, model, kind ? catsUsed(index, kind) : undefined);
    if (result && result.confidence >= BAYES_MIN_CONFIDENCE) {
      return result.cat;
    }
  }

  const fuzzy = fuzzyCategory(lower, index, history, kind);
  if (fuzzy) return fuzzy;

  // The built-in table only knows what things cost.
  return kind === 'income' ? null : suggestCategory(m, scope);
}

/** Absolute amounts of the latest rows (by date), sorted for a median. */
function recentAmounts(
  e: MerchantEntry,
  history: readonly Transaction[],
  kind?: Direction,
): number[] {
  const slot = kind ?? 'all';
  e.recent ??= {};
  const hit = e.recent[slot];
  if (hit) return hit;
  let rows = e.rows.map((i) => history[i]).filter((t) => inDirection(t, kind));
  if (rows.length > RECENT_AMOUNTS) {
    rows = rows
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .slice(0, RECENT_AMOUNTS);
  }
  const amounts = rows.map((t) => Math.abs(t.amount)).sort((a, b) => a - b);
  e.recent[slot] = amounts;
  return amounts;
}

/**
 * Suggest a typical amount for given merchant based on history: the median of
 * its latest rows (all of them up to 20). With `kind`, only rows on that side.
 */
export function suggestAmount(
  merchant: string,
  scope: Scope,
  history: readonly Transaction[],
  kind?: Direction,
): number | null {
  const e = lookupMerchant(merchant, scope, history);
  if (!e) return null;
  const sorted = recentAmounts(e, history, kind);
  if (sorted.length === 0) return null;
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Detect probable duplicate based on amount + merchant + recent time window (5 minutes).
 */
export function detectDuplicate(
  candidate: { amount: number; merchant: string; date: string; scope?: Scope },
  history: readonly Transaction[],
): Transaction | null {
  const candDate = new Date(candidate.date).getTime();
  const candAmount = Math.abs(candidate.amount);
  const candMerchant = candidate.merchant.toLowerCase().trim();
  const candScope = candidate.scope ?? 'personal';
  for (const t of history) {
    // Cheapest test first: most rows differ in amount.
    if (Math.abs(t.amount) !== candAmount) continue;
    if ((t.scope ?? 'personal') !== candScope) continue;
    const dt = Math.abs(new Date(t.date).getTime() - candDate);
    if (dt > 5 * 60 * 1000) continue;
    if (t.merchant.toLowerCase().trim() !== candMerchant) continue;
    return t;
  }
  return null;
}

export type RecurringPattern = {
  merchant: string;
  amount: number;
  cat: string;
  scope: Scope;
  /** Typical day of the month. */
  day: number;
  /** Account the latest payment left. */
  acc: string;
};

/** How far back a subscription is looked for: its last three charges fit with room to spare. */
const PATTERN_WINDOW_DAYS = 120;

/** Newest first, by ISO date text (no locale collation). */
const byDateDesc = (a: Transaction, b: Transaction) =>
  a.date < b.date ? 1 : a.date > b.date ? -1 : 0;

/**
 * Subscriptions and bills hiding in the ledger: the same merchant charging the
 * same amount once a month, around the same day, for three months running and
 * still going. Real spending only — salary, transfers and rows the app posted
 * itself are not "payments to register". The once-a-month and same-day tests
 * keep a daily coffee at a fixed price from being called a subscription.
 * Only the last 120 days are looked at.
 */
export function detectRecurringPatterns(
  history: readonly Transaction[],
  now: Date = new Date(),
): RecurringPattern[] {
  const since = new Date(now.getTime() - PATTERN_WINDOW_DAYS * 86_400_000).toISOString();
  const groups = new Map<string, Transaction[]>();
  for (const t of history) {
    if (t.date < since) continue;
    if (!isExpense(t) || t.recurring || !t.merchant.trim()) continue;
    const k = `${t.scope ?? 'personal'}::${t.merchant.trim().toLowerCase()}`;
    const g = groups.get(k);
    if (g) g.push(t);
    else groups.set(k, [t]);
  }

  const out: RecurringPattern[] = [];
  groups.forEach((txs) => {
    if (txs.length < 3) return;
    const amounts = txs.map((t) => Math.abs(t.amount)).sort((a, b) => a - b);
    const med = amounts[Math.floor(amounts.length / 2)];
    const same = txs
      .filter((t) => Math.abs(Math.abs(t.amount) - med) <= Math.max(100, med * 0.02))
      .sort(byDateDesc);
    if (same.length < 3) return;

    const monthOf = (t: Transaction) => {
      const d = new Date(t.date);
      return d.getFullYear() * 12 + d.getMonth();
    };
    const months = new Set(same.map(monthOf));
    // Once a month — not several times in some of them.
    if (months.size < 3 || same.length > months.size + 1) return;
    // Still running: charged within the last 45 days, in three consecutive months.
    const latest = new Date(same[0].date);
    if (now.getTime() - latest.getTime() > 45 * 86_400_000) return;
    const last = monthOf(same[0]);
    if (!months.has(last - 1) || !months.has(last - 2)) return;

    const days = same.map((t) => new Date(t.date).getDate()).sort((a, b) => a - b);
    const day = days[Math.floor(days.length / 2)];
    // Around the same day (month-end days wrap: the 31st and the 1st are neighbours).
    const off = (d: number) => Math.min(Math.abs(d - day), 31 - Math.abs(d - day));
    if (days.some((d) => off(d) > 4)) return;

    out.push({
      merchant: same[0].merchant.trim(),
      amount: Math.abs(same[0].amount),
      cat: same[0].cat,
      scope: (same[0].scope ?? 'personal') as Scope,
      day,
      acc: same[0].acc,
    });
  });
  return out;
}

export type SalaryPattern = { merchant: string; amount: number; ids: string[] };

/**
 * Pay that is filed as something else: the same payer sending over 100만원 into
 * the personal ledger in two or more different months. One large deposit — a
 * friend paying back a loan, a refund — is not a salary.
 */
export function detectSalaryIncome(history: readonly Transaction[]): SalaryPattern[] {
  const groups = new Map<string, Transaction[]>();
  for (const t of history) {
    if ((t.scope ?? 'personal') !== 'personal' || !isIncome(t)) continue;
    if (t.amount <= 1_000_000 || !t.merchant.trim()) continue;
    const k = t.merchant.trim().toLowerCase();
    const g = groups.get(k);
    if (g) g.push(t);
    else groups.set(k, [t]);
  }
  const out: SalaryPattern[] = [];
  groups.forEach((txs) => {
    const months = new Set(txs.map((t) => t.date.slice(0, 7)));
    if (months.size < 2) return;
    const unfiled = txs.filter((t) => t.cat !== 'salary');
    if (unfiled.length === 0) return;
    let latest = txs[0];
    for (const t of txs) if (t.date > latest.date) latest = t;
    out.push({
      merchant: latest.merchant.trim(),
      amount: latest.amount,
      ids: unfiled.map((t) => t.id),
    });
  });
  return out;
}
