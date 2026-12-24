import { describe, expect, it } from 'vitest';
import {
  applyRules,
  type CategoryRule,
  dedupeRules,
  ruleScope,
  rulesFor,
  withRule,
} from '@/lib/category-rules';

const rule = (id: string, match: string, cat: string, more: Partial<CategoryRule> = {}) => ({
  id,
  match,
  cat,
  ...more,
});

describe('rule ledger', () => {
  it("is the rule's own, else its category's, else unknown", () => {
    expect(ruleScope(rule('a', '쿠팡', 'shopping'))).toBe('personal');
    expect(ruleScope(rule('b', '쿠팡', 'biz_packaging'))).toBe('business');
    expect(ruleScope(rule('c', '쿠팡', 'shopping', { scope: 'business' }))).toBe('business');
    expect(ruleScope(rule('d', '와인', 'cc-wine'))).toBeUndefined();
  });

  it('settings show one ledger, with rules of unknown ledger in both', () => {
    const rules = [
      rule('a', '쿠팡', 'shopping'),
      rule('b', '쿠팡', 'biz_packaging'),
      rule('c', '와인', 'cc-wine'),
    ];
    expect(rulesFor(rules, 'personal').map((r) => r.id)).toEqual(['a', 'c']);
    expect(rulesFor(rules, 'business').map((r) => r.id)).toEqual(['b', 'c']);
  });
});

describe('applyRules', () => {
  const rules: CategoryRule[] = [
    rule('p', '쿠팡', 'shopping'),
    rule('b', '쿠팡', 'biz_packaging'),
    rule('x', '스타벅스 역삼점', 'food', { exact: true }),
    rule('s', '스타벅스', 'cafe'),
  ];

  it('keeps to the ledger when one is given, and stays compatible without', () => {
    expect(applyRules('쿠팡 결제', rules, 'personal')).toBe('shopping');
    expect(applyRules('쿠팡 결제', rules, 'business')).toBe('biz_packaging');
    expect(applyRules('쿠팡 결제', rules)).toBe('shopping');
    expect(applyRules('', rules)).toBeNull();
    expect(applyRules('이마트', rules, 'personal')).toBeNull();
  });

  it('prefers the rule naming the whole merchant, ignoring case and spaces', () => {
    expect(applyRules('스타벅스 역삼점', rules, 'personal')).toBe('food');
    expect(applyRules('스타벅스역삼점', rules, 'personal')).toBe('food');
    expect(applyRules('  스타벅스  역삼점 ', rules, 'personal')).toBe('food');
    // The exact rule never matches part of a name.
    expect(applyRules('스타벅스 역삼점 2호', rules, 'personal')).toBe('cafe');
    expect(applyRules('STARBUCKS', [rule('e', 'starbucks', 'cafe')])).toBe('cafe');
  });

  it('lets a whole-name rule win over an earlier partial one', () => {
    const list = [rule('a', '커피', 'cafe'), rule('b', '메가커피', 'food')];
    expect(applyRules('메가커피', list)).toBe('food');
    expect(applyRules('메가커피 역삼', list)).toBe('cafe');
  });

  it('counts only the first rule for the same words in the same ledger', () => {
    const list = [
      rule('new', '쿠팡', 'living', { exact: true }),
      rule('old', '쿠팡', 'shopping'),
      rule('biz', '쿠팡', 'biz_packaging'),
    ];
    expect(applyRules('쿠팡', list, 'personal')).toBe('living');
    // The older partial rule is shadowed, so a longer name finds nothing personal…
    expect(applyRules('쿠팡이츠', list, 'personal')).toBeNull();
    // …while the business rule for the same words is its own.
    expect(applyRules('쿠팡이츠', list, 'business')).toBe('biz_packaging');
    expect(dedupeRules(list).map((r) => r.id)).toEqual(['new', 'biz']);
  });

  it('skips malformed rules', () => {
    const list = [
      { id: 'a', match: '', cat: 'food' },
      { id: 'b', match: '   ', cat: 'food' },
      { id: 'c', match: '김밥', cat: '' },
      null as unknown as CategoryRule,
      rule('d', '김밥', 'food'),
    ];
    expect(applyRules('김밥천국', list)).toBe('food');
  });
});

describe('withRule', () => {
  it('puts the rule first and replaces only the same words in the same ledger', () => {
    const list = [
      rule('old', '쿠팡 ', 'shopping'),
      rule('biz', '쿠팡', 'biz_packaging'),
      rule('other', '이마트', 'shopping'),
    ];
    const next = withRule(list, rule('new', '쿠팡', 'living', { scope: 'personal', exact: true }));
    expect(next.map((r) => r.id)).toEqual(['new', 'biz', 'other']);
    // Editing a rule in place keeps a single copy.
    const edited = withRule(next, { ...next[2], cat: 'living' });
    expect(edited.map((r) => r.id)).toEqual(['other', 'new', 'biz']);
  });
});
