'use client';

import { useMemo } from 'react';
import { useMode } from '@/components/ModeProvider';
import { useAllAccounts } from '@/lib/accounts';
import { useLedgerBudgets } from '@/lib/budgets';
import { daysUntilKey, parseLocalDay } from '@/lib/dates';
import { plannedMonthlySpend } from '@/lib/emergency';
import { fmt, fmtShort } from '@/lib/format';
import { useInvestments } from '@/lib/investments';
import { averageMonthlySpend, ledgerIndex } from '@/lib/ledger-index';
import { computeNetWorth } from '@/lib/net-worth';
import { usePrinciples } from '@/lib/principles';
import { FX_IDS, type QuoteId, useQuotes } from '@/lib/quotes';
import { useAllTransactions } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { createListStore } from '@/lib/store-factory';
import type { Account, SavingsGoal, Scope } from '@/lib/types';

const useGoalsList = createListStore<SavingsGoal>(KEYS.goals, [], {
  validate: (data) =>
    Array.isArray(data)
      ? (data as SavingsGoal[]).map((g) => (g.scope ? g : { ...g, scope: 'personal' as Scope }))
      : null,
});

export function useAllGoals() {
  const { items, ...rest } = useGoalsList();
  return { goals: items, ...rest };
}

export function useGoals() {
  const all = useAllGoals();
  const { mode } = useMode();
  const goals = useMemo(() => all.goals.filter((g) => g.scope === mode), [all.goals, mode]);
  return { ...all, goals };
}

export type GoalProgress = {
  /**
   * What the goal holds now: its accounts' value, or the typed amount. A
   * 비상금 (kind 'months') holds its accounts less the card bills paid from
   * them (`cardOwed`), as home's 바로 쓸 돈 does.
   */
  current: number;
  /** Card bills taken off a 비상금's accounts; 0 when none. */
  cardOwed: number;
  /** null when the goal is N months of spending and the spending is not known yet. */
  target: number | null;
  /** current ÷ target in percent (may pass 100), null without a target. */
  pct: number | null;
  /** What is still missing, null without a target. */
  remaining: number | null;
  /** 'YYYY-MM-DD', null for a goal with no deadline. */
  due: string | null;
  /** Days until the deadline (negative once past), null without one. */
  daysLeft: number | null;
  /** Won a month to reach the target by the deadline — only with a deadline still ahead. */
  perMonth?: number;
  /** Linked accounts that no longer exist. */
  missing: number;
};

const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n : 0);

const AVG_MONTH_DAYS = 365.25 / 12;

/**
 * What the personal cards owe that is paid out of the accounts in `ids`: a
 * card's bill comes from its 결제 계좌, or the main account when it names none.
 */
export function cardOwedFrom(accounts: readonly Account[], ids: ReadonlySet<string>): number {
  const personal = (a: Account) => (a.scope ?? 'personal') === 'personal';
  const main = accounts.find((a) => personal(a) && a.main && a.type !== 'card')?.id;
  let owed = 0;
  for (const a of accounts) {
    if (!personal(a) || a.type !== 'card' || !(a.balance < 0)) continue;
    const from = a.billingAccountId || main;
    if (from && ids.has(from)) owed -= a.balance;
  }
  return owed;
}

/**
 * Where a goal stands.
 *
 * - With `accountIds`, the goal follows those accounts: their value now
 *   (an investment account at its holdings' live value, via `accountValue`).
 *   Otherwise the typed `current`.
 * - kind 'months' (비상금): measured as home measures it — the accounts less
 *   the card bills paid from them, against `targetMonths` × a month of
 *   spending (`monthlySpend`: the recorded average, or the plan when that is
 *   unknown); unknown (null) while neither is.
 * - The percentage is rounded down: 100% only once it is 달성.
 * - due '' means no deadline: no pace. A deadline past with money still
 *   missing is overdue (daysLeft < 0, remaining > 0).
 */
export function goalProgress(
  goal: SavingsGoal,
  ctx: {
    accounts: readonly Account[];
    accountValue: (a: Account) => number;
    monthlySpend: number | null;
    today?: Date;
  },
): GoalProgress {
  const ids = Array.isArray(goal.accountIds) ? goal.accountIds : [];
  let current = num(goal.current);
  let missing = 0;
  let cardOwed = 0;
  if (ids.length > 0) {
    current = 0;
    for (const id of ids) {
      const a = ctx.accounts.find((x) => x.id === id);
      if (a) current += num(ctx.accountValue(a));
      else missing += 1;
    }
    if (goal.kind === 'months' && (goal.scope ?? 'personal') === 'personal') {
      cardOwed = cardOwedFrom(ctx.accounts, new Set(ids));
      current -= cardOwed;
    }
  }

  let target: number | null;
  if (goal.kind === 'months') {
    const months = num(goal.targetMonths);
    const spend = ctx.monthlySpend;
    target =
      months > 0 && spend !== null && Number.isFinite(spend) && spend > 0
        ? Math.ceil(months * spend)
        : null;
  } else {
    const t = num(goal.target);
    target = t > 0 ? t : null;
  }

  const pct = target !== null ? Math.max(0, Math.floor((current / target) * 100 + 1e-9)) : null;
  const remaining = target !== null ? Math.max(0, target - current) : null;

  const today = ctx.today ?? new Date();
  const dueKey = typeof goal.due === 'string' ? goal.due.slice(0, 10) : '';
  const valid = dueKey !== '' && !Number.isNaN(parseLocalDay(dueKey).getTime());
  const due = valid ? dueKey : null;
  const daysLeft = due ? daysUntilKey(due, today) : null;

  const out: GoalProgress = { current, cardOwed, target, pct, remaining, due, daysLeft, missing };
  if (daysLeft !== null && daysLeft > 0 && remaining !== null && remaining > 0) {
    out.perMonth = Math.ceil(remaining / Math.max(1, daysLeft / AVG_MONTH_DAYS));
  }
  return out;
}

/**
 * The deadline line of a goal: '기한 없음', 'D-30 · 매달 25만원',
 * '기한 지남 · 남은 120,000원', '달성'. Plain words, no cheering.
 */
export function goalDueText(p: GoalProgress): { text: string; tone: 'muted' | 'danger' | 'done' } {
  if (p.remaining === 0) return { text: '달성', tone: 'done' };
  if (p.daysLeft === null) return { text: '기한 없음', tone: 'muted' };
  if (p.daysLeft < 0) {
    return p.remaining !== null
      ? { text: `기한 지남 · 남은 ${fmt(p.remaining)}원`, tone: 'danger' }
      : { text: '기한 지남', tone: 'danger' };
  }
  const d = p.daysLeft === 0 ? 'D-day' : `D-${p.daysLeft}`;
  return {
    text: p.perMonth ? `${d} · 매달 ${fmtShort(p.perMonth)}원` : d,
    tone: 'muted',
  };
}

/**
 * The line under an N-months goal in its editor: the card bills taken off its
 * accounts, and the month of spending it is measured against — '추정' when
 * that is the plan, not recorded months (useGoalProgress's spendEstimated).
 */
export function monthsGoalNote(
  p: Pick<GoalProgress, 'cardOwed'>,
  monthlySpend: number | null,
  estimated: boolean,
): string {
  const spend =
    monthlySpend === null || !(monthlySpend > 0)
      ? '월 지출 기록이 부족해 금액은 —'
      : estimated
        ? `월 지출 ${fmtShort(monthlySpend)}원 추정`
        : `월 평균 지출 ${fmtShort(monthlySpend)}원 기준`;
  return p.cardOwed > 0 ? `카드값 ${fmtShort(p.cardOwed)} 빼고 · ${spend}` : spend;
}

/** Accounts a goal can follow: money that is mine and kept — bank, cash, investment. */
export const isGoalAccount = (a: Account) =>
  a.type === 'bank' || a.type === 'cash' || a.type === 'investment';

/**
 * Progress of every goal given, by id, kept live: linked investment accounts
 * follow their holdings' quotes. Call it from the part of the screen that
 * shows the goals, so a price tick redraws only that part.
 */
export function useGoalProgress(
  goals: readonly SavingsGoal[],
  scope: Scope,
): {
  progress: Map<string, GoalProgress>;
  monthlySpend: number | null;
  /** `monthlySpend` is the plan (지출 상한, else the budgets), not recorded months — '추정'. */
  spendEstimated: boolean;
  accountValue: (a: Account) => number;
} {
  const { accounts } = useAllAccounts();
  const { items: investments } = useInvestments();
  const { tx } = useAllTransactions();
  const { value: principles } = usePrinciples();
  const { budgets } = useLedgerBudgets('personal');

  // Quotes only for holdings inside accounts a goal follows — nothing to poll otherwise.
  const liveIds = useMemo<QuoteId[]>(() => {
    const linked = new Set(goals.flatMap((g) => g.accountIds ?? []));
    const ids = new Set<QuoteId>();
    for (const i of investments) {
      if (i.linkedAccountId && linked.has(i.linkedAccountId) && i.autoQuote && i.quoteId) {
        ids.add(i.quoteId as QuoteId);
      }
    }
    if (ids.size > 0) for (const fx of FX_IDS) ids.add(fx);
    return [...ids];
  }, [goals, investments]);
  const { quotes } = useQuotes(liveIds);

  // A month of spending as home's 비상금 takes it: recorded months, else (personal) the plan.
  const spend = useMemo(() => {
    const avg = averageMonthlySpend(ledgerIndex(tx), scope)?.avg ?? 0;
    if (avg > 0) return { monthly: avg, estimated: false };
    const plan = scope === 'personal' ? plannedMonthlySpend(principles, budgets) : 0;
    return plan > 0 ? { monthly: plan, estimated: true } : { monthly: null, estimated: false };
  }, [tx, scope, principles, budgets]);
  const monthlySpend = spend.monthly;

  const { accountValue } = computeNetWorth({
    accounts,
    investments,
    loans: [],
    creditLines: [],
    quotes,
  });
  const progress = new Map(
    goals.map((g) => [g.id, goalProgress(g, { accounts, accountValue, monthlySpend })]),
  );
  return { progress, monthlySpend, spendEstimated: spend.estimated, accountValue };
}
