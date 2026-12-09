'use client';

import { CATEGORIES } from '@/lib/categories';
import { KEYS } from '@/lib/storage-keys';
import { createListStore } from '@/lib/store-factory';
import type { Scope } from '@/lib/types';

export const CATEGORY_RULES_KEY = KEYS.categoryRules;
const KEY = CATEGORY_RULES_KEY;

export type CategoryRule = {
  id: string;
  /** Words to find in the merchant name (case and runs of spaces don't matter). */
  match: string;
  /** Category id to apply */
  cat: string;
  /** Ledger the rule belongs to. Older rules have none: they belong to their category's ledger. */
  scope?: Scope;
  /** Only the whole merchant name ("이 소비처 전부"), not every name containing the words. */
  exact?: boolean;
};

/** Money out or money in. */
export type Side = 'expense' | 'income';

export const useCategoryRules = createListStore<CategoryRule>(KEY, []);

/** Lowercase, runs of whitespace as one space. */
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
/** For whole-name comparison and identity: no spaces at all ("스타벅스 역삼" = "스타벅스역삼"). */
const squash = (s: string) => s.toLowerCase().replace(/\s+/g, '');

/** One merchant name, as an exact rule compares them: case and spaces aside. */
export function sameName(a: string, b: string): boolean {
  const x = squash(a);
  return x.length > 0 && x === squash(b);
}

/** The side a built-in category is for; undefined for one the app doesn't know (a custom one may be either). */
export function categorySide(cat: string): Side | undefined {
  const c = CATEGORIES[cat];
  if (!c) return undefined;
  return c.kind === 'income' ? 'income' : 'expense';
}

/** The rule's ledger: its own, else its category's; undefined for a category the app no longer knows. */
export function ruleScope(r: Pick<CategoryRule, 'scope' | 'cat'>): Scope | undefined {
  return r.scope ?? CATEGORIES[r.cat]?.scope;
}

/**
 * Same words in the same ledger for the same side — one rule per triple. A
 * shop's refund rule and its purchase rule are two rules, not one replacing
 * the other.
 */
const ruleKey = (r: Pick<CategoryRule, 'scope' | 'cat' | 'match'>) =>
  `${ruleScope(r) ?? '*'}|${categorySide(r.cat) ?? '*'}|${squash(typeof r.match === 'string' ? r.match : '')}`;

const usable = (r: CategoryRule | null | undefined): r is CategoryRule =>
  !!r && typeof r.match === 'string' && typeof r.cat === 'string' && r.cat.length > 0;

/**
 * Category for a merchant from the user's rules, or null.
 *
 * - With `scope`, only that ledger's rules (and rules whose ledger is unknown)
 *   apply; with `kind`, only rules for that side (and those whose side is unknown).
 * - A rule naming the whole merchant wins over one that only finds its words
 *   in it; an `exact` rule never matches part of a name.
 * - Rules are tried in list order (newest first), and of several rules for
 *   the same words in the same ledger for the same side only the first counts.
 */
export function applyRules(
  merchant: string,
  rules: readonly CategoryRule[],
  scope?: Scope,
  kind?: Side,
): string | null {
  const m = norm(merchant ?? '');
  if (!m || !rules?.length) return null;
  const whole = squash(m);
  const seen = new Set<string>();
  let partial: string | null = null;
  for (const r of rules) {
    if (!usable(r)) continue;
    const words = norm(r.match);
    if (!words) continue;
    const rs = ruleScope(r);
    if (scope && rs && rs !== scope) continue;
    const side = categorySide(r.cat);
    if (kind && side && side !== kind) continue;
    const key = ruleKey(r);
    if (seen.has(key)) continue;
    seen.add(key);
    if (squash(words) === whole) return r.cat;
    if (!r.exact && partial === null && m.includes(words)) partial = r.cat;
  }
  return partial;
}

/**
 * `rule` first, replacing any rule for the same words in the same ledger for
 * the same side. Nothing else is dropped.
 */
export function withRule(rules: readonly CategoryRule[], rule: CategoryRule): CategoryRule[] {
  const key = ruleKey(rule);
  return [rule, ...rules.filter((r) => !!r && r.id !== rule.id && ruleKey(r) !== key)];
}

/** The rules one ledger's settings show: its own, and those whose ledger is unknown. */
export function rulesFor(rules: readonly CategoryRule[], scope: Scope): CategoryRule[] {
  return rules.filter((r) => {
    if (!usable(r)) return false;
    const rs = ruleScope(r);
    return rs === undefined || rs === scope;
  });
}

/** First rule per (words, ledger, side) — the ones applyRules actually uses. */
export function dedupeRules(rules: readonly CategoryRule[]): CategoryRule[] {
  const seen = new Set<string>();
  const out: CategoryRule[] = [];
  for (const r of rules) {
    if (!usable(r) || !norm(r.match)) continue;
    const key = ruleKey(r);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}
