'use client';

import { Store } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo } from 'react';
import BrandIcon from '@/components/icons/BrandIcon';
import { useMode } from '@/components/ModeProvider';
import { SkeletonHome } from '@/components/Skeleton';
import TopBar from '@/components/TopBar';
import TxRow from '@/components/TxRow';
import CardTitle from '@/components/ui/CardTitle';
import EmptyState from '@/components/ui/EmptyState';
import Hero from '@/components/ui/Hero';
import MonthBars from '@/components/ui/MonthBars';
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
          <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
            <CardTitle>최근 6개월</CardTitle>
            <MonthBars rows={stats.months} />
          </div>
        </section>
      )}

      {/* Transaction list */}
      <section className="px-5 pb-10 pt-1">
        <div className="mb-2 px-1">
          <CardTitle
            className=""
            right={
              stats.firstDate ? `${fmtFirst(stats.firstDate)}부터 ${list.length}건` : undefined
            }
          >
            거래
          </CardTitle>
        </div>
        <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
          {list.slice(0, 50).map((t: Transaction) => (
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

/** '2026.9.2' */
const fmtFirst = (d: Date) => `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
