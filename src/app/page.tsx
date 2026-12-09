'use client';

import {
  Activity,
  AlertCircle,
  AlertTriangle,
  BarChart3,
  type LucideIcon,
  Minus,
  ShoppingBag,
  Target,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import Link from 'next/link';
import { useMemo } from 'react';
import BusinessHome from '@/components/BusinessHome';
import ClosingBanner from '@/components/ClosingBanner';
import HeroCard from '@/components/home/HeroCard';
import RecentTransactions, { EmptyInline } from '@/components/home/RecentTransactions';
import InboxPrompt from '@/components/InboxPrompt';
import CategoryIcon from '@/components/icons/CategoryIcon';
import { useMode } from '@/components/ModeProvider';
import ModeToggle from '@/components/ModeToggle';
import NetWorthCard from '@/components/NetWorthCard';
import { SkeletonHome } from '@/components/Skeleton';
import SmartPrompts from '@/components/SmartPrompts';
import StreakBadge from '@/components/StreakBadge';
import UpcomingRecurring from '@/components/UpcomingRecurring';
import { IconDisplay } from '@/components/ui/IconPicker';
import { useBudgets } from '@/lib/budgets';
import { CATEGORIES } from '@/lib/categories';
import { dailyAllowance } from '@/lib/daily-allowance';
import { dayKeyOffset, localDayKey, todayKey } from '@/lib/dates';
import { fmt, fmtKRW, fmtShort, isExpense, isIncome, spendByCategory } from '@/lib/format';
import { useGoals } from '@/lib/goals';
import {
  budgetAlerts,
  detectAnomalies,
  detectOutlierTransaction,
  weeklyDigest,
} from '@/lib/insights';
import { useProfile } from '@/lib/profile';
import { monthRange, presetSearch } from '@/lib/search-view';
import { useTransactions } from '@/lib/storage';
import type { Transaction } from '@/lib/types';

const isExpenseTx = isExpense;
const isIncomeTx = isIncome;

export default function HomePage() {
  const { tx, ready } = useTransactions();
  const { budgets } = useBudgets();
  const { goals } = useGoals();
  const { profile } = useProfile();
  const { mode } = useMode();

  if (!ready) {
    return <SkeletonHome />;
  }

  const now = new Date();
  const monthName = now.getMonth() + 1;

  return (
    <div className="pb-6">
      {/* Top bar — mode toggle + calendar + settings */}
      <header
        className="sticky top-0 z-30 flex items-center justify-between px-4 pb-2 pt-3"
        style={{ background: 'var(--color-bg)' }}
      >
        <ModeToggle />
        <div className="flex items-center gap-1">
          <Link
            href="/calendar"
            className="tap relative flex h-10 w-10 items-center justify-center rounded-full"
            aria-label="캘린더"
          >
            <svg viewBox="0 0 24 24" fill="none" width={22} height={22}>
              <rect
                x={3.5}
                y={5.5}
                width={17}
                height={15}
                rx={3}
                stroke="var(--color-text-1)"
                strokeWidth={1.8}
              />
              <path
                d="M3.5 10h17M8 3v4M16 3v4"
                stroke="var(--color-text-1)"
                strokeWidth={1.8}
                strokeLinecap="round"
              />
            </svg>
            {tx.some((t) => localDayKey(t.date) === todayKey()) && (
              <span
                className="absolute"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 999,
                  background: 'var(--color-primary)',
                  top: 8,
                  right: 8,
                }}
              />
            )}
          </Link>
          <Link
            href="/settings"
            className="tap flex h-10 w-10 items-center justify-center rounded-full"
            aria-label="설정"
          >
            <svg viewBox="0 0 24 24" fill="none" width={22} height={22}>
              <circle cx={12} cy={12} r={3} stroke="var(--color-text-1)" strokeWidth={1.8} />
              <path
                d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06A2 2 0 1 1 7.04 4.29l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
                stroke="var(--color-text-1)"
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </Link>
        </div>
      </header>

      {/* Greeting */}
      <section className="px-5 pb-3 pt-2">
        <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>
          {profile.name ? `안녕하세요, ${profile.name}님` : '안녕하세요'}
        </p>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <h1
            className="tracking-tight"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xl)', fontWeight: 800 }}
          >
            {mode === 'business' ? `${monthName}월 사업 가계부` : `${monthName}월의 가계부`}
          </h1>
          <StreakBadge />
        </div>
      </section>

      <ClosingBanner />
      <InboxPrompt />
      <SmartPrompts />

      {mode === 'personal' ? (
        <PersonalHome tx={tx} budgets={budgets} goals={goals} />
      ) : (
        <BusinessHome tx={tx} />
      )}
    </div>
  );
}

function lastNDaysCategory(tx: Transaction[], catId: string, n: number): number[] {
  // Bucket once by local day instead of re-filtering the whole list n times.
  const byDay = new Map<string, number>();
  for (const t of tx) {
    if (t.cat !== catId || t.amount >= 0) continue;
    const k = localDayKey(t.date);
    byDay.set(k, (byDay.get(k) ?? 0) + Math.abs(t.amount));
  }
  const result: number[] = [];
  for (let i = n - 1; i >= 0; i--) {
    result.push(byDay.get(dayKeyOffset(-i)) ?? 0);
  }
  return result;
}

function PersonalHome({
  tx,
  budgets,
  goals,
}: {
  tx: Transaction[];
  budgets: ReturnType<typeof useBudgets>['budgets'];
  goals: ReturnType<typeof useGoals>['goals'];
}) {
  // A string, not a Date: a fresh Date every render would defeat every memo below.
  const monthKey = todayKey().slice(0, 7);
  const monthTx = useMemo(
    () => tx.filter((t) => localDayKey(t.date).startsWith(monthKey)),
    [tx, monthKey],
  );

  // One pass over the month feeds every card on this screen.
  const month = useMemo(() => {
    let expense = 0;
    let income = 0;
    let saving = 0;
    for (const t of monthTx) {
      if (isExpenseTx(t)) expense -= t.amount;
      else if (isIncomeTx(t)) income += t.amount;
      // Outflows only: a savings transfer has a deposit leg in the same category.
      if (t.cat === 'saving' && t.amount < 0) saving -= t.amount;
    }
    // Splits count under their own categories, as on the stats and budget screens.
    const spentByCat = spendByCategory(monthTx);
    const topCats = Array.from(spentByCat.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    return { expense, income, saving, spentByCat, topCats };
  }, [monthTx]);
  const { expense, income, saving, spentByCat, topCats } = month;
  const net = income - expense;

  const today = todayKey();
  const todayTx = useMemo(
    () => monthTx.filter((t) => localDayKey(t.date) === today && isExpenseTx(t)),
    [monthTx, today],
  );
  const todaySpend = todayTx.reduce((s, t) => s + Math.abs(t.amount), 0);

  const budgetEntries = Object.entries(budgets);
  const budgetTotal = budgetEntries.reduce((s, [, b]) => s + b.limit, 0);
  const budgetUsed = budgetEntries.reduce((s, [k]) => s + (spentByCat.get(k) ?? 0), 0);

  // 오늘 쓸 수 있는 돈 — fixed at start of day, only budgeted categories
  const allowance = useMemo(() => {
    if (budgetTotal <= 0) return null;
    let spentTodayBudgeted = 0;
    spendByCategory(todayTx).forEach((amt, cat) => {
      if (budgets[cat]) spentTodayBudgeted += amt;
    });
    return dailyAllowance({
      budgetTotal,
      spentBeforeToday: budgetUsed - spentTodayBudgeted,
      spentToday: spentTodayBudgeted,
    });
  }, [budgets, budgetTotal, budgetUsed, todayTx]);

  const anomalies = useMemo(() => detectAnomalies(tx), [tx]);
  const outlier = useMemo(() => detectOutlierTransaction(tx), [tx]);
  const alerts = useMemo(() => budgetAlerts(tx, budgets), [tx, budgets]);
  const weekly = useMemo(() => weeklyDigest(tx), [tx]);

  return (
    <>
      <HeroCard
        label="이번 달 순수익"
        value={net}
        income={income}
        expense={expense}
        third={{ label: '저축', value: saving }}
      />

      {/* Today + Total assets */}
      <section className="grid grid-cols-2 gap-2.5 px-5 pb-3">
        <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 500 }}>
            오늘 쓴 돈
          </p>
          <p
            className="tnum mt-1.5 tracking-tight"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 800 }}
          >
            {fmt(todaySpend)}원
          </p>
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', marginTop: 4 }}>
            {todayTx.length === 0 ? '거래 없음' : `${todayTx.length}건의 지출`}
          </p>
        </div>
        <NetWorthCard />
      </section>

      {/* Live investment P&L — only if user has investments */}

      {/* Insights — anomalies, budget alerts, weekly */}
      <InsightsRow
        anomalies={anomalies}
        outlier={outlier}
        alerts={alerts}
        weekly={weekly}
        currentExpense={expense}
      />

      {/* Budget */}
      <section className="px-5 pb-3">
        <Link
          href="/budget"
          className="tap block rounded-2xl p-5"
          style={{ background: 'var(--color-card)' }}
        >
          {budgetEntries.length === 0 ? (
            <EmptyInline icon={BarChart3} iconColor="#FF8A1F" title="예산 미설정" />
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p
                    style={{
                      color: 'var(--color-text-3)',
                      fontSize: 'var(--text-xxs)',
                      fontWeight: 500,
                    }}
                  >
                    이번 달 예산
                  </p>
                  <p
                    className="tnum mt-1 truncate"
                    style={{
                      color: 'var(--color-text-1)',
                      fontSize: 'var(--text-lg)',
                      fontWeight: 800,
                    }}
                  >
                    {fmtShort(Math.max(0, budgetTotal - budgetUsed))}원 남음
                  </p>
                </div>
                <span
                  className="rounded-full px-2.5 py-1"
                  style={{
                    background:
                      budgetUsed > budgetTotal
                        ? 'var(--color-danger-soft)'
                        : 'var(--color-primary-soft)',
                    color:
                      budgetUsed > budgetTotal ? 'var(--color-danger)' : 'var(--color-primary)',
                    fontSize: 'var(--text-xxs)',
                    fontWeight: 700,
                  }}
                >
                  {budgetTotal > 0 ? Math.round((budgetUsed / budgetTotal) * 100) : 0}% 사용
                </span>
              </div>
              <ProgressBar
                value={budgetUsed}
                max={budgetTotal}
                color={
                  budgetUsed > budgetTotal
                    ? 'var(--color-danger)'
                    : budgetUsed / budgetTotal > 0.8
                      ? 'var(--color-orange-500)'
                      : 'var(--color-primary)'
                }
              />
              <div
                className="mt-2 flex justify-between"
                style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
              >
                <span className="tnum">{fmt(budgetUsed)}원</span>
                <span className="tnum">목표 {fmt(budgetTotal)}원</span>
              </div>
              {allowance && <TodayAllowance a={allowance} />}
            </>
          )}
        </Link>
      </section>

      {/* Top categories */}
      <section className="px-5 pb-3">
        <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
          <div className="mb-3.5 flex items-center justify-between">
            <p
              style={{
                color: 'var(--color-text-1)',
                fontSize: 'var(--text-base)',
                fontWeight: 700,
              }}
            >
              많이 쓴 카테고리
            </p>
            <Link
              href="/stats"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
            >
              전체보기 ›
            </Link>
          </div>
          {topCats.length === 0 ? (
            <EmptyInline icon={ShoppingBag} iconColor="#F472B6" title="이번 달 지출이 없어요" />
          ) : (
            <div className="flex flex-col gap-3">
              {topCats.map(([catId, amt]) => {
                const c = CATEGORIES[catId];
                const color = c?.color ?? 'var(--color-primary)';
                const sparkValues = lastNDaysCategory(tx, catId, 14);
                const pct = expense > 0 ? (amt / expense) * 100 : 0;
                const recent7 = sparkValues.slice(-7).reduce((s, v) => s + v, 0);
                const prior7 = sparkValues.slice(0, 7).reduce((s, v) => s + v, 0);
                const change =
                  prior7 > 0 ? ((recent7 - prior7) / prior7) * 100 : recent7 > 0 ? 100 : 0;
                const trendKind: 'up' | 'down' | 'flat' =
                  Math.abs(change) < 2 ? 'flat' : change > 0 ? 'up' : 'down';
                const trendColor =
                  trendKind === 'up'
                    ? 'var(--color-danger)'
                    : trendKind === 'down'
                      ? 'var(--color-primary)'
                      : 'var(--color-text-3)';
                const TrendIcon =
                  trendKind === 'up' ? TrendingUp : trendKind === 'down' ? TrendingDown : Minus;
                return (
                  <Link
                    key={catId}
                    href="/search"
                    onClick={() => presetSearch({ cat: catId, ...monthRange() })}
                    className="tap flex items-center gap-3"
                  >
                    <CategoryIcon catId={catId} size={36} />
                    <div className="min-w-0 flex-1">
                      <div className="mb-1.5 flex items-baseline justify-between">
                        <span
                          style={{
                            color: 'var(--color-text-1)',
                            fontSize: 'var(--text-sm)',
                            fontWeight: 600,
                          }}
                        >
                          {c?.name ?? catId}
                        </span>
                        <span
                          className="tnum"
                          style={{
                            color: 'var(--color-text-1)',
                            fontSize: 'var(--text-sm)',
                            fontWeight: 700,
                          }}
                        >
                          {fmt(amt)}원
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <div
                          className="h-2 flex-1 overflow-hidden rounded-full"
                          style={{ background: 'var(--color-gray-100)' }}
                        >
                          <div
                            className="h-full rounded-full transition-all duration-700"
                            style={{
                              width: `${pct}%`,
                              background: `linear-gradient(90deg, ${color}, ${color}aa)`,
                            }}
                          />
                        </div>
                        <span
                          className="tnum shrink-0"
                          style={{
                            color: 'var(--color-text-3)',
                            fontSize: 'var(--text-xxs)',
                            fontWeight: 700,
                          }}
                        >
                          {Math.round(pct)}%
                        </span>
                        <span
                          className="tnum flex shrink-0 items-center gap-0.5"
                          style={{
                            color: trendColor,
                            fontSize: 'var(--text-xxs)',
                            fontWeight: 700,
                          }}
                        >
                          <TrendIcon size={12} strokeWidth={2.4} />
                          {trendKind === 'flat'
                            ? '0%'
                            : `${trendKind === 'up' ? '+' : '−'}${Math.abs(Math.round(change))}%`}
                        </span>
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <UpcomingRecurring />

      {/* Goals */}
      <section className="px-5 pb-3">
        <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
          {goals.length === 0 ? (
            <EmptyInline
              icon={Target}
              iconColor="#1FBA6E"
              title="저축 목표"
              cta={{ href: '/settings/goals', label: '만들기' }}
            />
          ) : (
            <Link href="/goals" className="mb-3.5 flex items-center justify-between">
              <p
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-base)',
                  fontWeight: 700,
                }}
              >
                저축 목표
              </p>
              <svg viewBox="0 0 24 24" width={18} height={18} fill="none">
                <path
                  d="M9 6l6 6-6 6"
                  stroke="var(--color-text-3)"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </Link>
          )}
          {goals.length > 0 && (
            <div className="flex gap-2.5 overflow-x-auto pb-1 no-scrollbar">
              {goals.map((g) => {
                const pct = g.target > 0 ? (g.current / g.target) * 100 : 0;
                return (
                  <Link
                    href="/goals"
                    key={g.id}
                    className="tap shrink-0 rounded-2xl p-3.5"
                    style={{ background: 'var(--color-gray-50)', width: '60%' }}
                  >
                    <div className="mb-2 flex items-center gap-2">
                      <div
                        className="flex h-8 w-8 items-center justify-center rounded-full"
                        style={{ background: `${g.color}22`, color: g.color }}
                      >
                        <IconDisplay value={g.emoji} size={16} color={g.color} />
                      </div>
                      <p
                        style={{
                          color: 'var(--color-text-1)',
                          fontSize: 'var(--text-xs)',
                          fontWeight: 600,
                        }}
                      >
                        {g.name}
                      </p>
                    </div>
                    <p
                      className="tnum"
                      style={{
                        color: 'var(--color-text-1)',
                        fontSize: 'var(--text-sm)',
                        fontWeight: 800,
                      }}
                    >
                      {fmtShort(g.current)}
                      <span
                        style={{
                          color: 'var(--color-text-3)',
                          fontSize: 'var(--text-xxs)',
                          fontWeight: 500,
                        }}
                      >
                        /{fmtShort(g.target)}원
                      </span>
                    </p>
                    <div
                      className="mt-1.5 h-1.5 overflow-hidden rounded-full"
                      style={{ background: 'var(--color-gray-150)' }}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${Math.min(100, pct)}%`, background: g.color }}
                      />
                    </div>
                    <p
                      className="mt-1.5"
                      style={{
                        color: 'var(--color-text-3)',
                        fontSize: 'var(--text-xxs)',
                        fontWeight: 500,
                      }}
                    >
                      {Math.round(pct)}% 달성
                    </p>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <RecentTransactions tx={tx} />
    </>
  );
}

function TodayAllowance({ a }: { a: ReturnType<typeof dailyAllowance> }) {
  const over = a.exhausted || a.todayLeft < 0;
  const tone = over ? 'var(--color-danger)' : 'var(--color-primary)';
  return (
    <div
      className="mt-3 flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5"
      style={{ background: over ? 'var(--color-danger-soft)' : 'var(--color-primary-soft)' }}
    >
      <div className="min-w-0">
        <p style={{ color: tone, fontSize: 11, fontWeight: 800, letterSpacing: '0.02em' }}>
          오늘 쓸 수 있는 돈
        </p>
        <p
          className="tnum mt-0.5"
          style={{
            color: 'var(--color-text-1)',
            fontSize: 15,
            fontWeight: 800,
            letterSpacing: '-0.02em',
          }}
        >
          {a.exhausted
            ? '이번 달 예산을 다 썼어요'
            : a.todayLeft >= 0
              ? `${fmt(a.todayLeft)}원 남았어요`
              : `${fmt(-a.todayLeft)}원 넘었어요`}
        </p>
      </div>
      {!a.exhausted && (
        <p
          className="tnum shrink-0 text-right"
          style={{ color: 'var(--color-text-3)', fontSize: 11, fontWeight: 600, lineHeight: 1.4 }}
        >
          하루 {fmtShort(a.todayAllowance)}원
          <br />
          {a.daysLeft}일 남음
        </p>
      )}
    </div>
  );
}

function ProgressBar({ value, max, color }: { value: number; max: number; color: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div
      className="mt-3 h-1.5 overflow-hidden rounded-full"
      style={{ background: 'var(--color-gray-150)' }}
    >
      <div
        className="h-full rounded-full transition-all duration-700"
        style={{ width: `${pct}%`, background: color }}
      />
    </div>
  );
}

function InsightsRow({
  anomalies,
  outlier,
  alerts,
  weekly,
  currentExpense,
}: {
  anomalies: ReturnType<typeof detectAnomalies>;
  outlier: ReturnType<typeof detectOutlierTransaction>;
  alerts: ReturnType<typeof budgetAlerts>;
  weekly: ReturnType<typeof weeklyDigest>;
  currentExpense: number;
}) {
  type Card = {
    tone: 'primary' | 'danger' | 'warn';
    Icon: LucideIcon;
    title: string;
    body: string;
  };
  const cards: Card[] = [];

  // Alerts
  alerts.slice(0, 1).forEach((a) => {
    const cat = CATEGORIES[a.cat];
    cards.push({
      tone: a.level === 'over' ? 'danger' : 'warn',
      Icon: a.level === 'over' ? AlertCircle : AlertTriangle,
      title: `${cat?.name ?? a.cat} ${a.level === 'over' ? '예산 초과' : '곧 한도'}`,
      body: `${a.pct}% 사용`,
    });
  });

  // Anomalies (category-level monthly spike)
  anomalies.slice(0, 1).forEach((a) => {
    const cat = CATEGORIES[a.cat];
    cards.push({
      tone: 'warn',
      Icon: TrendingUp,
      title: `${cat?.name ?? a.cat} 이상 지출`,
      body: `평소보다 +${a.deltaPct}%`,
    });
  });

  // Outlier (single big transaction inside a category — z-score)
  if (outlier) {
    const cat = CATEGORIES[outlier.tx.cat];
    cards.push({
      tone: 'warn',
      Icon: AlertCircle,
      title: `${cat?.name ?? outlier.tx.cat} 큰 거래`,
      body: `${outlier.tx.merchant} ${fmtKRW(Math.abs(outlier.tx.amount))} (평균 ${fmtKRW(Math.round(outlier.catAvg))})`,
    });
  }

  // Weekly
  if (weekly.thisWeek > 0 && weekly.lastWeek > 0) {
    cards.push({
      tone: weekly.delta < 0 ? 'primary' : weekly.delta > 20 ? 'warn' : 'primary',
      Icon: weekly.delta < 0 ? TrendingDown : Activity,
      title: '이번 주',
      body: `${fmtKRW(weekly.thisWeek)} · 지난주 이맘때 ${weekly.delta >= 0 ? '+' : ''}${weekly.delta}%`,
    });
  }

  if (cards.length === 0 || currentExpense === 0) return null;

  return (
    <section className="px-5 pb-3 pt-1">
      <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
        {cards.map((c, i) => {
          const fg =
            c.tone === 'danger'
              ? 'var(--color-danger)'
              : c.tone === 'warn'
                ? '#B45309'
                : 'var(--color-primary)';
          const tintBg =
            c.tone === 'danger'
              ? 'rgba(240, 68, 82, 0.10)'
              : c.tone === 'warn'
                ? 'rgba(180, 83, 9, 0.10)'
                : 'rgba(0, 185, 86, 0.10)';
          return (
            <div
              key={i}
              className="relative shrink-0 overflow-hidden rounded-2xl p-3.5"
              style={{
                background: 'var(--color-card)',
                minWidth: 220,
                boxShadow: '0 1px 2px rgba(20, 28, 40, 0.04)',
              }}
            >
              {/* Aurora wash from top-right, color-coded */}
              <div
                aria-hidden
                style={{
                  position: 'absolute',
                  inset: 0,
                  background: `radial-gradient(120% 80% at 100% 0%, ${tintBg} 0%, transparent 70%)`,
                  pointerEvents: 'none',
                }}
              />
              <div className="relative">
                <div className="flex items-center gap-2">
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 24,
                      height: 24,
                      borderRadius: 6,
                      background: tintBg,
                      color: fg,
                      flexShrink: 0,
                    }}
                  >
                    <c.Icon size={14} strokeWidth={2.4} />
                  </span>
                  <p
                    style={{
                      color: fg,
                      fontSize: 11,
                      fontWeight: 800,
                      letterSpacing: '-0.01em',
                    }}
                  >
                    {c.title}
                  </p>
                </div>
                <p
                  className="mt-2 leading-snug"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 13,
                    fontWeight: 700,
                  }}
                >
                  {c.body}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
