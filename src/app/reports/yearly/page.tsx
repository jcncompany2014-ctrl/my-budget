'use client';

import { useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import { useMode } from '@/components/ModeProvider';
import Money from '@/components/Money';
import TopBar from '@/components/TopBar';
import CardSection from '@/components/ui/CardSection';
import Hero from '@/components/ui/Hero';
import MonthPairs from '@/components/ui/MonthPairs';
import { CATEGORIES, isIncomeCategory } from '@/lib/categories';
import { localDayKey } from '@/lib/dates';
import { spendByMerchant } from '@/lib/flow';
import { fmt } from '@/lib/format';
import { sinceFirst } from '@/lib/insights';
import { ledgerIndex, monthAgg } from '@/lib/ledger-index';
import { fxRateToKRW } from '@/lib/quotes';
import { chargeKRW, isActiveAt, monthlyKRW, useRecurring } from '@/lib/recurring';
import { useAllTransactions } from '@/lib/storage';
import type { RecurringItem } from '@/lib/types';

const pad = (n: number) => String(n).padStart(2, '0');

const sectionLabel = {
  color: 'var(--color-text-3)',
  fontSize: 'var(--text-xxs)',
  fontWeight: 600,
  letterSpacing: '0.04em',
} as const;

const schedule = (r: RecurringItem) =>
  (r.everyMonths ?? 1) === 12 && r.month ? `매년 ${r.month}/${r.day}` : `매월 ${r.day}일`;

export default function YearlyReportPage() {
  const { tx, ready } = useAllTransactions();
  const { mode } = useMode();
  const { items: recurring } = useRecurring();
  const [now] = useState(() => new Date());
  const [year, setYear] = useState(now.getFullYear());

  const data = useMemo(() => {
    if (!ready) return null;
    // Months and categories from the ledger index: splits count under their own categories.
    const idx = ledgerIndex(tx);
    const catTotal = new Map<string, number>();
    const monthly = Array.from({ length: 12 }, (_, m) => {
      const a = monthAgg(idx, mode, `${year}-${pad(m + 1)}`);
      for (const [cat, v] of a.byCat) catTotal.set(cat, (catTotal.get(cat) ?? 0) + v);
      // Personal money in includes 대표 보수, as everywhere the month is summed up.
      return { income: a.inflow, expense: a.expense };
    });
    const totalIncome = monthly.reduce((s, m) => s + m.income, 0);
    const totalExpense = monthly.reduce((s, m) => s + m.expense, 0);
    const topCats = Array.from(catTotal.entries())
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    // Shops need the rows themselves: one pass over the year's spending.
    const prefix = `${year}-`;
    const topMerchants = spendByMerchant(
      tx.filter((t) => (t.scope ?? 'personal') === mode && localDayKey(t.date).startsWith(prefix)),
    )
      .slice(0, 5)
      .map((m) => [m.name, m.total] as const);

    return { monthly, totalIncome, totalExpense, topMerchants, topCats };
  }, [tx, year, mode, ready]);

  // 연간 고정비: what the 정기결제 running now cost over a year (savings transfers and income left out).
  const fixed = useMemo(() => {
    const usd = fxRateToKRW('USD');
    const rows = recurring
      .filter((r) => !r.toAcc && !isIncomeCategory(r.cat) && isActiveAt(r, now))
      .map((r) => ({ r, charge: chargeKRW(r, usd), yearly: Math.round(monthlyKRW(r, usd) * 12) }))
      .sort((a, b) => b.yearly - a.yearly);
    return { rows, total: rows.reduce((s, x) => s + x.yearly, 0) };
  }, [recurring, now]);

  if (!data) return null;
  // From the first month with anything in it to the last one that has begun.
  const begun = year === now.getFullYear() ? now.getMonth() + 1 : 12;
  const months = sinceFirst(
    data.monthly.slice(0, begun).map((m, i) => ({ ...m, label: `${i + 1}월` })),
    (m) => m.income !== 0 || m.expense !== 0,
  );
  const inWord = mode === 'business' ? '매출' : '들어온 돈';

  return (
    <>
      <TopBar title={`${year}년 연간 리포트`} back />

      <section className="flex items-center justify-between px-5 pb-3 pt-1 print:hidden">
        <button
          type="button"
          onClick={() => setYear(year - 1)}
          className="tap rounded-full px-3 py-2"
          style={{
            background: 'var(--color-card)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
          }}
        >
          ← {year - 1}년
        </button>
        <button
          type="button"
          onClick={() => setYear(Math.min(now.getFullYear(), year + 1))}
          disabled={year >= now.getFullYear()}
          className="tap rounded-full px-3 py-2 disabled:opacity-30"
          style={{
            background: 'var(--color-card)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
          }}
        >
          {year + 1}년 →
        </button>
      </section>

      <Hero
        label={`${year}년 ${mode === 'business' ? '영업이익' : '순수익'}`}
        value={`${data.totalIncome < data.totalExpense ? '−' : ''}${fmt(data.totalIncome - data.totalExpense)}`}
        tone={data.totalIncome < data.totalExpense ? 'danger' : 'ink'}
        stats={[
          { label: inWord, value: `${fmt(data.totalIncome)}원` },
          {
            label: mode === 'business' ? '비용' : '지출',
            value: `${fmt(data.totalExpense)}원`,
          },
        ]}
      />

      {months.length > 1 && (
        <CardSection title="월별">
          <MonthPairs
            names={[inWord, mode === 'business' ? '비용' : '지출']}
            rows={months.map((m) => ({ label: m.label, inflow: m.income, outflow: m.expense }))}
          />
        </CardSection>
      )}

      {data.topCats.length > 0 && (
        <CardSection title="많이 쓴 카테고리" rows>
          <div>
            {data.topCats.map(([cat, val], i) => (
              <div key={cat} className="flex items-center gap-3 px-5 py-2.5">
                <span
                  className="tnum w-4 shrink-0 text-center"
                  style={{
                    color: 'var(--color-text-3)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
                  }}
                >
                  {i + 1}
                </span>
                <CategoryIcon catId={cat} size={28} />
                <span
                  className="flex-1"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 500,
                  }}
                >
                  {CATEGORIES[cat]?.name ?? cat}
                </span>
                <Money
                  value={val}
                  sign="never"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
                  }}
                />
              </div>
            ))}
          </div>
        </CardSection>
      )}

      {fixed.rows.length > 0 && (
        <CardSection title="고정비" right={`1년 ${fmt(fixed.total)}원`} rows>
          <div>
            <table className="w-full" style={{ borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--color-divider)' }}>
                  {['항목', '주기', '한 번', '1년'].map((h, i) => (
                    <th
                      key={h}
                      className={`px-2 py-2 first:pl-5 last:pr-5 ${i >= 2 ? 'text-right' : 'text-left'}`}
                      style={{ ...sectionLabel, fontWeight: 600 }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {fixed.rows.map(({ r, charge, yearly }) => (
                  <tr key={r.id}>
                    <td
                      className="break-keep py-2.5 pl-5 pr-2"
                      style={{
                        color: 'var(--color-text-1)',
                        fontSize: 'var(--text-sm)',
                        fontWeight: 500,
                      }}
                    >
                      {r.name}
                    </td>
                    <td
                      className="whitespace-nowrap px-2 py-2.5"
                      style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                    >
                      {schedule(r)}
                    </td>
                    <td
                      className="tnum whitespace-nowrap px-2 py-2.5 text-right last:pr-5"
                      style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)' }}
                    >
                      {fmt(charge)}
                    </td>
                    <td
                      className="tnum whitespace-nowrap px-2 py-2.5 text-right last:pr-5"
                      style={{
                        color: 'var(--color-text-1)',
                        fontSize: 'var(--text-xs)',
                        fontWeight: 600,
                      }}
                    >
                      {fmt(yearly)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardSection>
      )}

      {data.topMerchants.length > 0 && (
        <CardSection title={mode === 'business' ? '많이 쓴 거래처' : '많이 쓴 곳'} rows>
          <div>
            {data.topMerchants.map(([m, val], i) => (
              <div key={m} className="flex items-center gap-3 px-5 py-2.5">
                <span
                  className="tnum w-4 shrink-0 text-center"
                  style={{
                    color: 'var(--color-text-3)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
                  }}
                >
                  {i + 1}
                </span>
                <span
                  className="flex-1"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 500,
                  }}
                >
                  {m}
                </span>
                <Money
                  value={val}
                  sign="never"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
                  }}
                />
              </div>
            ))}
          </div>
        </CardSection>
      )}

      <section className="px-5 pb-10 pt-2 print:hidden">
        <button
          type="button"
          onClick={() => window.print()}
          className="tap h-12 w-full rounded-xl"
          style={{
            background: 'var(--color-card)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
          }}
        >
          PDF 인쇄
        </button>
      </section>
    </>
  );
}
