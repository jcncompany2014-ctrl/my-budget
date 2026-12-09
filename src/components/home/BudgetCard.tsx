'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useMemo } from 'react';
import { type BudgetLine, topLines, useLedgerBudgets } from '@/lib/budgets';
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
 * 이번 달 예산: the month's budget lines — the same ones 예산 and the 돈 점검
 * show — what can still be spent today after the month's remaining 정기결제,
 * and what was spent today (lib/money-skeleton.ts homeBudget).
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
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
          >
            예산 없음 · <span style={{ color: 'var(--color-primary)' }}>예전 예산 넣기</span>
          </span>
          <span
            className="tnum shrink-0"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
          >
            오늘 {won(view.spentToday)} 씀
          </span>
        </Link>
      </section>
    );
  }

  const { used, limit, allowance: a, thin } = view.budget;
  const lines = topLines(view.budget.lines, MAX_LINES);
  const overall = used > limit;
  const short = a.exhausted || a.todayLeft < 0;

  return (
    <section className="px-5 pb-3">
      <Link
        href="/budget"
        className="tap block rounded-2xl px-5 py-4"
        style={{ background: 'var(--color-card)' }}
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <p
            className="min-w-0 truncate"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 800 }}
          >
            이번 달 예산
            {thin && (
              // Card capture was off: the month reads low, and so does what it has used.
              <span
                className="tnum"
                style={{ color: '#B45309', fontSize: 'var(--text-xxs)', fontWeight: 700 }}
              >
                {' '}
                · {thin.recorded}/{thin.elapsed}일 기록
              </span>
            )}
          </p>
          <span
            className="tnum flex shrink-0 items-center gap-0.5"
            style={{
              color: overall ? 'var(--color-danger)' : 'var(--color-text-2)',
              fontSize: 'var(--text-sm)',
              fontWeight: 800,
            }}
          >
            {inMan(used)}/{inMan(limit)}만
            <ChevronRight size={16} strokeWidth={2.4} color="var(--color-text-3)" aria-hidden />
          </span>
        </div>

        <div className="flex flex-col gap-2">
          {lines.map((l) => (
            <Bar key={l.key} line={l} />
          ))}
        </div>

        <div className="mt-3.5 grid grid-cols-2 gap-2">
          <div
            className="rounded-xl px-3 py-2.5"
            style={{ background: short ? 'var(--color-danger-soft)' : 'var(--color-primary-soft)' }}
          >
            <p
              style={{
                color: short ? 'var(--color-danger)' : 'var(--color-primary)',
                fontSize: 'var(--text-xxs)',
                fontWeight: 800,
              }}
            >
              오늘 쓸 수 있는 돈
            </p>
            <p
              className="tnum mt-0.5"
              style={{
                color: 'var(--color-text-1)',
                fontSize: 'var(--text-base)',
                fontWeight: 800,
              }}
            >
              {a.exhausted ? '0원' : a.todayLeft < 0 ? `−${won(a.todayLeft)}` : won(a.todayLeft)}
            </p>
            <p
              className="tnum"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 600 }}
            >
              {a.exhausted
                ? '이번 달 예산 소진'
                : a.setAside > 0
                  ? `고정비 ${won(a.setAside)} 빼고`
                  : `하루 ${won(a.todayAllowance)}`}
            </p>
          </div>
          <div className="rounded-xl px-3 py-2.5" style={{ background: 'var(--color-gray-50)' }}>
            <p
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 800 }}
            >
              오늘 쓴 돈
            </p>
            <p
              className="tnum mt-0.5"
              style={{
                color: 'var(--color-text-1)',
                fontSize: 'var(--text-base)',
                fontWeight: 800,
              }}
            >
              {fmt(view.spentToday)}원
            </p>
            <p
              className="tnum"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 600 }}
            >
              {a.daysLeft}일 남음
            </p>
          </div>
        </div>
      </Link>
    </section>
  );
}

function Bar({ line }: { line: BudgetLine }) {
  const over = line.used > line.limit;
  const pct = line.limit > 0 ? Math.min(100, (line.used / line.limit) * 100) : 0;
  const color = over
    ? 'var(--color-danger)'
    : pct >= 80
      ? 'var(--color-orange-500)'
      : 'var(--color-primary)';
  return (
    <div className="flex items-center gap-2.5">
      <span
        className="w-16 shrink-0 truncate"
        style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
      >
        {line.name}
      </span>
      <span
        className="h-1.5 flex-1 overflow-hidden rounded-full"
        style={{ background: 'var(--color-gray-150)' }}
      >
        <span
          className="block h-full rounded-full"
          style={{ width: `${pct}%`, background: color }}
        />
      </span>
      <span
        className="tnum w-[76px] shrink-0 text-right"
        style={{
          color: over ? 'var(--color-danger)' : 'var(--color-text-1)',
          fontSize: 'var(--text-xs)',
          fontWeight: 700,
        }}
      >
        {inMan(line.used)}/{inMan(line.limit)}
      </span>
    </div>
  );
}
