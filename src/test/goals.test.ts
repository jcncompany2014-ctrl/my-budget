import { describe, expect, it } from 'vitest';
import { goalDueText, goalProgress, isGoalAccount } from '@/lib/goals';
import type { Account, SavingsGoal } from '@/lib/types';

const acc = (over: Partial<Account> & { id: string }): Account => ({
  name: over.id,
  bank: '',
  type: 'bank',
  balance: 0,
  color: '',
  scope: 'personal',
  ...over,
});

const goal = (over: Partial<SavingsGoal> = {}): SavingsGoal => ({
  id: 'g',
  name: '목표',
  emoji: '',
  target: 10_000_000,
  current: 1_000_000,
  due: '',
  color: '',
  scope: 'personal',
  ...over,
});

const accounts = [
  acc({ id: 'bank', balance: 2_000_000 }),
  acc({ id: 'locked', balance: 3_000_000 }),
  acc({ id: 'stocks', type: 'investment', balance: 500_000 }),
];
// The investment account is worth its holdings at live prices, not the typed balance.
const accountValue = (a: Account) => (a.id === 'stocks' ? 4_200_000 : a.balance);
const today = new Date(2026, 11, 9, 12);
const ctx = { accounts, accountValue, monthlySpend: 1_600_000, today };

describe('goalProgress', () => {
  it('follows linked accounts, investments at their live value', () => {
    const p = goalProgress(goal({ accountIds: ['bank', 'stocks'] }), ctx);
    expect(p.current).toBe(6_200_000);
    expect(p.target).toBe(10_000_000);
    expect(p.pct).toBe(62);
    expect(p.remaining).toBe(3_800_000);
    expect(p.missing).toBe(0);
  });

  it('uses the typed amount without accounts, and counts accounts that are gone', () => {
    expect(goalProgress(goal(), ctx).current).toBe(1_000_000);
    const p = goalProgress(goal({ accountIds: ['bank', 'deleted'] }), ctx);
    expect(p.current).toBe(2_000_000);
    expect(p.missing).toBe(1);
  });

  it('sets an N-months goal from the average month, unknown while that is', () => {
    const g = goal({ kind: 'months', targetMonths: 6, accountIds: ['bank', 'locked'] });
    const p = goalProgress(g, ctx);
    expect(p.target).toBe(9_600_000);
    expect(p.pct).toBe(52);
    const unknown = goalProgress(g, { ...ctx, monthlySpend: null });
    expect(unknown.target).toBeNull();
    expect(unknown.pct).toBeNull();
    expect(unknown.remaining).toBeNull();
    expect(unknown.current).toBe(5_000_000);
  });

  it('has no pace without a deadline', () => {
    const p = goalProgress(goal({ due: '' }), ctx);
    expect(p.due).toBeNull();
    expect(p.daysLeft).toBeNull();
    expect(p.perMonth).toBeUndefined();
  });

  it('paces the rest over the months left', () => {
    const p = goalProgress(goal({ due: '2027-06-09' }), ctx);
    expect(p.daysLeft).toBe(182);
    // 9,000,000 over ~5.98 months
    expect(p.perMonth).toBe(Math.ceil(9_000_000 / (182 / (365.25 / 12))));
    // Under a month left: all of it now.
    expect(goalProgress(goal({ due: '2026-12-20' }), ctx).perMonth).toBe(9_000_000);
  });

  it('is overdue once the deadline passed with money missing', () => {
    const p = goalProgress(goal({ due: '2026-11-30' }), ctx);
    expect(p.daysLeft).toBe(-9);
    expect(p.remaining).toBe(9_000_000);
    expect(p.perMonth).toBeUndefined();
  });

  it('never yields NaN from broken data', () => {
    const broken = goal({
      target: Number.NaN,
      current: undefined as unknown as number,
      due: 'not-a-date',
    });
    const p = goalProgress(broken, ctx);
    expect(p.current).toBe(0);
    expect(p.target).toBeNull();
    expect(p.pct).toBeNull();
    expect(p.due).toBeNull();
    expect(p.daysLeft).toBeNull();
    const zero = goalProgress(goal({ target: 0 }), ctx);
    expect(zero.pct).toBeNull();
    const months = goalProgress(goal({ kind: 'months', targetMonths: 0 }), ctx);
    expect(months.target).toBeNull();
  });

  it('passes 100% without clamping and never below 0', () => {
    expect(goalProgress(goal({ current: 12_000_000 }), ctx).pct).toBe(120);
    expect(goalProgress(goal({ current: 12_000_000 }), ctx).remaining).toBe(0);
    const overdrawn = [acc({ id: 'minus', balance: -500_000 })];
    expect(goalProgress(goal({ accountIds: ['minus'] }), { ...ctx, accounts: overdrawn }).pct).toBe(
      0,
    );
  });
});

describe('isGoalAccount', () => {
  it('offers money that is kept, not cards or money lent', () => {
    expect(isGoalAccount(acc({ id: 'a' }))).toBe(true);
    expect(isGoalAccount(acc({ id: 'b', type: 'investment' }))).toBe(true);
    expect(isGoalAccount(acc({ id: 'c', type: 'card' }))).toBe(false);
    expect(isGoalAccount(acc({ id: 'd', type: 'receivable' }))).toBe(false);
  });
});

describe('goalDueText', () => {
  const p = (due: string, over: Partial<SavingsGoal> = {}) =>
    goalDueText(goalProgress(goal({ due, ...over }), ctx));

  it('says what the deadline means in plain words', () => {
    expect(p('')).toEqual({ text: '기한 없음', tone: 'muted' });
    expect(p('2026-11-30')).toEqual({ text: '기한 지남 · 남은 9,000,000원', tone: 'danger' });
    expect(p('2026-12-09').text).toBe('D-day');
    expect(p('2027-06-09').text).toMatch(/^D-182 · 매달 \d+(\.\d)?만원$/);
    expect(p('2026-11-30', { current: 10_000_000 })).toEqual({ text: '달성', tone: 'done' });
  });

  it('does not claim an amount it cannot know', () => {
    const unknown = goalDueText(
      goalProgress(goal({ kind: 'months', targetMonths: 6, due: '2026-11-30' }), {
        ...ctx,
        monthlySpend: null,
      }),
    );
    expect(unknown).toEqual({ text: '기한 지남', tone: 'danger' });
  });
});
