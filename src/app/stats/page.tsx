'use client';

import {
  CalendarDays,
  Check,
  ChevronRight,
  Lightbulb,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import CategoryDonut from '@/components/CategoryDonut';
import CategoryIcon from '@/components/icons/CategoryIcon';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import LineChart from '@/components/LineChart';
import { useMode } from '@/components/ModeProvider';
import Money from '@/components/Money';
import PaceChart from '@/components/PaceChart';
import { SkeletonHome } from '@/components/Skeleton';
import TopBar from '@/components/TopBar';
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

// Categories that are fixed costs whatever the recurring flag says. The business
// set is the P&L's own, so 고정비 here and on the 손익 screen agree.
const PERSONAL_FIXED_CATS: ReadonlySet<string> = new Set([
  'subs',
  'telecom',
  'insurance',
  'loan_payment',
  'loan_principal',
]);

const label11 = {
  color: 'var(--color-text-3)',
  fontSize: 11,
  fontWeight: 800,
  letterSpacing: '0.04em',
} as const;

export default function StatsPage() {
  const { tx: allTx, ready } = useAllTransactions();
  const { mode } = useMode();
  const { items: recurringItems } = useRecurring();
  const [period, setPeriod] = useState<Period>('month');
  const [activeCat, setActiveCat] = useState<number | null>(null);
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
                  setActiveCat(null);
                }}
                className="tap flex-1 rounded-full py-2"
                style={{
                  background: active ? 'var(--color-card)' : 'transparent',
                  color: active ? 'var(--color-text-1)' : 'var(--color-text-3)',
                  boxShadow: active ? '0 1px 2px rgba(0,0,0,0.06)' : 'none',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 700,
                }}
              >
                {text}
              </button>
            );
          })}
        </div>
      </section>

      {/* Spending pace — month-to-date vs last month at the same day */}
      {period === 'month' && pace.thisToDate + pace.lastTotal > 0 && (
        <section className="px-5 pb-3">
          <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
            <div className="mb-2 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p style={label11}>{business ? '비용 페이스' : '소비 페이스'}</p>
                <p
                  className="mt-1"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 15,
                    fontWeight: 800,
                    letterSpacing: '-0.02em',
                    lineHeight: 1.35,
                  }}
                >
                  {pace.deltaPct === null || thinPace ? (
                    <>
                      이번 달 <span className="tnum">{fmt(pace.thisToDate)}원</span>
                    </>
                  ) : (
                    <>
                      지난 달 이맘때보다{' '}
                      <span className="tnum">
                        {fmt(Math.abs(pace.diff))}원 {pace.diff <= 0 ? '적게' : '많이'}
                      </span>
                    </>
                  )}
                </p>
                <p
                  className="tnum mt-0.5"
                  style={{ color: 'var(--color-text-3)', fontSize: 11, fontWeight: 600 }}
                >
                  {thinPace
                    ? `${recordedDays}/${pace.today}일 기록`
                    : `이 페이스면 월말 약 ${fmtShort(pace.projection)}원`}
                  {pace.lastTotal > 0 && ` · 지난 달 ${fmtShort(pace.lastTotal)}원`}
                </p>
              </div>
              {pace.deltaPct !== null && !thinPace && (
                <span
                  className="tnum shrink-0 rounded-full px-2.5 py-1"
                  style={{
                    background: 'var(--color-gray-100)',
                    color: 'var(--color-text-2)',
                    fontSize: 12,
                    fontWeight: 800,
                  }}
                >
                  {pace.deltaPct > 0 ? '+' : ''}
                  {pace.deltaPct}%
                </span>
              )}
            </div>
            <PaceChart thisCum={pace.thisCum} lastCum={pace.lastCum} daysThis={pace.daysThis} />
            <div className="mt-1 flex items-center justify-center gap-4">
              <span style={{ color: 'var(--color-text-3)', fontSize: 10, fontWeight: 600 }}>
                <span style={{ color: 'var(--color-primary)', fontWeight: 800 }}>●</span> 이번 달
              </span>
              <span style={{ color: 'var(--color-text-3)', fontSize: 10, fontWeight: 600 }}>
                <span style={{ color: 'var(--color-gray-300)', fontWeight: 800 }}>●</span> 지난 달
              </span>
            </div>
          </div>
        </section>
      )}

      {/* Categories — the donut and its list in one card */}
      <section className="px-5 pb-3">
        <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
          <p style={label11}>카테고리 · {periodWord}</p>
          {total === 0 ? (
            <p
              className="mt-2"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)' }}
            >
              {periodWord} {spendWord}이 없어요
            </p>
          ) : (
            <>
              <div className="flex justify-center pb-2 pt-3">
                <CategoryDonut
                  data={cats.map((c) => ({
                    catId: c.cat,
                    name: CATEGORIES[c.cat]?.name ?? '기타',
                    color: CATEGORIES[c.cat]?.color ?? '#94A3B8',
                    value: c.value,
                  }))}
                  total={total}
                  size={176}
                  thickness={22}
                  label={`${periodWord} ${spendWord}`}
                  active={activeCat}
                  onActiveChange={setActiveCat}
                />
              </div>
              <div className="-mx-4">
                {cats.map((c, i) => {
                  const pct = Math.round((c.value / total) * 100);
                  const color = CATEGORIES[c.cat]?.color ?? '#94A3B8';
                  return (
                    <Link
                      key={c.cat}
                      href="/search"
                      onClick={() =>
                        presetSearch({
                          cat: c.cat,
                          ...(period === 'month' ? monthRange() : { datePreset: '7d' as const }),
                        })
                      }
                      className="tap flex items-center gap-3 px-4 py-2.5"
                      style={{
                        background: activeCat === i ? 'var(--color-gray-50)' : 'transparent',
                        opacity: activeCat !== null && activeCat !== i ? 0.55 : 1,
                      }}
                    >
                      <CategoryIcon catId={c.cat} size={32} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <p
                            className="truncate"
                            style={{
                              color: 'var(--color-text-1)',
                              fontSize: 'var(--text-sm)',
                              fontWeight: 600,
                            }}
                          >
                            {CATEGORIES[c.cat]?.name ?? '기타'}
                          </p>
                          <Money
                            value={c.value}
                            sign="never"
                            style={{
                              color: 'var(--color-text-1)',
                              fontSize: 'var(--text-sm)',
                              fontWeight: 700,
                            }}
                          />
                        </div>
                        <div className="mt-1 flex items-center gap-2">
                          <div
                            className="relative h-1.5 flex-1 overflow-hidden rounded-full"
                            style={{ background: 'var(--color-gray-150)' }}
                          >
                            <div
                              className="absolute inset-y-0 left-0 rounded-full"
                              style={{ width: `${pct}%`, background: color }}
                            />
                          </div>
                          <span
                            className="tnum text-right"
                            style={{
                              color: 'var(--color-text-3)',
                              fontSize: 'var(--text-xxs)',
                              minWidth: 32,
                            }}
                          >
                            {pct}%
                          </span>
                        </div>
                      </div>
                    </Link>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </section>

      {/* Fixed vs variable */}
      {period === 'month' && fixedVar.fixed + fixedVar.variable > 0 && (
        <section className="px-5 pb-3">
          <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
            <p style={label11}>{business ? '고정비 vs 변동비' : '고정 지출 vs 변동 지출'}</p>
            <div
              className="mt-3 flex h-2.5 overflow-hidden rounded-full"
              style={{ background: 'var(--color-gray-150)' }}
            >
              <div
                style={{
                  width: `${(fixedVar.fixed / (fixedVar.fixed + fixedVar.variable)) * 100}%`,
                  background: '#8B5CF6',
                  transition: 'width 700ms cubic-bezier(0.16, 1, 0.3, 1)',
                }}
              />
              <div style={{ flex: 1, background: 'var(--color-primary)' }} />
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <SplitStat
                color="#8B5CF6"
                label="고정"
                value={fixedVar.fixed}
                pct={fixedVar.fixed / (fixedVar.fixed + fixedVar.variable)}
              />
              <SplitStat
                color="var(--color-primary)"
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
          <div className="rounded-2xl px-4 py-3" style={{ background: 'var(--color-card)' }}>
            <p style={label11}>평소보다 많은 카테고리</p>
            <div className="mt-2 space-y-1">
              {anomalies.map((a) => (
                <div key={a.cat} className="flex items-center gap-2">
                  <CategoryIcon catId={a.cat} size={20} />
                  <span
                    className="flex-1"
                    style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xs)' }}
                  >
                    <span style={{ fontWeight: 700 }}>{CATEGORIES[a.cat]?.name ?? a.cat}</span>{' '}
                    <span className="tnum" style={{ color: 'var(--color-text-3)' }}>
                      평소 {fmtShort(a.avg)}원
                    </span>
                  </span>
                  <span className="tnum" style={{ fontSize: 'var(--text-xs)', fontWeight: 700 }}>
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
        <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
          <p className="mb-3" style={label11}>
            주간 {spendWord}
          </p>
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
                    style={{ color: 'var(--color-text-3)', fontSize: 9, fontWeight: 600 }}
                  >
                    {w.expense > 0 ? `${fmtShort(w.expense)}` : '−'}
                  </span>
                  <span
                    style={{
                      color: isThis ? 'var(--color-primary)' : 'var(--color-text-3)',
                      fontSize: 9,
                      fontWeight: 700,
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
        <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
          <p className="mb-3" style={label11}>
            6개월
          </p>
          <LineChart
            labels={agg.months.map((m) => m.label)}
            series={[
              {
                label: spendWord,
                values: agg.months.map((m) => m.expense),
                color: 'var(--color-danger)',
              },
              {
                label: business ? '매출' : '들어온 돈',
                values: agg.months.map((m) => m.inflow),
                color: 'var(--color-primary)',
              },
            ]}
            height={140}
          />
          <div className="mt-2 flex items-center justify-center gap-4">
            <span style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}>
              <span style={{ color: 'var(--color-danger)', fontWeight: 700 }}>●</span> {spendWord}
            </span>
            <span style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}>
              <span style={{ color: 'var(--color-primary)', fontWeight: 700 }}>●</span>{' '}
              {business ? '매출' : '들어온 돈 (보수 포함)'}
            </span>
          </div>
        </div>
      </section>

      {/* Spending patterns (90일) */}
      {patterns.length > 0 && (
        <section className="px-5 pb-3">
          <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
            <div className="mb-2.5 flex items-center gap-1.5">
              <Lightbulb size={14} strokeWidth={2.4} color="var(--color-text-3)" />
              <p style={label11}>{business ? '비용 패턴' : '소비 패턴'} · 최근 90일</p>
            </div>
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
        <p className="px-4 pt-4" style={label11}>
          리포트
        </p>
        {rows.map((r, i) => (
          <Link
            key={r.href}
            href={r.href}
            className="tap flex items-center justify-between gap-2 px-4 py-3"
            style={{
              borderBottom: i < rows.length - 1 ? '1px solid var(--color-divider)' : 'none',
            }}
          >
            <span
              style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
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
          <p style={label11}>돈 점검</p>
          <p
            className="tnum truncate"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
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
        <span style={{ color: 'var(--color-text-2)', fontSize: 12, fontWeight: 700 }}>
          {label} <span className="tnum">{Math.round(pct * 100)}%</span>
        </span>
      </div>
      <p
        className="tnum mt-0.5"
        style={{
          color: 'var(--color-text-1)',
          fontSize: 15,
          fontWeight: 800,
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
  const strong = { color: 'var(--color-text-1)', fontWeight: 800 } as const;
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
        style={{ color: 'var(--color-text-2)', fontSize: 13, fontWeight: 600 }}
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
        <p className="px-4 pt-4" style={label11}>
          많이 쓴 곳
        </p>
        {list.map((m, i) => (
          <Link
            key={m.merchant}
            href={`/merchant?name=${encodeURIComponent(m.merchant.trim())}`}
            className="tap flex items-center justify-between gap-2 px-4 py-3"
            style={{
              borderBottom: i < list.length - 1 ? '1px solid var(--color-divider)' : 'none',
            }}
          >
            <div className="flex min-w-0 items-center gap-3">
              <span
                className="tnum w-3 shrink-0 text-center"
                style={{
                  color: i === 0 ? 'var(--color-primary)' : 'var(--color-text-3)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 800,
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
                  fontWeight: 600,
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
                  fontWeight: 700,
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
