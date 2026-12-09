'use client';

import { type BayesModel, classifyBayes, getBayesModel } from '@/lib/bayes';
import { findBrand } from '@/lib/brands';
import { suggestCategory } from '@/lib/categories';
import { applyRules, type CategoryRule, categorySide } from '@/lib/category-rules';
import { localDayKey, localTimeHHMM } from '@/lib/dates';
import { notificationTwin } from '@/lib/dup-guard';
import { fmt } from '@/lib/format';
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
   * apart, each only under categories of its own side (a refund filed under
   * 쇼핑 is money in, but 쇼핑 is no answer for money in). Each category is in
   * the order it first appears.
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

/** Money moving `kind` way, whatever it was filed under — what a typical amount is taken from. */
const inDirection = (t: Transaction, kind?: Direction) =>
  !kind || (kind === 'expense' ? t.amount < 0 : t.amount > 0);

/**
 * Whether a row can say how money moving `kind` way is filed: it moved that
 * way, under a category that is not for the other side.
 */
function teaches(t: Transaction, kind: Direction): boolean {
  if (!inDirection(t, kind)) return false;
  const side = categorySide(t.cat);
  return side === undefined || side === kind;
}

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
    if (teaches(t, 'expense')) vote(e.votes.expense, t.cat, w);
    else if (teaches(t, 'income')) vote(e.votes.income, t.cat, w);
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

/** Brand ids by lowercased name — the index asks for the same names again on every change. */
const brandIds = new Map<string, string | null>();

/**
 * A franchise the built-in table knows and files somewhere. Pay apps and PGs
 * (토스, 카카오페이 …) file nowhere: they stand in front of every kind of shop.
 */
function brandOf(lowerName: string): string | null {
  let id = brandIds.get(lowerName);
  if (id === undefined) {
    const b = findBrand(lowerName);
    id = b?.cat ? b.id : null;
    if (brandIds.size >= 5000) brandIds.clear();
    brandIds.set(lowerName, id);
  }
  return id;
}

/** The index's names grouped by franchise — built the first time a franchise is typed. */
const brandGroups = new WeakMap<MerchantIndex, Map<string, MerchantEntry[]>>();
function byBrand(index: MerchantIndex): Map<string, MerchantEntry[]> {
  let groups = brandGroups.get(index);
  if (groups) return groups;
  groups = new Map();
  for (const [name, e] of index) {
    const id = name ? brandOf(name) : null;
    if (!id) continue;
    const list = groups.get(id);
    if (list) list.push(e);
    else groups.set(id, [e]);
  }
  brandGroups.set(index, groups);
  return groups;
}

/** How one franchise was filed under any of its names and branches ("스타벅스 강남점", "STARBUCKS"). */
function brandCategory(index: MerchantIndex, brand: string, kind?: Direction): string | null {
  const entries = byBrand(index).get(brand);
  if (!entries) return null;
  const votes: Votes = new Map();
  for (const e of entries) for (const [cat, w] of e.votes[kind ?? 'all']) vote(votes, cat, w);
  return topVote(votes);
}

/**
 * Names that contain the input or are contained in it — over the index's
 * names, not its rows. Their rows are then voted on in ledger order, exactly
 * as a scan of every row would. Another franchise's names never count for a
 * franchise ("쿠팡" is in "쿠팡이츠", "kt" in "ktx").
 */
function fuzzyCategory(
  lower: string,
  index: MerchantIndex,
  history: readonly Transaction[],
  kind?: Direction,
  brand?: string | null,
): string | null {
  const rows: number[] = [];
  for (const [name, e] of index) {
    // A row without a name says nothing about this one.
    if (!name) continue;
    if (!name.includes(lower) && !lower.includes(name)) continue;
    if (brand) {
      const other = brandOf(name);
      if (other && other !== brand) continue;
    }
    for (const i of e.rows) rows.push(i);
  }
  if (rows.length === 0) return null;
  rows.sort((a, b) => a - b);
  const now = Date.now();
  const votes: Votes = new Map();
  for (const i of rows) {
    const t = history[i];
    if (!kind || teaches(t, kind)) vote(votes, t.cat, recency(t.date, now));
  }
  return topVote(votes);
}

/** Domain filler that says nothing about the place — the words bayes.ts gives no weight as evidence. */
const NOISE_WORDS = new Set(['com', 'net', 'co', 'kr', 'www', 'inc', 'ltd', 'corp']);

/**
 * Whether a whole word of `text` was ever filed under `cat`. Kept to one side,
 * Bayes still answers when only the other side knows the words — from priors
 * alone, so "쿠팡 환불" came in as 급여. Branch names ("역삼점") and domain
 * filler don't count, as in bayes.ts.
 */
function seenUnder(text: string, model: BayesModel, cat: string): boolean {
  const words = model.wordCount.get(cat);
  if (!words) return false;
  return text
    .toLowerCase()
    .split(/[\s/·,.\-_]+/)
    .some((w) => w.length >= 2 && !NOISE_WORDS.has(w) && !/점$/.test(w) && words.has(w));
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
 * Resolve a category for the given merchant from the ledger, then the
 * built-in table. Layered, most trusted first:
 *
 *   1. This exact name in history → recency-weighted vote.
 *   2. A franchise the built-in table knows → how that franchise was filed
 *      under any name ("스타벅스 종로점" learns from "스타벅스 강남점"), else
 *      the table's own answer for it — never a guess from names that merely
 *      share letters with it: "쿠팡" is not "쿠팡이츠", "KT" is not "KTX".
 *   3. Naive Bayes over the user's history (≥10 txs) — generalizes to
 *      unseen merchants that share words with seen ones.
 *   4. Fuzzy contains match.
 *   5. Built-in merchant→category heuristic table.
 *
 * `kind` keeps the answer on the same side as the amount: money in at a shop
 * votes with the rows that came in there under an income category, money out
 * with its purchases — an income entry never gets a spending category, nor
 * the other way round.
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

  // The built-in table only knows what things cost.
  const table = kind === 'income' ? null : suggestCategory(m, scope);

  const brand = brandOf(lower);
  if (brand) {
    const filed = brandCategory(index, brand, kind);
    if (filed) return filed;
    // The table knows every franchise of the personal ledger.
    if (table) return table;
  }

  // Naive Bayes — only if there's enough signal to be worth training
  if (history.length >= BAYES_MIN_HISTORY) {
    const model = getBayesModel(history, scope);
    const result = classifyBayes(m, model, kind ? catsUsed(index, kind) : undefined);
    if (
      result &&
      result.confidence >= BAYES_MIN_CONFIDENCE &&
      (!kind || seenUnder(m, model, result.cat))
    ) {
      return result.cat;
    }
  }

  const fuzzy = fuzzyCategory(lower, index, history, kind, brand);
  if (fuzzy) return fuzzy;

  return table;
}

/** Where money nothing knows about is filed: 기타 · 기타 경비 · 기타 수입 · 기타 매출. */
export function fallbackCategory(scope: Scope, kind: Direction): string {
  if (kind === 'income') return scope === 'business' ? 'biz_other' : 'income';
  return scope === 'business' ? 'biz_etc' : 'etc';
}

/**
 * The category to file money at `merchant` under, most trusted first: my own
 * rule for this ledger and side, then how the name (or its franchise) was
 * filed before, then the built-in table. An answer `fits` turns down — another
 * ledger, the other side, a transfer — passes the turn to the next, and a rule
 * it turns down never stands in front of one it takes. Null when nothing is
 * left: the caller's 기타 (fallbackCategory) is the last word.
 */
export function guessCategory(
  merchant: string,
  scope: Scope,
  history: readonly Transaction[],
  rules: readonly CategoryRule[],
  kind: Direction,
  fits: (cat: string) => boolean,
): string | null {
  const m = merchant.trim();
  if (!m) return null;
  const usable = rules.filter((r) => typeof r?.cat === 'string' && fits(r.cat));
  const rule = applyRules(m, usable, scope, kind);
  if (rule) return rule;
  const auto = autoCategorize(m, scope, history, kind);
  if (auto && fits(auto)) return auto;
  // History's answer was turned down; the table may still know the place.
  const table = kind === 'income' ? null : suggestCategory(m, scope);
  return table && table !== auto && fits(table) ? table : null;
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

/**
 * The card notice that already recorded a payment being typed by hand: same
 * amount, same ledger, within an hour (notificationTwin) — or, for an entry
 * dated another day than today, anywhere on that day, the closest first: a
 * back-dated entry ('어제') carries the clock time it was typed at, not the
 * time of the payment. Undefined when none.
 */
export function noticeTwin(
  rows: readonly Transaction[],
  draft: { amount: number; date: string; scope: Scope },
  now: Date = new Date(),
): Transaction | undefined {
  const near = notificationTwin(rows, draft);
  if (near) return near;
  const at = Date.parse(draft.date);
  if (!Number.isFinite(at) || draft.amount === 0) return undefined;
  const day = localDayKey(draft.date);
  if (day === localDayKey(now)) return undefined;
  let best: Transaction | undefined;
  let bestDt = Number.POSITIVE_INFINITY;
  for (const t of rows) {
    if (t.source !== 'notification' || t.amount !== draft.amount) continue;
    if ((t.scope ?? 'personal') !== draft.scope || localDayKey(t.date) !== day) continue;
    const dt = Math.abs(Date.parse(t.date) - at);
    if (dt < bestDt) {
      best = t;
      bestDt = dt;
    }
  }
  return best;
}

/** "12:31에 자동 기록된 18,500원(배민)이 있어요" — with its date when that was not today. */
export function noticeTwinTitle(row: Transaction, now: Date = new Date()): string {
  const d = new Date(row.date);
  const time = localTimeHHMM(d);
  const when =
    localDayKey(d) === localDayKey(now) ? time : `${d.getMonth() + 1}월 ${d.getDate()}일 ${time}`;
  return `${when}에 자동 기록된 ${fmt(row.amount)}원(${row.merchant})이 있어요`;
}
