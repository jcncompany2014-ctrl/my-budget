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
import { fmt, fmtShort } from '@/lib/format';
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
        vatCardCredit: profile.vatCardCredit,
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

/** 사업 통장 as the one big figure, against the 여유비, and where it is heading. */
export function BufferSummary({
  forecast,
  buffer,
  title = '사업 통장',
}: {
  forecast: BusinessForecast;
  buffer: number;
  title?: string;
}) {
  const none = forecast.accounts.length === 0;
  const start = forecast.start;
  const pct = buffer > 0 ? (start / buffer) * 100 : null;
  const short = buffer > 0 && start < buffer;
  const line = none ? null : dipLine(forecast, buffer);
  return (
    <div>
      <p style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>
        {title}
      </p>
      <p
        className="tnum mt-0.5 flex items-baseline"
        style={{
          color: !none && start < 0 ? 'var(--color-danger-ink)' : 'var(--color-text-1)',
          fontSize: 'var(--text-3xl)',
          fontWeight: 700,
          letterSpacing: '-0.035em',
          lineHeight: 1.2,
        }}
      >
        {none ? '—' : `${start < 0 ? '−' : ''}${fmt(start)}`}
        {!none && (
          <span className="ml-0.5" style={{ fontSize: 'var(--text-xl)', letterSpacing: 0 }}>
            원
          </span>
        )}
      </p>
      {none && (
        <p
          className="mt-1"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
        >
          사업 계좌 없음
        </p>
      )}
      {pct !== null && !none && (
        <>
          <div
            className="mt-4 h-2.5 overflow-hidden rounded-full"
            style={{ background: 'var(--color-gray-150)' }}
          >
            <div
              className="h-full rounded-full"
              style={{
                width: `${Math.max(0, Math.min(100, pct))}%`,
                background: short ? 'var(--color-warn)' : 'var(--color-primary)',
              }}
            />
          </div>
          <p
            className="tnum mt-2 flex justify-between gap-3"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
          >
            <span
              style={{
                color: short ? 'var(--color-warn-ink)' : 'var(--color-primary-ink)',
                fontWeight: 600,
              }}
            >
              {short
                ? `여유비까지 ${fmtShort(buffer - start)} 부족`
                : `여유비보다 ${fmtShort(start - buffer)} 많아요`}
            </span>
            <span>여유비 {fmtShort(buffer)}</span>
          </p>
        </>
      )}
      {line && (
        <p
          className="tnum mt-3 flex items-start gap-2 rounded-xl px-3.5 py-2.5"
          style={{
            background: line.danger ? 'var(--color-danger-soft)' : 'var(--color-gray-100)',
            color: line.danger ? 'var(--color-danger-ink)' : 'var(--color-text-2)',
            fontSize: 'var(--text-xs)',
            fontWeight: 600,
            lineHeight: 1.45,
          }}
        >
          {line.danger && (
            <AlertTriangle size={15} strokeWidth={2.2} className="mt-px shrink-0" aria-hidden />
          )}
          <span className="min-w-0">{line.text}</span>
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
      ? { text: `납부 면제 · 환급 ${fmtShort(-est.payable)}`, tone: 'var(--color-primary-ink)' }
      : { text: '납부 면제 (간이)', tone: 'var(--color-text-2)' };
  }
  if (est.payable < 0)
    return { text: `환급 예상 ${fmtShort(-est.payable)}`, tone: 'var(--color-primary-ink)' };
  if (est.payable > 0) {
    const left = est.payable - est.paid;
    if (left <= 0) return { text: '납부 완료', tone: 'var(--color-text-3)' };
    return { text: `납부 예상 ${fmtShort(left)} · ${due}`, tone: 'var(--color-text-1)' };
  }
  const none = est.sales === 0 && est.purchases === 0 && est.raw === 0;
  return { text: `${none ? '기록 없음' : '납부 0원'} · ${due}`, tone: 'var(--color-text-2)' };
};

/** The top of the business home: the account against its 여유비, then this month, what is owed and what is next. */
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
      cardCredit: profile.vatCardCredit,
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
          text: `${what} ${mmdd(localDayKey(due.date))} · 약 ${fmtShort(pay)}`,
          known: true,
        };
      }),
    [loans, owed.loan, day],
  );
  const next = forecast.events.find((e) => e.amount < 0);
  const cost = month.cogs + month.fixed + month.variable;

  return (
    <>
      <section className="px-5 pb-3">
        <Link
          href="/business/cashflow"
          className="tap block rounded-2xl p-5"
          style={{ background: 'var(--color-card)' }}
        >
          <BufferSummary forecast={forecast} buffer={buffer} />
        </Link>
      </section>

      <section className="px-5 pb-3">
        <div className="rounded-2xl pb-2 pt-4" style={{ background: 'var(--color-card)' }}>
          <Link href="/business/pnl" className="tap block px-5 pb-3">
            <span className="flex items-center justify-between">
              <span
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-lg)',
                  fontWeight: 700,
                }}
              >
                이번 달
              </span>
              <ChevronRight size={16} strokeWidth={2.2} color="var(--color-text-3)" aria-hidden />
            </span>
            <span className="mt-3 grid grid-cols-3 gap-2">
              <Mini label="매출" value={month.revenue} />
              <Mini label="비용" value={cost} />
              <Mini label="대표 인출" value={month.ownerDraw} />
            </span>
          </Link>

          <div className="pt-2" style={{ borderTop: '1px solid var(--color-divider)' }}>
            <Row
              href="/reimburse"
              label={owed.total < 0 ? '대표에게 받을 돈' : '대표에게 갚을 돈'}
              value={owed.total !== 0 ? fmtShort(Math.abs(owed.total)) : '없음'}
              tone={owed.total !== 0 ? 'var(--color-text-1)' : 'var(--color-text-3)'}
            />
            <Row
              href="/business/cashflow"
              label="다음 나갈 돈"
              sub={next?.name}
              value={next ? `${mmdd(next.date)} · ${fmtShort(-next.amount)}` : '없음'}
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
            />
          </div>
        </div>
      </section>
    </>
  );
}

function Row({
  href,
  label,
  sub,
  value,
  tone,
}: {
  href: string;
  label: string;
  /** What it is about, under the label. */
  sub?: string;
  value: string;
  tone: string;
}) {
  return (
    <Link href={href} className="tap flex min-h-11 items-center gap-3 px-5 py-2">
      <span className="min-w-0 flex-1">
        <span
          className="block"
          style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
        >
          {label}
        </span>
        {sub && (
          <span
            className="block"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
          >
            {sub}
          </span>
        )}
      </span>
      <span
        className="tnum shrink-0 text-right"
        style={{ color: tone, fontSize: 'var(--text-sm)', fontWeight: 600 }}
      >
        {value}
      </span>
    </Link>
  );
}

function Mini({ label, value }: { label: string; value: number }) {
  return (
    <span className="block min-w-0">
      <span
        className="block truncate"
        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
      >
        {label}
      </span>
      <span
        className="tnum mt-0.5 block truncate"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}
      >
        {value < 0 ? '−' : ''}
        {fmtShort(Math.abs(value))}
      </span>
    </span>
  );
}

const SCREENS: { href: string; icon: LucideIcon; label: string }[] = [
  { href: '/business/pnl', icon: BarChart3, label: '손익' },
  { href: '/business/cashflow', icon: Coins, label: '현금흐름' },
  { href: '/business/tax', icon: Receipt, label: '세금' },
  { href: '/reimburse', icon: ArrowLeftRight, label: '대표 정산' },
  { href: '/budget', icon: Gauge, label: '예산' },
];

/** The business ledger's home screen (사업 모드). */
export default function BusinessHome({ tx }: { tx: Transaction[] }) {
  return (
    <>
      <BusinessMoneyCard />

      {/* The business screens, in one quiet row. */}
      <section className="px-5 pb-3">
        <nav
          className="grid grid-cols-5 rounded-2xl px-1.5 py-2"
          style={{ background: 'var(--color-card)' }}
        >
          {SCREENS.map(({ href, icon: Icon, label }) => (
            <Link key={href} href={href} className="tap flex flex-col items-center gap-1.5 py-2.5">
              <Icon size={22} strokeWidth={2} color="var(--color-text-2)" aria-hidden />
              <span
                className="max-w-full truncate"
                style={{
                  color: 'var(--color-text-2)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 500,
                }}
              >
                {label}
              </span>
            </Link>
          ))}
        </nav>
      </section>

      <UpcomingRecurring />

      {/* Also where the business net worth is recorded each day. */}
      <section className="px-5 pb-3">
        <NetWorthCard />
      </section>

      <RecentTransactions tx={tx} businessLabel />
    </>
  );
}
