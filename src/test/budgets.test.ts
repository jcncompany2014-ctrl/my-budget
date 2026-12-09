import { describe, expect, it } from 'vitest';
import {
  budgetLines,
  budgetsFor,
  budgetTotal,
  budgetUsed,
  coveredByRest,
  fixedOn,
  isBudgetKey,
  isThinMonth,
  loanCharges,
  matchFixed,
  monthBudgetLines,
  monthOut,
  monthPlan,
  OLD_PLAN,
  parseYm,
  REST_KEY,
  rowsOfMonth,
  topLines,
  writeBudgets,
} from '@/lib/budgets';
import { KEYS } from '@/lib/storage-keys';
import type { Budget, Loan, RecurringItem, Transaction } from '@/lib/types';

const b = (limit: number): Budget => ({ limit });

const item = (over: Partial<RecurringItem> & { id: string }): RecurringItem => ({
  name: over.id,
  emoji: '',
  amount: 10_000,
  day: 10,
  cat: 'subs',
  scope: 'personal',
  ...over,
});

const row = (over: Partial<Transaction> & { id: string }): Transaction => ({
  date: new Date(2026, 11, 10, 12).toISOString(),
  amount: -10_000,
  cat: 'food',
  merchant: '가게',
  acc: 'card',
  scope: 'personal',
  ...over,
});

describe('budgets per ledger', () => {
  const stored: Record<string, Budget> = {
    [REST_KEY]: b(200_000),
    food: b(500_000),
    biz_purchase: b(1_000_000),
    saving: b(100_000), // moves money, never spent
    salary: b(1), // income
    unknown_cat: b(5),
    cafe: b(Number.NaN),
    shopping: b(0),
  };

  it('keeps each ledger to its own categories, with 그 외 전부 only in the personal one', () => {
    expect(Object.keys(budgetsFor(stored, 'personal')).sort()).toEqual([REST_KEY, 'food'].sort());
    expect(Object.keys(budgetsFor(stored, 'business'))).toEqual(['biz_purchase']);
    expect(isBudgetKey(REST_KEY, 'business')).toBe(false);
    expect(isBudgetKey('date', 'personal')).toBe(true);
    expect(isBudgetKey('biz_capex', 'business')).toBe(false); // an asset, not a cost
  });

  it('totals limits of lines or of one ledger in a stored record', () => {
    expect(budgetTotal(stored, 'personal')).toBe(700_000);
    expect(budgetTotal(stored, 'business')).toBe(1_000_000);
    expect(budgetTotal([{ key: 'food', name: '식비', limit: 300_000, used: 0 }])).toBe(300_000);
  });
});

describe('budgetLines', () => {
  const byCat = new Map<string, number>([
    ['food', 120_000],
    ['cafe', 30_000],
    ['shopping', 50_000],
    ['subs', 14_900],
    ['saving', 40_000], // a split moving money to savings is not spending
    ['cc-old', 10_000], // an old custom category still counts as spending
    ['date', 0],
  ]);

  it('lists lines in category order with 그 외 전부 last, counting everything without a line', () => {
    const lines = budgetLines(
      { [REST_KEY]: b(200_000), date: b(500_000), food: b(500_000) },
      byCat,
      'personal',
    );
    expect(lines.map((l) => l.key)).toEqual(['food', 'date', REST_KEY]);
    expect(lines[0]).toEqual({ key: 'food', name: '식비', limit: 500_000, used: 120_000 });
    expect(lines[1].used).toBe(0);
    expect(lines[2]).toEqual({
      key: REST_KEY,
      name: '그 외 전부',
      limit: 200_000,
      used: 30_000 + 50_000 + 14_900 + 10_000,
    });
    expect(budgetUsed(lines)).toBe(120_000 + 104_900);
  });

  it('leaves charges planned as 고정 out of 그 외 전부, never below zero', () => {
    const fixed = new Map([
      ['subs', 14_900],
      ['shopping', 70_000],
      ['food', 120_000], // food has its own line: untouched
    ]);
    const lines = budgetLines(
      { [REST_KEY]: b(200_000), food: b(500_000) },
      byCat,
      'personal',
      fixed,
    );
    expect(lines.find((l) => l.key === 'food')?.used).toBe(120_000);
    expect(lines.find((l) => l.key === REST_KEY)?.used).toBe(30_000 + 10_000);
  });

  it('filters a mixed record by ledger: no 그 외 전부 in business', () => {
    const lines = budgetLines(
      { [REST_KEY]: b(200_000), food: b(500_000), biz_shipping: b(300_000) },
      new Map([
        ['biz_shipping', 80_000],
        ['biz_fee', 5_000],
      ]),
      'business',
    );
    expect(lines).toEqual([{ key: 'biz_shipping', name: '배송비', limit: 300_000, used: 80_000 }]);
  });

  it('is empty without budgets', () => {
    expect(budgetLines({}, byCat, 'personal')).toEqual([]);
  });

  it('never takes loan instalments, income or business spending into 그 외 전부', () => {
    const lines = budgetLines(
      { [REST_KEY]: b(200_000), food: b(500_000) },
      new Map([
        ['food', 100_000],
        ['cafe', 30_000],
        ['loan_payment', 59_285], // planned as 고정
        ['loan_principal', 400_000],
        ['refund', 20_000], // money given back is not spending a budget caps
        ['biz_shipping', 80_000], // a business category filed in the personal ledger
      ]),
      'personal',
    );
    expect(lines.map((l) => [l.key, l.used])).toEqual([
      ['food', 100_000],
      [REST_KEY, 30_000],
    ]);
    expect(coveredByRest('cafe')).toBe(true);
    expect(coveredByRest('cc-old')).toBe(true);
    for (const cat of ['loan_payment', 'loan_principal', 'salary', 'biz_fee', 'biz_x', 'saving']) {
      expect(coveredByRest(cat)).toBe(false);
    }
  });

  it('a day works like a month: what paid fixed charges that day comes off 그 외 전부', () => {
    // Dec 10 (the row helper's day) and Dec 9.
    const posted = row({
      id: 'recur-2026-11-video',
      cat: 'subs',
      amount: -13_500,
      recurring: true,
    });
    const other = row({ id: 'x', date: new Date(2026, 11, 9, 9).toISOString(), recurring: true });
    const fixed = { rows: [posted, other] };
    expect(fixedOn(fixed, '2026-12-10')).toEqual(new Map([['subs', 13_500]]));
    const today = budgetLines(
      { [REST_KEY]: b(200_000) },
      new Map([
        ['subs', 13_500],
        ['cafe', 4_500],
      ]),
      'personal',
      fixedOn(fixed, '2026-12-10'),
    );
    expect(today).toEqual([{ key: REST_KEY, name: '그 외 전부', limit: 200_000, used: 4_500 }]);
  });
});

describe('monthBudgetLines', () => {
  it("is budgetLines over the month's spending less its matched fixed charges, one ledger's items", () => {
    const rows = [
      row({ id: 'recur-2026-11-video', cat: 'subs', amount: -13_500, recurring: true }),
      row({ id: 'c1', cat: 'cafe', amount: -30_000 }),
      row({ id: 'f1', cat: 'food', amount: -120_000 }),
    ];
    const items = [
      item({ id: 'video', cat: 'subs', amount: 13_500 }),
      // The other ledger's 정기결제 never takes a personal row as its payment.
      item({ id: 'cafe-biz', name: '카페', cat: 'cafe', amount: 30_000, scope: 'business' }),
    ];
    const byCat = new Map([
      ['subs', 13_500],
      ['cafe', 30_000],
      ['food', 120_000],
    ]);
    const budgets = { [REST_KEY]: b(200_000), food: b(500_000) };
    const { lines, fixed } = monthBudgetLines({
      budgets,
      scope: 'personal',
      ym: '2026-12',
      byCat,
      rows,
      items,
    });
    expect(lines).toEqual(
      budgetLines(budgets, byCat, 'personal', matchFixed(rows, [items[0]], '2026-12').byCat),
    );
    expect(lines.map((l) => [l.key, l.used])).toEqual([
      ['food', 120_000],
      [REST_KEY, 30_000],
    ]);
    expect([...fixed.paid.keys()]).toEqual(['video']);
    expect(fixed.rows.map((t) => t.id)).toEqual(['recur-2026-11-video']);
  });
});

describe('topLines', () => {
  it('shows at most five, keeping the ones closest to or past their limit, 그 외 전부 last', () => {
    const line = (key: string, limit: number, used: number) => ({ key, name: key, limit, used });
    const lines = [
      line('food', 500_000, 100_000), // 20%
      line('cafe', 100_000, 120_000), // 120% — over
      line('transit', 100_000, 90_000), // 90%
      line('shopping', 300_000, 30_000), // 10%
      line('living', 200_000, 150_000), // 75%
      line('health', 100_000, 10_000), // 10%
      line(REST_KEY, 100_000, 40_000),
    ];
    expect(topLines(lines, 5).map((l) => l.key)).toEqual([
      'food',
      'cafe',
      'transit',
      'living',
      REST_KEY,
    ]);
    expect(topLines(lines.slice(0, 3), 5)).toEqual(lines.slice(0, 3));
  });
});

describe('isThinMonth', () => {
  it('flags rows on fewer than half the days gone by, from the 5th', () => {
    expect(isThinMonth(1, 4)).toBe(false);
    expect(isThinMonth(2, 5)).toBe(true);
    expect(isThinMonth(3, 5)).toBe(false);
    expect(isThinMonth(14, 30)).toBe(true);
    expect(isThinMonth(15, 30)).toBe(false);
  });
});

describe('monthPlan', () => {
  const budgets = { food: b(500_000), telecom: b(100_000), [REST_KEY]: b(200_000) };
  const items: RecurringItem[] = [
    item({ id: 'phone', cat: 'telecom', amount: 60_000 }), // planned under its own line
    item({ id: 'video', cat: 'subs', amount: 13_500, mode: 'card' }),
    item({ id: 'ai', cat: 'subs', amount: 26_000, usd: 20 }),
    item({ id: 'ins', cat: 'insurance', amount: 120_000, everyMonths: 12, month: 3 }),
    item({ id: 'gone', cat: 'subs', amount: 9_900, cancelledAt: '2026-10-01T00:00:00.000Z' }),
    item({ id: 'ended', cat: 'subs', amount: 9_900, until: '2026-11-30' }),
    item({ id: 'pay', cat: 'salary', amount: 3_000_000 }), // income
    item({ id: 'xfer', cat: 'transfer', amount: 100_000 }), // not spending
    item({ id: 'sav', cat: 'saving', amount: 700_000, toAcc: 'locked' }),
    item({ id: 'sub', cat: 'saving', amount: 20_000, toAcc: 'housing' }),
    item({ id: 'rent', cat: 'biz_rent', amount: 1_000_000, scope: 'business' }),
  ];

  it('adds 쓰는 돈, 고정 and 저축 without counting a budgeted category twice', () => {
    const plan = monthPlan({ budgets, scope: 'personal', ym: '2026-12', items, usdKrw: 1_400 });
    expect(plan.spend).toBe(800_000);
    expect(plan.fixed).toBe(13_500 + 28_000 + 10_000);
    expect(plan.saving).toBe(720_000);
    expect(plan.total).toBe(800_000 + 51_500 + 720_000);
  });

  it('counts an auto-paid loan in the months it pays: whole instalment personal, interest business', () => {
    const car: Loan = {
      id: 'car',
      name: '자동차',
      emoji: '',
      scope: 'personal',
      lender: '캐피탈',
      principal: 25_000_000,
      remaining: 20_000_000,
      rate: 5,
      termMonths: 60,
      monthlyPayment: 459_285,
      startDate: '2026-04-14',
      dueDate: '2031-04-14',
      color: '',
      paymentDay: 14,
      autoPayment: true,
      linkedAccountId: 'bank',
    };
    const biz: Loan = {
      ...car,
      id: 'biz',
      scope: 'business',
      principal: 40_000_000,
      remaining: 40_000_000,
      rate: 3.9,
      termMonths: 60,
      monthlyPayment: undefined,
      paymentEveryMonths: 3,
      paymentAnchor: '2026-12-15',
      paymentDay: 15,
      graceUntil: '2028-12-15',
      startDate: '2026-12-01',
      dueDate: '2031-12-01',
    };
    const manual: Loan = { ...car, id: 'manual', autoPayment: false };
    // Without an account the app cannot post it, so it is not planned either.
    const unlinked: Loan = { ...car, id: 'unlinked', linkedAccountId: undefined };
    expect(loanCharges([car, unlinked], 'personal', '2026-12')).toEqual([
      {
        loan: car,
        day: 14,
        amount: 459_285,
        rowIds: ['loan-2026-11-car', 'loan-2026-11-car-p'],
      },
    ]);
    const personal = monthPlan({
      budgets: {},
      scope: 'personal',
      ym: '2026-12',
      items: [],
      loans: [car, biz, manual],
    });
    expect(personal.fixed).toBe(459_285);
    const dec = monthPlan({
      budgets: {},
      scope: 'business',
      ym: '2026-12',
      items: [],
      loans: [biz],
    });
    expect(dec.fixed).toBe(390_000);
    const jan = monthPlan({
      budgets: {},
      scope: 'business',
      ym: '2027-01',
      items: [],
      loans: [biz],
    });
    expect(jan.fixed).toBe(0);
    // After the loan ends nothing is planned.
    const later = monthPlan({
      budgets: {},
      scope: 'personal',
      ym: '2031-05',
      items: [],
      loans: [car],
    });
    expect(later.fixed).toBe(0);
  });
});

describe('matchFixed', () => {
  const items: RecurringItem[] = [
    item({ id: 'gym', name: '헬스장', cat: 'health', amount: 50_000, day: 3 }),
    item({ id: 'ai', name: 'Claude', cat: 'subs', amount: 26_000, usd: 20, mode: 'card' }),
    item({ id: 'music', name: '멜론', cat: 'subs', amount: 14_900, mode: 'card' }),
    item({ id: 'yt', name: '유튜브 프리미엄', cat: 'subs', amount: 14_900, mode: 'card' }),
    item({ id: 'bundle', name: '부가서비스', cat: 'subs', amount: 4_900, mode: 'none' }),
    item({ id: 'yearly', name: '도메인', cat: 'subs', amount: 30_000, everyMonths: 12, month: 3 }),
    item({ id: 'ins', name: '실손', cat: 'insurance', amount: 35_000, mode: 'card' }),
    item({ id: 'sav', name: '적금', cat: 'saving', amount: 700_000, toAcc: 'locked' }),
  ];
  const rows: Transaction[] = [
    row({ id: 'recur-2026-11-gym', cat: 'health', amount: -50_000, recurring: true }),
    row({ id: 'loan-car-i', cat: 'loan_payment', amount: -83_333, recurring: true }),
    row({ id: 'loan-car-p', cat: 'loan_principal', amount: -375_952, recurring: true }),
    row({
      id: 'recur-2026-11-sav',
      cat: 'saving',
      amount: -700_000,
      recurring: true,
      transferPairId: 'recur-2026-11-sav',
    }),
    row({
      id: 'recur-2026-11-sav-in',
      cat: 'transfer',
      amount: 700_000,
      recurring: true,
      transferPairId: 'recur-2026-11-sav',
    }),
    row({ id: 'n1', merchant: 'CLAUDE.AI SUBSCRIPTION', cat: 'subs', amount: -29_500 }),
    row({ id: 'n2', merchant: 'APP STORE', cat: 'subs', amount: -28_500 }),
    row({ id: 'n3', merchant: 'YOUTUBE PREMIUM', cat: 'subs', amount: -14_900 }),
    row({ id: 'n4', merchant: '부가서비스', cat: 'subs', amount: -4_900 }),
    row({ id: 'n5', merchant: '도메인', cat: 'subs', amount: -30_000 }),
    row({ id: 'n6', merchant: '카페', cat: 'cafe', amount: -4_500 }),
    row({ id: 'n7', merchant: '화재보험', cat: 'insurance', amount: -35_000 }),
  ];

  it('finds what the app posted and the card rows that pay a 정기결제', () => {
    const { paid, byCat } = matchFixed(rows, items, '2026-12', 1_400);
    expect(paid.get('gym')?.id).toBe('recur-2026-11-gym');
    expect(paid.get('sav')?.id).toBe('recur-2026-11-sav');
    // Named like the item beats a closer amount that is only filed alike.
    expect(paid.get('ai')?.id).toBe('n1');
    // The row naming YouTube goes to YouTube, not to the other 14,900 subscription.
    expect(paid.get('yt')?.id).toBe('n3');
    expect(paid.has('music')).toBe(false);
    // Filed under the item's category at its amount is enough when nothing names it.
    expect(paid.get('ins')?.id).toBe('n7');
    // Bundled items have no row of their own; yearly ones only in their month.
    expect(paid.has('bundle')).toBe(false);
    expect(paid.has('yearly')).toBe(false);

    expect(byCat.get('health')).toBe(50_000);
    expect(byCat.get('loan_payment')).toBe(83_333);
    expect(byCat.get('loan_principal')).toBe(375_952);
    expect(byCat.get('subs')).toBe(29_500 + 14_900);
    expect(byCat.get('insurance')).toBe(35_000);
    expect(byCat.has('saving')).toBe(false); // savings moved, not spent
    expect(byCat.has('cafe')).toBe(false);
  });

  it('leaves amounts far from the item alone', () => {
    const { paid } = matchFixed(
      [row({ id: 'big', merchant: 'YOUTUBE', cat: 'subs', amount: -59_000 })],
      [item({ id: 'yt', name: '유튜브', cat: 'subs', amount: 14_900 })],
      '2026-12',
    );
    expect(paid.size).toBe(0);
  });
});

describe('monthOut', () => {
  it('adds money moved into my own accounts that was not filed as 저축', () => {
    const items = [
      item({ id: 'sav', cat: 'saving', amount: 700_000, toAcc: 'locked' }),
      item({ id: 'fund', cat: 'transfer', amount: 50_000, toAcc: 'fund', scope: 'business' }),
      item({ id: 'later', cat: 'transfer', amount: 20_000, toAcc: 'other' }),
    ];
    const paid = new Map<string, Transaction>([
      ['sav', row({ id: 'recur-2026-11-sav', cat: 'saving', amount: -700_000 })],
      ['fund', row({ id: 'recur-2026-11-fund', cat: 'transfer', amount: -50_000 })],
    ]);
    // 'saving' rows are already in the month's saving figure; the transfer-filed one is added.
    expect(monthOut({ expense: 300_000, saving: 700_000 }, items, paid)).toBe(1_050_000);
    expect(monthOut({ expense: 0, saving: 0 }, [], new Map())).toBe(0);
  });
});

describe('rowsOfMonth and parseYm', () => {
  it('picks one ledger and one local month', () => {
    const tx = [
      row({ id: 'a' }),
      row({ id: 'b', scope: 'business' }),
      row({ id: 'c', date: new Date(2026, 10, 30, 23).toISOString() }),
      row({ id: 'd', date: new Date(2026, 11, 1, 0, 30).toISOString() }),
    ];
    expect(rowsOfMonth(tx, 'personal', '2026-12').map((t) => t.id)).toEqual(['a', 'd']);
    expect(parseYm('2026-12')).toEqual([2026, 11]);
    expect(parseYm('nope')).toHaveLength(2);
  });
});

describe('writeBudgets', () => {
  it('writes the old plan in one go and undoes it exactly', () => {
    window.localStorage.setItem(KEYS.budgets, JSON.stringify({ food: { limit: 300_000 } }));
    const undo = writeBudgets(OLD_PLAN);
    expect(JSON.parse(window.localStorage.getItem(KEYS.budgets) ?? '{}')).toEqual({
      food: { limit: 500_000 },
      date: { limit: 500_000 },
      telecom: { limit: 100_000 },
      [REST_KEY]: { limit: 200_000 },
    });
    expect(undo).toEqual({ food: 300_000, date: null, telecom: null, [REST_KEY]: null });
    writeBudgets(undo);
    expect(JSON.parse(window.localStorage.getItem(KEYS.budgets) ?? '{}')).toEqual({
      food: { limit: 300_000 },
    });
  });

  it('removes a key at 0 and keeps the rest', () => {
    window.localStorage.setItem(
      KEYS.budgets,
      JSON.stringify({ food: { limit: 300_000 }, cafe: { limit: 50_000 } }),
    );
    writeBudgets({ cafe: 0 });
    expect(JSON.parse(window.localStorage.getItem(KEYS.budgets) ?? '{}')).toEqual({
      food: { limit: 300_000 },
    });
  });
});
