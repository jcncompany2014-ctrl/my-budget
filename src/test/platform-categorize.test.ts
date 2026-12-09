import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  autoCategorize,
  detectRecurringPatterns,
  lookupMerchant,
  merchantIndex,
  suggestAmount,
} from '@/lib/auto-categorize';
import { classifyBayes, trainBayes } from '@/lib/bayes';
import { suggestCategory } from '@/lib/categories';
import type { Scope, Transaction } from '@/lib/types';

const NOW = new Date(2026, 11, 9, 12, 0, 0);
const daysAgo = (n: number, hour = 12) =>
  new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - n, hour).toISOString();

let n = 0;
const tx = (
  merchant: string,
  cat: string,
  ago: number,
  amount = -10_000,
  scope: Scope = 'personal',
): Transaction => ({
  id: `t${n++}`,
  date: daysAgo(ago),
  amount,
  cat,
  merchant,
  acc: `acc-${scope}`,
  scope,
});

/* The categorizer as it was before the merchant index — the reference. */
function oldMostCommonCat(txs: Transaction[]): string | null {
  const now = Date.now();
  const counts = new Map<string, number>();
  for (const t of txs) {
    const ageDays = (now - new Date(t.date).getTime()) / 86400000;
    const weight = Math.max(0.2, Math.exp(-ageDays / 180));
    counts.set(t.cat, (counts.get(t.cat) ?? 0) + weight);
  }
  let best: string | null = null;
  let max = 0;
  for (const [cat, c] of counts) {
    if (c > max) {
      max = c;
      best = cat;
    }
  }
  return best;
}
function oldAutoCategorize(merchant: string, scope: Scope, history: Transaction[]) {
  const m = merchant.trim();
  if (!m) return null;
  const lower = m.toLowerCase();
  const same = history.filter(
    (t) => (t.scope ?? 'personal') === scope && t.merchant.toLowerCase() === lower,
  );
  if (same.length > 0) return oldMostCommonCat(same);
  if (history.length >= 10) {
    const result = classifyBayes(m, trainBayes(history, scope));
    if (result && result.confidence >= 0.1) return result.cat;
  }
  const fuzzy = history.filter(
    (t) =>
      (t.scope ?? 'personal') === scope &&
      (t.merchant.toLowerCase().includes(lower) || lower.includes(t.merchant.toLowerCase())),
  );
  if (fuzzy.length > 0) return oldMostCommonCat(fuzzy);
  return suggestCategory(m, scope);
}
function oldSuggestAmount(merchant: string, scope: Scope, history: Transaction[]) {
  const m = merchant.trim().toLowerCase();
  if (!m) return null;
  const matches = history.filter(
    (t) => (t.scope ?? 'personal') === scope && t.merchant.toLowerCase() === m,
  );
  if (matches.length === 0) return null;
  const sorted = matches.map((t) => Math.abs(t.amount)).sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const HISTORY: Transaction[] = [
  // Re-filed recently: the recent category should win.
  tx('스타벅스 강남점', 'cafe', 2),
  tx('스타벅스 강남점', 'cafe', 9),
  tx('스타벅스 강남점', 'food', 200),
  tx('스타벅스 신촌점', 'cafe', 40),
  tx('STARBUCKS', 'cafe', 60),
  tx('투썸플레이스', 'cafe', 15),
  tx('메가커피 종로', 'cafe', 3),
  tx('CGV 왕십리', 'culture', 30),
  tx('CGV 강남', 'culture', 100),
  tx('롯데시네마 건대', 'culture', 21),
  tx('교촌치킨 강남', 'food', 5),
  tx('맥도날드 신촌', 'food', 8),
  tx('서브웨이 종로', 'food', 12),
  // Old rows (weights clamped to 0.2): an exact tie, broken by first appearance.
  tx('올드샵', 'shopping', 400),
  tx('올드샵', 'living', 500),
  tx('올드샵 본점', 'living', 450),
  tx('올드샵 본점', 'shopping', 420),
  // Money in and out at one name.
  tx('쿠팡', 'shopping', 4, -32_000),
  tx('쿠팡', 'shopping', 20, -18_000),
  tx('쿠팡', 'shopping', 50, -27_000),
  tx('쿠팡', 'income', 6, 120_000),
  tx('쿠팡', 'shopping', 7, 18_000), // a refund
  // The other ledger.
  tx('스타벅스 강남점', 'biz_meal', 3, -9_000, 'business'),
  tx('원재료상사', 'biz_purchase', 10, -500_000, 'business'),
  tx('Coupang', 'biz_packaging', 11, -80_000, 'business'),
  // Untrimmed and mixed-case names as some imports wrote them.
  tx('Netflix.com ', 'subs', 25),
  tx('APPLE.COM/BILL', 'subs', 33),
];

const QUERIES = [
  '스타벅스 강남점',
  '  스타벅스 강남점  ',
  'starbucks',
  'STARBUCKS',
  '스타벅스',
  '스타벅스 종로점',
  '강남',
  'CGV 용산',
  '메가커피',
  '올드샵',
  '올드샵 본',
  '본점',
  '쿠팡',
  'coupang',
  'netflix.com',
  'Netflix',
  'apple.com/bill',
  '다이소',
  '편의점 GS25',
  '완전히 처음 보는 가게',
  '',
  '   ',
];

describe('merchant index — same answers as the scan it replaces', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('autoCategorize matches the old one on every query, in both ledgers', () => {
    for (const scope of ['personal', 'business'] as const) {
      for (const q of QUERIES) {
        expect([scope, q, autoCategorize(q, scope, HISTORY)]).toEqual([
          scope,
          q,
          oldAutoCategorize(q, scope, HISTORY),
        ]);
      }
    }
  });

  it('suggestAmount matches the old median wherever a name has 20 rows or fewer', () => {
    for (const scope of ['personal', 'business'] as const) {
      for (const q of QUERIES) {
        expect(suggestAmount(q, scope, HISTORY)).toBe(oldSuggestAmount(q, scope, HISTORY));
      }
    }
  });

  it('is built once per history array and ledger', () => {
    const a = merchantIndex(HISTORY, 'personal');
    expect(merchantIndex(HISTORY, 'personal')).toBe(a);
    expect(merchantIndex(HISTORY, 'business')).not.toBe(a);
    expect(merchantIndex([...HISTORY], 'personal')).not.toBe(a);
    const coupang = lookupMerchant(' 쿠팡 ', 'personal', HISTORY);
    expect(coupang?.count).toBe(5);
    // The account and date of the latest row at that name.
    expect(coupang).toMatchObject({ acc: 'acc-personal', lastDate: daysAgo(4) });
  });

  it('a row without a name no longer matches every name', () => {
    const history = [...HISTORY, tx('', 'education', 1), tx('', 'education', 2)];
    // The old scan matched '' inside any name and answered 교육.
    expect(oldAutoCategorize('완전히 처음 보는 가게', 'personal', history)).toBe('education');
    expect(autoCategorize('완전히 처음 보는 가게', 'personal', history)).toBeNull();
  });
});

describe('suggestions on the same side as the amount', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('money in at a shop votes with what came in there, money out with its purchases', () => {
    expect(autoCategorize('쿠팡', 'personal', HISTORY)).toBe('shopping');
    expect(autoCategorize('쿠팡', 'personal', HISTORY, 'expense')).toBe('shopping');
    // 120,000 payout (recent) outweighs the 18,000 refund.
    expect(autoCategorize('쿠팡', 'personal', HISTORY, 'income')).toBe('income');
  });

  it('a name only ever paid to suggests no income category from the built-in table', () => {
    expect(autoCategorize('편의점 GS25', 'personal', HISTORY)).toBe('living');
    expect(autoCategorize('편의점 GS25', 'personal', HISTORY, 'income')).toBeNull();
  });

  it('the typical amount comes from the same side', () => {
    expect(suggestAmount('쿠팡', 'personal', HISTORY, 'expense')).toBe(27_000);
    expect(suggestAmount('쿠팡', 'personal', HISTORY, 'income')).toBe(120_000);
    expect(suggestAmount('스타벅스 강남점', 'personal', HISTORY, 'income')).toBeNull();
  });

  it('the typical amount follows a price change: the latest 20 rows', () => {
    const history = [
      ...Array.from({ length: 12 }, (_, i) => tx('동네커피', 'cafe', i + 1, -5_000)),
      ...Array.from({ length: 13 }, (_, i) => tx('동네커피', 'cafe', 100 + i, -4_500)),
    ];
    expect(oldSuggestAmount('동네커피', 'personal', history)).toBe(4_500);
    expect(suggestAmount('동네커피', 'personal', history)).toBe(5_000);
  });
});

describe('detectRecurringPatterns looks at the last 120 days only', () => {
  it('older charges neither make nor break a pattern', () => {
    const on = (month: number, day: number) => new Date(2026, month - 1, day, 9).toISOString();
    const row = (date: string, id: string): Transaction => ({
      id,
      date,
      amount: -17_000,
      cat: 'subs',
      merchant: '넷플릭스',
      acc: 'card',
      scope: 'personal',
    });
    const history = [
      // Twice a month in June and July — would read as "not once a month".
      row(on(6, 3), 'a'),
      row(on(6, 17), 'b'),
      row(on(7, 3), 'c'),
      row(on(7, 17), 'd'),
      row(on(9, 3), 'e'),
      row(on(10, 3), 'f'),
      row(on(11, 3), 'g'),
    ];
    expect(detectRecurringPatterns(history, new Date(2026, 10, 14, 12))).toEqual([
      { merchant: '넷플릭스', amount: 17_000, cat: 'subs', scope: 'personal', day: 3, acc: 'card' },
    ]);
  });
});
