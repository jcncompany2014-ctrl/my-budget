import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { computePnl, pnlByMonth } from '@/lib/biz-pnl';
import { monthlyClosing } from '@/lib/closing';
import { goalProgress, monthsGoalNote } from '@/lib/goals';
import { buildMoneySnapshot, type MoneyCheck, summaryRows } from '@/lib/money-check';
import { computeSkeleton, type SkeletonInput } from '@/lib/money-skeleton';
import { holdsForActions, holdWakeMs, MAX_TIMER_MS, nextActions } from '@/lib/next-actions';
import { DEFAULT_PRINCIPLES } from '@/lib/principles';
import { friendReceivables, receivableSummary } from '@/lib/receivables';
import { moneyCheckMarkdown } from '@/lib/report-markdown';
import { matchesSearch, searchTerms, termIn } from '@/lib/search-view';
import type { Account, Hold, SavingsGoal, Transaction } from '@/lib/types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const source = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

let seq = 0;
const row = (over: Partial<Transaction>): Transaction => ({
  id: over.id ?? `x${seq++}`,
  date: new Date(2026, 11, 3, 12).toISOString(),
  amount: -10_000,
  cat: 'food',
  merchant: '가게',
  acc: 'main',
  scope: 'personal',
  ...over,
});
const on = (m: number, d: number, over: Partial<Transaction>) =>
  row({ date: new Date(2026, m, d, 12).toISOString(), ...over });

const acc = (over: Partial<Account> & { id: string }): Account => ({
  name: over.id,
  bank: '',
  type: 'bank',
  balance: 0,
  color: '',
  scope: 'personal',
  ...over,
});

/* ─── 1. C34: the running month's 결산 stops at today ───────────────── */

describe('C34 — 결산 of the month still running stops at today', () => {
  const NOW = new Date(2026, 11, 9, 12); // December 9th
  const rows = [
    on(10, 5, { amount: -100_000 }),
    on(10, 25, { amount: -300_000 }),
    on(11, 1, { amount: 2_000_000, cat: 'salary', merchant: '회사' }),
    on(11, 3, { amount: -100_000, merchant: '고깃집' }),
    on(11, 9, { amount: -20_000, cat: 'cafe', merchant: '카페' }),
    // Entered ahead: dated later this month.
    on(11, 25, { amount: -500_000, cat: 'shopping', merchant: '백화점' }),
    on(11, 20, { amount: 300_000, cat: 'income', merchant: '부수입' }),
  ];

  it('counts only the rows up to today under “N일까지”', () => {
    const c = monthlyClosing(rows, 2026, 11, NOW);
    expect(c.asOfDay).toBe(9);
    expect(c.expense).toBe(120_000);
    expect(c.income).toBe(2_000_000);
    expect(c.net).toBe(1_880_000);
    expect(c.avgDailySpend).toBeCloseTo(120_000 / 9);
    expect(c.loggedDays).toBe(3);
    expect(c.txCount).toBe(3);
    // The categories and their comparison with last month up to the 9th.
    expect(c.topCategories.map((t) => t.cat)).toEqual(['food', 'cafe']);
    expect(c.topCategories[0]).toMatchObject({ amount: 100_000, prevAmount: 100_000, deltaPct: 0 });
    expect(c.prevExpense).toBe(100_000);
    expect(c.expenseDeltaPct).toBe(20);
    // The trivia read the same rows.
    expect(c.biggest).toMatchObject({ merchant: '고깃집', amount: 100_000 });
  });

  it('a month that is over still counts every row of it', () => {
    const c = monthlyClosing(rows, 2026, 11, new Date(2027, 0, 2, 12));
    expect(c.asOfDay).toBeNull();
    expect(c.expense).toBe(620_000);
    expect(c.income).toBe(2_300_000);
    expect(c.prevExpense).toBe(400_000);
  });

  it('the page says up to which day there is nothing', () => {
    const page = source('src/app/reports/closing/page.tsx');
    expect(page).toContain('일까지 기록이 없어요');
  });
});

/* ─── 2. A refunded sale lowers 매출 ────────────────────────────────── */

describe('사업 결산 — a refunded sale lowers 매출, as the P&L has it', () => {
  const biz = (m: number, d: number, over: Partial<Transaction>) =>
    on(m, d, { scope: 'business', acc: 'biz', ...over });
  const rows = [
    biz(10, 4, { amount: 900_000, cat: 'biz_sales_card', merchant: '단건 매출' }),
    biz(10, 5, { amount: -30_000, cat: 'biz_sales_card', merchant: '환불' }),
    biz(10, 6, { amount: -100_000, cat: 'biz_packaging', merchant: '포장재' }),
    biz(11, 2, { amount: 500_000, cat: 'biz_sales_card', merchant: '단건 매출' }),
    biz(11, 3, { amount: -200_000, cat: 'biz_sales_card', merchant: '큰 환불' }),
    biz(11, 4, { amount: -80_000, cat: 'biz_packaging', merchant: '포장재' }),
  ];
  const NOW = new Date(2027, 0, 5, 12);

  it('is taken off 매출, never counted as 비용', () => {
    const c = monthlyClosing(rows, 2026, 11, NOW);
    expect(c.income).toBe(300_000);
    expect(c.expense).toBe(80_000);
    expect(c.net).toBe(220_000);
    expect(c.topCategories.map((t) => t.cat)).toEqual(['biz_packaging']);
    expect(c.biggest).toMatchObject({ merchant: '포장재', amount: 80_000 });
    // November's refund is not November's 비용 either.
    expect(c.prevExpense).toBe(100_000);
  });

  it('agrees with /business/pnl', () => {
    const c = monthlyClosing(rows, 2026, 11, NOW);
    const p = computePnl(pnlByMonth(rows), ['2026-12']);
    expect(c.income).toBe(p.revenue);
    expect(c.net).toBe(p.operating);
  });

  it('a month of refunds only reads as 매출 below zero', () => {
    const c = monthlyClosing(
      [biz(11, 3, { amount: -50_000, cat: 'biz_sales_card' })],
      2026,
      11,
      NOW,
    );
    expect(c.income).toBe(-50_000);
    expect(c.expense).toBe(0);
    expect(source('src/app/reports/closing/page.tsx')).toMatch(
      /data\.income < 0 \? '−' : ''\}\$\{fmt\(data\.income\)\}원/,
    );
  });

  it('personal rows read as before', () => {
    const c = monthlyClosing([on(11, 3, { amount: -40_000 })], 2026, 11, NOW);
    expect(c.expense).toBe(40_000);
  });
});

/* ─── 3. The vault copy keeps the 반기 점검 of an automatic record ─── */

describe('C05 — 볼트용 복사 of an automatic record with the 반기 점검', () => {
  const snap = buildMoneySnapshot({
    ym: '2026-11',
    now: new Date(2026, 11, 9, 12),
    tx: [on(10, 3, {})],
    accounts: [acc({ id: 'main', balance: 1_000_000, main: true })],
    recurring: [],
    budgets: {},
    principles: DEFAULT_PRINCIPLES,
    history: {},
    usdKrw: 1400,
  });
  const meta: MoneyCheck = {
    id: '2026-11',
    doneAt: new Date(2026, 11, 8, 10).toISOString(),
    auto: true,
    checked: 0,
    total: 2,
    snapshot: snap,
    review: true,
  };

  it('says 반기 점검 on the 점검 안 함 line', () => {
    expect(moneyCheckMarkdown(snap, meta)).toContain(
      '- 점검 안 함 (자동 기록 2026-12-08) · 반기 점검',
    );
    expect(moneyCheckMarkdown(snap, { ...meta, review: undefined })).toContain(
      '- 점검 안 함 (자동 기록 2026-12-08)\n',
    );
  });
});

/* ─── 4. Home 할 일: holds the card paid, and the timer ─────────────── */

describe('home 할 일 and holds', () => {
  const NOW = new Date(2026, 11, 9, 12);
  const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
  const hold = (over: Partial<Hold>): Hold => ({
    id: 'h1',
    name: '애플스토어',
    amount: 1_390_000,
    scope: 'personal',
    createdAt: hoursAgo(30),
    ...over,
  });
  const notice = (over: Partial<Transaction>): Transaction =>
    row({
      date: hoursAgo(20),
      amount: -1_390_000,
      cat: 'shopping',
      merchant: 'APPLE STORE 가로수길',
      acc: 'card',
      source: 'notification',
      ...over,
    });
  const ids = (holds: Hold[]) =>
    nextActions({
      holds,
      checks: [],
      principles: DEFAULT_PRINCIPLES,
      accounts: [],
      recurring: [],
      loans: [],
      now: NOW,
    }).map((a) => a.id);

  it('a hold the card paid within its 24 hours is no 할 일', () => {
    const holds = [hold({})];
    const tx = [notice({ date: hoursAgo(28) })];
    // The raw store still says undecided.
    expect(ids(holds)).toContain('hold:h1');
    expect(ids(holdsForActions(holds, tx))).not.toContain('hold:h1');
  });

  it('nor one the card paid after them, before 보류함 was opened', () => {
    const holds = [hold({})];
    const tx = [notice({ date: hoursAgo(2) })];
    expect(ids(holdsForActions(holds, tx))).not.toContain('hold:h1');
    // Another purchase: still to decide.
    const other = [notice({ merchant: '하이마트', amount: -90_000 })];
    expect(ids(holdsForActions(holds, other))).toContain('hold:h1');
  });

  it('does no work over the rows when nothing waits for a decision', () => {
    const decided = [hold({ decision: 'skip', decidedAt: hoursAgo(1) })];
    expect(holdsForActions(decided, [notice({})])).toBe(decided);
  });

  it('wakes when the next hold’s 24 hours are up, never past a timer’s reach', () => {
    const at = NOW.getTime();
    expect(holdWakeMs([], at)).toBeNull();
    expect(holdWakeMs([hold({ createdAt: hoursAgo(10) })], at)).toBe(14 * 3_600_000 + 1_000);
    // Written down in the future (a clock off, a sync): no timer that fires at once.
    const ahead = hold({ createdAt: new Date(at + 40 * 86_400_000).toISOString() });
    expect(holdWakeMs([ahead], at)).toBe(MAX_TIMER_MS);
    expect(MAX_TIMER_MS).toBe(2_147_483_647);
    // Decided, paid or linked holds never become a 할 일: nothing to wait for.
    const done = [
      hold({ createdAt: hoursAgo(10), decision: 'buy' }),
      hold({ createdAt: hoursAgo(10), paidEarly: true }),
      hold({ createdAt: hoursAgo(10), txId: 't' }),
    ];
    expect(holdWakeMs(done, at)).toBeNull();
  });

  it('the row reads the linked holds and the clamped wait', () => {
    const src = source('src/components/home/NextActionRow.tsx');
    expect(src).toContain('holdsForActions(holds, tx)');
    expect(src).toContain('holdWakeMs(linked, Date.now())');
    expect(src).toContain('holds: linked');
    expect(src).not.toContain('next + 1_000');
  });
});

/* ─── 5. 빌려준 돈: one word, one figure ────────────────────────────── */

describe('C66/C69 — home, /check and /receivables say 빌려준 돈 for one figure', () => {
  const NOW = new Date(2026, 11, 9, 12);
  const accounts = [
    acc({ id: 'main', balance: 1_000_000, main: true }),
    acc({ id: 'f1', type: 'receivable', balance: 500_000, lentAt: '2026-10-01' }),
    acc({ id: 'f2', type: 'receivable', balance: 200_000, lentAt: '2026-11-01' }),
    acc({ id: 'f3', type: 'receivable', balance: 0 }),
    acc({ id: 'f4', type: 'receivable', balance: -30_000 }),
    acc({
      id: 'own',
      name: '사업자 대여금',
      bank: '내 사업자에 빌려준 돈',
      type: 'receivable',
      balance: 3_150_000,
    }),
    acc({ id: 'biz-dep', type: 'receivable', balance: 5_000_000, scope: 'business' }),
  ];

  it('counts the same friends and the same total everywhere', () => {
    const input: SkeletonInput = {
      tx: [],
      accounts,
      recurring: [],
      loans: [],
      investmentValueOf: (a) => a.balance,
      principles: DEFAULT_PRINCIPLES,
      today: NOW,
    };
    const home = computeSkeleton(input).rows.find((r) => r.id === 'receivable');
    expect(home).toMatchObject({ label: '빌려준 돈', value: '70만 · 2명' });

    const snap = buildMoneySnapshot({
      ym: '2026-11',
      now: NOW,
      tx: [],
      accounts,
      recurring: [],
      budgets: {},
      principles: DEFAULT_PRINCIPLES,
      history: {},
    });
    expect(snap.lent).toEqual({ count: 2, total: 700_000 });
    expect(summaryRows(snap).find((r) => r.key === 'lent')).toMatchObject({
      label: '빌려준 돈',
      value: '70만원',
    });
    // What the business owes is its own line, under its own name.
    expect(summaryRows(snap).find((r) => r.key === 'owed')?.label).toBe('사업이 갚을 돈');

    const personal = accounts.filter((a) => a.scope === 'personal');
    expect(receivableSummary(friendReceivables(personal, [], NOW))).toMatchObject({
      count: 2,
      total: 700_000,
    });
    expect(source('src/app/receivables/page.tsx')).toContain('title="빌려준 돈"');
  });
});

/* ─── 6. settings/goals: '추정' and the card bills ──────────────────── */

describe('C32 — the goal editor says when a month of spending is the plan', () => {
  const goal: SavingsGoal = {
    id: 'g',
    name: '비상금',
    emoji: '',
    target: 0,
    current: 0,
    due: '',
    color: '',
    scope: 'personal',
    kind: 'months',
    targetMonths: 6,
    accountIds: ['main'],
  };
  const accounts = [
    acc({ id: 'main', balance: 3_000_000, main: true }),
    acc({ id: 'card', type: 'card', balance: -500_000 }),
  ];
  const p = goalProgress(goal, {
    accounts,
    accountValue: (a) => a.balance,
    monthlySpend: 1_200_000,
    today: new Date(2026, 11, 9),
  });

  it('추정 for the plan, the recorded average otherwise, and the card bills taken off', () => {
    expect(monthsGoalNote(p, 1_200_000, true)).toBe('카드값 50만 빼고 · 월 지출 120만원 추정');
    expect(monthsGoalNote(p, 1_200_000, false)).toBe(
      '카드값 50만 빼고 · 월 평균 지출 120만원 기준',
    );
    expect(monthsGoalNote({ cardOwed: 0 }, 1_200_000, true)).toBe('월 지출 120만원 추정');
    expect(monthsGoalNote({ cardOwed: 0 }, null, false)).toBe('월 지출 기록이 부족해 금액은 —');
    // 지금 is still net of the card bills when the spending is not known.
    expect(monthsGoalNote(p, null, false)).toBe(
      '카드값 50만 빼고 · 월 지출 기록이 부족해 금액은 —',
    );
    expect(p.current).toBe(2_500_000);
  });

  it('the editor uses it', () => {
    const page = source('src/app/settings/goals/page.tsx');
    expect(page).toContain('monthsGoalNote(p, monthlySpend, spendEstimated)');
    expect(page).not.toContain('월 평균 지출');
  });
});

/* ─── 7. Search: several words at once ─────────────────────────────── */

describe('BACKLOG4 — search finds any of several words', () => {
  it('splits on |, trims and lower-cases', () => {
    expect(searchTerms('업비트| Bithumb |')).toEqual(['업비트', 'bithumb']);
    expect(searchTerms('  ')).toEqual([]);
    expect(searchTerms('스포츠 토토')).toEqual(['스포츠 토토']);
  });

  it('matches the shop, the memo or the category name of a row', () => {
    const terms = searchTerms('업비트|빗썸|카페');
    expect(matchesSearch(row({ merchant: '업비트' }), terms)).toBe(true);
    expect(matchesSearch(row({ merchant: 'BITHUMB', memo: '빗썸 입금' }), terms)).toBe(true);
    expect(matchesSearch(row({ merchant: '스타벅스', cat: 'cafe' }), terms)).toBe(true);
    expect(matchesSearch(row({ merchant: '편의점' }), terms)).toBe(false);
    expect(termIn('BITHUMB 입금', searchTerms('bithumb|업비트'))).toBe('bithumb');
    expect(termIn('편의점', terms)).toBe('');
  });

  it('home’s 다짐 opens the search on every keyword it counted', () => {
    const today = new Date(2026, 11, 9, 12);
    const tx = [
      on(11, 2, { merchant: '업비트', amount: -100_000 }),
      on(11, 3, { merchant: '업비트', amount: -50_000 }),
      on(11, 4, { merchant: '빗썸', amount: -30_000 }),
      on(11, 5, { merchant: '스포츠토토 판매점', amount: -5_000 }),
    ];
    const vow = computeSkeleton({
      tx,
      accounts: [acc({ id: 'main', balance: 1_000_000, main: true })],
      recurring: [],
      loans: [],
      investmentValueOf: (a) => a.balance,
      principles: DEFAULT_PRINCIPLES,
      today,
    }).rows.find((r) => r.id === 'vow');
    expect(vow?.value).toBe('4건 · 18.5만');
    expect(vow?.search?.query).toBe('업비트|빗썸|스포츠토토');
    const terms = searchTerms(vow?.search?.query ?? '');
    expect(tx.filter((t) => matchesSearch(t, terms))).toHaveLength(4);
    expect(source('src/app/search/page.tsx')).toContain('matchesSearch(t, terms)');
  });
});
