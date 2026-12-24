import { describe, expect, it } from 'vitest';
import type { RecurringItem, Transaction } from '@/lib/types';
import { budgetPace, dailyAllowance, fixedCosts } from './daily-allowance';

// Nov 2026 has 30 days. On Nov 21 there are 10 days left including today.
const NOV21 = new Date(2026, 10, 21, 15, 0, 0);

describe('dailyAllowance with fixed charges set aside', () => {
  it('sets the month’s remaining 정기결제 aside before dividing', () => {
    const r = dailyAllowance({
      budgetTotal: 600_000,
      spentBeforeToday: 400_000,
      spentToday: 0,
      reserved: 100_000,
      now: NOV21,
    });
    expect(r.todayAllowance).toBe(10_000);
    expect(r.todayLeft).toBe(10_000);
    expect(r.setAside).toBe(100_000);
    expect(r.exhausted).toBe(false);
  });

  it('does not move when a charge that was set aside is posted during the day', () => {
    // Morning: a 30,000 subscription is still to come today, a 5,000 coffee is spent.
    const before = dailyAllowance({
      budgetTotal: 600_000,
      spentBeforeToday: 400_000,
      spentToday: 5_000,
      reserved: 100_000,
      now: NOV21,
    });
    // After it posts it is today's spending, and no longer to come.
    const after = dailyAllowance({
      budgetTotal: 600_000,
      spentBeforeToday: 400_000,
      spentToday: 35_000,
      reserved: 70_000,
      chargedToday: 30_000,
      now: NOV21,
    });
    expect(after.todayAllowance).toBe(before.todayAllowance);
    expect(after.todayLeft).toBe(before.todayLeft);
    expect(after.todayLeft).toBe(5_000);
    expect(after.setAside).toBe(100_000);
  });

  it('is exhausted when the fixed charges take what was left', () => {
    const r = dailyAllowance({
      budgetTotal: 600_000,
      spentBeforeToday: 500_000,
      spentToday: 0,
      reserved: 120_000,
      now: NOV21,
    });
    expect(r.exhausted).toBe(true);
    expect(r.todayAllowance).toBe(0);
  });
});

describe('fixed costs for the allowance', () => {
  let n = 0;
  const item = (over: Partial<RecurringItem>): RecurringItem => ({
    id: `r${(n += 1)}`,
    name: 'x',
    emoji: '',
    amount: 10_000,
    day: 15,
    cat: 'subs',
    scope: 'personal',
    ...over,
  });
  const row = (id: string, date: Date, amount: number): Transaction => ({
    id,
    date: date.toISOString(),
    amount,
    cat: 'subs',
    merchant: 'x',
    acc: 'card',
    scope: 'personal',
  });
  // Wednesday Dec 9 2026, 10:00.
  const today = new Date(2026, 11, 9, 10, 0, 0);
  // 구독 has a line of its own; everything else goes to 그 외 전부.
  const own = new Set(['subs']);
  const none = new Map<string, Transaction>();

  it('sets aside only charges still to come in categories with a line of their own', () => {
    const items = [
      item({ amount: 17_000, day: 15, mode: 'card' }), // to come, card-paid: expected
      item({ amount: 33_000, day: 5, postedThrough: new Date(2026, 11, 5, 9, 1).toISOString() }), // done
      item({ amount: 5_000, day: 20, mode: 'none' }), // bundled into another bill
      item({ amount: 700_000, day: 25, cat: 'saving', toAcc: 'leap' }), // a transfer, not spending
      item({ amount: 99_000, day: 14, everyMonths: 12, month: 3 }), // yearly, in March
      item({ amount: 50_000, day: 20, scope: 'business', cat: 'biz_cloud' }),
      item({ amount: 9_000, day: 28, cancelledAt: '2026-12-01T00:00:00Z' }),
      item({ amount: 0, usd: 10, day: 31 }), // $10 at the given rate, on Dec 31
      item({ amount: 12_000, day: 9 }), // due today, not posted yet
      item({ amount: 60_000, day: 20, cat: 'telecom' }), // 그 외 전부 plans it as 고정
    ];
    expect(fixedCosts({ items, own, paid: none, today, usdKrw: 1400 })).toEqual({
      reserved: 17_000 + 14_000 + 12_000,
      chargedToday: 0,
    });
  });

  it('counts a charge paid by a row dated today as charged today, not as still to come', () => {
    const due = item({ amount: 12_000, day: 9 });
    const paid = new Map([[due.id, row('recur-2026-11-x', new Date(2026, 11, 9, 9), -12_000)]]);
    expect(fixedCosts({ items: [due], own, paid, today })).toEqual({
      reserved: 0,
      chargedToday: 12_000,
    });
    // Paid on an earlier day: part of the month's spending, neither to come nor today's.
    const early = new Map([[due.id, row('card-1', new Date(2026, 11, 8, 20), -12_000)]]);
    expect(fixedCosts({ items: [due], own, paid: early, today })).toEqual({
      reserved: 0,
      chargedToday: 0,
    });
  });

  it('keeps a card charge set aside after its day until its row arrives', () => {
    const lastMonth = new Date(2026, 10, 7, 9).toISOString();
    const waiting = item({ amount: 20_000, day: 7, mode: 'card', postedThrough: lastMonth });
    expect(fixedCosts({ items: [waiting], own, paid: none, today }).reserved).toBe(20_000);
    // The cursor moved past the day (found, or three days on without it): settled.
    const settled = { ...waiting, postedThrough: new Date(2026, 11, 7, 9).toISOString() };
    expect(fixedCosts({ items: [settled], own, paid: none, today }).reserved).toBe(0);
    // One the app posts itself is not waited for once its day has gone by.
    const posted = item({ amount: 20_000, day: 7, postedThrough: lastMonth });
    expect(fixedCosts({ items: [posted], own, paid: none, today }).reserved).toBe(0);
    // Without any cursor nothing says it is still to come.
    const unknown = item({ amount: 20_000, day: 7, mode: 'card' });
    expect(fixedCosts({ items: [unknown], own, paid: none, today }).reserved).toBe(0);
  });

  it('leaves out categories without a line of their own', () => {
    expect(
      fixedCosts({ items: [item({ amount: 17_000 })], own: new Set(), paid: none, today }),
    ).toEqual({ reserved: 0, chargedToday: 0 });
  });
});

describe('dailyAllowance', () => {
  it('splits the remaining budget evenly across the days left, including today', () => {
    const r = dailyAllowance({
      budgetTotal: 600_000,
      spentBeforeToday: 400_000,
      spentToday: 0,
      now: NOV21,
    });
    expect(r.daysLeft).toBe(10);
    expect(r.todayAllowance).toBe(20_000);
    expect(r.todayLeft).toBe(20_000);
    expect(r.exhausted).toBe(false);
  });

  it("doesn't shrink the allowance as you spend today — it subtracts from it", () => {
    const r = dailyAllowance({
      budgetTotal: 600_000,
      spentBeforeToday: 400_000,
      spentToday: 7_500,
      now: NOV21,
    });
    expect(r.todayAllowance).toBe(20_000);
    expect(r.todayLeft).toBe(12_500);
  });

  it('goes negative when today overspends', () => {
    const r = dailyAllowance({
      budgetTotal: 600_000,
      spentBeforeToday: 400_000,
      spentToday: 26_000,
      now: NOV21,
    });
    expect(r.todayLeft).toBe(-6_000);
  });

  it('flags an exhausted budget and allows nothing', () => {
    const r = dailyAllowance({
      budgetTotal: 300_000,
      spentBeforeToday: 320_000,
      spentToday: 0,
      now: NOV21,
    });
    expect(r.exhausted).toBe(true);
    expect(r.todayAllowance).toBe(0);
  });

  it('on the last day of the month, the whole remainder is today', () => {
    const r = dailyAllowance({
      budgetTotal: 100_000,
      spentBeforeToday: 70_000,
      spentToday: 0,
      now: new Date(2026, 10, 30, 9),
    });
    expect(r.daysLeft).toBe(1);
    expect(r.todayAllowance).toBe(30_000);
  });
});

describe('budgetPace — the month’s budget against an even daily pace', () => {
  // Nov 21 of 30 days: an even pace has used 70%.
  it('puts today’s mark where the month is, counting today', () => {
    expect(budgetPace(0, 1_000_000, NOV21).mark).toBeCloseTo(0.7);
    expect(budgetPace(0, 1_000_000, new Date(2026, 10, 30, 1)).mark).toBe(1);
  });

  it('says how much less or more than the even pace was used', () => {
    expect(budgetPace(600_000, 1_000_000, NOV21)).toMatchObject({ ahead: 100_000, state: 'under' });
    expect(budgetPace(850_000, 1_000_000, NOV21)).toMatchObject({
      ahead: -150_000,
      state: 'over',
    });
  });

  it('calls a difference under 10,000원 even, either way', () => {
    expect(budgetPace(690_001, 1_000_000, NOV21).state).toBe('even');
    expect(budgetPace(709_999, 1_000_000, NOV21).state).toBe('even');
    expect(budgetPace(690_000, 1_000_000, NOV21).state).toBe('under');
    expect(budgetPace(710_000, 1_000_000, NOV21).state).toBe('over');
  });
});
