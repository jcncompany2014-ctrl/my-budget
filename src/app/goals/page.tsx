'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { useMode } from '@/components/ModeProvider';
import TopBar from '@/components/TopBar';
import { IconDisplay } from '@/components/ui/IconPicker';
import { useAllAccounts } from '@/lib/accounts';
import { floorMonths } from '@/lib/emergency';
import { fmt, fmtShort } from '@/lib/format';
import { type GoalProgress, goalDueText, useGoalProgress, useGoals } from '@/lib/goals';
import type { SavingsGoal, Scope } from '@/lib/types';

export default function GoalsPage() {
  const { mode } = useMode();
  const { goals, ready } = useGoals();

  return (
    <>
      <TopBar
        back
        title="목표"
        right={
          <Link
            href="/settings/goals"
            className="tap rounded-full px-3 py-2"
            style={{
              color: 'var(--color-primary-ink)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            관리
          </Link>
        }
      />

      <section className="px-5 pb-10 pt-1">
        {!ready ? null : goals.length === 0 ? (
          <p
            className="rounded-2xl px-4 py-4"
            style={{
              background: 'var(--color-card)',
              color: 'var(--color-text-3)',
              fontSize: 'var(--text-xs)',
            }}
          >
            목표 없음
          </p>
        ) : (
          <GoalList goals={goals} scope={mode} />
        )}
      </section>
    </>
  );
}

/**
 * The cards, apart from the page: linked investment accounts follow live
 * quotes, and a price tick redraws only this.
 */
function GoalList({ goals, scope }: { goals: SavingsGoal[]; scope: Scope }) {
  const { progress, monthlySpend, spendEstimated } = useGoalProgress(goals, scope);
  const { accounts } = useAllAccounts();
  const names = useMemo(() => new Map(accounts.map((a) => [a.id, a.name])), [accounts]);
  return (
    <div className="space-y-2.5">
      {goals.map((g) => {
        const p = progress.get(g.id);
        return p ? (
          <GoalCard
            key={g.id}
            goal={g}
            p={p}
            names={names}
            monthlySpend={monthlySpend}
            spendEstimated={spendEstimated}
          />
        ) : null;
      })}
    </div>
  );
}

function GoalCard({
  goal,
  p,
  names,
  monthlySpend,
  spendEstimated,
}: {
  goal: SavingsGoal;
  p: GoalProgress;
  names: Map<string, string>;
  monthlySpend: number | null;
  spendEstimated: boolean;
}) {
  const due = goalDueText(p);
  const linked = (goal.accountIds ?? []).map((id) => names.get(id)).filter(Boolean);
  const months = goal.kind === 'months';

  return (
    <Link
      href="/settings/goals"
      className="tap block rounded-2xl p-5"
      style={{ background: 'var(--color-card)' }}
    >
      <div className="flex items-center gap-3">
        <div
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
          style={{ background: 'var(--color-gray-100)' }}
        >
          <IconDisplay value={goal.emoji} size={20} color="var(--color-text-2)" />
        </div>
        <div className="min-w-0 flex-1">
          <p
            className="truncate"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 600 }}
          >
            {goal.name}
          </p>
          <p
            className="truncate"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
          >
            {linked.length > 0
              ? linked.join(' · ')
              : (goal.accountIds?.length ?? 0) > 0
                ? ''
                : '직접 입력'}
            {p.missing > 0 && (
              <span style={{ color: 'var(--color-warn-ink)', fontWeight: 600 }}>
                {linked.length > 0 ? ' · ' : ''}연결 계좌 {p.missing}개 없음
              </span>
            )}
          </p>
        </div>
        <p
          className="tnum shrink-0"
          style={{
            color: p.pct === null ? 'var(--color-text-3)' : 'var(--color-text-1)',
            fontSize: 'var(--text-lg)',
            fontWeight: 700,
          }}
        >
          {p.pct === null ? '—' : `${p.pct}%`}
        </p>
      </div>

      <div
        className="mt-3 h-2 overflow-hidden rounded-full"
        style={{ background: 'var(--color-gray-150)' }}
      >
        <div
          className="h-full rounded-full"
          style={{ width: `${Math.min(100, p.pct ?? 0)}%`, background: 'var(--color-primary)' }}
        />
      </div>

      <div
        className="tnum mt-2 flex items-baseline justify-between gap-2"
        style={{ fontSize: 'var(--text-xs)' }}
      >
        <span className="truncate" style={{ color: 'var(--color-text-3)' }}>
          <span style={{ color: 'var(--color-text-1)', fontWeight: 600 }}>
            {p.current < 0 ? '−' : ''}
            {fmt(p.current)}
          </span>
          {' / '}
          {p.target === null ? '—' : `${fmt(p.target)}원`}
        </span>
        <span
          className="shrink-0"
          style={{
            color:
              due.tone === 'danger'
                ? 'var(--color-danger-ink)'
                : due.tone === 'done'
                  ? 'var(--color-primary-ink)'
                  : 'var(--color-text-3)',
            fontWeight: due.tone === 'muted' ? 500 : 600,
          }}
        >
          {due.text}
        </span>
      </div>

      {months && (
        <p
          className="tnum mt-1"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
        >
          지출 {goal.targetMonths ?? 0}개월치
          {monthlySpend !== null && monthlySpend > 0
            ? ` · 월 ${fmtShort(monthlySpend)}원 ${spendEstimated ? '추정' : '기준'} · ${
                p.cardOwed > 0 ? `카드값 ${fmtShort(p.cardOwed)} 빼고 ` : ''
              }지금 ${floorMonths(p.current / monthlySpend).toFixed(1)}개월치`
            : ' · 월 지출 기록이 부족해요'}
        </p>
      )}
    </Link>
  );
}
