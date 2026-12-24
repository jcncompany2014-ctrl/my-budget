'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { type BudgetLine, topLines, useLedgerBudgets } from '@/lib/budgets';
import { budgetPace } from '@/lib/daily-allowance';
import { todayKey } from '@/lib/dates';
import { fmt, fmtShort } from '@/lib/format';
import { homeBudget, inMan } from '@/lib/money-skeleton';
import { fxRateToKRW } from '@/lib/quotes';
import { useAllRecurring } from '@/lib/recurring';
import { useAllTransactions } from '@/lib/storage';

const won = (n: number) => (Math.abs(n) >= 10_000 ? fmtShort(Math.abs(n)) : `${fmt(n)}원`);

/** Lines on the card; the header's totals cover them all. */
const MAX_LINES = 5;

/**
 * The first thing on the home screen: what can still be spent today, after the
 * month's remaining 정기결제 — then how the month is going against an even
 * pace, and the budget lines behind it, the same ones 예산 and the 돈 점검
 * show (lib/money-skeleton.ts homeBudget).
 */
export default function BudgetCard() {
  const { tx } = useAllTransactions();
  const { budgets } = useLedgerBudgets('personal');
  const { items: recurring } = useAllRecurring();
  const day = todayKey();

  // `day`: worked out again when the date turns, not on every render.
  const view = useMemo(
    () => homeBudget({ tx, budgets, recurring, today: new Date(), usdKrw: fxRateToKRW('USD') }),
    [tx, budgets, recurring, day],
  );

  if (!view.budget) {
    return (
      <section className="px-5 pb-3">
        <Link
          href="/settings/budgets"
          className="tap flex items-center justify-between gap-3 rounded-2xl px-4 py-3.5"
          style={{ background: 'var(--color-card)' }}
        >
          <span
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
          >
            예산 없음 · <span style={{ color: 'var(--color-primary-ink)' }}>예전 예산 넣기</span>
          </span>
          <span
            className="tnum shrink-0"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
          >
            오늘 {won(view.spentToday)} 씀
          </span>
        </Link>
      </section>
    );
  }

  const { used, limit, allowance: a, thin } = view.budget;
  const lines = topLines(view.budget.lines, MAX_LINES);
  const over = used > limit;
  const pace = budgetPace(used, limit);
  const todayOver = !a.exhausted && a.todayLeft < 0;
  const hero = a.exhausted ? 0 : Math.abs(a.todayLeft);

  return (
    <section className="px-5 pb-3">
      <Link
        href="/budget"
        className="tap block rounded-2xl px-5 pb-5 pt-5"
        style={{ background: 'var(--color-card)' }}
      >
        <p style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>
          {todayOver ? '오늘 넘긴 돈' : '오늘 쓸 수 있는 돈'}
        </p>
        <p
          className="tnum mt-0.5 flex items-baseline"
          style={{
            color: a.exhausted || todayOver ? 'var(--color-danger-ink)' : 'var(--color-text-1)',
            fontSize: 'var(--text-3xl)',
            fontWeight: 700,
            letterSpacing: '-0.035em',
            lineHeight: 1.2,
          }}
        >
          {fmt(hero)}
          <span className="ml-0.5" style={{ fontSize: 'var(--text-xl)', letterSpacing: 0 }}>
            원
          </span>
        </p>
        <p
          className="tnum mt-1"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
        >
          {a.exhausted
            ? '이번 달 예산을 다 썼어요'
            : a.setAside > 0
              ? `남은 고정비 ${won(a.setAside)}은 뺐어요`
              : `하루 ${won(a.todayAllowance)}씩`}
          {' · '}오늘 {fmt(view.spentToday)}원 썼어요
        </p>

        <MonthBar used={used} limit={limit} mark={pace.mark} over={over} />

        <div
          className="tnum mt-2 flex items-center justify-between gap-3"
          style={{ fontSize: 'var(--text-xs)', fontWeight: 500 }}
        >
          <span
            className="min-w-0 truncate"
            style={{
              // Card capture was off: the month reads low, so its pace says nothing.
              color: thin
                ? 'var(--color-warn-ink)'
                : over || pace.state === 'over'
                  ? 'var(--color-danger-ink)'
                  : 'var(--color-primary-ink)',
              fontWeight: 600,
            }}
          >
            {thin
              ? `${thin.elapsed}일 중 ${thin.recorded}일만 기록됐어요`
              : over
                ? `예산보다 ${won(used - limit)} 더 썼어요`
                : pace.state === 'even'
                  ? '하루치에 딱 맞게 쓰는 중'
                  : `하루치보다 ${won(pace.ahead)} ${pace.ahead > 0 ? '덜' : '더'} 썼어요`}
          </span>
          <span className="shrink-0" style={{ color: 'var(--color-text-3)' }}>
            {over ? '' : `${won(limit - used)} 남음 · `}
            {a.daysLeft}일
          </span>
        </div>

        <div
          className="mt-4 flex flex-col gap-3 pt-4"
          style={{ borderTop: '1px solid var(--color-divider)' }}
        >
          {lines.map((l) => (
            <Bar key={l.key} line={l} />
          ))}
        </div>
      </Link>
    </section>
  );
}

/** The whole budget as one bar, with a mark where an even pace would be today. */
function MonthBar({
  used,
  limit,
  mark,
  over,
}: {
  used: number;
  limit: number;
  mark: number;
  over: boolean;
}) {
  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
  return (
    <div
      className="relative mt-4"
      role="img"
      aria-label={`이번 달 예산의 ${Math.round(pct)}% 사용`}
    >
      <div
        className="h-2.5 overflow-hidden rounded-full"
        style={{ background: 'var(--color-gray-150)' }}
      >
        <div
          className="h-full rounded-full"
          style={{
            width: `${pct}%`,
            background: over ? 'var(--color-danger)' : 'var(--color-primary)',
          }}
        />
      </div>
      <span
        aria-hidden
        className="absolute rounded-full"
        style={{
          left: `calc(${mark * 100}% - 1.5px)`,
          top: -3,
          width: 3,
          height: 16,
          background: 'var(--color-text-1)',
          boxShadow: '0 0 0 2px var(--color-card)',
        }}
      />
    </div>
  );
}

function Bar({ line }: { line: BudgetLine }) {
  const over = line.used > line.limit;
  const pct = line.limit > 0 ? Math.min(100, (line.used / line.limit) * 100) : 0;
  return (
    <div className="flex items-center gap-3">
      <span
        className="w-[72px] shrink-0 truncate"
        style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
      >
        {line.name}
      </span>
      <span
        className="h-1.5 flex-1 overflow-hidden rounded-full"
        style={{ background: 'var(--color-gray-150)' }}
      >
        <span
          className="block h-full rounded-full"
          style={{
            width: `${pct}%`,
            background: over ? 'var(--color-danger)' : 'var(--color-primary)',
          }}
        />
      </span>
      <span
        className="tnum w-[84px] shrink-0 text-right"
        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
      >
        <span
          style={{
            color: over ? 'var(--color-danger-ink)' : 'var(--color-text-1)',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
          }}
        >
          {inMan(line.used)}
        </span>
        {' / '}
        {inMan(line.limit)}만
      </span>
    </div>
  );
}
