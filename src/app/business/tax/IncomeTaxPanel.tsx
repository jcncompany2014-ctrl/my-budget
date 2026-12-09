'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import Money from '@/components/Money';
import { useAllAccounts } from '@/lib/accounts';
import { DEPRECIATION_YEARS, incomeTaxFor, pnlByMonth, umbrellaPaidIn } from '@/lib/biz-pnl';
import { fmt, fmtShort } from '@/lib/format';
import { useAllTransactions } from '@/lib/storage';
import { useTaxpayerType } from '@/lib/taxpayer';

/**
 * 종합소득세 on the business income (추정): revenue only, 설비 as depreciation,
 * 기본공제 — for a 일반과세자 on supply values (without the 부가세).
 */
export default function IncomeTaxPanel() {
  const { tx } = useAllTransactions();
  const { accounts } = useAllAccounts();
  const { value: taxpayer } = useTaxpayerType();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);

  const t = useMemo(() => incomeTaxFor(year, pnlByMonth(tx), taxpayer), [tx, year, taxpayer]);
  const net = taxpayer !== 'simplified';
  const umbrella = useMemo(() => umbrellaPaidIn(tx, accounts, year), [tx, accounts, year]);
  const [gross, setGross] = useState('');
  const grossNum = Number(gross) || 0;
  const withheld = Math.round(grossNum * 0.033);

  return (
    <>
      <section className="px-5 pb-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setYear(year - 1)}
            className="tap flex h-10 w-10 items-center justify-center rounded-full"
            style={{ background: 'var(--color-card)', color: 'var(--color-text-1)' }}
            aria-label="이전 해"
          >
            <ChevronLeft size={20} strokeWidth={2.4} />
          </button>
          <p
            className="flex-1 text-center"
            style={{ color: 'var(--color-text-1)', fontSize: 15, fontWeight: 800 }}
          >
            {year}년 귀속
          </p>
          <button
            type="button"
            onClick={() => setYear(Math.min(thisYear, year + 1))}
            disabled={year >= thisYear}
            className="tap flex h-10 w-10 items-center justify-center rounded-full disabled:opacity-30"
            style={{ background: 'var(--color-card)', color: 'var(--color-text-1)' }}
            aria-label="다음 해"
          >
            <ChevronRight size={20} strokeWidth={2.4} />
          </button>
        </div>
      </section>

      <section className="px-5 pb-3">
        <div
          className="relative overflow-hidden rounded-2xl px-5 py-5"
          style={{
            background:
              t.loss > 0
                ? 'linear-gradient(135deg, #3B4451 0%, #1F2630 100%)'
                : 'linear-gradient(135deg, var(--color-primary-grad-from) 0%, var(--color-primary-grad-to) 100%)',
            boxShadow: '0 4px 18px rgba(0,0,0,0.16)',
          }}
        >
          <div className="flex items-center justify-between">
            <p
              style={{
                color: 'rgba(255,255,255,0.9)',
                fontSize: 11,
                fontWeight: 800,
                letterSpacing: '0.04em',
              }}
            >
              {t.loss > 0 ? '결손금' : '납부 예상 (지방세 포함)'}
            </p>
            <span
              style={{
                padding: '3px 8px',
                borderRadius: 999,
                background: 'rgba(255,255,255,0.2)',
                color: '#fff',
                fontSize: 10,
                fontWeight: 800,
              }}
            >
              추정
            </span>
          </div>
          <p
            className="tnum mt-1.5 tracking-tight"
            style={{ color: '#fff', fontSize: 28, fontWeight: 900, letterSpacing: '-0.025em' }}
          >
            {fmt(t.loss > 0 ? t.loss : t.total)}원
          </p>
          <p
            className="tnum mt-1"
            style={{ color: 'rgba(255,255,255,0.85)', fontSize: 11, fontWeight: 600 }}
          >
            {t.loss > 0 ? '이월공제 가능 · 납부 0원' : `과세표준 ${fmt(t.taxable)}원`}
          </p>
        </div>
      </section>

      <section className="px-5 pb-3">
        <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
          <Row label={net ? '총수입 (매출, 부가세 제외)' : '총수입 (매출)'} value={t.revenue} />
          <Row
            label={net ? '(−) 필요경비 (부가세·설비 제외)' : '(−) 필요경비 (설비·보증금 제외)'}
            value={t.costs}
            muted
          />
          <Row
            label={`(−) 감가상각 (설비 ${DEPRECIATION_YEARS}년, 추정)`}
            value={t.depreciation}
            muted
          />
          <Row label="사업소득금액" value={t.income} highlight />
          <Row label="(−) 기본공제" value={t.basic} muted />
          <Row label="과세표준" value={t.taxable} />
          <Row label="소득세" value={t.tax} />
          <Row label="지방소득세 (10%)" value={t.local} muted />
          <Row label="합계" value={t.total} strong last />
        </div>
        {umbrella !== null && (
          <p
            className="tnum mt-2 px-1"
            style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
          >
            노란우산 납입 {fmtShort(umbrella)}
            <span style={{ color: 'var(--color-text-3)', fontWeight: 500 }}>
              {' '}
              (공제 한도는 소득에 따라 달라요)
            </span>
          </p>
        )}
      </section>

      <section className="px-5 pb-10">
        <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
          <p
            className="mb-2"
            style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
          >
            3.3% 원천징수
          </p>
          <input
            type="number"
            inputMode="numeric"
            value={gross}
            onChange={(e) => setGross(e.target.value)}
            placeholder="지급액"
            className="tnum h-11 w-full rounded-xl px-4 outline-none"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 600,
            }}
          />
          {grossNum > 0 && (
            <p
              className="tnum mt-2"
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
            >
              원천징수 {fmt(withheld)}원 · 실지급 {fmt(grossNum - withheld)}원
            </p>
          )}
        </div>
      </section>
    </>
  );
}

function Row({
  label,
  value,
  muted,
  highlight,
  strong,
  last,
}: {
  label: string;
  value: number;
  muted?: boolean;
  highlight?: boolean;
  strong?: boolean;
  last?: boolean;
}) {
  return (
    <div
      className="flex items-center justify-between gap-3 px-4 py-3"
      style={{
        borderBottom: last ? 'none' : '1px solid var(--color-divider)',
        background: highlight ? 'var(--color-gray-50)' : undefined,
      }}
    >
      <span
        className="min-w-0"
        style={{
          color: muted ? 'var(--color-text-3)' : 'var(--color-text-1)',
          fontSize: 'var(--text-sm)',
          fontWeight: strong ? 700 : 500,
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
              ? 'var(--color-primary)'
              : value < 0
                ? 'var(--color-danger)'
                : 'var(--color-text-1)',
          fontSize: 'var(--text-base)',
          fontWeight: strong ? 800 : 700,
        }}
      />
    </div>
  );
}
