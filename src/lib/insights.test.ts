import { describe, expect, it } from 'vitest';
import {
  anomaliesFromIndex,
  categoryShares,
  detectAnomalies,
  detectOutlierTransaction,
  detectPatterns,
  monthBars,
  monthPace,
  scheduledByDay,
  statsAggregate,
  weekBars,
  weeklyDigest,
} from './insights';
import { ledgerIndex } from './ledger-index';
import type { Account, Loan, RecurringItem, Transaction } from './types';

function tx(overrides: Partial<Transaction>): Transaction {
  return {
    id: overrides.id ?? `t-${Math.random().toString(36).slice(2, 8)}`,
    date: overrides.date ?? new Date().toISOString(),
    amount: overrides.amount ?? -10_000,
    cat: overrides.cat ?? 'food',
    merchant: overrides.merchant ?? '카페',
    acc: overrides.acc ?? 'a1',
    scope: overrides.scope ?? 'personal',
    ...overrides,
  };
}

const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString();
};

describe('detectAnomalies', () => {
  it('returns nothing when there is no expense data', () => {
    expect(detectAnomalies([])).toEqual([]);
  });

  it('flags a category whose current month is ≥30% above the trailing 3-month average', () => {
    // Past 3 months: 100k each. This month: 200k. → +100% anomaly.
    const txs: Transaction[] = [
      // 1 month ago
      tx({ amount: -100_000, cat: 'food', date: monthsAgoIso(1, 5) }),
      // 2 months ago
      tx({ amount: -100_000, cat: 'food', date: monthsAgoIso(2, 5) }),
      // 3 months ago
      tx({ amount: -100_000, cat: 'food', date: monthsAgoIso(3, 5) }),
      // this month
      tx({ amount: -200_000, cat: 'food', date: thisMonthIso(5) }),
    ];
    const a = detectAnomalies(txs);
    expect(a.length).toBeGreaterThan(0);
    expect(a[0].cat).toBe('food');
    expect(a[0].deltaPct).toBeGreaterThanOrEqual(80);
  });

  it('ignores tiny categories (< ₩10k average)', () => {
    const txs: Transaction[] = [
      tx({ amount: -1000, cat: 'food', date: monthsAgoIso(1, 5) }),
      tx({ amount: -2000, cat: 'food', date: thisMonthIso(5) }),
    ];
    expect(detectAnomalies(txs)).toEqual([]);
  });
});

describe('detectOutlierTransaction', () => {
  it('returns null when no category has enough samples', () => {
    const txs = Array.from({ length: 4 }, (_, i) =>
      tx({ amount: -10_000, cat: 'food', date: daysAgo(i + 1), id: `f-${i}` }),
    );
    expect(detectOutlierTransaction(txs)).toBeNull();
  });

  it('flags a transaction more than 3σ above the category mean', () => {
    // 8 routine ₩10k food txs + 1 huge ₩500k → mean ~64k, std ~155k, z ~2.8 (just under 3σ).
    // Using larger spike ensures we cross 3σ deterministically.
    const routine = Array.from({ length: 10 }, (_, i) =>
      tx({ amount: -10_000, cat: 'food', date: daysAgo(i + 1), id: `r-${i}` }),
    );
    const spike = tx({
      id: 'spike',
      amount: -2_000_000,
      cat: 'food',
      date: daysAgo(2),
      merchant: '큰 거래',
    });
    const result = detectOutlierTransaction([...routine, spike]);
    expect(result).not.toBeNull();
    expect(result?.tx.id).toBe('spike');
    expect(result?.zScore).toBeGreaterThanOrEqual(3);
  });

  it('does not flag inside a category with very tight variance', () => {
    // All same amount → std = 0 → can't be outlier-by-σ.
    const txs = Array.from({ length: 10 }, (_, i) =>
      tx({ amount: -10_000, cat: 'food', date: daysAgo(i + 1), id: `c-${i}` }),
    );
    expect(detectOutlierTransaction(txs)).toBeNull();
  });
});

describe('weeklyDigest', () => {
  it('returns 0/0/0 when there are no recent transactions', () => {
    const r = weeklyDigest([]);
    expect(r.thisWeek).toBe(0);
    expect(r.lastWeek).toBe(0);
    expect(r.delta).toBe(0);
  });

  // Pinned "now": Wednesday 2026-11-11 15:00 local. Monday-start week.
  const WED = new Date(2026, 10, 11, 15, 0, 0);
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).toISOString();

  it('compares week-to-date against the same elapsed span of last week', () => {
    const txs: Transaction[] = [
      tx({ amount: -50_000, date: at(2026, 10, 10), cat: 'food' }), // Tue this week
      tx({ amount: -25_000, date: at(2026, 10, 3), cat: 'food' }), // Tue last week (in span)
      tx({ amount: -99_000, date: at(2026, 10, 6), cat: 'food' }), // Fri last week (out of span)
    ];
    const r = weeklyDigest(txs, WED);
    expect(r.thisWeek).toBe(50_000);
    expect(r.lastWeek).toBe(25_000);
    expect(r.lastWeekFull).toBe(124_000);
    expect(r.delta).toBe(100);
  });

  it('treats Sunday as the END of the week (Monday-start)', () => {
    const SUN = new Date(2026, 10, 8, 10, 0, 0); // Sun 2026-11-08
    const txs: Transaction[] = [
      tx({ amount: -40_000, date: at(2026, 10, 3), cat: 'food' }), // Tue 11-03 — same week as SUN
    ];
    expect(weeklyDigest(txs, SUN).thisWeek).toBe(40_000);
  });
});

describe('monthPace', () => {
  it('compares month-to-date against the same day of last month', () => {
    const NOW = new Date(2026, 10, 10, 18, 0, 0); // Nov 10
    const at = (m: number, d: number) => new Date(2026, m, d, 12).toISOString();
    const txs: Transaction[] = [
      tx({ amount: -30_000, date: at(10, 2) }), // Nov 2
      tx({ amount: -20_000, date: at(10, 9) }), // Nov 9
      tx({ amount: -40_000, date: at(9, 5) }), // Oct 5 — counts toward "same day"
      tx({ amount: -100_000, date: at(9, 25) }), // Oct 25 — after day 10, excluded
    ];
    const p = monthPace(ledgerIndex(txs), 'personal', NOW);
    expect(p.thisToDate).toBe(50_000);
    expect(p.lastAtSameDay).toBe(40_000);
    expect(p.lastTotal).toBe(140_000);
    expect(p.deltaPct).toBe(25);
    expect(p.thisCum).toHaveLength(10);
    expect(p.projection).toBe(150_000); // 50k / 10 days × 30
  });

  it('returns null deltaPct when last month had nothing by this day', () => {
    const NOW = new Date(2026, 10, 3, 12);
    const p = monthPace(
      ledgerIndex([tx({ amount: -10_000, date: new Date(2026, 10, 1, 12).toISOString() })]),
      'personal',
      NOW,
    );
    expect(p.deltaPct).toBeNull();
  });

  it('reads one ledger only', () => {
    const NOW = new Date(2026, 10, 10, 18);
    const txs = [
      tx({ amount: -30_000, date: new Date(2026, 10, 2, 12).toISOString() }),
      tx({ amount: -900_000, scope: 'business', date: new Date(2026, 10, 3, 12).toISOString() }),
    ];
    expect(monthPace(ledgerIndex(txs), 'personal', NOW).thisToDate).toBe(30_000);
    expect(monthPace(ledgerIndex(txs), 'business', NOW).thisToDate).toBe(900_000);
  });
});

describe('stats aggregates (from the ledger index)', () => {
  // Wednesday 2026-11-11 15:00 — the week started Monday 11-09.
  const WED = new Date(2026, 10, 11, 15);
  const on = (m: number, d: number) => new Date(2026, m, d, 12).toISOString();

  it('sums Monday-start weeks, Sunday belonging to the week before', () => {
    const txs = [
      tx({ amount: -50_000, date: on(10, 10) }), // Tue this week
      tx({ amount: -25_000, date: on(10, 3) }), // Tue last week
      tx({ amount: -10_000, date: on(10, 8) }), // Sun — still last week
      tx({ amount: -7_000, date: on(9, 30) }), // Fri two weeks ago
      tx({ amount: -3_000, date: on(10, 1) }), // Sun two weeks ago
      tx({ amount: 1_000_000, cat: 'salary', date: on(10, 10) }), // income is not spending
    ];
    expect(weekBars(ledgerIndex(txs), 'personal', WED)).toEqual([
      { label: '3주 전', expense: 0 },
      { label: '2주 전', expense: 10_000 },
      { label: '지난 주', expense: 35_000 },
      { label: '이번 주', expense: 50_000 },
    ]);
  });

  it('gives six months oldest first, money in including 대표 보수', () => {
    const txs = [
      tx({ amount: -40_000, date: on(10, 2) }),
      tx({ amount: 500_000, cat: 'owner_pay', transferPairId: 'p1', date: on(10, 5) }),
      tx({ amount: 300_000, cat: 'owner_pay', transferPairId: 'settle-1', date: on(10, 6) }),
      tx({ amount: -20_000, date: on(6, 2) }),
    ];
    const months = monthBars(ledgerIndex(txs), 'personal', WED);
    expect(months.map((m) => m.ym)).toEqual([
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
    ]);
    expect(months[5]).toMatchObject({ label: '11월', expense: 40_000, inflow: 500_000 });
    expect(months[1].expense).toBe(20_000);
  });

  it("ranks this month's categories with splits under their own categories", () => {
    const txs = [
      tx({
        amount: -60_000,
        cat: 'living',
        splits: [
          { cat: 'food', amount: 40_000 },
          { cat: 'living', amount: 20_000 },
        ],
        date: on(10, 4),
      }),
      tx({ amount: -30_000, cat: 'cafe', date: on(10, 5) }),
    ];
    const { categories } = statsAggregate(ledgerIndex(txs), 'personal', WED);
    expect(categories).toEqual([
      { cat: 'food', value: 40_000 },
      { cat: 'cafe', value: 30_000 },
      { cat: 'living', value: 20_000 },
    ]);
    expect(categoryShares(new Map([['a', 0]]))).toEqual([]);
  });
});

describe('anomalies count split parts under their own categories', () => {
  it('flags a category that only shows up through a split row, the same from rows or the index', () => {
    const NOW = new Date(2026, 10, 20, 12);
    const at = (m: number, d: number) => new Date(2026, m, d, 12).toISOString();
    const txs: Transaction[] = [
      tx({ amount: -100_000, cat: 'food', date: at(7, 5) }),
      tx({ amount: -100_000, cat: 'food', date: at(8, 5) }),
      tx({ amount: -100_000, cat: 'food', date: at(9, 5) }),
      tx({
        amount: -200_000,
        cat: 'living',
        splits: [
          { cat: 'food', amount: 160_000 },
          { cat: 'living', amount: 40_000 },
        ],
        date: at(10, 5),
      }),
    ];
    const fromRows = detectAnomalies(txs, NOW);
    expect(fromRows.map((a) => a.cat)).toEqual(['food']);
    expect(fromRows[0].deltaPct).toBe(60);
    expect(anomaliesFromIndex(ledgerIndex(txs), 'personal', NOW)).toEqual(fromRows);
  });
});

describe('scheduledByDay', () => {
  const NOW = new Date(2026, 11, 9, 12); // Wed 2026-12-09
  const UNTIL = new Date(2027, 0, 31, 23, 59, 59, 999);
  const item = (over: Partial<RecurringItem>): RecurringItem => ({
    id: over.id ?? 'r',
    name: over.name ?? '정기',
    emoji: '',
    amount: 17_000,
    day: 14,
    cat: 'subs',
    scope: 'personal',
    ...over,
  });
  const loan: Loan = {
    id: 'car',
    name: '자동차 할부',
    emoji: '',
    scope: 'personal',
    lender: '캐피탈',
    principal: 20_000_000,
    remaining: 10_000_000,
    rate: 5,
    termMonths: 60,
    monthlyPayment: 459_285,
    startDate: '2026-04-14',
    dueDate: '2031-04-14',
    color: '',
    paymentDay: 14,
  };
  const card: Account = {
    id: 'amex',
    name: '카드',
    bank: '카드사',
    type: 'card',
    balance: -300_000,
    color: '',
    scope: 'personal',
    billingDay: 14,
    announcedBill: { amount: 280_000, due: '2026-12-14', at: '2026-12-05T00:00:00Z' },
  };

  const run = (over: Partial<Parameters<typeof scheduledByDay>[0]> = {}) =>
    scheduledByDay({
      recurring: [],
      loans: [],
      accounts: [],
      tx: [],
      scope: 'personal',
      now: NOW,
      until: UNTIL,
      usdKrw: 1400,
      ...over,
    });

  it('lists each month an item runs in, from today to the end of next month', () => {
    const out = run({
      recurring: [
        item({ id: 'subs', name: '구독' }),
        item({ id: 'bundled', mode: 'none' }),
        item({ id: 'yearly', name: '연회비', everyMonths: 12, month: 1, day: 5, amount: 99_000 }),
        item({ id: 'gone', cancelledAt: '2026-12-01T00:00:00Z' }),
        item({ id: 'biz', scope: 'business' }),
        item({ id: 'usd', name: '달러', day: 20, usd: 20, amount: 1 }),
        item({ id: 'pay', name: '보수', day: 25, amount: 3_000_000, cat: 'salary' }),
        item({
          id: 'posted',
          name: '오늘 낸 것',
          day: 9,
          postedThrough: new Date(2026, 11, 9, 9, 0, 1).toISOString(),
        }),
      ],
    });
    const names = (day: string) => (out.get(day) ?? []).map((s) => s.name);
    expect(names('2026-12-14')).toEqual(['구독']);
    expect(names('2027-01-14')).toEqual(['구독']);
    expect(names('2027-01-05')).toEqual(['연회비']);
    expect(names('2026-12-09')).toEqual([]);
    expect(names('2027-01-09')).toEqual(['오늘 낸 것']);
    expect(out.get('2026-12-20')?.[0].amount).toBe(-28_000);
    expect(out.get('2026-12-25')?.[0].amount).toBe(3_000_000);
    expect(out.has('2027-02-14')).toBe(false);
    const all = [...out.values()].flat().map((s) => s.id);
    expect(
      all.some((id) => id.includes('bundled') || id.includes('gone') || id.includes('biz')),
    ).toBe(false);
  });

  it('adds loan payments and the card bill — the announced amount when there is one — biggest first', () => {
    const out = run({
      recurring: [item({ id: 'subs', name: '구독' })],
      loans: [loan],
      accounts: [card],
    });
    expect(out.get('2026-12-14')?.map((s) => [s.kind, s.amount])).toEqual([
      ['loan', -459_285],
      ['card', -280_000],
      ['recurring', -17_000],
    ]);
    expect(out.get('2027-01-14')?.map((s) => s.kind)).toEqual(['loan', 'recurring']);
    // A loan without a payment day has no date to show.
    expect(run({ loans: [{ ...loan, paymentDay: undefined }] }).size).toBe(0);
  });
});

// ─── helpers ───
function monthsAgoIso(months: number, day: number): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() - months, day, 12, 0, 0);
  return d.toISOString();
}
function thisMonthIso(day: number): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), day, 12, 0, 0);
  return d.toISOString();
}

describe('detectPatterns', () => {
  it('returns nothing with fewer than 10 recent expenses', () => {
    const txs = Array.from({ length: 5 }, (_, i) => tx({ date: daysAgo(i), amount: -10_000 }));
    expect(detectPatterns(txs)).toEqual([]);
  });

  it('compares weekend vs weekday spend per CALENDAR day, not per transaction', () => {
    // 28 consecutive days, one tx per day: weekends 30k, weekdays 10k → +200%
    const txs: Transaction[] = Array.from({ length: 28 }, (_, i) => {
      const date = daysAgo(i);
      const w = new Date(date).getDay();
      const weekend = w === 0 || w === 6;
      return tx({ date, amount: weekend ? -30_000 : -10_000, cat: 'food', id: `wk-${i}` });
    });
    const found = detectPatterns(txs).find((p) => p.kind === 'weekend-vs-weekday');
    expect(found).toBeDefined();
    if (found?.kind === 'weekend-vs-weekday') {
      expect(Math.round(found.weekendAvg)).toBe(30_000);
      expect(Math.round(found.weekdayAvg)).toBe(10_000);
      expect(found.deltaPct).toBe(200);
    }
  });

  it('detects a recurring weekday bias for one category', () => {
    // Mondays: cafe 12k. Every other day: cafe 1.5k.
    const txs: Transaction[] = Array.from({ length: 28 }, (_, i) => {
      const date = daysAgo(i);
      const monday = new Date(date).getDay() === 1;
      return tx({ date, amount: monday ? -12_000 : -1_500, cat: 'cafe', id: `mon-${i}` });
    });
    const found = detectPatterns(txs).find((p) => p.kind === 'weekday-category');
    expect(found).toBeDefined();
    if (found?.kind === 'weekday-category') {
      expect(found.weekday).toBe(1);
      expect(found.cat).toBe('cafe');
      expect(found.ratio).toBeGreaterThan(1.6);
    }
  });

  it('detects a 3-month category trend', () => {
    const txs: Transaction[] = [
      // 60–90 days ago: cafe 15k total
      tx({ date: daysAgo(65), amount: -5_000, cat: 'cafe' }),
      tx({ date: daysAgo(70), amount: -5_000, cat: 'cafe' }),
      tx({ date: daysAgo(75), amount: -5_000, cat: 'cafe' }),
      // last 30 days: cafe 45k total → +200%
      tx({ date: daysAgo(5), amount: -15_000, cat: 'cafe' }),
      tx({ date: daysAgo(10), amount: -15_000, cat: 'cafe' }),
      tx({ date: daysAgo(15), amount: -15_000, cat: 'cafe' }),
      // filler so we cross the 10-tx minimum (no baseline in oldest bucket → no trend)
      ...[20, 25, 35, 40, 45, 50].map((d) => tx({ date: daysAgo(d), amount: -8_000, cat: 'food' })),
    ];
    const found = detectPatterns(txs).find((p) => p.kind === 'category-trend');
    expect(found).toBeDefined();
    if (found?.kind === 'category-trend') {
      expect(found.cat).toBe('cafe');
      expect(found.deltaPct).toBe(200);
    }
  });

  it('sees a trend that only exists in split parts', () => {
    const split = (cafe: number) => [
      { cat: 'cafe', amount: cafe },
      { cat: 'living', amount: 1_000 },
    ];
    const txs: Transaction[] = [
      ...[65, 70, 75].map((d) =>
        tx({ date: daysAgo(d), amount: -6_000, cat: 'living', splits: split(5_000) }),
      ),
      ...[5, 10, 15].map((d) =>
        tx({ date: daysAgo(d), amount: -16_000, cat: 'living', splits: split(15_000) }),
      ),
      ...[20, 25, 35, 40, 45, 50].map((d) => tx({ date: daysAgo(d), amount: -8_000, cat: 'food' })),
    ];
    const found = detectPatterns(txs).find((p) => p.kind === 'category-trend');
    expect(found?.kind === 'category-trend' && found.cat).toBe('cafe');
  });
});
