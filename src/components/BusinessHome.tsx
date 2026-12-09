'use client';

import {
  AlertTriangle,
  ArrowLeftRight,
  BarChart3,
  ChevronRight,
  Coins,
  Gauge,
  type LucideIcon,
  Receipt,
} from 'lucide-react';
import Link from 'next/link';
import { useMemo } from 'react';
import RecentTransactions from '@/components/home/RecentTransactions';
import NetWorthCard from '@/components/NetWorthCard';
import UpcomingRecurring, { useUsdKrw } from '@/components/UpcomingRecurring';
import { useAllAccounts } from '@/lib/accounts';
import { type BusinessForecast, dipLine, forecastBusiness, mmdd } from '@/lib/biz-forecast';
import { computePnl, pnlByMonth } from '@/lib/biz-pnl';
import { useBusinessProfile, vatPrepaidFor } from '@/lib/business-profile';
import { localDayKey, todayKey } from '@/lib/dates';
import { useEmployees } from '@/lib/employees';
import { fmtShort } from '@/lib/format';
import { nextLoanDue, termsMissing, useLoans } from '@/lib/loans';
import { isOwnerLoanDebt } from '@/lib/owner-ledger';
import { usePrinciples } from '@/lib/principles';
import { loansBesideOwner } from '@/lib/receivables';
import { useAllRecurring } from '@/lib/recurring';
import { useAllTransactions } from '@/lib/storage';
import { useTaxpayerType } from '@/lib/taxpayer';
import type { Transaction } from '@/lib/types';
import {
  estimateVat,
  upcomingVatPeriod,
  type VatEstimate,
  type VatPeriod,
  vatByMonth,
} from '@/lib/vat';

/**
 * Business cash for the next 60 days, from the stores — shared by the home
 * card and the 현금흐름 screen. Recomputed when the ledger, the accounts, the
 * profile, the employees, the USD rate or the day change.
 */
export function useBusinessForecast(horizonDays = 60): {
  forecast: BusinessForecast;
  buffer: number;
} {
  const { tx } = useAllTransactions();
  const { accounts } = useAllAccounts();
  const { items: recurring } = useAllRecurring();
  const { items: loans } = useLoans();
  const { items: employees } = useEmployees();
  const { value: principles } = usePrinciples();
  const { value: taxpayer } = useTaxpayerType();
  const { value: profile } = useBusinessProfile();
  const usdKrw = useUsdKrw(recurring.some((r) => r.scope === 'business' && !!r.usd));
  const day = todayKey();
  const buffer = principles.bizBuffer;
  const forecast = useMemo(
    () =>
      forecastBusiness({
        accounts,
        recurring,
        loans,
        tx,
        today: new Date(),
        horizonDays,
        buffer,
        taxpayer,
        vatPrepaid: profile.vatPrepaid,
        usdKrw,
        payroll: { profile, employees },
      }),
    [
      accounts,
      recurring,
      loans,
      tx,
      buffer,
      taxpayer,
      profile,
      employees,
      usdKrw,
      horizonDays,
      day,
    ],
  );
  return { forecast, buffer };
}

/** 사업 통장 against the 여유비, and where it is heading. */
export function BufferSummary({
  forecast,
  buffer,
  title = '사업 여유비',
}: {
  forecast: BusinessForecast;
  buffer: number;
  title?: string;
}) {
  const none = forecast.accounts.length === 0;
  const pct = buffer > 0 ? Math.round((forecast.start / buffer) * 100) : null;
  const short = buffer > 0 && forecast.start < buffer;
  const line = none ? null : dipLine(forecast, buffer);
  return (
    <div>
      <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 700 }}>
        {title}
      </p>
      <p
        className="tnum mt-0.5 flex flex-wrap items-baseline gap-x-1.5 tracking-tight"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
      >
        <span>사업 통장</span>
        <span
          style={{
            color: short ? 'var(--color-danger)' : 'var(--color-text-1)',
            fontSize: 'var(--text-xl)',
            fontWeight: 800,
          }}
        >
          {none ? '—' : `${forecast.start < 0 ? '−' : ''}${fmtShort(Math.abs(forecast.start))}`}
        </span>
        <span style={{ color: 'var(--color-text-3)' }}>
          / {fmtShort(buffer)}
          {pct !== null && !none ? ` · ${pct}%` : ''}
        </span>
      </p>
      {pct !== null && !none && (
        <div
          className="mt-2 h-1.5 overflow-hidden rounded-full"
          style={{ background: 'var(--color-gray-150)' }}
        >
          <div
            className="h-full rounded-full"
            style={{
              width: `${Math.max(0, Math.min(100, pct))}%`,
              background: short ? 'var(--color-danger)' : 'var(--color-primary)',
            }}
          />
        </div>
      )}
      {line && (
        <p
          className="tnum mt-2 flex items-center gap-1.5"
          style={{
            color: line.danger ? 'var(--color-danger)' : 'var(--color-text-3)',
            fontSize: 'var(--text-xs)',
            fontWeight: 700,
          }}
        >
          {line.danger && <AlertTriangle size={13} strokeWidth={2.4} className="shrink-0" />}
          <span className="truncate">{line.text}</span>
        </p>
      )}
      {none && (
        <p
          className="mt-1"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
        >
          사업 계좌 없음
        </p>
      )}
    </div>
  );
}

const vatText = (period: VatPeriod, est: VatEstimate) => {
  const due = `${period.due.getMonth() + 1}/${period.due.getDate()}`;
  if (est.exempt) {
    // An exempt year still gets its 예정부과 back.
    return est.payable < 0
      ? { text: `납부 면제 · 환급 ${fmtShort(-est.payable)}`, tone: 'var(--color-primary)' }
      : { text: '납부 면제 (간이)', tone: 'var(--color-text-2)' };
  }
  if (est.payable < 0)
    return { text: `환급 예상 ${fmtShort(-est.payable)}`, tone: 'var(--color-primary)' };
  if (est.payable > 0) {
    const left = est.payable - est.paid;
    if (left <= 0) return { text: '납부 완료', tone: 'var(--color-text-3)' };
    return { text: `납부 예상 ${fmtShort(left)} · ${due}`, tone: 'var(--color-text-1)' };
  }
  const none = est.sales === 0 && est.purchases === 0 && est.raw === 0;
  return { text: `${none ? '기록 없음' : '납부 0원'} · ${due}`, tone: 'var(--color-text-2)' };
};

/** The top card of the business home: 여유비, what the business owes me, this month, what is next. */
function BusinessMoneyCard() {
  const { tx } = useAllTransactions();
  const { items: loans } = useLoans();
  const { value: taxpayer } = useTaxpayerType();
  const { value: profile } = useBusinessProfile();
  const { forecast, buffer } = useBusinessForecast();
  const day = todayKey();

  // The same debt the 현금흐름 screen shows — the 대표 차입금 too when there is
  // no 사업자 대여금 account mirroring it.
  const owed = forecast.owed;
  const month = useMemo(() => computePnl(pnlByMonth(tx), [day.slice(0, 7)]), [tx, day]);
  const vat = useMemo(() => {
    const period = upcomingVatPeriod(new Date(), taxpayer);
    const est = estimateVat(vatByMonth(tx), period, {
      taxpayer,
      prepaid: vatPrepaidFor(profile, period.key),
    });
    return { period, ...vatText(period, est) };
  }, [tx, taxpayer, profile, day]);
  const bankLoans = useMemo(
    () =>
      // The 대표 차입금 sits inside 대표에게 갚을 돈 while it is counted there.
      loansBesideOwner(
        loans.filter((l) => l.scope === 'business' && l.remaining > 0),
        { loans: owed.loan },
      ).listed.map((l) => {
        if (isOwnerLoanDebt(l)) {
          return { id: l.id, name: l.name, text: `남은 ${fmtShort(l.remaining)}`, known: true };
        }
        // A rate of 0 is not entered, as on the wallet: nothing to work out.
        const due = termsMissing(l) ? null : nextLoanDue(l);
        if (!due) return { id: l.id, name: l.name, text: '조건 미입력', known: false };
        const pay = due.interest + due.principal;
        const what = due.principal > 0 ? '상환' : '이자';
        return {
          id: l.id,
          name: l.name,
          text: `다음 ${what} ${mmdd(localDayKey(due.date))} 약 ${fmtShort(pay)}`,
          known: true,
        };
      }),
    [loans, owed.loan, day],
  );
  const next = forecast.events.find((e) => e.amount < 0);
  const cost = month.cogs + month.fixed + month.variable;

  return (
    <section className="px-5 pb-3">
      <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
        <Link href="/business/cashflow" className="tap block px-5 pb-4 pt-5">
          <BufferSummary forecast={forecast} buffer={buffer} title="사업 돈" />
        </Link>

        <Row
          href="/reimburse"
          label="대표에게 갚을 돈"
          value={owed.total > 0 ? `${fmtShort(owed.total)}원` : '0원'}
          tone={owed.total > 0 ? 'var(--color-text-1)' : 'var(--color-text-3)'}
        />

        <Link
          href="/business/pnl"
          className="tap block px-5 py-3"
          style={{ borderTop: '1px solid var(--color-divider)' }}
        >
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}>
            이번 달
          </p>
          <div className="mt-1 grid grid-cols-3 gap-2">
            <Mini label="매출" value={month.revenue} />
            <Mini label="비용 (설비 제외)" value={cost} />
            <Mini label="대표 인출" value={month.ownerDraw} />
          </div>
        </Link>

        <Row
          href="/business/cashflow"
          label="다음 나갈 돈"
          value={next ? `${mmdd(next.date)} ${next.name} ${fmtShort(-next.amount)}` : '없음'}
          tone={next ? 'var(--color-text-1)' : 'var(--color-text-3)'}
        />

        {bankLoans.map((l) => (
          <Row
            key={l.id}
            href="/settings/loans"
            label={l.name}
            value={l.text}
            tone={l.known ? 'var(--color-text-1)' : 'var(--color-text-3)'}
          />
        ))}

        <Row
          href="/business/tax"
          label={`${vat.period.short} 부가세`}
          value={vat.text}
          tone={vat.tone}
          last
        />
      </div>
    </section>
  );
}

function Row({
  href,
  label,
  value,
  tone,
  last,
}: {
  href: string;
  label: string;
  value: string;
  tone: string;
  last?: boolean;
}) {
  return (
    <Link
      href={href}
      className="tap flex items-center gap-3 px-5 py-3"
      style={{ borderTop: '1px solid var(--color-divider)', paddingBottom: last ? 14 : undefined }}
    >
      <span
        className="shrink-0"
        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
      >
        {label}
      </span>
      <span
        className="tnum min-w-0 flex-1 truncate text-right"
        style={{ color: tone, fontSize: 'var(--text-sm)', fontWeight: 700 }}
      >
        {value}
      </span>
      <ChevronRight size={16} color="var(--color-text-4)" className="shrink-0" />
    </Link>
  );
}

function Mini({ label, value }: { label: string; value: number }) {
  return (
    <div className="min-w-0">
      <p
        className="truncate"
        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 600 }}
      >
        {label}
      </p>
      <p
        className="tnum mt-0.5 truncate"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 800 }}
      >
        {value < 0 ? '−' : ''}
        {fmtShort(Math.abs(value))}
      </p>
    </div>
  );
}

/** The business ledger's home screen (사업 모드). */
export default function BusinessHome({ tx }: { tx: Transaction[] }) {
  return (
    <>
      <BusinessMoneyCard />

      <UpcomingRecurring />

      {/* The business screens, one tile each. */}
      <section className="grid grid-cols-5 gap-2 px-5 pb-3">
        <BizTile href="/business/pnl" icon={BarChart3} color="#8B5CF6" label="손익" />
        <BizTile href="/business/cashflow" icon={Coins} color="#10B981" label="현금흐름" />
        <BizTile href="/business/tax" icon={Receipt} color="#EF4444" label="세금" />
        <BizTile href="/reimburse" icon={ArrowLeftRight} color="#3182F6" label="대표 정산" />
        <BizTile href="/budget" icon={Gauge} color="#FF8A1F" label="예산" />
      </section>

      {/* Also where the business net worth is recorded each day. */}
      <section className="grid px-5 pb-3">
        <NetWorthCard />
      </section>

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
      className="tap flex flex-col items-center gap-1.5 rounded-2xl px-1 py-3"
      style={{ background: 'var(--color-card)' }}
    >
      <span
        aria-hidden
        className="flex h-9 w-9 items-center justify-center rounded-full"
        style={{ background: `${color}1f`, color }}
      >
        <Icon size={18} strokeWidth={2.2} />
      </span>
      <span
        className="max-w-full truncate"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xs)', fontWeight: 700 }}
      >
        {label}
      </span>
    </Link>
  );
}
