'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { BufferSummary, useBusinessForecast } from '@/components/BusinessHome';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import Money from '@/components/Money';
import { SkeletonHome } from '@/components/Skeleton';
import TopBar from '@/components/TopBar';
import Section from '@/components/ui/Section';
import Segmented from '@/components/ui/Segmented';
import { useAllAccounts } from '@/lib/accounts';
import { type CashMonth, cashflowByMonth, cashNet, mmdd, type OwnerDebt } from '@/lib/biz-forecast';
import { monthKeys } from '@/lib/biz-pnl';
import { todayKey } from '@/lib/dates';
import { fmtShort } from '@/lib/format';
import { useAllRecurring } from '@/lib/recurring';
import { useAllTransactions } from '@/lib/storage';
import ForecastChart from './ForecastChart';

type Period = 3 | 6 | 12;

const signed = (v: number) => (v === 0 ? '0' : `${v > 0 ? '+' : '−'}${fmtShort(Math.abs(v))}`);

export default function CashflowPage() {
  const { tx, ready } = useAllTransactions();
  const { accounts } = useAllAccounts();
  const { items: recurring } = useAllRecurring();
  const { forecast, buffer } = useBusinessForecast();
  const [period, setPeriod] = useState<Period>(6);
  const day = todayKey();

  const byMonth = useMemo(
    () => cashflowByMonth(tx, accounts, recurring),
    [tx, accounts, recurring],
  );
  const rows = useMemo(() => {
    const keys = monthKeys(new Date(), period);
    return keys.map((k) => ({ key: k, m: byMonth.get(k) }));
  }, [byMonth, period, day]);
  const total = useMemo(() => {
    const t: CashMonth = {
      operatingIn: 0,
      operatingOut: 0,
      investing: 0,
      capital: 0,
      loans: 0,
      owner: 0,
      transfers: 0,
    };
    for (const { m } of rows) {
      if (!m) continue;
      for (const k of Object.keys(t) as (keyof CashMonth)[]) t[k] += m[k];
    }
    return t;
  }, [rows]);

  if (!ready) return <SkeletonHome />;

  const outs = forecast.events.filter((e) => e.amount < 0);
  const outTotal = outs.reduce((s, e) => s - e.amount, 0);
  const dip = forecast.start < buffer ? forecast.firstBelowZero : forecast.firstBelowBuffer;
  const { owed, pendingIn } = forecast;

  return (
    <>
      <TopBar back title="현금흐름" />

      <Section topGap={4} bottomGap={4}>
        <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
          <BufferSummary forecast={forecast} buffer={buffer} />
          {forecast.accounts.length > 0 && (
            <div className="mt-3">
              <ForecastChart points={forecast.points} buffer={buffer} mark={dip?.date} />
            </div>
          )}
          {(owed.total > 0 || pendingIn > 0) && (
            <div className="mt-3 pt-3" style={{ borderTop: '1px solid var(--color-divider)' }}>
              {owed.total > 0 && <OwedLine owed={owed} cash={forecast.start} />}
              {pendingIn > 0 && (
                <p
                  className="tnum mt-1"
                  style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
                >
                  입금 예정 {fmtShort(pendingIn)} · 들어오면 더해져요
                </p>
              )}
            </div>
          )}
        </div>
      </Section>

      <Section title="나갈 돈 · 60일" right={<SubTotal value={outTotal} />}>
        <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
          {outs.length === 0 ? (
            <p
              className="px-4 py-3.5"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)' }}
            >
              60일 안에 잡힌 지출 없음
            </p>
          ) : (
            outs.map((e, i) => (
              <div
                key={e.id}
                className="flex items-center gap-3 px-4 py-2.5"
                style={{
                  borderBottom: i < outs.length - 1 ? '1px solid var(--color-divider)' : 'none',
                }}
              >
                <span
                  className="tnum w-11 shrink-0"
                  style={{
                    color: 'var(--color-text-3)',
                    fontSize: 'var(--text-xs)',
                    fontWeight: 600,
                  }}
                >
                  {mmdd(e.date)}
                </span>
                <MerchantAvatar
                  merchant={e.name}
                  catId={e.cat ?? (e.kind === 'card' ? 'transfer' : 'biz_tax')}
                  size={28}
                />
                <span
                  className="min-w-0 flex-1 truncate"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 500,
                  }}
                >
                  {e.name}
                  {e.kind === 'tax' && (
                    <span
                      style={{
                        color: 'var(--color-text-3)',
                        fontSize: 'var(--text-xxs)',
                        fontWeight: 600,
                        marginLeft: 6,
                      }}
                    >
                      추정
                    </span>
                  )}
                </span>
                <Money
                  value={-e.amount}
                  sign="never"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
                  }}
                />
              </div>
            ))
          )}
          {forecast.unknown.map((l) => (
            <Link
              key={l.id}
              href="/settings/loans"
              className="tap flex items-center gap-3 px-4 py-2.5"
              style={{ borderTop: '1px solid var(--color-divider)' }}
            >
              <span
                className="min-w-0 flex-1 truncate"
                style={{
                  color: 'var(--color-text-3)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 500,
                }}
              >
                {l.name} · 금리·납입일을 넣으면 잡혀요
              </span>
              <ChevronRight size={16} color="var(--color-text-4)" />
            </Link>
          ))}
        </div>
      </Section>

      <Section
        title="지난 현금흐름"
        right={
          <Segmented<Period>
            size="sm"
            fit
            options={[
              [3, '3개월'],
              [6, '6개월'],
              [12, '12개월'],
            ]}
            value={period}
            onChange={setPeriod}
          />
        }
      >
        <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
          <div className="flex items-baseline justify-between">
            <span
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
            >
              {period}개월 순증감
            </span>
            <span
              className="tnum"
              style={{
                color: cashNet(total) < 0 ? 'var(--color-danger-ink)' : 'var(--color-text-1)',
                fontSize: 'var(--text-lg)',
                fontWeight: 700,
              }}
            >
              {signed(cashNet(total))}
            </span>
          </div>
          <Flows m={total} />
        </div>

        <div
          className="mt-2 overflow-hidden rounded-2xl"
          style={{ background: 'var(--color-card)' }}
        >
          {[...rows].reverse().map(({ key, m }, i, arr) => {
            const net = m ? cashNet(m) : 0;
            return (
              <div
                key={key}
                className="px-4 py-3"
                style={{
                  borderBottom: i < arr.length - 1 ? '1px solid var(--color-divider)' : 'none',
                }}
              >
                <div className="flex items-baseline justify-between">
                  <span
                    style={{
                      color: 'var(--color-text-1)',
                      fontSize: 'var(--text-sm)',
                      fontWeight: 600,
                    }}
                  >
                    {Number(key.slice(5))}월
                  </span>
                  <span
                    className="tnum"
                    style={{
                      color: net < 0 ? 'var(--color-danger-ink)' : 'var(--color-text-1)',
                      fontSize: 'var(--text-sm)',
                      fontWeight: 600,
                    }}
                  >
                    {m ? signed(net) : '—'}
                  </span>
                </div>
                {m && <Flows m={m} compact />}
              </div>
            );
          })}
        </div>
      </Section>

      <Section bottomGap={40}>
        <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}>
          사업 통장 기준 · 대납은 대표 돈이라 빠져요
        </p>
      </Section>
    </>
  );
}

const short = (v: number) => `${v < 0 ? '−' : ''}${fmtShort(Math.abs(v))}`;

/** 대표에게 갚을 돈 — a debt beside the cash, and what is left once it is paid. */
function OwedLine({ owed, cash }: { owed: OwnerDebt; cash: number }) {
  const parts = [
    owed.reimburse > 0 ? `대납 ${fmtShort(owed.reimburse)}` : null,
    owed.loan > 0 ? `차입금 ${fmtShort(owed.loan)}` : null,
    `갚고 나면 ${short(cash - owed.total)}`,
  ].filter(Boolean);
  return (
    <Link href="/reimburse" className="tap block">
      <div className="flex items-baseline justify-between gap-3">
        <span style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>
          대표에게 갚을 돈
        </span>
        <span
          className="tnum"
          style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
        >
          −{fmtShort(owed.total)}
        </span>
      </div>
      <p
        className="tnum mt-0.5 truncate"
        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
      >
        {parts.join(' · ')}
      </p>
    </Link>
  );
}

function SubTotal({ value }: { value: number }) {
  return (
    <span
      className="tnum"
      style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
    >
      합계 {fmtShort(value)}원
    </span>
  );
}

function Flows({ m, compact }: { m: CashMonth; compact?: boolean }) {
  const items = [
    {
      label: '영업',
      value: m.operatingIn - m.operatingOut,
      sub: `+${fmtShort(m.operatingIn)} / −${fmtShort(m.operatingOut)}`,
    },
    { label: '투자', value: m.investing, sub: '설비·보증금' },
    {
      label: '재무',
      value: m.capital + m.loans + m.owner,
      // The parts add up to the figure: 대출 원금 shows when it moved.
      sub: [
        `출자 ${signed(m.capital)}`,
        m.loans !== 0 ? `대출 ${signed(m.loans)}` : null,
        `대표 ${signed(m.owner)}`,
      ]
        .filter(Boolean)
        .join(' · '),
    },
    { label: '이체', value: m.transfers, sub: '순액' },
  ];
  // The period's own figures get a line each, so what they are made of is never cut off.
  if (!compact) {
    return (
      <div className="mt-3 flex flex-col gap-2.5">
        {items.map((it) => (
          <div key={it.label} className="flex items-baseline gap-2">
            <span
              className="shrink-0"
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
            >
              {it.label}
            </span>
            <span
              className="tnum min-w-0 flex-1 truncate"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
            >
              {it.sub}
            </span>
            <span
              className="tnum shrink-0"
              style={{
                color: it.value < 0 ? 'var(--color-danger-ink)' : 'var(--color-text-1)',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              {signed(it.value)}
            </span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="mt-1.5 grid grid-cols-4 gap-2">
      {items.map((it) => (
        <div key={it.label} className="min-w-0">
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 500 }}>
            {it.label}
          </p>
          <p
            className="tnum truncate"
            style={{
              color: it.value < 0 ? 'var(--color-danger-ink)' : 'var(--color-text-1)',
              fontSize: 'var(--text-xs)',
              fontWeight: 600,
            }}
          >
            {signed(it.value)}
          </p>
        </div>
      ))}
    </div>
  );
}
