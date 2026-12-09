import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHECK_LIMIT,
  checkableAccounts,
  checkedSince,
  correctionRow,
  shownBalance,
  storedBalance,
} from '@/lib/balance-check';
import { floorMonths } from '@/lib/emergency';
import { DEFAULT_SELF_MAP, moneyBySelf } from '@/lib/five-selves';
import {
  autoCheckDue,
  autoCheckRecord,
  budgetLabel,
  buildMoneySnapshot,
  checkMonthKey,
  isDone,
  isReviewMonth,
  KEEP_CHECKS,
  type MoneyCheck,
  netWorthChange,
  nextTaxDates,
  readMoneyChecks,
  type SnapshotInput,
  snapshotOf,
  summaryRows,
  thinCapture,
  withCheck,
  yearlyFixedCosts,
} from '@/lib/money-check';
import { DEFAULT_PRINCIPLES } from '@/lib/principles';
import { KEYS } from '@/lib/storage-keys';
import type { Account, RecurringItem, Transaction } from '@/lib/types';

let seq = 0;
const on = (month: number, day: number, over: Partial<Transaction> = {}): Transaction => ({
  id: over.id ?? `t${seq++}`,
  date: new Date(2026, month, day, 12).toISOString(),
  amount: -10_000,
  cat: 'food',
  merchant: '가게',
  acc: 'bank',
  scope: 'personal',
  ...over,
});
/** A November 2026 row. */
const nov = (day: number, over: Partial<Transaction> = {}) => on(10, day, over);

const acc = (over: Partial<Account>): Account => ({
  id: 'x',
  name: '통장',
  bank: '은행',
  type: 'bank',
  balance: 0,
  color: '',
  scope: 'personal',
  ...over,
});

const item = (over: Partial<RecurringItem>): RecurringItem => ({
  id: 'r',
  name: '정기',
  emoji: '',
  amount: 10_000,
  day: 1,
  cat: 'subs',
  scope: 'personal',
  ...over,
});

// The check for November, done on December 3rd.
const NOW = new Date(2026, 11, 3, 10);
const input = (over: Partial<SnapshotInput> = {}): SnapshotInput => ({
  ym: '2026-11',
  now: NOW,
  tx: [],
  accounts: [],
  recurring: [],
  budgets: {},
  principles: DEFAULT_PRINCIPLES,
  history: {},
  usdKrw: 1400,
  ...over,
});

const PLAN = {
  food: { limit: 500_000 },
  date: { limit: 500_000 },
  _rest: { limit: 200_000 },
};

describe('which month a check is about', () => {
  it('last month during the first week, this month after', () => {
    expect(checkMonthKey(new Date(2026, 11, 3))).toBe('2026-11');
    expect(checkMonthKey(new Date(2026, 11, 7, 23))).toBe('2026-11');
    expect(checkMonthKey(new Date(2026, 11, 8))).toBe('2026-12');
    expect(checkMonthKey(new Date(2027, 0, 2))).toBe('2026-12');
  });

  it('a valid ?ym wins, a future or broken one does not', () => {
    const now = new Date(2026, 11, 9);
    expect(checkMonthKey(now, '2026-10')).toBe('2026-10');
    expect(checkMonthKey(now, '2027-01')).toBe('2026-12');
    expect(checkMonthKey(now, '2026-13')).toBe('2026-12');
    expect(checkMonthKey(now, '')).toBe('2026-12');
  });
});

describe('buildMoneySnapshot', () => {
  it("budget lines: own categories with split parts, '_rest' for everything without a budget", () => {
    const tx = [
      nov(2, { amount: -300_000, cat: 'food' }),
      nov(3, { amount: -600_000, cat: 'date' }),
      nov(4, { amount: -50_000, cat: 'cafe' }),
      nov(5, { amount: -100_000, cat: 'telecom' }),
      nov(6, {
        amount: -60_000,
        cat: 'living',
        splits: [
          { cat: 'food', amount: 40_000 },
          { cat: 'etc', amount: 20_000 },
        ],
      }),
      // Not spending: never in a budget line.
      nov(7, { amount: -1_000_000, cat: 'transfer', transferPairId: 'p' }),
    ];
    const s = buildMoneySnapshot(
      input({ tx, budgets: { ...PLAN, biz_marketing: { limit: 1_000_000 } } }),
    );
    expect(s.budgets).toEqual([
      { cat: 'food', limit: 500_000, used: 340_000 },
      { cat: 'date', limit: 500_000, used: 600_000 },
      { cat: '_rest', limit: 200_000, used: 170_000 },
    ]);
    expect(s.spent).toBe(1_110_000);
  });

  it('marks 비상금 추정 when capture was thin, from the plan, and the month as short', () => {
    const thin = [2, 9, 16, 23].map((d) => nov(d, { amount: -50_000 }));
    const accounts = [
      acc({ id: 'main', balance: 3_600_000, main: true }),
      acc({ id: 'leap', balance: 9_000_000, locked: true }),
      acc({ id: 'card', type: 'card', balance: -500_000 }),
      acc({ id: 'stock', type: 'investment', balance: 4_000_000 }),
    ];
    const s = buildMoneySnapshot(input({ tx: thin, accounts, budgets: PLAN }));
    // 바로 쓸 돈 as home counts it: the card bill is paid from it.
    expect(s.spendable).toBe(3_100_000);
    // No month has enough days recorded: 3.1M ÷ the planned 1.2M a month, rounded down.
    expect(s.emergency).toEqual({ months: 2.5, estimated: true });
    expect(s.days).toEqual({ logged: 4, of: 30 });
    expect(thinCapture(s)).toBe(true);
    const rows = summaryRows(s);
    expect(rows.find((r) => r.key === 'spent')?.sub).toBe('4/30일 기록');
    expect(rows.find((r) => r.key === 'emergency')).toMatchObject({
      value: '2.5개월',
      sub: '추정',
    });

    // The spending cap, when set, is the plan.
    const capped = buildMoneySnapshot(
      input({
        tx: thin,
        accounts,
        budgets: PLAN,
        principles: { ...DEFAULT_PRINCIPLES, spendCap: 1_800_000 },
      }),
    );
    expect(capped.emergency).toEqual({ months: 1.7, estimated: true });

    // Neither an average nor a plan: no figure at all.
    const none = buildMoneySnapshot(input({ tx: thin, accounts }));
    expect(none.emergency).toEqual({ months: null, estimated: false });
    expect(summaryRows(none).find((r) => r.key === 'emergency')?.value).toBe('—');
  });

  it('uses the trusted average of complete months when there is one', () => {
    const tx: Transaction[] = [];
    for (const m of [8, 9, 10])
      for (let d = 1; d <= 28; d++) tx.push(on(m, d, { amount: -10_000 }));
    const s = buildMoneySnapshot(
      input({ tx, accounts: [acc({ id: 'main', balance: 3_640_000 })], budgets: PLAN }),
    );
    expect(s.emergency).toEqual({ months: 13, estimated: false });
    expect(thinCapture(s)).toBe(false);
  });

  it('money by self: business costs to 짓는 사람, the mapped categories to the rest, others left out', () => {
    const tx = [
      nov(2, { amount: -1_000_000, cat: 'biz_purchase', scope: 'business', acc: 'biz' }),
      // An asset bought is not a cost.
      nov(2, { amount: -7_000_000, cat: 'biz_capex', scope: 'business', acc: 'biz' }),
      nov(3, { amount: -100_000, cat: 'education' }),
      nov(4, { amount: -20_000, cat: 'cafe' }),
      nov(5, { amount: -50_000, cat: 'date' }),
      nov(6, { amount: -30_000, cat: 'health' }),
      nov(7, { amount: -70_000, cat: 'insurance' }),
      nov(8, { amount: -200_000, cat: 'food' }),
    ];
    expect(buildMoneySnapshot(input({ tx })).selves).toEqual([
      { id: 'build', amount: 1_000_000 },
      { id: 'learn', amount: 100_000 },
      { id: 'rest', amount: 70_000 },
      { id: 'body', amount: 100_000 },
    ]);
  });

  it('the rest of the month: money in with 보수, settlements, 다짐, receivables, owed, notices, subscriptions', () => {
    const tx = [
      nov(1, { amount: 500_000, cat: 'owner_pay', transferPairId: 'p1' }),
      nov(1, { amount: -500_000, cat: 'biz_owner_draw', transferPairId: 'p1', scope: 'business' }),
      nov(2, { amount: 2_000_000, cat: 'salary' }),
      nov(3, { amount: -700_000, cat: 'saving', transferPairId: 'p2' }),
      nov(10, {
        id: 'settle-a-a',
        amount: -300_000,
        cat: 'biz_owner_draw',
        transferPairId: 'settle-a',
        scope: 'business',
        settles: ['old'],
      }),
      nov(10, { id: 'settle-a-b', amount: 300_000, cat: 'owner_pay', transferPairId: 'settle-a' }),
      nov(12, { amount: -100_000, merchant: '업비트', cat: 'transfer' }),
      nov(13, { amount: -5_000, merchant: '코인노래방', cat: 'culture' }),
      nov(14, { amount: -30_000, merchant: '현대 경정비', cat: 'transit' }),
      nov(15, { amount: -12_000, source: 'notification' }),
      nov(16, {
        id: 'due1',
        amount: -1_597_722,
        reimburse: 'due',
        scope: 'business',
        cat: 'biz_transfer',
        acc: 'card',
      }),
      // October: not this month's.
      on(9, 20, { merchant: '빗썸' }),
    ];
    const accounts = [
      acc({ id: 'f1', type: 'receivable', name: '친구', bank: '빌려준 돈', balance: 5_000_000 }),
      acc({ id: 'f2', type: 'receivable', name: '친구', bank: '빌려준 돈', balance: 0 }),
      acc({
        id: 'own',
        type: 'receivable',
        name: '사업자 대여금',
        bank: '내 사업자에 빌려준 돈',
        balance: 3_150_000,
      }),
      acc({ id: 'ar', type: 'receivable', name: '외상', balance: 800_000, scope: 'business' }),
    ];
    const recurring = [
      item({ id: 'a', name: '영상', cat: 'subs', amount: 17_000 }),
      item({
        id: 'b',
        name: '클라우드',
        cat: 'biz_cloud',
        scope: 'business',
        mode: 'card',
        amount: 33_000,
      }),
      item({ id: 'c', name: '묶음', cat: 'telecom', mode: 'none', amount: 9_900 }),
      item({ id: 'd', name: '연간', cat: 'subs', usd: 120, everyMonths: 12, month: 3, amount: 1 }),
      item({ id: 'e', name: '적금', cat: 'saving', toAcc: 'leap', amount: 700_000, mode: 'card' }),
      item({ id: 'f', name: '월세', cat: 'living', amount: 500_000 }),
      item({
        id: 'g',
        name: '음악',
        cat: 'subs',
        cancelledAt: new Date(2026, 10, 20).toISOString(),
      }),
      item({ id: 'h', name: '예전', cat: 'subs', cancelledAt: new Date(2026, 8, 1).toISOString() }),
    ];
    const s = buildMoneySnapshot(input({ tx, accounts, recurring }));
    expect(s.inflow).toBe(2_500_000);
    expect(s.saving).toBe(700_000);
    expect(s.settled).toBe(1);
    expect(s.pledge).toBe(1);
    expect(s.notif).toBe(1);
    expect(s.lent).toEqual({ count: 1, total: 5_000_000 });
    expect(s.owed).toEqual({ reimburse: 1_597_722, loans: 3_150_000, total: 4_747_722 });
    expect(s.subs).toEqual({ monthly: 73_900, count: 4, cancelled: ['음악'] });
    expect(summaryRows(s).find((r) => r.key === 'pledge')?.value).toBe('1건');
    expect(summaryRows({ ...s, pledge: 0 }).some((r) => r.key === 'pledge')).toBe(false);
  });

  it('net worth over the month from the daily history', () => {
    const history = {
      personal: { '2026-10-31': 10_000_000, '2026-11-15': 10_200_000, '2026-11-30': 10_500_000 },
    };
    expect(buildMoneySnapshot(input({ history })).netWorth).toEqual({
      start: 10_000_000,
      end: 10_500_000,
      change: 500_000,
    });
    // One reading is no change.
    expect(netWorthChange({ personal: { '2026-11-15': 1 } }, 'personal', '2026-11')).toEqual({
      start: 1,
      end: 1,
      change: null,
    });
    expect(netWorthChange({}, 'personal', '2026-11')).toEqual({
      start: null,
      end: null,
      change: null,
    });
    const s = buildMoneySnapshot(input());
    expect(summaryRows(s).find((r) => r.key === 'net')?.value).toBe('—');
  });
});

describe('snapshot pieces', () => {
  it('budget lines leave out empty caps and have no rest line without a rest budget', () => {
    const tx = [nov(2, { amount: -10_000, cat: 'food' }), nov(3, { amount: -5_000, cat: 'cafe' })];
    const lines = (budgets: SnapshotInput['budgets']) =>
      buildMoneySnapshot(input({ tx, budgets })).budgets;
    expect(lines({ food: { limit: 0 }, cafe: { limit: 20_000 } })).toEqual([
      { cat: 'cafe', limit: 20_000, used: 5_000 },
    ]);
    // A category whose cap is 0 belongs to the rest.
    expect(lines({ food: { limit: 0 }, _rest: { limit: 1 } })).toEqual([
      { cat: '_rest', limit: 1, used: 15_000 },
    ]);
    expect(budgetLabel('_rest')).toBe('그 외 전부');
    expect(budgetLabel('food')).toBe('식비');
  });

  it('비상금 months are rounded down to 0.1 and never below 0', () => {
    expect(floorMonths(3)).toBe(3);
    expect(floorMonths(3_100_000 / 1_200_000)).toBe(2.5);
    expect(floorMonths(0.29999)).toBe(0.2);
    expect(floorMonths(-500_000 / 1_000_000)).toBe(0);
    expect(floorMonths(Number.NaN)).toBe(0);
  });

  it('moneyBySelf leaves out selves with nothing', () => {
    expect(moneyBySelf(new Map([['food', 1]]), 0)).toEqual([]);
    expect(moneyBySelf(new Map([['travel', 5]]), 0, DEFAULT_SELF_MAP)).toEqual([
      { id: 'rest', amount: 5 },
    ]);
  });
});

describe('records', () => {
  const rec = (id: string, over: Partial<MoneyCheck> = {}): MoneyCheck => ({
    id,
    doneAt: '2026-12-01T00:00:00.000Z',
    checked: 1,
    total: 2,
    snapshot: null,
    ...over,
  });

  it('withCheck replaces the month and keeps the last 36', () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      rec(
        `20${String(23 + Math.floor(i / 12)).padStart(2, '0')}-${String((i % 12) + 1).padStart(2, '0')}`,
      ),
    );
    const next = withCheck(many, rec('2026-04', { checked: 9 }));
    expect(next).toHaveLength(KEEP_CHECKS);
    expect(next.filter((c) => c.id === '2026-04')).toEqual([rec('2026-04', { checked: 9 })]);
    expect(next[0].id).toBe('2023-05');
  });

  it('isDone and snapshotOf', () => {
    expect(isDone(rec('2026-11'))).toBe(true);
    expect(isDone(rec('2026-11', { auto: true }))).toBe(false);
    expect(isDone(undefined)).toBe(false);
    expect(snapshotOf(rec('2026-11'))).toBeNull();
    expect(snapshotOf(rec('2026-11', { snapshot: { v: 2, ym: '2026-11' } }))).toBeNull();
    const s = buildMoneySnapshot(input());
    expect(snapshotOf(rec('2026-11', { snapshot: s }))).toBe(s);
  });

  it('readMoneyChecks drops what is not a record', () => {
    window.localStorage.setItem(
      KEYS.moneyChecks,
      JSON.stringify([rec('2026-11'), { foo: 1 }, 'x', rec('bad')]),
    );
    expect(readMoneyChecks().map((c) => c.id)).toEqual(['2026-11']);
  });

  it('autoCheckDue: from the 8th, for last month, only when it has no record', () => {
    expect(autoCheckDue(new Date(2026, 11, 7, 23), [])).toBeNull();
    expect(autoCheckDue(new Date(2026, 11, 8, 0, 1), [])).toBe('2026-11');
    expect(autoCheckDue(new Date(2027, 0, 8), [])).toBe('2026-12');
    expect(autoCheckDue(new Date(2026, 11, 20), [rec('2026-11')])).toBeNull();
    expect(autoCheckDue(new Date(2026, 11, 20), [rec('2026-11', { auto: true })])).toBeNull();
  });

  it('autoCheckRecord freezes the figures as a skipped check', () => {
    const data = {
      tx: [nov(3, { amount: -40_000 })],
      accounts: [acc({ id: 'main', balance: 1_000_000, main: true })],
      recurring: [],
      budgets: {},
      principles: DEFAULT_PRINCIPLES,
      history: {},
    };
    const now = new Date(2026, 11, 8, 10);
    const r = autoCheckRecord(now, [], data);
    expect(r).toMatchObject({ id: '2026-11', auto: true, checked: 0, total: 1 });
    expect(snapshotOf(r ?? undefined)).toMatchObject({ ym: '2026-11', spent: 40_000 });
    expect(autoCheckRecord(new Date(2026, 11, 7), [], data)).toBeNull();
  });
});

describe('ensureMonthlySnapshot', () => {
  beforeEach(() => vi.resetModules());

  it('from the 8th writes last month once, quietly; before that nothing', async () => {
    window.localStorage.setItem(KEYS.transactions, JSON.stringify([nov(3, { amount: -40_000 })]));
    window.localStorage.setItem(
      KEYS.accounts,
      JSON.stringify([acc({ id: 'main', balance: 1_000_000, main: true })]),
    );
    const mod = await import('@/lib/money-check');
    mod.ensureMonthlySnapshot(new Date(2026, 11, 7, 10));
    expect(window.localStorage.getItem(KEYS.moneyChecks)).toBeNull();

    mod.ensureMonthlySnapshot(new Date(2026, 11, 8, 10));
    const saved = JSON.parse(window.localStorage.getItem(KEYS.moneyChecks) ?? '[]');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id: '2026-11', auto: true, checked: 0, total: 1 });
    expect(saved[0].snapshot).toMatchObject({ v: 1, ym: '2026-11', spent: 40_000 });

    mod.ensureMonthlySnapshot(new Date(2026, 11, 9, 10));
    expect(JSON.parse(window.localStorage.getItem(KEYS.moneyChecks) ?? '[]')).toEqual(saved);
  });

  it('leaves a month the user checked alone', async () => {
    const done = {
      id: '2026-11',
      doneAt: '2026-12-02T10:00:00.000Z',
      checked: 3,
      total: 4,
      snapshot: null,
    };
    window.localStorage.setItem(KEYS.moneyChecks, JSON.stringify([done]));
    const mod = await import('@/lib/money-check');
    mod.ensureMonthlySnapshot(new Date(2026, 11, 10));
    expect(JSON.parse(window.localStorage.getItem(KEYS.moneyChecks) ?? '[]')).toEqual([done]);
  });
});

describe('반기 점검', () => {
  it('review months come from the principles', () => {
    expect(isReviewMonth(DEFAULT_PRINCIPLES, '2026-12')).toBe(true);
    expect(isReviewMonth(DEFAULT_PRINCIPLES, '2026-11')).toBe(false);
    expect(isReviewMonth({ reviewMonths: [6, 12] }, '2026-06')).toBe(true);
  });

  it('tax deadlines roll a weekend forward to Monday', () => {
    const dec = nextTaxDates(new Date(2026, 11, 9));
    expect(dec.vat).toEqual(new Date(2027, 0, 25));
    expect(dec.income).toEqual(new Date(2027, 4, 31));
    // 2026-07-25 is a Saturday, 2026-05-31 a Sunday.
    const jul = nextTaxDates(new Date(2026, 6, 1));
    expect(jul.vat).toEqual(new Date(2026, 6, 27));
    expect(nextTaxDates(new Date(2026, 4, 1)).income).toEqual(new Date(2026, 5, 1));
    // The rolled day itself is still due.
    expect(nextTaxDates(new Date(2026, 6, 27, 18)).vat).toEqual(new Date(2026, 6, 27));
  });

  it('yearly fixed costs leave out savings transfers, income and what has ended', () => {
    const now = new Date(2026, 11, 9);
    const costs = yearlyFixedCosts(
      [
        item({ id: 'a', amount: 10_000 }),
        item({ id: 'b', amount: 120_000, everyMonths: 12, month: 3, scope: 'business' }),
        item({ id: 'c', amount: 700_000, cat: 'saving', toAcc: 'leap' }),
        item({ id: 'd', amount: 3_000_000, cat: 'salary' }),
        item({ id: 'e', amount: 50_000, cancelledAt: '2026-11-01T00:00:00Z' }),
        item({ id: 'f', amount: 50_000, until: '2026-12-01' }),
      ],
      now,
    );
    expect(costs).toEqual({ personal: 120_000, business: 120_000, total: 240_000 });
  });
});

describe('balance check', () => {
  const recurring = [item({ id: 'leap-in', cat: 'saving', toAcc: 'leap', amount: 700_000 })];

  it('offers spendable personal money, personal cards and business banks — main first, at most 8', () => {
    const accounts = [
      acc({ id: 'kakao', balance: 500_000 }),
      acc({ id: 'leap', balance: 9_000_000 }),
      acc({ id: 'wallet', type: 'cash', balance: 0 }),
      acc({ id: 'card', type: 'card', balance: -300_000 }),
      acc({ id: 'biz-cash', type: 'cash', balance: 0, scope: 'business' }),
      acc({ id: 'biz2', balance: 2_000_000, scope: 'business' }),
      acc({ id: 'stock', type: 'investment', balance: 4_000_000 }),
      acc({ id: 'friend', type: 'receivable', balance: 1_000_000 }),
      acc({ id: 'biz-main', balance: 3_000_000, scope: 'business', main: true }),
      acc({ id: 'kb', balance: 1_000_000, main: true }),
    ];
    expect(checkableAccounts(accounts, recurring).map((a) => a.id)).toEqual([
      'kb',
      'biz-main',
      'kakao',
      'card',
      'biz2',
    ]);
    const lots = Array.from({ length: 12 }, (_, i) => acc({ id: `b${i}`, balance: i }));
    expect(checkableAccounts(lots, [])).toHaveLength(CHECK_LIMIT);
  });

  it('a correction row is the difference, an adjust row that is neither income nor spending', () => {
    const a = acc({ id: 'kb', balance: 1_000_000 });
    const at = new Date(2026, 11, 3, 10);
    const row = correctionRow(a, 987_700, at);
    expect(row).toMatchObject({
      amount: -12_300,
      cat: 'adjust',
      merchant: '잔액 보정',
      acc: 'kb',
      scope: 'personal',
      date: at.toISOString(),
    });
    expect(row?.id.startsWith('corr-')).toBe(true);
    expect(correctionRow(a, 1_000_000, at)).toBeNull();
  });

  it('a card is typed as what is owed', () => {
    const card = acc({ type: 'card', balance: -300_000 });
    expect(shownBalance(card)).toBe(300_000);
    expect(storedBalance(card, 320_000)).toBe(-320_000);
    expect(correctionRow(card, storedBalance(card, 320_000))?.amount).toBe(-20_000);
    expect(storedBalance(acc({}), 5)).toBe(5);
  });

  it('checkedSince compares the stamp with the start of the window', () => {
    const since = new Date(2026, 11, 1);
    expect(checkedSince(acc({ checkedAt: new Date(2026, 11, 2).toISOString() }), since)).toBe(true);
    expect(checkedSince(acc({ checkedAt: new Date(2026, 10, 30).toISOString() }), since)).toBe(
      false,
    );
    expect(checkedSince(acc({}), since)).toBe(false);
    expect(checkedSince(acc({ checkedAt: 'nope' }), since)).toBe(false);
  });
});
