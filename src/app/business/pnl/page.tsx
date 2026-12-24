'use client';

import { useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import LineChart from '@/components/LineChart';
import Money from '@/components/Money';
import { SkeletonHome } from '@/components/Skeleton';
import TopBar from '@/components/TopBar';
import BarList from '@/components/ui/BarList';
import Card from '@/components/ui/Card';
import Hero from '@/components/ui/Hero';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import {
  computePnl,
  drawShare,
  monthKeys,
  outsideRows,
  pnlByMonth,
  quarterKeys,
  SALES_GROUP_LABEL,
  SALES_GROUPS,
  yearKeys,
} from '@/lib/biz-pnl';
import { CATEGORIES } from '@/lib/categories';
import { todayKey } from '@/lib/dates';
import { fmt, fmtShort } from '@/lib/format';
import { useAllTransactions } from '@/lib/storage';

type Period = 'month' | 'quarter' | 'year';

const PERIOD_LABEL: Record<Period, string> = {
  month: '이번 달',
  quarter: '이번 분기',
  year: '올해',
};

export default function PnLPage() {
  const { tx, ready } = useAllTransactions();
  const [period, setPeriod] = useState<Period>('month');
  const day = todayKey();

  // One pass over the ledger (cached per array); every figure below sums its month buckets.
  const months = useMemo(() => pnlByMonth(tx), [tx]);
  const data = useMemo(() => {
    const now = new Date();
    const keys =
      period === 'month'
        ? [day.slice(0, 7)]
        : period === 'quarter'
          ? quarterKeys(now)
          : yearKeys(now.getFullYear());
    return computePnl(months, keys);
  }, [months, period, day]);
  const trend = useMemo(
    () =>
      monthKeys(new Date(), 6).map((k) => ({
        label: `${Number(k.slice(5))}월`,
        operating: computePnl(months, [k]).operating,
      })),
    [months, day],
  );

  if (!ready) return <SkeletonHome />;

  const label = PERIOD_LABEL[period];
  const ratio = (v: number) =>
    data.revenue > 0 ? `${Math.round((v / data.revenue) * 100)}%` : '—';
  const share = drawShare(data.ownerDraw, data.operating);
  // Each named for the way the money went: a 보증금 back reads 회수.
  const outside = outsideRows(data);

  return (
    <>
      <TopBar back title="손익" />

      <Section topGap={4} bottomGap={4}>
        <div className="flex gap-1.5">
          {(Object.keys(PERIOD_LABEL) as Period[]).map((k) => (
            <Pill key={k} tone="primary" active={period === k} onClick={() => setPeriod(k)}>
              {PERIOD_LABEL[k]}
            </Pill>
          ))}
        </div>
      </Section>

      <Hero
        label={`${label} 영업이익`}
        value={`${data.operating < 0 ? '−' : ''}${fmt(data.operating)}`}
        tone={data.operating < 0 ? 'danger' : 'ink'}
        sub={data.capex > 0 ? `설비 투자 ${fmtShort(data.capex)}은 따로예요` : undefined}
        stats={[
          { label: '매출', value: `${fmt(data.revenue)}원` },
          { label: '비용', value: `${fmt(data.cogs + data.fixed + data.variable)}원` },
        ]}
      />

      <Section bottomGap={4}>
        <Card padding={20}>
          <div className="flex items-baseline justify-between gap-2">
            <span
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
            >
              대표 인출 {label}
            </span>
            <span
              className="tnum"
              style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
            >
              {fmt(data.ownerDraw)}원
              <span style={{ color: 'var(--color-text-3)', fontWeight: 500 }}>
                {' · '}영업이익의 {share === null ? '—' : `${share}%`}
              </span>
            </span>
          </div>
        </Card>
      </Section>

      {data.revenue > 0 && (
        <Section title="매출 구성">
          <Card padding={20}>
            <BarList
              rows={SALES_GROUPS.filter((g) => data.sales[g] !== 0)
                .sort((a, b) => data.sales[b] - data.sales[a])
                .map((g) => ({
                  key: g,
                  label: SALES_GROUP_LABEL[g],
                  value: `${data.sales[g] < 0 ? '−' : ''}${fmt(data.sales[g])}원`,
                  note: `${Math.round((data.sales[g] / data.revenue) * 100)}%`,
                  share: data.sales[g] / data.revenue,
                }))}
            />
          </Card>
        </Section>
      )}

      <Section title="영업이익 6개월">
        <Card padding={20}>
          <LineChart
            labels={trend.map((m) => m.label)}
            height={120}
            series={[{ values: trend.map((m) => m.operating), color: 'var(--color-primary)' }]}
          />
        </Card>
      </Section>

      <Section title="비용 구조">
        <Card padding={20}>
          <BarList
            rows={(
              [
                ['매출원가', data.cogs],
                ['고정비', data.fixed],
                ['변동비', data.variable],
              ] as const
            ).map(([name, value]) => ({
              key: name,
              label: name,
              value: `${fmt(value)}원`,
              note: ratio(value),
              share: data.revenue > 0 ? value / data.revenue : 0,
            }))}
          />
          <div
            className="mt-4 flex items-center justify-between pt-4"
            style={{ borderTop: '1px solid var(--color-divider)' }}
          >
            <span
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
            >
              손익분기 매출
            </span>
            <span
              className="tnum"
              style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
            >
              {data.breakEven === null ? '—' : `${fmt(data.breakEven)}원`}
            </span>
          </div>
        </Card>
      </Section>

      {data.fixedItems.length > 0 && (
        <Section title="고정비">
          <CatList rows={data.fixedItems} />
        </Section>
      )}

      <Section title="손익계산서">
        <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
          <Row label="매출" value={data.revenue} bold />
          <Row label="(−) 매출원가" value={data.cogs} muted />
          <Row label="매출총이익" value={data.gross} highlight />
          <Row label="(−) 고정비" value={data.fixed} muted />
          <Row label="(−) 변동비" value={data.variable} muted />
          <Row label="영업이익" value={data.operating} highlight strong last />
        </div>
      </Section>

      {outside.length > 0 && (
        <Section title="영업이익 밖">
          <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
            {outside.map((r, i) => (
              <Row
                key={r.label}
                label={r.label}
                value={r.value}
                muted
                last={i === outside.length - 1}
              />
            ))}
          </div>
        </Section>
      )}

      {data.byCategory.length > 0 && (
        <Section title="비용 세부" bottomGap={40}>
          <CatList rows={data.byCategory} />
        </Section>
      )}
    </>
  );
}

function CatList({ rows }: { rows: [string, number][] }) {
  return (
    <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
      {rows.map(([cat, val], i) => (
        <div key={cat} className="flex items-center gap-3 px-5 py-3">
          <CategoryIcon catId={cat} size={32} />
          <span
            className="min-w-0 flex-1 truncate"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
          >
            {CATEGORIES[cat]?.name ?? cat}
          </span>
          <Money
            value={val}
            sign="never"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
          />
        </div>
      ))}
    </div>
  );
}

function Row({
  label,
  value,
  bold,
  muted,
  highlight,
  strong,
  last,
}: {
  label: string;
  value: number;
  bold?: boolean;
  muted?: boolean;
  highlight?: boolean;
  strong?: boolean;
  last?: boolean;
}) {
  return (
    <div
      className="flex items-center justify-between px-5 py-3"
      style={{
        borderBottom: last ? 'none' : '1px solid var(--color-divider)',
      }}
    >
      <span
        style={{
          color: muted ? 'var(--color-text-3)' : 'var(--color-text-1)',
          fontSize: 'var(--text-sm)',
          fontWeight: bold || strong ? 600 : 500,
        }}
      >
        {label}
      </span>
      <Money
        value={value}
        sign={muted ? 'never' : 'auto'}
        style={{
          color: muted
            ? 'var(--color-text-2)'
            : strong
              ? value < 0
                ? 'var(--color-danger-ink)'
                : 'var(--color-primary-ink)'
              : 'var(--color-text-1)',
          fontSize: 'var(--text-base)',
          fontWeight: bold || strong ? 700 : 600,
        }}
      />
    </div>
  );
}
