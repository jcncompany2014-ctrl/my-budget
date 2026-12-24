import { describe, expect, it } from 'vitest';
import { REST_KEY } from '@/lib/budgets';
import { ledgerIndex } from '@/lib/ledger-index';
import {
  computeSkeleton,
  inMan,
  type SkeletonInput,
  type SkeletonRow,
  scanLedger,
} from '@/lib/money-skeleton';
import { DEFAULT_PRINCIPLES } from '@/lib/principles';
import type { Account, Loan, RecurringItem, Transaction } from '@/lib/types';

// Wednesday Dec 9 2026, noon.
const TODAY = new Date(2026, 11, 9, 12, 0, 0);

let seq = 0;
const row = (over: Partial<Transaction>): Transaction => ({
  id: over.id ?? `t${seq++}`,
  date: new Date(2026, 11, 2, 12).toISOString(),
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

const ACCOUNTS: Account[] = [
  acc({ id: 'main', balance: 5_000_000, main: true }),
  acc({ id: 'sub', balance: 1_400_000 }),
  // Locked savings: paid into by a savings 정기결제 / given a 만기.
  acc({ id: 'leap', balance: 7_000_000 }),
  acc({ id: 'house', balance: 2_000_000, maturity: '2030-01-01' }),
  acc({ id: 'card', type: 'card', balance: -1_200_000 }),
  acc({ id: 'sec', type: 'investment', balance: 1 }),
  acc({ id: 'friend-a', type: 'receivable', balance: 5_000_000, lentAt: '2026-04-01' }),
  acc({
    id: 'friend-b',
    type: 'receivable',
    balance: 8_000_000,
    lentAt: '2026-09-15',
    promisedAt: '2026-11-30',
  }),
  acc({
    id: 'lent-biz',
    type: 'receivable',
    name: '사업자 대여금',
    balance: 3_150_000,
    promisedAt: '2026-12-31',
  }),
  acc({ id: 'biz', scope: 'business', balance: 10_000_000, main: true }),
  acc({ id: 'yellow', scope: 'business', name: '노란우산 공제', balance: 500_000 }),
  acc({ id: 'biz-ar', scope: 'business', type: 'receivable', balance: 900_000 }),
];

const item = (over: Partial<RecurringItem> & { id: string }): RecurringItem => ({
  name: over.id,
  emoji: '',
  amount: 10_000,
  day: 1,
  cat: 'saving',
  scope: 'personal',
  ...over,
});

const postedOn = (day: number) => new Date(2026, 11, day, 9, 0, 30).toISOString();

const RECURRING: RecurringItem[] = [
  item({ id: 'r-leap', toAcc: 'leap', amount: 700_000, day: 1, postedThrough: postedOn(1) }),
  item({
    id: 'r-house',
    toAcc: 'house',
    amount: 20_000,
    day: 1,
    cat: 'transfer',
    postedThrough: postedOn(1),
  }),
  item({
    id: 'r-yellow',
    toAcc: 'yellow',
    amount: 50_000,
    day: 25,
    scope: 'business',
    cat: 'biz_transfer',
    postedThrough: postedOn(1),
  }),
  // Money moved between two everyday accounts is not saving.
  item({ id: 'r-move', toAcc: 'sub', amount: 300_000, day: 3, cat: 'transfer' }),
  item({ id: 'r-phone', amount: 89_000, day: 20, cat: 'telecom' }),
];

const LOANS: Loan[] = [
  {
    id: 'car',
    name: '자동차 할부',
    emoji: '',
    scope: 'personal',
    lender: '캐피탈',
    principal: 30_000_000,
    remaining: 22_320_000,
    rate: 5.9,
    termMonths: 72,
    monthlyPayment: 459_285,
    startDate: '2025-04-14',
    dueDate: '2031-04-14',
    color: '',
    paymentDay: 14,
  },
  {
    id: 'biz-loan',
    name: '사업자대출',
    emoji: '',
    scope: 'business',
    lender: '은행',
    principal: 40_000_000,
    remaining: 40_000_000,
    rate: 3.9,
    termMonths: 60,
    startDate: '2025-12-20',
    dueDate: '2030-12-20',
    color: '',
  },
  {
    id: 'owner',
    name: '대표 차입금',
    emoji: '',
    scope: 'business',
    lender: '대표',
    principal: 3_150_000,
    remaining: 3_150_000,
    rate: 0,
    termMonths: 12,
    startDate: '2026-06-01',
    dueDate: '2026-12-31',
    color: '',
  },
];

/** Every day of the month has a row and the month adds up to `total` exactly. */
function fullMonth(year: number, month: number, total: number, extra: Partial<Transaction> = {}) {
  const days = new Date(year, month + 1, 0).getDate();
  const out: Transaction[] = [];
  for (let d = 1; d <= days; d++) {
    out.push(row({ amount: -10_000, date: new Date(year, month, d, 12).toISOString(), ...extra }));
  }
  out[0] = { ...out[0], amount: -(total - (days - 1) * 10_000) };
  return out;
}

const RECORDED = [
  ...fullMonth(2026, 8, 2_000_000),
  ...fullMonth(2026, 9, 2_000_000),
  ...fullMonth(2026, 10, 2_000_000),
];

const input = (over: Partial<SkeletonInput> = {}): SkeletonInput => ({
  tx: RECORDED,
  accounts: ACCOUNTS,
  recurring: RECURRING,
  loans: LOANS,
  investmentValueOf: (a) => (a.id === 'sec' ? 6_900_000 : a.balance),
  principles: DEFAULT_PRINCIPLES,
  today: TODAY,
  ...over,
});

const find = (rows: SkeletonRow[], id: SkeletonRow['id']) => rows.find((r) => r.id === id);

describe('돈의 골격 · 비상금', () => {
  it('counts spendable cash less what the cards owe, not locked savings, over recorded months', () => {
    const r = find(computeSkeleton(input()).rows, 'emergency');
    // 500만 + 140만 − card 120만 = 520만 over 200만 a month; 적금 · 청약 left out.
    expect(r?.value).toBe('2.6개월치');
    expect(r?.estimate).toBeUndefined();
    expect(r?.tone).toBe('warn');
    // Fixed on top: 적금 70만 + 청약 2만 out of this cash, car 459,285 not in the recorded
    // spending — named for what it adds.
    expect(r?.sub).toBe('목표 3개월 · 바로 쓸 돈 520만 · 저축·대출 포함 1.6개월');
  });

  it('does not count the loan twice when the recorded months already carry its instalments', () => {
    const withLoan = [
      ...RECORDED,
      ...[8, 9, 10].map((m) =>
        row({
          amount: -400_000,
          cat: 'loan_principal',
          date: new Date(2026, m, 14, 9).toISOString(),
        }),
      ),
    ];
    const r = find(computeSkeleton(input({ tx: withLoan })).rows, 'emergency');
    // 520만 / 240만 = 2.16…; with 72만 of savings on top 520 / 312 = 1.66…
    expect(r?.value).toBe('2.1개월치');
    // Only the savings are added now.
    expect(r?.sub).toContain('저축 이체 포함 1.6개월');
  });

  it('estimates — and says so — when capture was too thin to measure a month', () => {
    const thin = [row({ date: new Date(2026, 10, 3, 12).toISOString() })];
    const budgets = {
      food: { limit: 500_000 },
      date: { limit: 500_000 },
      telecom: { limit: 100_000 },
      [REST_KEY]: { limit: 200_000 },
      // Another ledger's budget is not the personal plan.
      biz_purchase: { limit: 9_000_000 },
    };
    const fromBudgets = find(computeSkeleton(input({ tx: thin, budgets })).rows, 'emergency');
    expect(fromBudgets?.estimate).toBe(true);
    expect(fromBudgets?.value).toBe('4.0개월치');
    expect(fromBudgets?.sub).toContain('월 130만 추정');

    // The spending cap, when set, is the plan — budgets or not, as in the 돈 점검.
    const cap = { ...DEFAULT_PRINCIPLES, spendCap: 2_600_000 };
    for (const over of [{}, { budgets }]) {
      const fromCap = find(
        computeSkeleton(input({ tx: thin, principles: cap, ...over })).rows,
        'emergency',
      );
      expect(fromCap?.value).toBe('2.0개월치');
      expect(fromCap?.estimate).toBe(true);
    }

    // Neither a recorded month nor a plan: no figure, and no made-up month either.
    const none = find(computeSkeleton(input({ tx: thin })).rows, 'emergency');
    expect(none).toMatchObject({ value: '—', tone: 'muted' });
    expect(none?.sub).toBe('목표 3개월 · 바로 쓸 돈 520만 · 한 달 지출 기록·예산 없음');
    expect(none?.estimate).toBeUndefined();
  });

  it('shows — and why when there is no spendable account', () => {
    const r = find(
      computeSkeleton(input({ accounts: ACCOUNTS.filter((a) => a.type !== 'bank') })).rows,
      'emergency',
    );
    expect(r).toMatchObject({ value: '—', sub: '바로 쓸 계좌가 없어요', tone: 'muted' });
  });
});

describe('돈의 골격 · 자동 저축', () => {
  it('this month’s expected savings against what has been posted, 노란우산 included', () => {
    const r = find(computeSkeleton(input()).rows, 'autosave');
    expect(r).toMatchObject({ value: '72/77만', sub: '25일 예정', tone: 'muted' });
  });

  it('a tick when everything is posted', () => {
    const recurring = RECURRING.map((x) =>
      x.id === 'r-yellow' ? { ...x, postedThrough: postedOn(25) } : x,
    );
    const r = find(computeSkeleton(input({ recurring })).rows, 'autosave');
    expect(r).toMatchObject({ value: '77/77만 ✓', tone: 'ok' });
  });

  it('flags a day that has passed without the transfer being posted', () => {
    const recurring = RECURRING.map((x) =>
      x.id === 'r-leap' ? { ...x, postedThrough: undefined } : x,
    );
    const r = find(computeSkeleton(input({ recurring })).rows, 'autosave');
    expect(r).toMatchObject({ value: '2/77만', sub: '1일 미반영', tone: 'warn' });
  });
});

describe('돈의 골격 · the other rows', () => {
  it('investment accounts against the target', () => {
    expect(find(computeSkeleton(input()).rows, 'invest')).toMatchObject({
      value: '690/1,000만',
      sub: '목표의 69%',
      tone: 'muted',
    });
  });

  it('what the business owes me: 대납 not paid back plus money lent to it', () => {
    const due = row({
      id: 'reimb-open-1',
      amount: -1_597_722,
      reimburse: 'due',
      scope: 'business',
      cat: 'biz_transfer',
      acc: 'card',
    });
    const r = find(computeSkeleton(input({ tx: [...RECORDED, due] })).rows, 'owner');
    expect(r).toMatchObject({
      value: '475만',
      sub: '대납 160만 · 대여금 315만 · 12/31 약속',
      href: '/reimburse',
    });
    // The promised day went by with the loan still out.
    const late = find(computeSkeleton(input({ today: new Date(2027, 0, 5, 12) })).rows, 'owner');
    expect(late?.sub).toBe('대여금 315만 · 약속일 지남');
    // Nothing owed: no row.
    const none = computeSkeleton(
      input({ accounts: ACCOUNTS.filter((a) => a.id !== 'lent-biz') }),
    ).rows;
    expect(find(none, 'owner')).toBeUndefined();
  });

  it('personal loans only, with the payoff month', () => {
    expect(find(computeSkeleton(input()).rows, 'debt')).toMatchObject({
      value: '2,232만',
      sub: '자동차 할부 · 2031년 4월 완납',
    });
  });

  it('money lent to friends: total, how many, the oldest and promises passed', () => {
    expect(find(computeSkeleton(input()).rows, 'receivable')).toMatchObject({
      value: '1,300만',
      sub: '2명 · 8개월째 · 약속일 지남 1명',
      href: '/receivables',
    });
  });

  it('다짐: only when there was a bet or a coin purchase this month', () => {
    expect(find(computeSkeleton(input()).rows, 'vow')).toBeUndefined();
    const tx = [
      ...RECORDED,
      row({ merchant: '스포츠토토 판매점', amount: -10_000 }),
      row({ merchant: '업비트', amount: -100_000, cat: 'transfer' }),
      row({ merchant: '업비트', amount: -100_000 }),
      row({ merchant: 'BETMAN', amount: -5_000 }),
      row({ merchant: '업비트', amount: 50_000, cat: 'income' }), // money back is not a bet
      row({ merchant: '토토', date: new Date(2026, 10, 30, 12).toISOString() }), // last month
      row({ merchant: '토토', scope: 'business' }),
    ];
    const r = find(computeSkeleton(input({ tx })).rows, 'vow');
    expect(r).toMatchObject({ value: '4건 · 21.5만', tone: 'muted', href: '/search' });
    // Every keyword counted, the most frequent first: the search finds all four rows.
    expect(r?.search).toEqual({
      query: '업비트|스포츠토토|betman',
      datePreset: 'custom',
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
    });
  });

  it('rows in their fixed order', () => {
    const tx = [...RECORDED, row({ merchant: '빗썸' })];
    expect(computeSkeleton(input({ tx })).rows.map((r) => r.id)).toEqual([
      'emergency',
      'autosave',
      'invest',
      'owner',
      'debt',
      'receivable',
      'vow',
    ]);
  });
});

describe('돈의 골격 · 어디까지 왔는지 (progress)', () => {
  const progress = (over: Partial<SkeletonInput>, id: SkeletonRow['id']) =>
    find(computeSkeleton(input(over)).rows, id)?.progress;

  it('비상금 is measured to its floor first, and to the target once the floor holds', () => {
    // 2.6 of 3 months; then the same cash over a 2-month floor counts toward 6.
    expect(progress({}, 'emergency')).toBeCloseTo(2.6 / 3, 1);
    const lower = { ...DEFAULT_PRINCIPLES, emergency: { floor: 2, target: 6 } };
    const r = find(computeSkeleton(input({ principles: lower })).rows, 'emergency');
    expect(r?.progress).toBeLessThan(0.5);
  });

  it('투자 is the share done, never past full; 자동 저축 says it in its figure', () => {
    expect(progress({}, 'autosave')).toBeUndefined();
    expect(progress({}, 'invest')).toBeCloseTo(0.69, 2);
    const over = { ...DEFAULT_PRINCIPLES, investTarget: 1_000_000 };
    expect(progress({ principles: over }, 'invest')).toBe(1);
  });

  it('a row without a figure or a goal has no bar', () => {
    expect(
      progress({ accounts: ACCOUNTS.filter((a) => a.type !== 'bank') }, 'emergency'),
    ).toBeUndefined();
    expect(progress({}, 'debt')).toBeUndefined();
  });
});

describe('돈의 골격 · footer', () => {
  it('this month’s money in (대표 보수 included), spending and saving, and net worth since last month', () => {
    const tx = [
      ...RECORDED,
      row({ amount: 2_000_000, cat: 'owner_pay', transferPairId: 'pay-1', acc: 'main' }),
      row({ amount: 300_000, cat: 'owner_pay', transferPairId: 'settle-1', acc: 'main' }),
      row({ amount: -700_000, cat: 'saving', transferPairId: 'recur-1', acc: 'main' }),
      row({ amount: -45_000, cat: 'food' }),
      row({ amount: -15_000, cat: 'cafe' }),
    ];
    const history = {
      personal: {
        '2026-10-31': 90_000_000,
        '2026-11-28': 100_000_000,
        '2026-11-30': 101_000_000,
        '2026-12-08': 102_200_000,
      },
    };
    expect(computeSkeleton(input({ tx, netWorthHistory: history })).footer).toEqual({
      ym: '2026-12',
      inflow: 2_000_000,
      expense: 60_000,
      saving: 700_000,
      netChange: 1_200_000,
    });
    // No value from last month: no change is claimed.
    expect(
      computeSkeleton(input({ tx, netWorthHistory: { personal: { '2026-12-08': 1 } } })).footer
        .netChange,
    ).toBeNull();
  });
});

describe('one pass over the rows', () => {
  const ITERATING = new Set<PropertyKey>([
    Symbol.iterator,
    'forEach',
    'reduce',
    'filter',
    'map',
    'some',
    'every',
    'find',
    'findIndex',
    'flatMap',
    'slice',
  ]);

  it('reads the shared index and walks the rows once, then not at all for the same day', () => {
    let passes = 0;
    const tx = new Proxy([...RECORDED, row({ merchant: '업비트' })], {
      get(target, prop, receiver) {
        if (ITERATING.has(prop)) passes += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    ledgerIndex(tx); // built once per ledger array, shared by every card
    passes = 0;
    const first = computeSkeleton(input({ tx }));
    expect(passes).toBe(1);
    computeSkeleton(input({ tx, investmentValueOf: () => 0 }));
    expect(passes).toBe(1);
    expect(scanLedger(tx, TODAY).vow.count).toBe(1);
    expect(find(first.rows, 'vow')?.value).toBe('1건 · 1만');
  });
});

describe('amounts in 만', () => {
  it('drops the unit and keeps one decimal below 100만', () => {
    expect(inMan(770_000)).toBe('77');
    expect(inMan(10_000_000)).toBe('1,000');
    expect(inMan(75_000)).toBe('7.5');
    expect(inMan(0)).toBe('0');
  });
});
