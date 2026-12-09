'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useMemo } from 'react';
import { useBudgets } from '@/lib/budgets';
import { CATEGORIES } from '@/lib/categories';
import {
  type BudgetLine,
  budgetLines,
  budgetUse,
  dailyAllowance,
  fixedCosts,
  personalBudgets,
  REST,
} from '@/lib/daily-allowance';
import { todayKey } from '@/lib/dates';
import { fmt, fmtShort } from '@/lib/format';
import { dayAgg, ledgerIndex, monthAgg } from '@/lib/ledger-index';
import { inMan, scanLedger } from '@/lib/money-skeleton';
import { fxRateToKRW } from '@/lib/quotes';
import { useAllRecurring } from '@/lib/recurring';
import { useAllTransactions } from '@/lib/storage';

const won = (n: number) => (Math.abs(n) >= 10_000 ? fmtShort(Math.abs(n)) : `${fmt(n)}원`);

/**
 * 이번 달 예산: up to five budget lines (an overrun shows here), what can still
 * be spent today after the month's remaining 정기결제, and what was spent today.
 * Every figure comes from the ledger index and the shared row pass.
 */
export default function BudgetCard() {
  const { tx } = useAllTransactions();
  const { budgets } = useBudgets();
  const { items: recurring } = useAllRecurring();
  const day = todayKey();

  const view = useMemo(() => {
    const today = new Date();
    const idx = ledgerIndex(tx);
    const spentToday = dayAgg(idx, 'personal', day).expense;
    const mine = personalBudgets(budgets);
    if (Object.keys(mine).length === 0) return { spentToday, budget: null };
    const { lines, used, limit } = budgetLines(
      mine,
      monthAgg(idx, 'personal', day.slice(0, 7)).byCat,
    );
    let budgetedToday = 0;
    for (const v of budgetUse(mine, scanLedger(tx, today).todayByCat).values()) budgetedToday += v;
    const fixed = fixedCosts(recurring, mine, today, fxRateToKRW('USD'));
    const allowance = dailyAllowance({
      budgetTotal: limit,
      spentBeforeToday: used - budgetedToday,
      spentToday: budgetedToday,
      reserved: fixed.reserved,
      chargedToday: fixed.chargedToday,
      now: today,
    });
    return { spentToday, budget: { lines, used, limit, allowance } };
  }, [tx, budgets, recurring, day]);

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

  const { lines, used, limit, allowance: a } = view.budget;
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
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 800 }}
          >
            이번 달 예산
          </p>
          <span
            className="tnum flex items-center gap-0.5"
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
  const name = line.key === REST ? '그 외' : (CATEGORIES[line.key]?.name ?? line.key);
  const pct = line.limit > 0 ? Math.min(100, (line.used / line.limit) * 100) : 0;
  const color = line.over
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
        {name}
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
          color: line.over ? 'var(--color-danger)' : 'var(--color-text-1)',
          fontSize: 'var(--text-xs)',
          fontWeight: 700,
        }}
      >
        {inMan(line.used)}/{inMan(line.limit)}
      </span>
    </div>
  );
}
