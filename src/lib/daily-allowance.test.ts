import { describe, expect, it } from 'vitest';
import type { RecurringItem } from '@/lib/types';
import {
  budgetLines,
  budgetUse,
  dailyAllowance,
  fixedCosts,
  isBudgeted,
  personalBudgets,
  REST,
} from './daily-allowance';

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

describe('budget lines', () => {
  const budgets = {
    food: { limit: 500_000 },
    date: { limit: 500_000 },
    telecom: { limit: 100_000 },
    [REST]: { limit: 200_000 },
  };

  it('keeps personal budgets and 그 외 전부; drops business, transfer and empty ones', () => {
    expect(
      Object.keys(
        personalBudgets({
          ...budgets,
          biz_purchase: { limit: 1_000_000 },
          saving: { limit: 700_000 },
          cafe: { limit: 0 },
        }),
      ),
    ).toEqual(['food', 'date', 'telecom', REST]);
  });

  it('그 외 전부 takes every category without its own budget, loan instalments aside', () => {
    const byCat = new Map([
      ['food', 320_000],
      ['date', 410_000],
      ['telecom', 90_000],
      ['cafe', 50_000],
      ['transit', 70_000],
      ['loan_principal', 400_000],
      ['loan_payment', 59_285],
    ]);
    expect(budgetUse(budgets, byCat).get(REST)).toBe(120_000);
    const { lines, used, limit } = budgetLines(budgets, byCat);
    expect(lines.map((l) => [l.key, l.used])).toEqual([
      ['food', 320_000],
      ['date', 410_000],
      ['telecom', 90_000],
      [REST, 120_000],
    ]);
    expect(used).toBe(940_000);
    expect(limit).toBe(1_300_000);
    expect(isBudgeted('cafe', budgets)).toBe(true);
    expect(isBudgeted('loan_principal', budgets)).toBe(false);
    expect(isBudgeted('cafe', { food: { limit: 1 } })).toBe(false);
  });

  it('shows at most five, keeping the ones closest to or past their limit, 그 외 last', () => {
    const many = {
      food: { limit: 500_000 },
      cafe: { limit: 100_000 },
      transit: { limit: 100_000 },
      shopping: { limit: 300_000 },
      living: { limit: 200_000 },
      health: { limit: 100_000 },
      [REST]: { limit: 100_000 },
    };
    const byCat = new Map([
      ['food', 100_000], // 20%
      ['cafe', 120_000], // 120% — over
      ['transit', 90_000], // 90%
      ['shopping', 30_000], // 10%
      ['living', 150_000], // 75%
      ['health', 10_000], // 10%
      ['beauty', 40_000], // → 그 외
    ]);
    const { lines, used, limit } = budgetLines(many, byCat);
    expect(lines.map((l) => l.key)).toEqual(['food', 'living', 'cafe', 'transit', REST]);
    expect(lines.find((l) => l.key === 'cafe')?.over).toBe(true);
    // Totals still cover the budgets that did not fit.
    expect(used).toBe(540_000);
    expect(limit).toBe(1_400_000);
  });
});

describe('fixed costs for the allowance', () => {
  const item = (over: Partial<RecurringItem>): RecurringItem => ({
    id: `r${Math.random()}`,
    name: 'x',
    emoji: '',
    amount: 10_000,
    day: 15,
    cat: 'subs',
    scope: 'personal',
    ...over,
  });
  // Wednesday Dec 9 2026, 10:00.
  const today = new Date(2026, 11, 9, 10, 0, 0);
  const budgets = { food: { limit: 500_000 }, [REST]: { limit: 300_000 } };

  it('sets aside this month’s charges still to come, in budgeted categories', () => {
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
    ];
    expect(fixedCosts(items, budgets, today, 1400)).toEqual({
      reserved: 17_000 + 14_000 + 12_000,
      chargedToday: 0,
    });
  });

  it('counts a charge posted earlier today as charged today, not as still to come', () => {
    const posted = item({
      amount: 12_000,
      day: 9,
      postedThrough: new Date(2026, 11, 9, 9, 0, 5).toISOString(),
    });
    expect(fixedCosts([posted], budgets, today)).toEqual({ reserved: 0, chargedToday: 12_000 });
  });

  it('leaves out categories no budget covers', () => {
    expect(fixedCosts([item({ amount: 17_000 })], { food: { limit: 500_000 } }, today)).toEqual({
      reserved: 0,
      chargedToday: 0,
    });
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
