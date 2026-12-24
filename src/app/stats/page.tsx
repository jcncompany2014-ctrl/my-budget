'use client';

import { CalendarDays, Check, ChevronRight, TrendingDown, TrendingUp } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import LineChart from '@/components/LineChart';
import { useMode } from '@/components/ModeProvider';
import Money from '@/components/Money';
import PaceChart from '@/components/PaceChart';
import { SkeletonHome } from '@/components/Skeleton';
import TopBar from '@/components/TopBar';
import CardTitle from '@/components/ui/CardTitle';
import Hero from '@/components/ui/Hero';
import { FIXED_CATS as BIZ_FIXED_CATS } from '@/lib/biz-pnl';
import { isThinMonth } from '@/lib/budgets';
import { CATEGORIES } from '@/lib/categories';
import { dayKeyOffset, localDayKey, todayKey } from '@/lib/dates';
import { fmt, fmtShort, isExpense, spendByCategory } from '@/lib/format';
import {
  anomaliesFromIndex,
  categoryShares,
  detectPatterns,
  monthPace,
  type SpendingPattern,
  statsAggregate,
  WEEKDAY_LABEL,
} from '@/lib/insights';
import { ledgerIndex, monthAgg, monthKeyOffset } from '@/lib/ledger-index';
import { checkFor, checkMonthKey, isDone, monthLabel, useMoneyChecks } from '@/lib/money-check';
import { usePrinciples } from '@/lib/principles';
import { useRecurring } from '@/lib/recurring';
import { monthRange, presetSearch } from '@/lib/search-view';
import { useAllTransactions } from '@/lib/storage';
import type { Transaction } from '@/lib/types';

type Period = 'month' | 'week';

/** Categories shown before '더 보기'. */
const FIRST_CATS = 6;

// Categories that are fixed costs whatever the recurring flag says. The business
// set is the P&L's own, so 고정비 here and on the 손익 screen agree.
const PERSONAL_FIXED_CATS: ReadonlySet<string> = new Set([
  'subs',
  'telecom',
  'insurance',
  'loan_payment',
  'loan_principal',
]);

export default function StatsPage() {
  const { tx: allTx, ready } = useAllTransactions();
  const { mode } = useMode();
  const { items: recurringItems } = useRecurring();
  const [period, setPeriod] = useState<Period>('month');
  const [allCats, setAllCats] = useState(false);
  // A string, not a Date: everything below is recomputed when the day turns, not every render.
  const today = todayKey();
  const ym = today.slice(0, 7);

  // One index over the whole ledger feeds the weekly, six-month and category figures.
  const idx = useMemo(() => ledgerIndex(allTx), [allTx]);
  const agg = useMemo(() => statsAggregate(idx, mode, new Date()), [idx, mode, today]);
  const pace = useMemo(() => monthPace(idx, mode, new Date()), [idx, mode, today]);
  // Too few days recorded to read a pace from (as 결산 judges it): the total only.
  const recordedDays = monthAgg(idx, mode, ym).days;
  const thinPace = mode === 'personal' && isThinMonth(recordedDays, pace.today);
  const anomalies = useMemo(() => anomaliesFromIndex(idx, mode, new Date()), [idx, mode, today]);

  const tx = useMemo(() => allTx.filter((t) => (t.scope ?? 'personal') === mode), [allTx, mode]);
  const patterns = useMemo(() => detectPatterns(tx), [tx]);

  // The period's spending rows — for the 7-day categories, the fixed/variable split and the shops.
  const periodRows = useMemo(() => {
    const from = dayKeyOffset(-6);
    return tx.filter((t) => {
      if (!isExpense(t)) return false;
      const k = localDayKey(t.date);
      return period === 'month' ? k.startsWith(ym) : k >= from && k <= today;
    });
  }, [tx, period, ym, today]);

  const cats = useMemo(
    () => (period === 'month' ? agg.categories : categoryShares(spendByCategory(periodRows))),
    [period, agg, periodRows],
  );
  const total = cats.reduce((s, c) => s + c.value, 0);

  // Fixed (구독·정기결제·통신·보험·대출 / 임대료·인건비 등) vs variable spend
  const fixedVar = useMemo(() => {
    const fixedCats = mode === 'business' ? BIZ_FIXED_CATS : PERSONAL_FIXED_CATS;
    const recurringNames = new Set(recurringItems.map((r) => r.name.trim().toLowerCase()));
    let fixed = 0;
    let variable = 0;
    for (const t of periodRows) {
      const amt = Math.abs(t.amount);
      const isFixed =
        t.recurring === true ||
        fixedCats.has(t.cat) ||
        recurringNames.has(t.merchant.trim().toLowerCase());
      if (isFixed) fixed += amt;
      else variable += amt;
    }
    return { fixed, variable };
  }, [periodRows, recurringItems, mode]);

  if (!ready) {
    return <SkeletonHome />;
  }

  const business = mode === 'business';
  const periodWord = period === 'month' ? '이번 달' : '최근 7일';
  const spendWord = business ? '비용' : '지출';
  const maxWeek = Math.max(...agg.weeks.map((w) => w.expense), 1);

  return (
    <>
      <TopBar title="통계" />

      <CheckCard />

      <section className="px-5 pb-3">
        <div className="flex rounded-full p-[3px]" style={{ background: 'var(--color-gray-100)' }}>
          {(
            [
              ['month', '이번 달'],
              ['week', '최근 7일'],
            ] as const
          ).map(([k, text]) => {
            const active = period === k;
            return (
              <button
                key={k}
                type="button"
                onClick={() => {
                  setPeriod(k);
                  setAllCats(false);
                }}
                className="tap flex-1 rounded-full py-2"
                style={{
                  background: active ? 'var(--color-card)' : 'transparent',
                  color: active ? 'var(--color-text-1)' : 'var(--color-text-3)',
                  boxShadow: active ? '0 1px 2px rgba(0,0,0,0.06)' : 'none',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 600,
                }}
              >
                {text}
              </button>
            );
          })}
        </div>
      </section>

      {/* The period's total and, for the month, how it is going against the last one. */}
      <Hero
        label={`${periodWord} ${spendWord}`}
        tag={
          period === 'month' && pace.deltaPct !== null && !thinPace
            ? `지난달 대비 ${pace.deltaPct > 0 ? '+' : ''}${pace.deltaPct}%`
            : undefined
        }
        value={fmt(period === 'month' ? pace.thisToDate : total)}
        sub={
          period === 'week' ? undefined : thinPace ? (
            `${pace.today}일 중 ${recordedDays}일만 기록됐어요`
          ) : (
            <>
              {pace.deltaPct !== null && (
                <>
                  지난달 이맘때보다 {fmtShort(Math.abs(pace.diff))}
                  {Math.abs(pace.diff) < 10_000 ? '원' : ''} {pace.diff <= 0 ? '덜' : '더'} 썼어요 ·{' '}
                </>
              )}
              이대로면 월말 {fmtShort(pace.projection)}
            </>
          )
        }
      >
        {period === 'month' && pace.thisToDate + pace.lastTotal > 0 && (
          <div className="mt-4">
            <PaceChart thisCum={pace.thisCum} lastCum={pace.lastCum} daysThis={pace.daysThis} />
            <div
              className="tnum mt-2 flex justify-center gap-4"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 500 }}
            >
              <Key color="var(--color-primary)">이번 달</Key>
              <Key color="var(--color-gray-300)">
                지난달{pace.lastTotal > 0 ? ` ${fmtShort(pace.lastTotal)}` : ''}
              </Key>
            </div>
          </div>
        )}
      </Hero>

      {/* Where it went — one hue, longest bar first: length carries the amount. */}
      {total > 0 && (
        <section className="px-5 pb-3">
          <div className="rounded-2xl pb-2 pt-5" style={{ background: 'var(--color-card)' }}>
            <div className="px-5">
              <CardTitle className="mb-1">어디에 썼나</CardTitle>
            </div>
            {(allCats ? cats : cats.slice(0, FIRST_CATS)).map((c) => (
              <Link
                key={c.cat}
                href="/search"
                onClick={() =>
                  presetSearch({
                    cat: c.cat,
                    ...(period === 'month' ? monthRange() : { datePreset: '7d' as const }),
                  })
                }
                className="tap flex items-center gap-3 px-5 py-2.5"
              >
                <CategoryIcon catId={c.cat} size={40} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span
                      className="truncate"
                      style={{
                        color: 'var(--color-text-1)',
                        fontSize: 'var(--text-base)',
                        fontWeight: 500,
                      }}
                    >
                      {CATEGORIES[c.cat]?.name ?? '기타'}
                    </span>
                    <Money
                      value={c.value}
                      sign="never"
                      style={{
                        color: 'var(--color-text-1)',
                        fontSize: 'var(--text-base)',
                        fontWeight: 600,
                      }}
                    />
                  </span>
                  <span className="mt-1.5 flex items-center gap-2.5">
                    <span
                      className="h-1.5 flex-1 overflow-hidden rounded-full"
                      style={{ background: 'var(--color-gray-150)' }}
                    >
                      <span
                        className="block h-full rounded-full"
                        style={{
                          // Against the largest one, so small ones can still be told apart.
                          width: `${Math.max(1, (c.value / cats[0].value) * 100)}%`,
                          background: 'var(--color-primary)',
                        }}
                      />
                    </span>
                    <span
                      className="tnum w-8 shrink-0 text-right"
                      style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
                    >
                      {Math.round((c.value / total) * 100)}%
                    </span>
                  </span>
                </span>
              </Link>
            ))}
            {!allCats && cats.length > FIRST_CATS && (
              <button
                type="button"
                onClick={() => setAllCats(true)}
                className="tap h-11 w-full"
                style={{
                  color: 'var(--color-text-3)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 500,
                }}
              >
                {cats.length - FIRST_CATS}개 더 보기
              </button>
            )}
          </div>
        </section>
      )}

      {/* Fixed vs variable */}
      {period === 'month' && fixedVar.fixed + fixedVar.variable > 0 && (
        <section className="px-5 pb-3">
          <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
            <CardTitle className="mb-0">고정 · 변동</CardTitle>
            <div className="mt-3 flex h-2.5 gap-0.5 overflow-hidden rounded-full">
              <div
                style={{
                  width: `${(fixedVar.fixed / (fixedVar.fixed + fixedVar.variable)) * 100}%`,
                  background: 'var(--color-primary)',
                }}
              />
              <div style={{ flex: 1, background: 'var(--color-gray-300)' }} />
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <SplitStat
                color="var(--color-primary)"
                label="고정"
                value={fixedVar.fixed}
                pct={fixedVar.fixed / (fixedVar.fixed + fixedVar.variable)}
              />
              <SplitStat
                color="var(--color-gray-300)"
                label="변동"
                value={fixedVar.variable}
                pct={fixedVar.variable / (fixedVar.fixed + fixedVar.variable)}
                alignRight
              />
            </div>
          </div>
        </section>
      )}

      {/* Anomalies */}
      {anomalies.length > 0 && (
        <section className="px-5 pb-3">
          <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
            <CardTitle className="mb-0">평소보다 많이 쓴 곳</CardTitle>
            <div className="mt-2 space-y-1">
              {anomalies.map((a) => (
                <div key={a.cat} className="flex items-center gap-2">
                  <CategoryIcon catId={a.cat} size={20} />
                  <span
                    className="flex-1"
                    style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xs)' }}
                  >
                    <span style={{ fontWeight: 600 }}>{CATEGORIES[a.cat]?.name ?? a.cat}</span>{' '}
                    <span className="tnum" style={{ color: 'var(--color-text-3)' }}>
                      평소 {fmtShort(a.avg)}원
                    </span>
                  </span>
                  <span className="tnum" style={{ fontSize: 'var(--text-xs)', fontWeight: 600 }}>
                    +{a.deltaPct}%
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Weekly — Monday-start weeks */}
      <section className="px-5 pb-3">
        <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
          <CardTitle>주간 {spendWord}</CardTitle>
          <div className="flex items-end justify-between gap-2">
            {agg.weeks.map((w, i) => {
              const isThis = i === agg.weeks.length - 1;
              return (
                <div key={w.label} className="flex flex-1 flex-col items-center gap-1.5">
                  {/* Pixel height: a % height collapses here because the column has no definite height. */}
                  <div
                    className="w-full rounded-t-md transition-all"
                    style={{
                      height: Math.max(2, Math.round((w.expense / maxWeek) * 72)),
                      background: isThis ? 'var(--color-primary)' : 'var(--color-gray-200)',
                    }}
                  />
                  <span
                    className="tnum"
                    style={{
                      color: 'var(--color-text-3)',
                      fontSize: 'var(--text-xxs)',
                      fontWeight: 500,
                    }}
                  >
                    {w.expense > 0 ? `${fmtShort(w.expense)}` : '−'}
                  </span>
                  <span
                    style={{
                      color: isThis ? 'var(--color-text-1)' : 'var(--color-text-3)',
                      fontSize: 'var(--text-xxs)',
                      fontWeight: 600,
                    }}
                  >
                    {w.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 6-month trend line */}
      <section className="px-5 pb-3">
        <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
          <CardTitle>6개월</CardTitle>
          <LineChart
            labels={agg.months.map((m) => m.label)}
            series={[
              {
                label: spendWord,
                values: agg.months.map((m) => m.expense),
                color: 'var(--color-gray-500)',
              },
              {
                label: business ? '매출' : '들어온 돈',
                values: agg.months.map((m) => m.inflow),
                color: 'var(--color-primary)',
              },
            ]}
            height={140}
          />
          <div
            className="mt-2 flex justify-center gap-4"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 500 }}
          >
            <Key color="var(--color-gray-500)">{spendWord}</Key>
            <Key color="var(--color-primary)">{business ? '매출' : '들어온 돈 (보수 포함)'}</Key>
          </div>
        </div>
      </section>

      {/* Spending patterns (90일) */}
      {patterns.length > 0 && (
        <section className="px-5 pb-3">
          <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
            <CardTitle right="최근 90일">{business ? '비용 패턴' : '소비 패턴'}</CardTitle>
            <div className="space-y-2.5">
              {patterns.map((p) => (
                <PatternRow key={patternKey(p)} p={p} spendWord={spendWord} />
              ))}
            </div>
          </div>
        </section>
      )}

      <TopMerchants expenses={periodRows} />

      <ReportsCard business={business} />
    </>
  );
}

/** One legend entry: the mark carries the colour, the words stay in ink. */
function Key({ color, children }: { color: string; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: color }} />
      {children}
    </span>
  );
}

/** The longer views: the month being closed, the year and, for the business, its 거래처. */
function ReportsCard({ business }: { business: boolean }) {
  const [now] = useState(() => new Date());
  const { value: principles } = usePrinciples();
  // The month being closed: last month until its check week is over, then this one.
  const ym = checkMonthKey(now, null, principles.checkDay);
  const rows = [
    { href: `/reports/closing?ym=${ym}`, label: '월말 결산', hint: monthLabel(ym, now) },
    { href: '/reports/yearly', label: '연간 리포트', hint: `${now.getFullYear()}년` },
    ...(business ? [{ href: '/business/vendors', label: '거래처 분석', hint: '' }] : []),
  ];
  return (
    <section className="px-5 pb-10">
      <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
        <div className="px-5 pt-5">
          <CardTitle className="mb-1">리포트</CardTitle>
        </div>
        {rows.map((r, i) => (
          <Link
            key={r.href}
            href={r.href}
            className="tap flex items-center justify-between gap-2 px-5 py-3"
          >
            <span
              style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
            >
              {r.label}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {r.hint && (
                <span
                  className="tnum"
                  style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
                >
                  {r.hint}
                </span>
              )}
              <ChevronRight size={16} strokeWidth={2.4} color="var(--color-text-4)" />
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

/**
 * Last month's 돈 점검 — the latest month that is over, the only kind a check
 * closes: done or not, one tap to it.
 */
function CheckCard() {
  const { items: checks } = useMoneyChecks();
  const [now] = useState(() => new Date());
  const ym = monthKeyOffset(-1, now);
  const check = checkFor(checks, ym);
  const done = isDone(check);
  const doneAt = done && check ? new Date(check.doneAt) : null;
  return (
    <section className="px-5 pb-3 pt-1">
      <Link
        href={`/check?ym=${ym}`}
        className="tap flex items-center gap-3 rounded-2xl px-4 py-3.5"
        style={{ background: 'var(--color-card)' }}
      >
        <span
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
          style={{
            background: done ? 'var(--color-primary)' : 'var(--color-gray-100)',
            color: done ? '#fff' : 'var(--color-text-3)',
          }}
        >
          {done ? (
            <Check size={16} strokeWidth={3} />
          ) : (
            <CalendarDays size={16} strokeWidth={2.4} />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}>
            돈 점검
          </p>
          <p
            className="tnum truncate"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
          >
            {monthLabel(ym, now)} ·{' '}
            {doneAt ? `${doneAt.getMonth() + 1}월 ${doneAt.getDate()}일 끝` : '아직이에요'}
          </p>
        </div>
        <ChevronRight size={18} strokeWidth={2.4} color="var(--color-text-4)" />
      </Link>
    </section>
  );
}

function SplitStat({
  color,
  label,
  value,
  pct,
  alignRight,
}: {
  color: string;
  label: string;
  value: number;
  pct: number;
  alignRight?: boolean;
}) {
  return (
    <div className={alignRight ? 'text-right' : ''}>
      <div className={`flex items-center gap-1.5 ${alignRight ? 'justify-end' : ''}`}>
        <span
          aria-hidden
          style={{
            display: 'inline-block',
            width: 8,
            height: 8,
            borderRadius: 2,
            background: color,
          }}
        />
        <span style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 600 }}>
          {label} <span className="tnum">{Math.round(pct * 100)}%</span>
        </span>
      </div>
      <p
        className="tnum mt-0.5"
        style={{
          color: 'var(--color-text-1)',
          fontSize: 'var(--text-base)',
          fontWeight: 700,
          letterSpacing: '-0.02em',
        }}
      >
        {fmt(value)}원
      </p>
    </div>
  );
}

function patternKey(p: SpendingPattern): string {
  if (p.kind === 'weekday-category') return `wd-${p.weekday}-${p.cat}`;
  if (p.kind === 'category-trend') return `tr-${p.cat}`;
  return 'weekend';
}

function PatternRow({ p, spendWord }: { p: SpendingPattern; spendWord: string }) {
  const strong = { color: 'var(--color-text-1)', fontWeight: 700 } as const;
  let icon: React.ReactNode;
  let body: React.ReactNode;

  if (p.kind === 'weekday-category') {
    const name = CATEGORIES[p.cat]?.name ?? p.cat;
    const ratio = p.ratio >= 10 ? Math.round(p.ratio).toString() : p.ratio.toFixed(1);
    icon = <CategoryIcon catId={p.cat} size={32} />;
    body = (
      <>
        <span style={strong}>{WEEKDAY_LABEL(p.weekday)}요일</span> {name} {spendWord}이 다른 요일의{' '}
        <span className="tnum" style={strong}>
          {ratio}배
        </span>
      </>
    );
  } else if (p.kind === 'weekend-vs-weekday') {
    const more = p.deltaPct > 0;
    icon = (
      <span
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
        style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-2)' }}
      >
        <CalendarDays size={16} strokeWidth={2.4} />
      </span>
    );
    body = (
      <>
        주말 하루{' '}
        <span className="tnum" style={strong}>
          {fmt(Math.abs(p.weekendAvg - p.weekdayAvg))}원
        </span>{' '}
        {more ? '더' : '덜'} · 평일 하루 {fmt(p.weekdayAvg)}원
      </>
    );
  } else {
    const name = CATEGORIES[p.cat]?.name ?? p.cat;
    const up = p.deltaPct > 0;
    icon = (
      <span
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
        style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-2)' }}
      >
        {up ? (
          <TrendingUp size={16} strokeWidth={2.4} />
        ) : (
          <TrendingDown size={16} strokeWidth={2.4} />
        )}
      </span>
    );
    body = (
      <>
        {name} {spendWord} 두 달 전 대비{' '}
        <span className="tnum" style={strong}>
          {up ? '+' : '−'}
          {Math.abs(p.deltaPct)}%
        </span>
      </>
    );
  }

  return (
    <div className="flex items-center gap-3">
      {icon}
      <p
        className="leading-snug"
        style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
      >
        {body}
      </p>
    </div>
  );
}

function TopMerchants({ expenses }: { expenses: readonly Transaction[] }) {
  const list = useMemo(() => {
    const map = new Map<string, { value: number; cat: string }>();
    for (const t of expenses) {
      const cur = map.get(t.merchant);
      map.set(t.merchant, {
        value: (cur?.value ?? 0) + Math.abs(t.amount),
        cat: cur?.cat ?? t.cat,
      });
    }
    return Array.from(map.entries())
      .map(([merchant, v]) => ({ merchant, ...v }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);
  }, [expenses]);

  if (list.length === 0) return null;
  return (
    <section className="px-5 pb-3">
      <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
        <div className="px-5 pt-5">
          <CardTitle className="mb-1">많이 쓴 곳</CardTitle>
        </div>
        {list.map((m, i) => (
          <Link
            key={m.merchant}
            href={`/merchant?name=${encodeURIComponent(m.merchant.trim())}`}
            className="tap flex items-center justify-between gap-2 px-5 py-3"
          >
            <div className="flex min-w-0 items-center gap-3">
              <span
                className="tnum w-3 shrink-0 text-center"
                style={{
                  color: 'var(--color-text-3)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 700,
                }}
              >
                {i + 1}
              </span>
              <MerchantAvatar merchant={m.merchant} catId={m.cat} size={32} />
              <p
                className="truncate"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 500,
                }}
              >
                {m.merchant}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Money
                value={m.value}
                sign="never"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 600,
                }}
              />
              <ChevronRight size={16} strokeWidth={2.4} color="var(--color-text-4)" />
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
