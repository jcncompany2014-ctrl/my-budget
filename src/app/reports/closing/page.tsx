'use client';

import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Crown,
  Download,
  Heart,
  NotebookPen,
  Printer,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import { useMode } from '@/components/ModeProvider';
import { SkeletonHome } from '@/components/Skeleton';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import CardTitle from '@/components/ui/CardTitle';
import EmptyState from '@/components/ui/EmptyState';
import Hero from '@/components/ui/Hero';
import { findAccount, useAllAccounts } from '@/lib/accounts';
import { isThinMonth, useLedgerBudgets } from '@/lib/budgets';
import { CATEGORIES } from '@/lib/categories';
import { monthKeyOf, monthlyClosing, parseMonthKey, rowsOfMonth } from '@/lib/closing';
import { downloadCSV, transactionsToCSV } from '@/lib/csv';
import { fmt, fmtShort } from '@/lib/format';
import { monthKeyOffset } from '@/lib/ledger-index';
import {
  buildMoneySnapshot,
  checkFor,
  frozenSnapshot,
  isDone,
  type MoneySnapshot,
  summaryRows,
  useMoneyChecks,
} from '@/lib/money-check';
import { useNetWorthHistory } from '@/lib/net-worth-history';
import { usePrinciples } from '@/lib/principles';
import { fxRateToKRW } from '@/lib/quotes';
import { useAllRecurring } from '@/lib/recurring';
import { moneyCheckMarkdown } from '@/lib/report-markdown';
import { useAllTransactions } from '@/lib/storage';

export default function ClosingPageWrap() {
  return (
    <Suspense fallback={null}>
      <ClosingPage />
    </Suspense>
  );
}

const navPill = {
  background: 'var(--color-card)',
  color: 'var(--color-text-2)',
  fontSize: 'var(--text-sm)',
  fontWeight: 600,
} as const;

function ClosingPage() {
  const param = useSearchParams().get('ym') ?? '';
  const toast = useToast();
  const { tx: allTx, ready } = useAllTransactions();
  const { mode } = useMode();
  const [now] = useState(() => new Date());
  // No month asked for (the old 이번 달 리포트 link): this month.
  const ym = param || monthKeyOf(now.getFullYear(), now.getMonth());
  const parsed = parseMonthKey(ym);

  const tx = useMemo(() => allTx.filter((t) => (t.scope ?? 'personal') === mode), [allTx, mode]);
  const data = useMemo(
    () => (parsed ? monthlyClosing(tx, parsed.year, parsed.month, now) : null),
    [tx, parsed?.year, parsed?.month, now],
  );

  if (!ready) return <SkeletonHome />;

  if (!parsed || !data) {
    return (
      <>
        <TopBar title="월말 결산" back />
        <div className="px-5 pt-4">
          <EmptyState icon={NotebookPen} title="잘못된 월이에요" />
        </div>
      </>
    );
  }

  const { year, month } = parsed;
  const isFutureNext = new Date(year, month + 1, 1) > now;
  const label = `${month + 1}월`;
  const positive = data.net >= 0;
  // The month still running reads 'N일까지', compared with last month up to the same day.
  const asOf = data.asOfDay;
  const elapsed = asOf ?? data.daysInMonth;
  // Card capture off for most of the month: its rate and quiet days say nothing (personal only —
  // a business records on its own rhythm).
  const thin = mode === 'personal' && isThinMonth(data.loggedDays, elapsed);
  const logged = `${data.loggedDays}/${elapsed}일 기록`;
  const prevWord = asOf ? '지난 달 이맘때' : '지난 달';

  const exportCsv = async () => {
    const rows = rowsOfMonth(tx, ym);
    const accById: Record<string, { name: string }> = {};
    for (const t of rows) {
      const a = accById[t.acc] ? null : findAccount(t.acc);
      if (a) accById[t.acc] = { name: a.name };
    }
    const csv = transactionsToCSV(rows, accById);
    const name = `가계부-${mode === 'business' ? '사업' : '개인'}-${ym}.csv`;
    if (await downloadCSV(name, csv)) toast.show('CSV로 내보냈어요', 'success');
  };

  const right = (
    <div className="flex items-center print:hidden">
      <button
        type="button"
        onClick={exportCsv}
        className="tap flex h-10 w-10 items-center justify-center rounded-full"
        aria-label="CSV 내보내기"
      >
        <Download size={19} strokeWidth={2.2} color="var(--color-text-2)" />
      </button>
      <button
        type="button"
        onClick={() => window.print()}
        className="tap flex h-10 w-10 items-center justify-center rounded-full"
        aria-label="PDF 인쇄"
      >
        <Printer size={19} strokeWidth={2.2} color="var(--color-text-2)" />
      </button>
    </div>
  );

  const nav = (
    <div className="flex items-center justify-between px-5 pb-10 pt-2 print:hidden">
      <Link
        href={`/reports/closing?ym=${monthKeyOf(year, month - 1)}`}
        replace
        className="tap flex items-center gap-1 rounded-full px-3 py-2"
        style={navPill}
      >
        <ChevronLeft size={16} strokeWidth={2.4} />
        {new Date(year, month - 1, 1).getMonth() + 1}월 결산
      </Link>
      {!isFutureNext && (
        <Link
          href={`/reports/closing?ym=${monthKeyOf(year, month + 1)}`}
          replace
          className="tap flex items-center gap-1 rounded-full px-3 py-2"
          style={navPill}
        >
          {new Date(year, month + 1, 1).getMonth() + 1}월 결산
          <ChevronRight size={16} strokeWidth={2.4} />
        </Link>
      )}
    </div>
  );

  return (
    <>
      <TopBar title={`${year}년 ${label} 결산`} back right={right} />

      {data.txCount === 0 ? (
        <div className="px-5 pt-2">
          <EmptyState
            icon={NotebookPen}
            title={asOf ? `${label} ${asOf}일까지 기록이 없어요` : `${label}엔 기록이 없어요`}
          />
        </div>
      ) : (
        <>
          <Hero
            label={
              <>
                {label}
                {asOf ? ` ${asOf}일까지` : ''} {mode === 'business' ? '영업이익' : '순수익'}
                {thin ? ` · ${logged}` : ''}
              </>
            }
            tag={
              data.savingsRate !== null && !thin
                ? `${mode === 'business' ? '이익률' : '저축률'} ${Math.round(Math.max(-999, data.savingsRate * 100))}%`
                : undefined
            }
            value={`${positive ? '' : '−'}${fmt(data.net)}`}
            tone={positive ? 'ink' : 'danger'}
            stats={[
              {
                label: mode === 'business' ? '매출' : '들어온 돈',
                // 매출 less sales given back can fall below zero.
                value: `${data.income < 0 ? '−' : ''}${fmt(data.income)}원`,
              },
              {
                label: mode === 'business' ? '비용' : '지출',
                value: `${fmt(data.expense)}원`,
              },
            ]}
          />

          {/* The month in four figures */}
          <section className="px-5 pb-3">
            <div
              className="grid grid-cols-2 gap-x-3 gap-y-5 rounded-2xl p-5"
              style={{ background: 'var(--color-card)' }}
            >
              <Tile
                label="하루 평균"
                value={`${fmtShort(data.avgDailySpend)}원`}
                sub={`${data.loggedDays}일 기록 · ${elapsed}일 중`}
              />
              <Tile
                label={`${prevWord}보다`}
                value={
                  data.expenseDeltaPct === null
                    ? '—'
                    : data.expenseDeltaPct === 0
                      ? '같음'
                      : `${Math.abs(data.expenseDeltaPct)}% ${data.expenseDeltaPct > 0 ? '더 씀' : '덜 씀'}`
                }
                sub={
                  data.prevExpense > 0
                    ? `지난 달${asOf ? ` ${asOf}일까지` : ''} ${fmtShort(data.prevExpense)}원`
                    : '비교할 기록 없음'
                }
              />
              <Tile
                label="돈 안 쓴 날"
                value={thin ? '—' : `${data.noSpendDays}일`}
                sub={thin ? logged : '지출 0원'}
              />
              {data.peakWeekday && (
                <Tile
                  label="많이 쓴 요일"
                  value={`${data.peakWeekday.label}요일`}
                  sub={`하루 평균 ${fmtShort(data.peakWeekday.avg)}원`}
                />
              )}
            </div>
          </section>

          {/* Top categories */}
          {data.topCategories.length > 0 && (
            <section className="px-5 pb-3">
              <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
                <CardTitle className="mb-4" right={`${prevWord} 비교`}>
                  많이 쓴 카테고리
                </CardTitle>
                <div className="space-y-4">
                  {data.topCategories.map((c) => (
                    <div key={c.cat} className="flex items-center gap-3">
                      <CategoryIcon catId={c.cat} size={40} />
                      <div className="min-w-0 flex-1">
                        <p
                          className="truncate"
                          style={{
                            color: 'var(--color-text-1)',
                            fontSize: 'var(--text-base)',
                            fontWeight: 500,
                          }}
                        >
                          {CATEGORIES[c.cat]?.name ?? c.cat}
                        </p>
                        <p
                          className="tnum"
                          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
                        >
                          지출의{' '}
                          {data.expense > 0 ? Math.round((c.amount / data.expense) * 100) : 0}%
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p
                          className="tnum"
                          style={{
                            color: 'var(--color-text-1)',
                            fontSize: 'var(--text-base)',
                            fontWeight: 600,
                          }}
                        >
                          {fmt(c.amount)}원
                        </p>
                        <p
                          className="tnum"
                          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
                        >
                          {c.deltaPct === null
                            ? '처음'
                            : c.amount === c.prevAmount
                              ? '같음'
                              : `${fmtShort(Math.abs(c.amount - c.prevAmount))} ${
                                  c.amount > c.prevAmount ? '더 씀' : '덜 씀'
                                }`}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}

          {/* The largest payment and the usual shop */}
          {(data.biggest || (data.favoriteMerchant && data.favoriteMerchant.visits >= 2)) && (
            <section className="px-5 pb-3 print:hidden">
              <div
                className="space-y-4 rounded-2xl p-5"
                style={{ background: 'var(--color-card)' }}
              >
                {data.biggest && (
                  <Highlight
                    icon={<Crown size={20} strokeWidth={2} />}
                    title={`가장 큰 지출 · ${new Date(data.biggest.date).getMonth() + 1}월 ${new Date(
                      data.biggest.date,
                    ).getDate()}일`}
                    value={`${fmt(data.biggest.amount)}원`}
                    href={`/merchant?name=${encodeURIComponent(data.biggest.merchant.trim())}`}
                  >
                    {data.biggest.merchant}
                  </Highlight>
                )}
                {data.favoriteMerchant && data.favoriteMerchant.visits >= 2 && (
                  <Highlight
                    icon={<Heart size={20} strokeWidth={2} />}
                    title={`자주 간 곳 · ${data.favoriteMerchant.visits}번`}
                    value={`${fmt(data.favoriteMerchant.total)}원`}
                    href={`/merchant?name=${encodeURIComponent(data.favoriteMerchant.merchant)}`}
                  >
                    {data.favoriteMerchant.merchant}
                  </Highlight>
                )}
              </div>
            </section>
          )}
        </>
      )}

      {mode === 'personal' && <MoneyFrame ym={ym} now={now} />}

      {nav}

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

/**
 * 골격 점검: the month's 돈 점검 figures — frozen when the check was done (or
 * written automatically) after the month ended, otherwise computed now.
 */
function MoneyFrame({ ym, now }: { ym: string; now: Date }) {
  const toast = useToast();
  const { tx } = useAllTransactions();
  const { accounts } = useAllAccounts();
  const { items: recurring } = useAllRecurring();
  const { budgets } = useLedgerBudgets('personal');
  const { value: principles } = usePrinciples();
  const { value: history } = useNetWorthHistory();
  const { items: checks } = useMoneyChecks();
  const record = checkFor(checks, ym);
  // A record saved before the month was over holds part of it: not this month's figures.
  const frozen = frozenSnapshot(record);
  const live = useMemo<MoneySnapshot | null>(
    () =>
      frozen
        ? null
        : buildMoneySnapshot({
            ym,
            now,
            tx,
            accounts,
            recurring,
            budgets,
            principles,
            history,
            usdKrw: fxRateToKRW('USD'),
          }),
    [frozen, ym, now, tx, accounts, recurring, budgets, principles, history],
  );
  const snap = frozen ?? live;
  if (!snap) return null;
  const rows = summaryRows(snap);
  const done = isDone(record);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(moneyCheckMarkdown(snap, record ?? null));
      toast.show('복사했어요', 'success');
    } catch {
      toast.show('복사하지 못했어요', 'error');
    }
  };

  return (
    <section className="px-5 pb-3 pt-1">
      <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
        <div className="mb-4 flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <CardTitle className="">골격 점검</CardTitle>
            <p
              className="tnum mt-0.5"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
            >
              {frozen ? (done ? '점검 때 숫자' : '자동 기록 숫자') : '지금 숫자'}
            </p>
          </div>
          <button
            type="button"
            onClick={copy}
            className="tap flex items-center gap-1 rounded-full px-3 py-1.5 print:hidden"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-xs)',
              fontWeight: 700,
            }}
          >
            <Copy size={12} strokeWidth={2.6} />
            요약 복사
          </button>
          {/* Only last month is checked from here: the month running is not over, and an
              older one has no balances of its own left to confirm. */}
          {!done && ym === monthKeyOffset(-1, now) && (
            <Link
              href={`/check?ym=${ym}`}
              className="tap rounded-full px-3 py-1.5 print:hidden"
              style={{
                background: 'var(--color-primary)',
                color: '#fff',
                fontSize: 'var(--text-xs)',
                fontWeight: 700,
              }}
            >
              점검
            </Link>
          )}
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-3">
          {rows.map((r) => (
            <div key={r.key} className="min-w-0">
              <p
                style={{
                  color: 'var(--color-text-3)',
                  fontSize: 'var(--text-xxs)',
                  fontWeight: 600,
                }}
              >
                {r.label}
              </p>
              <p
                className="tnum truncate"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 700,
                }}
              >
                {r.value}
              </p>
              {r.sub && (
                <p
                  className="tnum truncate"
                  style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                >
                  {r.sub}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="min-w-0">
      <p style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>
        {label}
      </p>
      <p
        className="tnum mt-0.5 truncate"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}
      >
        {value}
      </p>
      <p
        className="tnum truncate"
        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
      >
        {sub}
      </p>
    </div>
  );
}

function Highlight({
  icon,
  title,
  value,
  href,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  value: string;
  href: string;
  children: React.ReactNode;
}) {
  return (
    <Link href={href} className="tap flex items-center gap-3">
      <span
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
        style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-2)' }}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span
          className="tnum block truncate"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
        >
          {title}
        </span>
        <span
          className="block truncate"
          style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 500 }}
        >
          {children}
        </span>
      </span>
      <span
        className="tnum shrink-0"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 600 }}
      >
        {value}
      </span>
    </Link>
  );
}
