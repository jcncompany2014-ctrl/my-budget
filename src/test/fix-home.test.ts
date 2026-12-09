import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkableAccounts, confirmTap } from '@/lib/balance-check';
import { monthlyClosing } from '@/lib/closing';
import { daysLeftInMonth } from '@/lib/daily-allowance';
import { goalProgress } from '@/lib/goals';
import {
  autoCheckDue,
  autoCheckRecord,
  buildMoneySnapshot,
  checkMonthKey,
  frozenSnapshot,
  isDone,
  type MoneyCheck,
  nextTaxDates,
  pastMonthSnapshot,
  reviewDone,
  type SnapshotInput,
  savedEarly,
  summaryRows,
  withReview,
} from '@/lib/money-check';
import { computeSkeleton, type SkeletonInput } from '@/lib/money-skeleton';
import { type NextActionInput, nextActions } from '@/lib/next-actions';
import { DEFAULT_PRINCIPLES } from '@/lib/principles';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Loan, RecurringItem, SavingsGoal, Transaction } from '@/lib/types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const source = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

let seq = 0;
/** A personal row, November 10 2026 by default. */
const row = (over: Partial<Transaction>): Transaction => ({
  id: over.id ?? `fh${seq++}`,
  date: new Date(2026, 10, 10, 12).toISOString(),
  amount: -10_000,
  cat: 'food',
  merchant: '가게',
  acc: 'main',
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

const MAIN = acc({ id: 'main', balance: 1_000_000, main: true });

const rec = (id: string, over: Partial<MoneyCheck> = {}): MoneyCheck => ({
  id,
  doneAt: '2026-12-02T01:00:00.000Z',
  checked: 2,
  total: 2,
  snapshot: null,
  ...over,
});

const data = (
  over: Partial<Omit<SnapshotInput, 'ym' | 'now'>> = {},
): Omit<SnapshotInput, 'ym' | 'now'> => ({
  tx: [row({ amount: -40_000 })],
  accounts: [MAIN],
  recurring: [],
  budgets: {},
  principles: DEFAULT_PRINCIPLES,
  history: {},
  usdKrw: 1400,
  ...over,
});

const actions = (over: Partial<NextActionInput>) =>
  nextActions({
    holds: [],
    checks: [],
    principles: DEFAULT_PRINCIPLES,
    accounts: [],
    recurring: [],
    loans: [],
    now: new Date(2026, 11, 9, 12),
    ...over,
  });

const skeleton = (tx: Transaction[], today: Date, accounts: Account[] = [MAIN]): SkeletonInput => ({
  tx,
  accounts,
  recurring: [],
  loans: [],
  investmentValueOf: (a) => a.balance,
  principles: DEFAULT_PRINCIPLES,
  today,
});

describe('C05/C08 — a check never closes the month still running', () => {
  it('a record saved before its month ended is not that month’s check', () => {
    // Saved on November 20th, while November was still running.
    const early = rec('2026-11', { doneAt: new Date(2026, 10, 20, 21).toISOString() });
    expect(savedEarly(early)).toBe(true);
    expect(isDone(early)).toBe(false);
    const s = buildMoneySnapshot({ ...data(), ym: '2026-11', now: new Date(2026, 10, 20, 21) });
    expect(frozenSnapshot({ ...early, snapshot: s })).toBeNull();

    const after = rec('2026-11', { doneAt: new Date(2026, 11, 1, 0, 5).toISOString() });
    expect(savedEarly(after)).toBe(false);
    expect(isDone(after)).toBe(true);
    expect(frozenSnapshot({ ...after, snapshot: s })).toBe(s);
  });

  it('home asks for that month again, and the 8th replaces the part-month record', () => {
    // December closed on December 9th (an older screen allowed it).
    const dec9 = rec('2026-12', { doneAt: new Date(2026, 11, 9, 12).toISOString() });
    const jan3 = actions({ checks: [dec9], now: new Date(2027, 0, 3, 12) });
    expect(jan3.map((a) => a.id)).toContain('check:2026-12');

    const early = rec('2026-11', {
      doneAt: new Date(2026, 10, 20, 21).toISOString(),
      review: true,
    });
    const on8th = new Date(2026, 11, 8, 10);
    expect(autoCheckDue(on8th, [early])).toBe('2026-11');
    const r = autoCheckRecord(on8th, [early], data());
    // The 반기 점검 marked on it stays marked.
    expect(r).toMatchObject({ id: '2026-11', auto: true, review: true });
    expect(autoCheckDue(new Date(2026, 11, 9), r ? [r] : [])).toBeNull();
  });

  it('the 반기 점검 is kept on last month’s record and opens last month', () => {
    const now = new Date(2026, 11, 9, 12);
    // No record for November: an automatic one carries the mark — not a check.
    const saved = withReview([], now, data());
    expect(saved.map((c) => c.id)).toEqual(['2026-11']);
    expect(saved[0]).toMatchObject({ auto: true, review: true });
    expect(isDone(saved[0])).toBe(false);
    expect(reviewDone(saved, now)).toBe(true);

    // A checked November stays checked, its figures untouched.
    const done = rec('2026-11', { checked: 3 });
    const marked = withReview([done], now, data());
    expect(marked).toEqual([{ ...done, review: true }]);
    expect(isDone(marked[0])).toBe(true);

    // Home's prompt opens November, never the running month.
    const review = actions({ now }).find((a) => a.id.startsWith('review:'));
    expect(review?.href).toBe('/check?ym=2026-11&review=1');
    expect(actions({ now, checks: marked }).some((a) => a.id.startsWith('review:'))).toBe(false);
    // In the first week a plain /check is November already.
    const dec3 = actions({ now: new Date(2026, 11, 3, 12) }).find((a) =>
      a.id.startsWith('review:'),
    );
    expect(dec3?.href).toBe('/check?review=1');
  });

  it('the check screen closes only a month that is over and saves the review on its own', () => {
    const page = source('src/app/check/page.tsx');
    expect(page).toContain('const canComplete = !running && base !== null;');
    expect(page).toContain('withReview(checks, now, {');
    // The review follows the calendar month, as home asks (not the month on screen).
    expect(page).toContain('isReviewMonth(principles, thisYm)');
  });
});

describe('C33 — 잔액 확인 counts what /check lists', () => {
  const now = new Date(2026, 11, 20, 12); // outside the check week
  const stale = '2026-10-01T00:00:00.000Z';
  const balances = (accounts: Account[]) =>
    actions({ now, accounts }).find((a) => a.id.startsWith('balances:'))?.text;

  it('leaves out empty cash wallets and counts cards', () => {
    expect(
      balances([
        acc({ id: 'main', balance: 1_000_000, main: true, checkedAt: now.toISOString() }),
        acc({ id: 'wallet', type: 'cash', balance: 0 }),
        acc({ id: 'biz-wallet', type: 'cash', balance: 0, scope: 'business' }),
        acc({ id: 'card', type: 'card', balance: -300_000, checkedAt: stale, billingDay: 14 }),
      ]),
    ).toBe('잔액 확인 1개');
  });

  it('stops at the number the check offers', () => {
    const many = [MAIN, ...Array.from({ length: 10 }, (_, i) => acc({ id: `b${i}`, balance: 1 }))];
    expect(checkableAccounts(many, [])).toHaveLength(8);
    expect(balances(many)).toBe('잔액 확인 8개');
  });
});

describe('C34 — 결산 of the month still running', () => {
  const rows = [
    row({ date: new Date(2026, 10, 5, 12).toISOString(), amount: -100_000 }),
    row({ date: new Date(2026, 10, 25, 12).toISOString(), amount: -300_000 }),
    row({ date: new Date(2026, 11, 3, 12).toISOString(), amount: -100_000 }),
    row({ date: new Date(2026, 11, 1, 12).toISOString(), amount: 2_000_000, cat: 'salary' }),
  ];

  it('compares with last month up to the same day and has no 저축률 yet', () => {
    const c = monthlyClosing(rows, 2026, 11, new Date(2026, 11, 9, 12));
    expect(c.asOfDay).toBe(9);
    expect(c.prevExpense).toBe(100_000);
    expect(c.expenseDeltaPct).toBe(0);
    expect(c.savingsRate).toBeNull();
  });

  it('a closed month compares whole months', () => {
    const c = monthlyClosing(rows, 2026, 11, new Date(2027, 0, 2, 12));
    expect(c.asOfDay).toBeNull();
    expect(c.prevExpense).toBe(400_000);
    expect(c.savingsRate).toBeCloseTo(0.95);
  });
});

describe('C45 — 구독 as the check saves them', () => {
  const recurring: RecurringItem[] = [
    {
      id: 'nf',
      name: '넷플릭스',
      emoji: '',
      amount: 17_000,
      day: 5,
      cat: 'subs',
      scope: 'personal',
      // Cancelled on the check screen, a minute after it opened.
      cancelledAt: new Date(2026, 11, 3, 10, 1).toISOString(),
    },
    { id: 'yt', name: '유튜브', emoji: '', amount: 14_900, day: 7, cat: 'subs', scope: 'personal' },
  ];
  const now = new Date(2026, 11, 3, 10);
  const subs = (subsAt?: Date) =>
    buildMoneySnapshot({
      ...data({ recurring }),
      ym: '2026-11',
      now,
      ...(subsAt ? { subsAt } : {}),
    }).subs;

  it('a 해지 made during the check is out of the figure and listed', () => {
    expect(subs(new Date(2026, 11, 3, 10, 2))).toEqual({
      monthly: 14_900,
      count: 1,
      cancelled: ['넷플릭스'],
    });
    expect(subs()).toEqual({ monthly: 31_900, count: 2, cancelled: [] });
  });
});

describe('C63 — an older month checked late', () => {
  it('keeps the balance figures it was stored with and recounts the ledger', () => {
    const tx = [row({ date: new Date(2026, 8, 10, 12).toISOString(), amount: -70_000 })];
    const stored = buildMoneySnapshot({
      ...data({ tx, accounts: [acc({ id: 'main', balance: 3_000_000, main: true })] }),
      ym: '2026-09',
      now: new Date(2026, 9, 2, 10),
    });
    const live = buildMoneySnapshot({
      ...data({ tx, accounts: [acc({ id: 'main', balance: 9_000_000, main: true })] }),
      ym: '2026-09',
      now: new Date(2026, 11, 9, 10),
    });
    const s = pastMonthSnapshot(live, stored);
    expect(s.spendable).toBe(3_000_000);
    expect(live.spendable).toBe(9_000_000);
    expect(s.emergency).toEqual(stored.emergency);
    expect(s.lent).toEqual(stored.lent);
    expect(s.spent).toBe(70_000);
    expect(source('src/app/check/page.tsx')).toContain(
      'older ? (stored ? pastMonthSnapshot(live, stored) : null) : live',
    );
  });
});

describe('C64 — the check day moves the check week', () => {
  it('last month until the week from the check day is over', () => {
    expect(checkMonthKey(new Date(2026, 11, 10, 9), null, 10)).toBe('2026-11');
    expect(checkMonthKey(new Date(2026, 11, 16, 23), null, 10)).toBe('2026-11');
    expect(checkMonthKey(new Date(2026, 11, 17, 0, 1), null, 10)).toBe('2026-12');
    expect(checkMonthKey(new Date(2026, 11, 8))).toBe('2026-12');
    expect(source('src/app/check/page.tsx')).toContain(
      "checkMonthKey(now, params.get('ym'), principles.checkDay)",
    );
    expect(source('src/app/stats/page.tsx')).toContain(
      'checkMonthKey(now, null, principles.checkDay)',
    );
  });
});

describe('C65 — 다짐 counts the same rows on home and in the 돈 점검', () => {
  const now = new Date(2026, 11, 9, 12);
  const cases: [string, Partial<Transaction>, number][] = [
    ['a dog groomer named 토토', { merchant: '토토 애견미용' }, 0],
    ['마사회', { merchant: '한국마사회' }, 1],
    ['BYBIT', { merchant: 'BYBIT' }, 1],
    ['스포츠토토', { merchant: '스포츠토토 판매점' }, 1],
    ['a business row', { merchant: '업비트', scope: 'business', acc: 'biz' }, 0],
    ['money back in', { merchant: '업비트', amount: 50_000 }, 0],
  ];
  for (const [name, over, n] of cases) {
    it(`${name} → ${n}`, () => {
      const tx = [row({ date: new Date(2026, 11, 2, 12).toISOString(), ...over })];
      const snap = buildMoneySnapshot({ ...data({ tx }), ym: '2026-12', now });
      expect(snap.pledge).toBe(n);
      const vow = computeSkeleton(skeleton(tx, now)).rows.find((r) => r.id === 'vow');
      expect(vow ? Number.parseInt(vow.value, 10) : 0).toBe(n);
    });
  }
});

describe('C66/C69 — 빌려준 돈', () => {
  it('home and the 돈 점검 name the friends-only figure 빌려준 돈', () => {
    const now = new Date(2026, 11, 9, 12);
    const accounts = [
      MAIN,
      acc({ id: 'friend', type: 'receivable', balance: 500_000, lentAt: '2026-10-01' }),
    ];
    const home = computeSkeleton(skeleton([], now, accounts)).rows.find(
      (r) => r.id === 'receivable',
    );
    expect(home?.label).toBe('빌려준 돈');
    const snap = buildMoneySnapshot({ ...data({ accounts }), ym: '2026-11', now });
    expect(summaryRows(snap).find((r) => r.key === 'lent')?.label).toBe('빌려준 돈');
  });
});

describe('C67 — 맞아요 never silently erases a confirmation', () => {
  const since = new Date(2026, 11, 1);
  const now = new Date(2026, 11, 9, 12);

  it('a second tap in the same visit goes back to the stamp from before it', () => {
    const visit = new Map<string, string | undefined>();
    const old = '2026-10-20T00:00:00.000Z';
    const first = confirmTap({ id: 'a', checkedAt: old }, since, visit, now);
    expect(first).toEqual({ checkedAt: now.toISOString() });
    expect(confirmTap({ id: 'a', checkedAt: first.checkedAt }, since, visit, now)).toEqual({
      checkedAt: old,
    });
  });

  it('a confirmation from before the visit comes off only with an undo', () => {
    const before = '2026-12-02T03:00:00.000Z';
    const step = confirmTap({ id: 'b', checkedAt: before }, since, new Map(), now);
    expect(step.checkedAt).toBeUndefined();
    expect(step.undo).toBe(before);
    expect(source('src/app/check/page.tsx')).toContain('const step = confirmTap(a, since,');
  });
});

describe('C71 and the month line', () => {
  it('records 순자산 only with every rate in; the month line opens 결산 directly', () => {
    expect(source('src/components/home/SkeletonCard.tsx')).toContain('nw.fxWaiting === 0');
    expect(source('src/components/home/MonthLine.tsx')).toMatch(
      /href=\{`\/reports\/closing\?ym=\$\{footer\.ym\}`\}/,
    );
  });
});

describe('C73 — how long the oldest money has been lent', () => {
  const now = new Date(2026, 11, 9, 12);
  const old = acc({ id: 'old-friend', type: 'receivable', balance: 3_000_000 });
  const fresh = acc({
    id: 'new-friend',
    type: 'receivable',
    balance: 200_000,
    lentAt: '2026-12-09',
  });

  it('dates an undated loan by its first transfer in, as /receivables does', () => {
    const at = new Date(2025, 5, 20, 12).toISOString();
    const tx = [
      row({
        date: at,
        acc: 'old-friend',
        amount: 3_000_000,
        cat: 'transfer',
        transferPairId: 'p1',
      }),
      row({ date: at, acc: 'main', amount: -3_000_000, cat: 'transfer', transferPairId: 'p1' }),
    ];
    const r = computeSkeleton(skeleton(tx, now, [MAIN, old, fresh])).rows.find(
      (x) => x.id === 'receivable',
    );
    expect(r?.sub).toContain('가장 오래된 돈 17개월째');
  });

  it('says nothing about money lent today', () => {
    const r = computeSkeleton(skeleton([], now, [MAIN, fresh])).rows.find(
      (x) => x.id === 'receivable',
    );
    expect(r?.sub ?? '').not.toContain('가장 오래된 돈');
  });
});

describe('C32 — a 비상금 goal counts as home does', () => {
  const accounts = [
    acc({ id: 'main', balance: 3_000_000, main: true }),
    acc({ id: 'card', type: 'card', balance: -500_000 }),
    acc({ id: 'other-card', type: 'card', balance: -200_000, billingAccountId: 'elsewhere' }),
    acc({ id: 'elsewhere', balance: 100_000 }),
  ];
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
  const ctx = { accounts, accountValue: (a: Account) => a.balance, today: new Date(2026, 11, 9) };

  it('takes off the card bills paid from its accounts', () => {
    const p = goalProgress(goal, { ...ctx, monthlySpend: 1_000_000 });
    expect(p.cardOwed).toBe(500_000);
    expect(p.current).toBe(2_500_000);
    expect(p.target).toBe(6_000_000);
    expect(p.pct).toBe(41);
  });

  it('is never 100% while money is still missing', () => {
    const almost = goalProgress(
      { ...goal, kind: 'amount', target: 1_000_000, current: 996_000, accountIds: undefined },
      { ...ctx, monthlySpend: null },
    );
    expect(almost.pct).toBe(99);
    expect(almost.remaining).toBe(4_000);
  });
});

describe('B3 — days left count today', () => {
  it('as home’s 하루 예산 counts them', () => {
    expect(daysLeftInMonth(new Date(2026, 11, 9, 12))).toBe(23);
    expect(daysLeftInMonth(new Date(2026, 11, 31, 23))).toBe(1);
    expect(source('src/app/budget/page.tsx')).toContain('daysLeftInMonth(today)');
  });
});

describe('F8 — nothing recorded, nothing written', () => {
  beforeEach(() => vi.resetModules());

  it('a month with no row gets no automatic record', async () => {
    const now = new Date(2026, 11, 8, 10);
    expect(autoCheckRecord(now, [], data({ tx: [] }))).toBeNull();
    window.localStorage.setItem(KEYS.accounts, JSON.stringify([MAIN]));
    const mod = await import('@/lib/money-check');
    mod.ensureMonthlySnapshot(now);
    expect(window.localStorage.getItem(KEYS.moneyChecks)).toBeNull();
  });
});

describe('home 할 일 and the rest of the backlog', () => {
  const family: Loan = {
    id: 'family',
    name: '가족',
    emoji: '',
    scope: 'personal',
    lender: '가족',
    principal: 5_000_000,
    remaining: 5_000_000,
    rate: 0,
    termMonths: 50,
    startDate: '2026-01-01',
    dueDate: '2030-01-01',
    color: '',
    paymentDay: 25,
  };

  it('a 0% loan with a payment day has its terms', () => {
    const ids = (loans: Loan[]) => actions({ loans }).map((a) => a.id);
    expect(ids([family])).not.toContain('loan-terms:family');
    expect(ids([{ ...family, paymentDay: undefined }])).toContain('loan-terms:family');
  });

  it('a 간이과세자 files 부가세 once a year', () => {
    expect(nextTaxDates(new Date(2026, 6, 1), 'simplified').vat).toEqual(new Date(2027, 0, 25));
    expect(nextTaxDates(new Date(2026, 6, 1)).vat).toEqual(new Date(2026, 6, 27));
  });

  it('a hold that matures while home stays open shows then', () => {
    // The wait is worked out in next-actions.ts (holdWakeMs, from holdLeftMs).
    const src = source('src/components/home/NextActionRow.tsx');
    expect(src).toContain('holdWakeMs(linked, Date.now())');
    expect(src).toContain('window.setTimeout(() => setTick((n) => n + 1), wait)');
  });

  it('the calendar starts over in a new month and counts 대표 보수 as money in', () => {
    const src = source('src/app/calendar/page.tsx');
    expect(src).toContain('if (view.base !== ym)');
    expect(src).toContain("mode === 'personal' ? isPersonalInflow : isIncome");
    expect(src).toContain('monthTotals.inflow');
  });

  it('내역 changes the category of spending rows only, with 되돌리기', () => {
    const src = source('src/app/list/page.tsx');
    expect(src).toContain('selected.has(t.id) && t.amount < 0 && !t.transferPairId');
    expect(src).toContain(
      "action: { label: '되돌리기', onClick: () => updateTransactions(before) }",
    );
  });

  it('the stats pace keeps quiet on a thinly recorded month', () => {
    expect(source('src/app/stats/page.tsx')).toContain(
      "mode === 'personal' && isThinMonth(recordedDays, pace.today)",
    );
  });
});
