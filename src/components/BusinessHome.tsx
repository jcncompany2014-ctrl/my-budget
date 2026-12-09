'use client';

import {
  BarChart3,
  CalendarDays,
  CircleDollarSign,
  Coins,
  Handshake,
  LineChart,
  type LucideIcon,
  Receipt,
  Store,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useMemo } from 'react';
import HeroCard from '@/components/home/HeroCard';
import RecentTransactions from '@/components/home/RecentTransactions';
import NetWorthCard from '@/components/NetWorthCard';
import UpcomingRecurring from '@/components/UpcomingRecurring';
import { localDayKey, todayKey } from '@/lib/dates';
import { fmt, fmtShort, isExpense, isIncome } from '@/lib/format';
import type { Transaction } from '@/lib/types';

const isIncomeTx = isIncome;
const isExpenseTx = isExpense;

/** The business ledger's home screen (사업 모드). */
export default function BusinessHome({ tx }: { tx: Transaction[] }) {
  const monthKey = todayKey().slice(0, 7);
  const today = todayKey();
  const { revenue, expense, todayRevenue, todayCount } = useMemo(() => {
    let revenue = 0;
    let expense = 0;
    let todayRevenue = 0;
    let todayCount = 0;
    for (const t of tx) {
      const day = localDayKey(t.date);
      if (!day.startsWith(monthKey)) continue;
      // Same definition as the monthly report: transfers and owner draws are not costs.
      if (isIncomeTx(t)) revenue += t.amount;
      else if (isExpenseTx(t)) expense -= t.amount;
      if (day === today) {
        todayCount += 1;
        if (isIncomeTx(t)) todayRevenue += t.amount;
      }
    }
    return { revenue, expense, todayRevenue, todayCount };
  }, [tx, monthKey, today]);
  const profit = revenue - expense;
  const vatEstimate = Math.round(revenue / 11);
  const margin = revenue > 0 ? Math.round((profit / revenue) * 100) : 0;

  return (
    <>
      <HeroCard
        label="이번 달 영업이익"
        value={profit}
        income={revenue}
        expense={expense}
        third={{ label: '마진', value: margin, suffix: '%', isPercent: true }}
      />

      <section className="grid grid-cols-2 gap-2.5 px-5 pb-3">
        <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 500 }}>
            오늘 매출
          </p>
          <p
            className="tnum mt-1.5 tracking-tight"
            style={{ color: 'var(--color-primary)', fontSize: 'var(--text-lg)', fontWeight: 800 }}
          >
            +{fmt(todayRevenue)}원
          </p>
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', marginTop: 4 }}>
            {todayCount}건 거래
          </p>
        </div>
        <NetWorthCard />
      </section>

      {/* VAT */}
      <section className="px-5 pb-3">
        <Link
          href="/business/vat"
          className="tap flex items-center justify-between rounded-2xl px-5 py-4"
          style={{ background: 'var(--color-primary-soft)' }}
        >
          <p
            style={{
              color: 'var(--color-primary)',
              fontSize: 'var(--text-xxs)',
              fontWeight: 700,
            }}
          >
            부가세 예상액
          </p>
          <p
            className="tnum tracking-tight"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 800 }}
          >
            {fmtShort(vatEstimate)}원
          </p>
        </Link>
      </section>

      {/* Quick links */}
      <section className="grid grid-cols-3 gap-2 px-5 pb-3">
        <BizTile href="/business/channels" icon={LineChart} color="#3182F6" label="매출 채널" />
        <BizTile href="/business/pnl" icon={BarChart3} color="#8B5CF6" label="손익계산서" />
        <BizTile href="/business/ar-ap" icon={Receipt} color="#F59E0B" label="외상" />
      </section>

      <section className="grid grid-cols-3 gap-2 px-5 pb-3">
        <BizTile href="/business/vendors" icon={Handshake} color="#0EA5E9" label="거래처" />
        <BizTile href="/settings/employees" icon={Users} color="#3182F6" label="인건비" />
        <BizTile href="/settings/locations" icon={Store} color="#FF8A1F" label="사업장" />
      </section>

      <section className="grid grid-cols-3 gap-2 px-5 pb-3">
        <BizTile href="/business/cashflow" icon={Coins} color="#10B981" label="현금흐름" />
        <BizTile
          href="/business/income-tax"
          icon={CircleDollarSign}
          color="#00B956"
          label="소득세"
        />
        <BizTile
          href="/business/tax-calendar"
          icon={CalendarDays}
          color="#EF4444"
          label="세무 일정"
        />
      </section>

      <UpcomingRecurring />

      <RecentTransactions tx={tx} businessLabel />
    </>
  );
}

function BizTile({
  href,
  icon: Icon,
  color,
  label,
}: {
  href: string;
  icon: LucideIcon;
  color: string;
  label: string;
}) {
  return (
    <Link
      href={href}
      className="tap flex flex-col items-center gap-2 rounded-2xl px-3 py-4"
      style={{ background: 'var(--color-card)' }}
    >
      <span
        aria-hidden
        className="flex h-10 w-10 items-center justify-center rounded-full"
        style={{ background: `${color}1f`, color }}
      >
        <Icon size={20} strokeWidth={2.2} />
      </span>
      <span style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xs)', fontWeight: 700 }}>
        {label}
      </span>
    </Link>
  );
}
