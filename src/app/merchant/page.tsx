'use client';

import { Calendar, Receipt, Store, TrendingUp } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo } from 'react';
import BrandIcon from '@/components/icons/BrandIcon';
import LineChart from '@/components/LineChart';
import { useMode } from '@/components/ModeProvider';
import { SkeletonHome } from '@/components/Skeleton';
import TopBar from '@/components/TopBar';
import TxRow from '@/components/TxRow';
import EmptyState from '@/components/ui/EmptyState';
import Hero from '@/components/ui/Hero';
import { findBrand } from '@/lib/brands';
import { CATEGORIES } from '@/lib/categories';
import { flowOf } from '@/lib/flow';
import { fmt } from '@/lib/format';
import { useAllTransactions } from '@/lib/storage';
import type { Transaction } from '@/lib/types';

/**
 * Merchant drill-down page.
 *
 * Shows every transaction at a given merchant (case-insensitive exact match),
 * plus aggregated stats: total, visits, avg-per-visit, days-since-last,
 * monthly trend, favorite category.
 *
 * Linked from TxRow long-press and from reports pages' top-merchant lists.
 */
export default function MerchantPageWrap() {
  return (
    <Suspense fallback={null}>
      <MerchantPage />
    </Suspense>
  );
}

function MerchantPage() {
  // Already decoded by URLSearchParams.
  const merchantName = useSearchParams().get('name') ?? '';
  const { tx, ready } = useAllTransactions();
  const { mode } = useMode();

  const key = merchantName.trim().toLowerCase();
  const brand = findBrand(merchantName);

  const list = useMemo(
    () =>
      tx
        .filter((t) => (t.scope ?? 'personal') === mode)
        .filter((t) => t.merchant.trim().toLowerCase() === key)
        .sort((a, b) => b.date.localeCompare(a.date)),
    [tx, key, mode],
  );

  const stats = useMemo(() => {
    const flows = list.map((t) => ({ t, ...flowOf(t) }));
    const spends = flows.filter((f) => f.spend !== 0);
    const totalSpent = Math.max(
      0,
      spends.reduce((s, f) => s + f.spend, 0),
    );
    const totalIncome = flows.reduce((s, f) => s + f.income, 0);
    const paid = spends.filter((f) => f.spend > 0).length;
    const visits = list.length;
    const avgPerVisit = totalSpent / Math.max(1, paid);
    const lastVisit = list[0] ? new Date(list[0].date) : null;
    const daysSinceLast = lastVisit
      ? Math.floor((Date.now() - lastVisit.getTime()) / (1000 * 60 * 60 * 24))
      : null;
    const first = list[list.length - 1];
    const firstDate = first ? new Date(first.date) : null;

    // Category frequency
    const catCount = new Map<string, number>();
    list.forEach((t) => catCount.set(t.cat, (catCount.get(t.cat) ?? 0) + 1));
    const topCat = Array.from(catCount.entries()).sort((a, b) => b[1] - a[1])[0];

    // Monthly trend: last 6 months of spending
    const months: { label: string; value: number }[] = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const m = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const monthSpend = spends
        .filter(({ t }) => {
          const d = new Date(t.date);
          return d.getFullYear() === m.getFullYear() && d.getMonth() === m.getMonth();
        })
        .reduce((s, f) => s + f.spend, 0);
      months.push({ label: `${m.getMonth() + 1}월`, value: Math.max(0, monthSpend) });
    }
    const chartHasData = months.some((m) => m.value > 0);

    return {
      totalSpent,
      totalIncome,
      visits,
      avgPerVisit,
      daysSinceLast,
      firstDate,
      topCat: topCat ? CATEGORIES[topCat[0]] : null,
      months,
      chartHasData,
    };
  }, [list]);

  if (!ready) return <SkeletonHome />;

  if (list.length === 0) {
    return (
      <>
        <TopBar title={merchantName} back />
        <div className="px-5 pt-6">
          <EmptyState icon={Store} title="거래 기록이 없어요" />
        </div>
      </>
    );
  }

  return (
    <>
      <TopBar title={merchantName} back />

      <Hero
        label="전체 지출"
        leading={brand ? <BrandIcon brand={brand} size={32} /> : undefined}
        tag={stats.topCat ? `주로 ${stats.topCat.name}` : undefined}
        value={fmt(stats.totalSpent)}
        stats={[
          { label: '거래', value: `${stats.visits}건` },
          { label: '평균', value: `${fmt(stats.avgPerVisit)}원` },
          {
            label: '마지막',
            value:
              stats.daysSinceLast === 0
                ? '오늘'
                : stats.daysSinceLast != null
                  ? `${stats.daysSinceLast}일 전`
                  : '—',
          },
        ]}
      />

      {/* 6-month trend */}
      {stats.chartHasData && (
        <section className="px-5 pb-3 pt-2">
          <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
            <div className="mb-2 flex items-center gap-1.5">
              <TrendingUp size={14} strokeWidth={2.4} color="var(--color-text-2)" />
              <p
                style={{
                  color: 'var(--color-text-2)',
                  fontSize: 'var(--text-xxs)',
                  fontWeight: 700,
                  letterSpacing: '0.02em',
                }}
              >
                최근 6개월 지출
              </p>
            </div>
            <LineChart
              labels={stats.months.map((m) => m.label)}
              height={120}
              series={[
                {
                  label: '지출',
                  values: stats.months.map((m) => m.value),
                  color: 'var(--color-primary-ink)',
                },
              ]}
            />
          </div>
        </section>
      )}

      {/* Secondary stats */}
      {stats.firstDate && (
        <section className="px-5 pb-3">
          <div
            className="flex items-center gap-3 rounded-2xl px-4 py-3"
            style={{ background: 'var(--color-card)' }}
          >
            <Calendar size={16} strokeWidth={2.4} color="var(--color-text-3)" />
            <div className="min-w-0 flex-1">
              <p
                style={{
                  color: 'var(--color-text-3)',
                  fontSize: 'var(--text-xxs)',
                  fontWeight: 600,
                  letterSpacing: '0.02em',
                }}
              >
                첫 방문
              </p>
              <p
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 600,
                  marginTop: 1,
                }}
              >
                {stats.firstDate.toLocaleDateString('ko-KR', {
                  year: 'numeric',
                  month: 'long',
                  day: 'numeric',
                })}
                {' · '}
                <span style={{ color: 'var(--color-text-3)', fontWeight: 500 }}>
                  {sinceLabel(stats.firstDate)}
                </span>
              </p>
            </div>
          </div>
        </section>
      )}

      {/* Transaction list */}
      <section className="px-5 pb-10 pt-1">
        <div className="mb-2 flex items-center gap-1.5">
          <Receipt size={14} strokeWidth={2.4} color="var(--color-text-2)" />
          <p
            style={{
              color: 'var(--color-text-2)',
              fontSize: 'var(--text-xxs)',
              fontWeight: 700,
              letterSpacing: '0.02em',
            }}
          >
            모든 거래 ({list.length}건)
          </p>
        </div>
        <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
          {list.slice(0, 50).map((t: Transaction, i, arr) => (
            <TxRow key={t.id} tx={t} showDate showTime />
          ))}
        </div>
        {list.length > 50 && (
          <p
            className="mt-3 text-center"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
          >
            {list.length - 50}건 더 있어요 (최근 50건만 표시)
          </p>
        )}
      </section>
    </>
  );
}

function sinceLabel(first: Date): string {
  const days = Math.floor((Date.now() - first.getTime()) / 86400000);
  if (days < 1) return '오늘 처음';
  if (days < 30) return `${days}일째 단골`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}개월째 단골`;
  const years = Math.floor(months / 12);
  const rem = months % 12;
  return rem > 0 ? `${years}년 ${rem}개월째 단골` : `${years}년째 단골`;
}
