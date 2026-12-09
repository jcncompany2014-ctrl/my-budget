'use client';

import { ArrowLeft } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import { useMode } from '@/components/ModeProvider';
import Money from '@/components/Money';
import TopBar from '@/components/TopBar';
import { CATEGORIES, isIncomeCategory } from '@/lib/categories';
import { localDayKey } from '@/lib/dates';
import { fmt, isExpense } from '@/lib/format';
import { ledgerIndex, monthAgg } from '@/lib/ledger-index';
import { fxRateToKRW } from '@/lib/quotes';
import { chargeKRW, isActiveAt, monthlyKRW, useRecurring } from '@/lib/recurring';
import { useAllTransactions } from '@/lib/storage';
import type { RecurringItem } from '@/lib/types';

const pad = (n: number) => String(n).padStart(2, '0');

const sectionLabel = {
  color: 'var(--color-text-3)',
  fontSize: 'var(--text-xxs)',
  fontWeight: 700,
  letterSpacing: '0.04em',
} as const;

const schedule = (r: RecurringItem) =>
  (r.everyMonths ?? 1) === 12 && r.month ? `매년 ${r.month}월 ${r.day}일` : `매월 ${r.day}일`;

export default function YearlyReportPage() {
  const router = useRouter();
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
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    // Shops need the rows themselves: one pass over the year's spending.
    const prefix = `${year}-`;
    const merchantTotal = new Map<string, number>();
    for (const t of tx) {
      if ((t.scope ?? 'personal') !== mode || !isExpense(t)) continue;
      if (!localDayKey(t.date).startsWith(prefix)) continue;
      merchantTotal.set(t.merchant, (merchantTotal.get(t.merchant) ?? 0) + Math.abs(t.amount));
    }
    const topMerchants = Array.from(merchantTotal.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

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
  const maxMonthly = Math.max(...data.monthly.map((m) => Math.max(m.income, m.expense)), 1);
  const inWord = mode === 'business' ? '매출' : '들어온 돈';

  return (
    <>
      <TopBar
        title={`${year}년 연간 리포트`}
        left={
          <button
            type="button"
            onClick={() => router.back()}
            className="tap flex h-10 w-10 items-center justify-center rounded-full print:hidden"
            aria-label="뒤로"
          >
            <ArrowLeft size={20} strokeWidth={2.4} color="var(--color-text-1)" />
          </button>
        }
      />

      <section className="flex items-center justify-between px-5 pb-3 pt-1 print:hidden">
        <button
          type="button"
          onClick={() => setYear(year - 1)}
          className="tap rounded-full px-3 py-2"
          style={{
            background: 'var(--color-card)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-sm)',
            fontWeight: 700,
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
            fontWeight: 700,
          }}
        >
          {year + 1}년 →
        </button>
      </section>

      <section className="px-5 pb-3 pt-1">
        <div
          className="print-exact rounded-2xl p-5"
          style={{
            background:
              'linear-gradient(135deg, var(--color-primary-grad-from), var(--color-primary-grad-to))',
          }}
        >
          <p
            style={{ color: 'rgba(255,255,255,0.9)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
          >
            올해의 {mode === 'business' ? '영업이익' : '순수익'}
          </p>
          <Money
            value={data.totalIncome - data.totalExpense}
            sign="auto"
            className="mt-1 block tracking-tight"
            style={{ fontSize: 'var(--text-3xl)', fontWeight: 800, color: '#fff' }}
          />
          <div
            className="mt-3 grid grid-cols-2 gap-2 text-xs"
            style={{ color: 'rgba(255,255,255,0.9)' }}
          >
            <div>
              <p style={{ opacity: 0.85 }}>{inWord}</p>
              <p className="tnum" style={{ fontWeight: 700, fontSize: 13 }}>
                +{fmt(data.totalIncome)}원
              </p>
            </div>
            <div>
              <p style={{ opacity: 0.85 }}>{mode === 'business' ? '비용' : '지출'}</p>
              <p className="tnum" style={{ fontWeight: 700, fontSize: 13 }}>
                −{fmt(data.totalExpense)}원
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="px-5 pb-3 pt-2">
        <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
          <p
            className="mb-3"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 700 }}
          >
            월별 추이
          </p>
          <div className="flex items-end gap-1" style={{ height: 100 }}>
            {data.monthly.map((m, i) => {
              const exH = (m.expense / maxMonthly) * 100;
              const inH = (m.income / maxMonthly) * 100;
              return (
                <div key={i} className="flex flex-1 flex-col items-center gap-1">
                  <div className="flex h-[80px] w-full items-end gap-[2px]">
                    <div
                      className="print-exact flex-1 rounded-t-sm"
                      style={{ height: `${inH}%`, background: 'var(--color-primary)' }}
                    />
                    <div
                      className="print-exact flex-1 rounded-t-sm"
                      style={{ height: `${exH}%`, background: 'var(--color-danger)' }}
                    />
                  </div>
                  <span style={{ fontSize: 9, color: 'var(--color-text-3)', fontWeight: 600 }}>
                    {i + 1}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {data.topCats.length > 0 && (
        <section className="px-5 pb-3 pt-2">
          <p className="mb-2 px-1" style={sectionLabel}>
            올해의 카테고리 TOP 5
          </p>
          <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
            {data.topCats.map(([cat, val], i, arr) => (
              <div
                key={cat}
                className="flex items-center gap-3 px-4 py-3"
                style={{
                  borderBottom: i < arr.length - 1 ? '1px solid var(--color-divider)' : 'none',
                }}
              >
                <div
                  className="flex h-7 w-7 items-center justify-center rounded-full font-bold"
                  style={{
                    background: i === 0 ? 'var(--color-primary)' : 'var(--color-gray-150)',
                    color: i === 0 ? '#fff' : 'var(--color-text-2)',
                    fontSize: 'var(--text-xxs)',
                  }}
                >
                  {i + 1}
                </div>
                <CategoryIcon catId={cat} size={28} />
                <span
                  className="flex-1"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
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
                    fontWeight: 700,
                  }}
                />
              </div>
            ))}
          </div>
        </section>
      )}

      {fixed.rows.length > 0 && (
        <section className="px-5 pb-3 pt-2">
          <div className="mb-2 flex items-baseline justify-between px-1">
            <p style={sectionLabel}>연간 고정비 · 지금 정기결제 기준</p>
            <Money
              value={fixed.total}
              sign="never"
              style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 800 }}
            />
          </div>
          <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
            <table className="w-full" style={{ borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--color-divider)' }}>
                  {['항목', '주기', '한 번', '1년'].map((h, i) => (
                    <th
                      key={h}
                      className={`px-3 py-2 ${i >= 2 ? 'text-right' : 'text-left'}`}
                      style={{ ...sectionLabel, fontWeight: 700 }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {fixed.rows.map(({ r, charge, yearly }, i) => (
                  <tr
                    key={r.id}
                    style={{
                      borderBottom:
                        i < fixed.rows.length - 1 ? '1px solid var(--color-divider)' : 'none',
                    }}
                  >
                    <td
                      className="max-w-[120px] truncate px-3 py-2.5"
                      style={{
                        color: 'var(--color-text-1)',
                        fontSize: 'var(--text-sm)',
                        fontWeight: 600,
                      }}
                    >
                      {r.name}
                    </td>
                    <td
                      className="whitespace-nowrap px-3 py-2.5"
                      style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                    >
                      {schedule(r)}
                    </td>
                    <td
                      className="tnum whitespace-nowrap px-3 py-2.5 text-right"
                      style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)' }}
                    >
                      {fmt(charge)}
                    </td>
                    <td
                      className="tnum whitespace-nowrap px-3 py-2.5 text-right"
                      style={{
                        color: 'var(--color-text-1)',
                        fontSize: 'var(--text-xs)',
                        fontWeight: 700,
                      }}
                    >
                      {fmt(yearly)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {data.topMerchants.length > 0 && (
        <section className="px-5 pb-3 pt-2">
          <p className="mb-2 px-1" style={sectionLabel}>
            올해의 {mode === 'business' ? '거래처' : '소비처'} TOP 5
          </p>
          <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
            {data.topMerchants.map(([m, val], i, arr) => (
              <div
                key={m}
                className="flex items-center gap-3 px-4 py-3"
                style={{
                  borderBottom: i < arr.length - 1 ? '1px solid var(--color-divider)' : 'none',
                }}
              >
                <div
                  className="flex h-7 w-7 items-center justify-center rounded-full font-bold"
                  style={{
                    background: i === 0 ? 'var(--color-primary)' : 'var(--color-gray-150)',
                    color: i === 0 ? '#fff' : 'var(--color-text-2)',
                    fontSize: 'var(--text-xxs)',
                  }}
                >
                  {i + 1}
                </div>
                <span
                  className="flex-1"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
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
                    fontWeight: 700,
                  }}
                />
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="px-5 pb-10 pt-2 print:hidden">
        <button
          type="button"
          onClick={() => window.print()}
          className="tap h-12 w-full rounded-xl"
          style={{
            background: 'var(--color-text-1)',
            color: 'var(--color-card)',
            fontSize: 'var(--text-sm)',
            fontWeight: 700,
          }}
        >
          PDF 인쇄
        </button>
      </section>

      <style jsx global>{`
        @media print {
          html, body { background: #fff !important; }
          nav { display: none !important; }
          [class*="print:hidden"] { display: none !important; }
          .print-exact { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
      `}</style>
    </>
  );
}
