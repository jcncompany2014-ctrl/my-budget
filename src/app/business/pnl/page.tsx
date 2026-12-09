'use client';

import { useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import LineChart from '@/components/LineChart';
import Money from '@/components/Money';
import { SkeletonHome } from '@/components/Skeleton';
import TopBar from '@/components/TopBar';
import Card from '@/components/ui/Card';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import {
  computePnl,
  drawShare,
  monthKeys,
  pnlByMonth,
  quarterKeys,
  SALES_GROUP_COLOR,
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
  const outside = [
    { label: '설비 투자', value: data.capex },
    { label: '보증금', value: data.deposit },
    { label: '투자·출자금', value: data.capital },
    { label: '환급·이자', value: data.nonop },
  ].filter((r) => r.value !== 0);

  return (
    <>
      <TopBar title="손익" />

      <Section topGap={4} bottomGap={4}>
        <div className="flex gap-1.5">
          {(Object.keys(PERIOD_LABEL) as Period[]).map((k) => (
            <Pill key={k} tone="primary" active={period === k} onClick={() => setPeriod(k)}>
              {PERIOD_LABEL[k]}
            </Pill>
          ))}
        </div>
      </Section>

      <Section bottomGap={4}>
        <div
          className="relative overflow-hidden rounded-2xl px-5 py-5"
          style={{
            background:
              data.operating >= 0
                ? 'linear-gradient(135deg, var(--color-primary-grad-from) 0%, var(--color-primary-grad-to) 100%)'
                : 'linear-gradient(135deg, #F04452 0%, #C71F2D 100%)',
            boxShadow: '0 4px 18px rgba(0,0,0,0.16)',
          }}
        >
          <p
            style={{
              color: 'rgba(255,255,255,0.9)',
              fontSize: 11,
              fontWeight: 800,
              letterSpacing: '0.04em',
            }}
          >
            {label} 영업이익
          </p>
          <p
            className="tnum mt-1.5 tracking-tight"
            style={{ color: '#fff', fontSize: 28, fontWeight: 900, letterSpacing: '-0.025em' }}
          >
            {data.operating >= 0 ? '+' : '−'}
            {fmt(data.operating)}원
          </p>
          <p
            className="tnum mt-1"
            style={{ color: 'rgba(255,255,255,0.88)', fontSize: 12, fontWeight: 600 }}
          >
            매출 {fmt(data.revenue)}원 · 비용 {fmt(data.cogs + data.fixed + data.variable)}원
          </p>
          {data.capex > 0 && (
            <p
              className="tnum mt-2 inline-block rounded-full px-2.5 py-1"
              style={{
                background: 'rgba(255,255,255,0.2)',
                color: '#fff',
                fontSize: 11,
                fontWeight: 800,
              }}
            >
              {label} 설비 투자 {fmtShort(data.capex)} (영업이익 밖)
            </p>
          )}
        </div>
      </Section>

      <Section bottomGap={4}>
        <Card padding={16}>
          <div className="flex items-baseline justify-between gap-2">
            <span
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
            >
              대표 인출 {label}
            </span>
            <span
              className="tnum"
              style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 800 }}
            >
              {fmt(data.ownerDraw)}원
              <span style={{ color: 'var(--color-text-3)', fontWeight: 600 }}>
                {' · '}영업이익의 {share === null ? '—' : `${share}%`}
              </span>
            </span>
          </div>
        </Card>
      </Section>

      <Section title="매출 구성">
        <Card padding={16}>
          {data.revenue > 0 ? (
            <div
              className="flex h-2 w-full overflow-hidden rounded-full"
              style={{ background: 'var(--color-gray-150)' }}
            >
              {SALES_GROUPS.map((g) =>
                data.sales[g] > 0 ? (
                  <div
                    key={g}
                    style={{
                      width: `${(data.sales[g] / data.revenue) * 100}%`,
                      background: SALES_GROUP_COLOR[g],
                    }}
                  />
                ) : null,
              )}
            </div>
          ) : null}
          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2">
            {SALES_GROUPS.map((g) => (
              <div key={g} className="flex items-center justify-between gap-2">
                <span
                  className="flex min-w-0 items-center gap-1.5"
                  style={{
                    color: 'var(--color-text-2)',
                    fontSize: 'var(--text-xs)',
                    fontWeight: 600,
                  }}
                >
                  <span
                    aria-hidden
                    className="inline-block h-2 w-2 shrink-0 rounded-full"
                    style={{ background: SALES_GROUP_COLOR[g] }}
                  />
                  <span className="truncate">{SALES_GROUP_LABEL[g]}</span>
                </span>
                <span
                  className="tnum"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-xs)',
                    fontWeight: 700,
                  }}
                >
                  {data.sales[g] < 0 ? '−' : ''}
                  {fmtShort(Math.abs(data.sales[g]))}
                </span>
              </div>
            ))}
          </div>
        </Card>
      </Section>

      <Section title="영업이익 6개월">
        <Card padding={16}>
          <LineChart
            labels={trend.map((m) => m.label)}
            height={120}
            series={[{ values: trend.map((m) => m.operating), color: 'var(--color-primary)' }]}
          />
        </Card>
      </Section>

      <Section title="비용 구조">
        <Card padding={16}>
          <div className="space-y-2.5">
            <CostRow
              label="매출원가"
              value={data.cogs}
              ratio={ratio(data.cogs)}
              color="var(--color-orange-500)"
              share={data.revenue > 0 ? data.cogs / data.revenue : 0}
            />
            <CostRow
              label="고정비"
              value={data.fixed}
              ratio={ratio(data.fixed)}
              color="var(--color-blue-500)"
              share={data.revenue > 0 ? data.fixed / data.revenue : 0}
            />
            <CostRow
              label="변동비"
              value={data.variable}
              ratio={ratio(data.variable)}
              color="var(--color-purple-500)"
              share={data.revenue > 0 ? data.variable / data.revenue : 0}
            />
          </div>
          <div
            className="mt-3 flex items-center justify-between rounded-xl px-3 py-2"
            style={{ background: 'var(--color-gray-100)' }}
          >
            <span
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 600 }}
            >
              손익분기 매출
            </span>
            <span
              className="tnum"
              style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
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
        <div
          key={cat}
          className="flex items-center gap-3 px-4 py-3"
          style={{ borderBottom: i < rows.length - 1 ? '1px solid var(--color-divider)' : 'none' }}
        >
          <CategoryIcon catId={cat} size={32} />
          <span
            className="min-w-0 flex-1 truncate"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
          >
            {CATEGORIES[cat]?.name ?? cat}
          </span>
          <Money
            value={val}
            sign="never"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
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
      className="flex items-center justify-between px-4 py-3"
      style={{
        borderBottom: last ? 'none' : '1px solid var(--color-divider)',
        background: highlight ? 'var(--color-gray-50)' : undefined,
      }}
    >
      <span
        style={{
          color: muted ? 'var(--color-text-3)' : 'var(--color-text-1)',
          fontSize: 'var(--text-sm)',
          fontWeight: bold || strong ? 700 : 500,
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
                ? 'var(--color-danger)'
                : 'var(--color-primary)'
              : 'var(--color-text-1)',
          fontSize: 'var(--text-base)',
          fontWeight: bold || strong ? 800 : 700,
        }}
      />
    </div>
  );
}

function CostRow({
  label,
  value,
  ratio,
  share,
  color,
}: {
  label: string;
  value: number;
  ratio: string;
  share: number;
  color: string;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xs)', fontWeight: 600 }}>
          {label}
        </span>
        <span
          className="tnum"
          style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xs)', fontWeight: 700 }}
        >
          {fmt(value)}원{' '}
          <span style={{ color: 'var(--color-text-3)', fontWeight: 500 }}>({ratio})</span>
        </span>
      </div>
      <div
        className="mt-1 h-1.5 overflow-hidden rounded-full"
        style={{ background: 'var(--color-gray-150)' }}
      >
        <div
          className="h-full rounded-full"
          style={{ width: `${Math.max(0, Math.min(100, share * 100))}%`, background: color }}
        />
      </div>
    </div>
  );
}
