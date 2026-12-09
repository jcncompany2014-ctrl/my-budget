import { describe, expect, it } from 'vitest';
import {
  budgetLines,
  budgetsFor,
  matchFixed,
  monthBudgetLines,
  REST_KEY,
  rowsOfMonth,
} from '@/lib/budgets';
import { localDayKey } from '@/lib/dates';
import { ledgerIndex, monthAgg } from '@/lib/ledger-index';
import { buildMoneySnapshot, type SnapshotInput, summaryRows } from '@/lib/money-check';
import { computeSkeleton, homeBudget, type SkeletonInput, scanLedger } from '@/lib/money-skeleton';
import { DEFAULT_PRINCIPLES } from '@/lib/principles';
import { moneyCheckMarkdown } from '@/lib/report-markdown';
import type { Account, Budget, RecurringItem, Transaction } from '@/lib/types';

/**
 * One budget-line rule and one 비상금 for every screen: home (BudgetCard ·
 * 돈의 골격), 예산 (useMonthBudget), the 돈 점검 and its markdown.
 */

// Wednesday Dec 9 2026, noon. December has 31 days: 23 left including today.
const TODAY = new Date(2026, 11, 9, 12);
const YM = '2026-12';
const USD = 1400;

let seq = 0;
const at = (month: number, day: number, hour = 12, minute = 0) =>
  new Date(2026, month, day, hour, minute).toISOString();
const row = (over: Partial<Transaction>): Transaction => ({
  id: over.id ?? `t${seq++}`,
  date: at(11, 2),
  amount: -10_000,
  cat: 'food',
  merchant: '가게',
  acc: 'card',
  scope: 'personal',
  ...over,
});

const item = (over: Partial<RecurringItem> & { id: string }): RecurringItem => ({
  name: over.id,
  emoji: '',
  amount: 10_000,
  day: 1,
  cat: 'subs',
  scope: 'personal',
  ...over,
});

const acc = (over: Partial<Account> & { id: string }): Account => ({
  name: over.id,
  bank: '',
  type: 'bank',
  balance: 0,
  color: '',
  scope: 'personal',
  ...over,
});

const ACCOUNTS: Account[] = [
  acc({ id: 'main', balance: 3_000_000, main: true }),
  acc({ id: 'wallet', type: 'cash', balance: 200_000 }),
  acc({ id: 'leap', balance: 9_000_000, locked: true }),
  acc({ id: 'card', type: 'card', balance: -400_000 }),
  acc({ id: 'stock', type: 'investment', balance: 5_000_000 }),
  // The business ledger's money and card bill are not the personal 비상금.
  acc({ id: 'biz', scope: 'business', balance: 10_000_000, main: true }),
  acc({ id: 'biz-card', scope: 'business', type: 'card', balance: -900_000 }),
];

const RECORD: Record<string, Budget> = {
  food: { limit: 500_000 },
  health: { limit: 100_000 },
  subs: { limit: 60_000 },
  [REST_KEY]: { limit: 300_000 },
  biz_purchase: { limit: 1_000_000 },
};
const BUDGETS = budgetsFor(RECORD, 'personal');

const RECURRING: RecurringItem[] = [
  item({ id: 'video', name: '영상', amount: 13_500, day: 3, postedThrough: at(11, 3, 9, 1) }),
  item({ id: 'ai', name: 'Claude', usd: 20, amount: 26_000, day: 5, mode: 'card' }),
  item({ id: 'phone', name: '통신', cat: 'telecom', amount: 59_000, day: 20 }),
  item({
    id: 'tel',
    name: '인터넷',
    cat: 'telecom',
    amount: 30_000,
    day: 9,
    postedThrough: at(10, 9, 9, 1),
  }),
  item({
    id: 'gym',
    name: '헬스장',
    cat: 'health',
    amount: 50_000,
    day: 9,
    postedThrough: at(10, 9, 9, 1),
  }),
  item({
    id: 'music',
    name: '멜론',
    amount: 10_900,
    day: 7,
    mode: 'card',
    postedThrough: at(10, 7, 9),
  }),
  item({ id: 'bundle', name: '부가서비스', amount: 4_900, day: 15, mode: 'none' }),
  item({
    id: 'sav',
    name: '적금',
    cat: 'saving',
    toAcc: 'leap',
    amount: 700_000,
    postedThrough: at(11, 1, 9, 1),
  }),
  item({
    id: 'cloud',
    name: '클라우드',
    cat: 'biz_cloud',
    amount: 33_000,
    day: 10,
    scope: 'business',
    mode: 'card',
  }),
];

/** December up to the morning of the 9th, before today's 정기결제 are posted. */
const DECEMBER: Transaction[] = [
  // Local-day month edges: the 30th of November is not December's.
  row({ date: at(10, 30, 23, 30), amount: -20_000 }),
  row({ date: at(11, 1, 0, 30), amount: -30_000 }),
  // 적금: money moved, both legs.
  row({
    id: 'recur-2026-11-sav',
    date: at(11, 1, 9),
    amount: -700_000,
    cat: 'saving',
    transferPairId: 'recur-2026-11-sav',
    recurring: true,
    acc: 'main',
  }),
  row({
    id: 'recur-2026-11-sav-in',
    date: at(11, 1, 9),
    amount: 700_000,
    cat: 'transfer',
    transferPairId: 'recur-2026-11-sav',
    recurring: true,
    acc: 'leap',
  }),
  // A split: each part under its own category.
  row({
    cat: 'living',
    amount: -60_000,
    splits: [
      { cat: 'food', amount: 40_000 },
      { cat: 'etc', amount: 20_000 },
    ],
  }),
  row({
    id: 'recur-2026-11-video',
    date: at(11, 3, 9),
    amount: -13_500,
    cat: 'subs',
    merchant: '영상',
    recurring: true,
  }),
  row({ date: at(11, 4), amount: -8_000, cat: 'cafe' }),
  row({ date: at(11, 4, 13), amount: -100_000, cat: 'transfer', transferPairId: 'x' }),
  // The dollar subscription, charged at about its won price.
  row({ date: at(11, 5, 9, 30), amount: -29_500, cat: 'subs', merchant: 'CLAUDE.AI SUBSCRIPTION' }),
  // A refund is money in: it does not shrink a line.
  row({ date: at(11, 6), amount: 15_000, cat: 'refund' }),
  row({ date: at(11, 6, 13), amount: -45_000, cat: 'shopping' }),
  row({ date: at(11, 7), amount: -12_000, cat: 'health' }),
  // Loan instalments: 고정, never 그 외 전부.
  row({
    id: 'loan-2026-11-car',
    date: at(11, 8, 9),
    amount: -83_333,
    cat: 'loan_payment',
    recurring: true,
  }),
  row({
    id: 'loan-2026-11-car-p',
    date: at(11, 8, 9),
    amount: -375_952,
    cat: 'loan_principal',
    recurring: true,
  }),
  // The business ledger stays out of personal lines, whatever its category.
  row({
    date: at(11, 8, 14),
    amount: -500_000,
    cat: 'biz_purchase',
    scope: 'business',
    acc: 'biz',
  }),
  row({ date: at(11, 8, 15), amount: -70_000, cat: 'food', scope: 'business', acc: 'biz' }),
  // A business category filed in the personal ledger: spending, but no personal line's.
  row({ date: at(11, 8, 16), amount: -5_000, cat: 'biz_shipping' }),
  // Today.
  row({ date: at(11, 9, 8), amount: -4_500, cat: 'cafe' }),
  row({ date: at(11, 9, 10), amount: -3_000, cat: 'cc-old' }), // an old custom category
];

/** Later the same day: the app posted the 9th's 정기결제 and the 멜론 card charge came in. */
const LATER: Transaction[] = [
  ...DECEMBER,
  row({
    id: 'recur-2026-11-gym',
    date: at(11, 9, 9),
    amount: -50_000,
    cat: 'health',
    merchant: '헬스장',
    recurring: true,
  }),
  row({
    id: 'recur-2026-11-tel',
    date: at(11, 9, 9),
    amount: -30_000,
    cat: 'telecom',
    merchant: '인터넷',
    recurring: true,
  }),
  row({ date: at(11, 9, 11), amount: -10_900, cat: 'subs', merchant: '멜론' }),
];

const home = (tx: Transaction[]) =>
  homeBudget({ tx, budgets: BUDGETS, recurring: RECURRING, today: TODAY, usdKrw: USD });

/** What 예산 (useMonthBudget) computes for the month, from its pure parts. */
function budgetScreen(tx: Transaction[]) {
  const items = RECURRING.filter((r) => r.scope === 'personal');
  const fixed = matchFixed(rowsOfMonth(tx, 'personal', YM), items, YM, USD);
  return budgetLines(
    BUDGETS,
    monthAgg(ledgerIndex(tx), 'personal', YM).byCat,
    'personal',
    fixed.byCat,
  );
}

const snapshotInput = (over: Partial<SnapshotInput> = {}): SnapshotInput => ({
  ym: YM,
  now: TODAY,
  tx: DECEMBER,
  accounts: ACCOUNTS,
  recurring: RECURRING,
  budgets: BUDGETS,
  principles: DEFAULT_PRINCIPLES,
  history: {},
  usdKrw: USD,
  ...over,
});

describe('one set of budget lines', () => {
  it('home, 예산 and the 돈 점검 show the same lines', () => {
    for (const tx of [DECEMBER, LATER]) {
      const lines = home(tx).budget?.lines;
      expect(lines).toBeDefined();
      expect(lines).toEqual(budgetScreen(tx));
      const snap = buildMoneySnapshot(snapshotInput({ tx }));
      expect(snap.budgets).toEqual(
        lines?.map((l) => ({ cat: l.key, limit: l.limit, used: Math.round(l.used) })),
      );
      // The maintenance writer reads the raw record; a business key changes nothing.
      expect(buildMoneySnapshot(snapshotInput({ tx, budgets: RECORD })).budgets).toEqual(
        snap.budgets,
      );
      // Home's row pass keeps the month's rows exactly as rowsOfMonth does.
      expect(scanLedger(tx, TODAY).monthRows).toEqual(rowsOfMonth(tx, 'personal', YM));
    }
  });

  it('counts what the definition says, line by line', () => {
    expect(home(DECEMBER).budget?.lines).toEqual([
      // 30,000 on the 1st + the split's 40,000; not November's 30th, not the business 70,000.
      { key: 'food', name: '식비', limit: 500_000, used: 70_000 },
      { key: 'health', name: '의료·건강', limit: 100_000, used: 12_000 },
      // A line of its own counts its fixed charges: 영상 13,500 + Claude 29,500.
      { key: 'subs', name: '구독', limit: 60_000, used: 43_000 },
      // etc 20,000 (split) + cafe 12,500 + shopping 45,000 + cc-old 3,000 — no loans,
      // no refund, no business category.
      { key: REST_KEY, name: '그 외 전부', limit: 300_000, used: 80_500 },
    ]);
    // Later: the posted 통신 (no line of its own) is 고정, so 그 외 전부 does not move.
    expect(home(LATER).budget?.lines.map((l) => [l.key, l.used])).toEqual([
      ['food', 70_000],
      ['health', 62_000],
      ['subs', 53_900],
      [REST_KEY, 80_500],
    ]);
  });

  it('the markdown carries the same lines by the same names', () => {
    const snap = buildMoneySnapshot(snapshotInput());
    const md = moneyCheckMarkdown(snap).split('\n');
    expect(md).toContain('- 식비 7만원 / 50만원');
    expect(md).toContain('- 의료·건강 1만원 / 10만원');
    expect(md).toContain('- 구독 4만원 / 6만원');
    expect(md).toContain('- 그 외 전부 8만원 / 30만원');
  });
});

describe('오늘 쓸 수 있는 돈', () => {
  it('sets aside what is still to come on a line of its own, and does not move when it posts', () => {
    const before = home(DECEMBER).budget;
    const after = home(LATER).budget;
    if (!before || !after) throw new Error('no budget');
    // Set aside: 헬스장 50,000 (due today) and 멜론 10,900 (card, its day gone by,
    // the charge not in yet). Not 통신 (그 외 전부 plans it), the bundle or 적금.
    expect(before.allowance.setAside).toBe(60_900);
    // (960,000 − 198,000 before today − 60,900) ÷ 23 days.
    expect(before.allowance.todayAllowance).toBe(Math.floor(701_100 / 23));
    expect(before.allowance.todayLeft).toBe(Math.floor(701_100 / 23) - 7_500);
    // Posted and charged: the same day, the same figures.
    expect(after.allowance.todayAllowance).toBe(before.allowance.todayAllowance);
    expect(after.allowance.todayLeft).toBe(before.allowance.todayLeft);
    expect(after.allowance.setAside).toBe(60_900);
    expect(after.used - before.used).toBe(60_900);
  });

  it('a dollar 정기결제: set aside at its won price, then paid by its card row', () => {
    const dec4 = new Date(2026, 11, 4, 12);
    const early = DECEMBER.filter((t) => localDayKey(t.date) <= '2026-12-04');
    const b = homeBudget({
      tx: early,
      budgets: BUDGETS,
      recurring: RECURRING,
      today: dec4,
      usdKrw: USD,
    }).budget;
    // Claude $20 × 1,400 = 28,000 (not the 26,000 last written down), 헬스장, 멜론.
    expect(b?.allowance.setAside).toBe(28_000 + 50_000 + 10_900);
    // The 29,500 'CLAUDE.AI SUBSCRIPTION' row of the 5th is its payment.
    const { fixed } = monthBudgetLines({
      budgets: BUDGETS,
      scope: 'personal',
      ym: YM,
      byCat: monthAgg(ledgerIndex(DECEMBER), 'personal', YM).byCat,
      rows: rowsOfMonth(DECEMBER, 'personal', YM),
      items: RECURRING,
      usdKrw: USD,
    });
    // 적금's posted withdrawal pays it too, but is money moved: no line counts it.
    expect([...fixed.paid.keys()].sort()).toEqual(['ai', 'sav', 'video']);
    expect(fixed.paid.get('ai')?.amount).toBe(-29_500);
    // Counted as 고정: the app's own rows (영상, the car instalment), then the card row.
    expect(fixed.rows.map((t) => t.amount)).toEqual([-13_500, -83_333, -375_952, -29_500]);
  });

  it('labels a month too thinly recorded to trust', () => {
    expect(home(DECEMBER).budget?.thin).toBeNull();
    const thin = [row({ date: at(11, 2) }), row({ date: at(11, 3) })];
    expect(home(thin).budget?.thin).toEqual({ recorded: 2, elapsed: 9 });
  });

  it('has no card figures without a personal budget', () => {
    const none = homeBudget({ tx: DECEMBER, budgets: {}, recurring: RECURRING, today: TODAY });
    expect(none.budget).toBeNull();
    // 오늘 쓴 돈 is every personal category: cafe 4,500 + cc-old 3,000.
    expect(none.spentToday).toBe(7_500);
  });
});

describe('one 비상금', () => {
  /** Every day of a month has a row; the month adds up to `total`. */
  const fullMonth = (month: number, total: number) => {
    const days = new Date(2026, month + 1, 0).getDate();
    const out = Array.from({ length: days }, (_, i) =>
      row({ date: at(month, i + 1), amount: -10_000 }),
    );
    out[0] = { ...out[0], amount: -(total - (days - 1) * 10_000) };
    return out;
  };
  const RECORDED = [
    ...fullMonth(8, 1_500_000),
    ...fullMonth(9, 1_500_000),
    ...fullMonth(10, 1_500_000),
    row({ date: at(11, 2), amount: -40_000 }),
  ];

  const skeleton = (over: Partial<SkeletonInput> = {}) =>
    computeSkeleton({
      tx: RECORDED,
      accounts: ACCOUNTS,
      recurring: [],
      loans: [],
      investmentValueOf: (a) => a.balance,
      principles: DEFAULT_PRINCIPLES,
      today: TODAY,
      budgets: BUDGETS,
      ...over,
    }).rows.find((r) => r.id === 'emergency');

  const check = (over: Partial<SnapshotInput> = {}) =>
    buildMoneySnapshot(snapshotInput({ tx: RECORDED, budgets: RECORD, ...over }));

  it('home and the 돈 점검 show the same months and the same 바로 쓸 돈', () => {
    // 300만 + 20만 cash − 40만 card = 280만, over 150만 a month: 1.86… → 1.8.
    const r = skeleton();
    expect(r?.value).toBe('1.8개월치');
    expect(r?.sub).toContain('바로 쓸 돈 280만');
    expect(r?.estimate).toBeUndefined();
    // This month's check, and November's done on December 3rd, average the same months.
    for (const over of [{}, { ym: '2026-11', now: new Date(2026, 11, 3, 10) }]) {
      const s = check(over);
      expect(s.spendable).toBe(2_800_000);
      expect(s.emergency).toEqual({ months: 1.8, estimated: false });
      expect(summaryRows(s).find((x) => x.key === 'emergency')).toMatchObject({
        value: '1.8개월',
        sub: '바로 쓸 돈 280만원',
      });
    }
    // Home on December 3rd agrees too.
    expect(skeleton({ today: new Date(2026, 11, 3, 10) })?.value).toBe('1.8개월치');
  });

  it('estimate from the same plan on both, or no figure on both', () => {
    const thin = [row({ date: at(10, 3) })];
    // The plan: 50 + 10 + 6 + 30 = 96만 a month → 280 / 96 = 2.91… → 2.9.
    expect(skeleton({ tx: thin })).toMatchObject({ value: '2.9개월치', estimate: true });
    expect(check({ tx: thin }).emergency).toEqual({ months: 2.9, estimated: true });
    // The spending cap, when set, is the plan on both.
    const principles = { ...DEFAULT_PRINCIPLES, spendCap: 1_400_000 };
    expect(skeleton({ tx: thin, principles })?.value).toBe('2.0개월치');
    expect(check({ tx: thin, principles }).emergency).toEqual({ months: 2, estimated: true });
    // Neither: '—' on both, never a made-up month.
    expect(skeleton({ tx: thin, budgets: {} })?.value).toBe('—');
    const none = check({ tx: thin, budgets: {} });
    expect(none.emergency).toEqual({ months: null, estimated: false });
    expect(summaryRows(none).find((x) => x.key === 'emergency')?.value).toBe('—');
  });

  it('owing more on the card than there is cash reads 0 on both', () => {
    const accounts = ACCOUNTS.map((a) => (a.id === 'card' ? { ...a, balance: -4_000_000 } : a));
    expect(skeleton({ accounts })?.value).toBe('0.0개월치');
    expect(check({ accounts }).emergency).toEqual({ months: 0, estimated: false });
  });
});
