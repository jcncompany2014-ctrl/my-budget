'use client';

import {
  ArrowLeft,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crown,
  Download,
  Heart,
  NotebookPen,
  PiggyBank,
  Printer,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import { useMode } from '@/components/ModeProvider';
import { SkeletonHome } from '@/components/Skeleton';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import EmptyState from '@/components/ui/EmptyState';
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
  fontSize: 13,
  fontWeight: 700,
} as const;

function ClosingPage() {
  const param = useSearchParams().get('ym') ?? '';
  const router = useRouter();
  const toast = useToast();
  const { tx: allTx, ready } = useAllTransactions();
  const { mode } = useMode();
  const [now] = useState(() => new Date());
  // No month asked for (the old 이번 달 리포트 link): this month.
  const ym = param || monthKeyOf(now.getFullYear(), now.getMonth());
  const parsed = parseMonthKey(ym);
  const [more, setMore] = useState(false);

  const tx = useMemo(() => allTx.filter((t) => (t.scope ?? 'personal') === mode), [allTx, mode]);
  const data = useMemo(
    () => (parsed ? monthlyClosing(tx, parsed.year, parsed.month, now) : null),
    [tx, parsed?.year, parsed?.month, now],
  );

  if (!ready) return <SkeletonHome />;

  const back = (
    <button
      type="button"
      onClick={() => router.back()}
      className="tap flex h-10 w-10 items-center justify-center rounded-full print:hidden"
      aria-label="뒤로"
    >
      <ArrowLeft size={20} strokeWidth={2.4} color="var(--color-text-1)" />
    </button>
  );

  if (!parsed || !data) {
    return (
      <>
        <TopBar title="월말 결산" left={back} />
        <div className="px-5 pt-4">
          <EmptyState icon={NotebookPen} iconColor="#94A3B8" title="잘못된 월이에요" />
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
        className="tap flex items-center gap-1 rounded-full px-3 py-2"
        style={navPill}
      >
        <ChevronLeft size={16} strokeWidth={2.4} />
        {new Date(year, month - 1, 1).getMonth() + 1}월 결산
      </Link>
      {!isFutureNext && (
        <Link
          href={`/reports/closing?ym=${monthKeyOf(year, month + 1)}`}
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
      <TopBar title={`${year}년 ${label} 결산`} left={back} right={right} />

      {mode === 'personal' && <MoneyFrame ym={ym} now={now} />}

      {data.txCount === 0 ? (
        <div className="px-5 pt-2">
          <EmptyState
            icon={NotebookPen}
            iconColor="#94A3B8"
            title={asOf ? `${label} ${asOf}일까지 기록이 없어요` : `${label}엔 기록이 없어요`}
          />
        </div>
      ) : (
        <>
          {/* Hero — printed too, colours kept */}
          <section className="px-5 pb-3">
            <div
              className="print-exact relative overflow-hidden rounded-3xl px-5 py-6 text-white"
              style={{
                background: positive
                  ? 'linear-gradient(135deg, var(--color-primary-grad-from) 0%, var(--color-primary-grad-to) 100%)'
                  : 'linear-gradient(135deg, #F04452 0%, #C71F2D 100%)',
                boxShadow: '0 6px 24px rgba(0,0,0,0.16)',
              }}
            >
              <div className="relative">
                <div className="flex items-center justify-between">
                  <p
                    style={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.04em', opacity: 0.9 }}
                  >
                    {label}
                    {asOf ? ` ${asOf}일까지` : ''} {mode === 'business' ? '영업이익' : '순수익'}
                    {thin ? ` · ${logged}` : ''}
                  </p>
                  {data.savingsRate !== null && !thin && (
                    <span
                      className="tnum inline-flex items-center gap-1 rounded-full px-2.5 py-1"
                      style={{
                        background: 'rgba(255,255,255,0.22)',
                        fontSize: 11,
                        fontWeight: 800,
                      }}
                    >
                      <PiggyBank size={12} strokeWidth={2.6} />
                      {mode === 'business' ? '이익률' : '저축률'}{' '}
                      {Math.round(Math.max(-999, data.savingsRate * 100))}%
                    </span>
                  )}
                </div>
                <p
                  className="tnum mt-2"
                  style={{
                    fontSize: 30,
                    fontWeight: 900,
                    letterSpacing: '-0.03em',
                    lineHeight: 1.15,
                  }}
                >
                  {positive ? '+' : '−'}
                  {fmt(data.net)}원
                </p>
                <div className="mt-5 grid grid-cols-2 gap-3">
                  <div>
                    <p style={{ fontSize: 11, fontWeight: 700, opacity: 0.8 }}>
                      {mode === 'business' ? '매출' : '들어온 돈'}
                    </p>
                    <p className="tnum" style={{ fontSize: 15, fontWeight: 800 }}>
                      {/* 매출 less sales given back can fall below zero. */}
                      {data.income < 0 ? '−' : '+'}
                      {fmt(data.income)}원
                    </p>
                  </div>
                  <div className="text-right">
                    <p style={{ fontSize: 11, fontWeight: 700, opacity: 0.8 }}>
                      {mode === 'business' ? '비용' : '지출'}
                    </p>
                    <p className="tnum" style={{ fontSize: 15, fontWeight: 800 }}>
                      −{fmt(data.expense)}원
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Stat tiles */}
          <section className="grid grid-cols-2 gap-2.5 px-5 pb-3">
            <Tile label="기록한 날" value={`${data.loggedDays}일`} sub={`${elapsed}일 중`} />
            <Tile
              label="무지출 데이"
              value={thin ? '—' : `${data.noSpendDays}일`}
              sub={thin ? logged : '지출 0원인 날'}
            />
            <Tile label="하루 평균" value={`${fmtShort(data.avgDailySpend)}원`} sub="지출 기준" />
            <Tile
              label={`${prevWord} 대비`}
              value={
                data.expenseDeltaPct === null
                  ? '—'
                  : `${data.expenseDeltaPct > 0 ? '+' : ''}${data.expenseDeltaPct}%`
              }
              sub={
                data.prevExpense > 0
                  ? `지난 달${asOf ? ` ${asOf}일까지` : ''} ${fmtShort(data.prevExpense)}원`
                  : '비교할 기록 없음'
              }
            />
          </section>

          {/* Top categories */}
          {data.topCategories.length > 0 && (
            <section className="px-5 pb-3">
              <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
                <SectionLabel>가장 많이 쓴 카테고리</SectionLabel>
                <div className="mt-3 space-y-3">
                  {data.topCategories.map((c, i) => (
                    <div key={c.cat} className="flex items-center gap-3">
                      <span
                        className="tnum flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                        style={{
                          background: i === 0 ? 'var(--color-text-1)' : 'var(--color-gray-150)',
                          color: i === 0 ? 'var(--color-card)' : 'var(--color-text-2)',
                          fontSize: 10,
                          fontWeight: 800,
                        }}
                      >
                        {i + 1}
                      </span>
                      <CategoryIcon catId={c.cat} size={36} />
                      <div className="min-w-0 flex-1">
                        <p style={{ color: 'var(--color-text-1)', fontSize: 14, fontWeight: 700 }}>
                          {CATEGORIES[c.cat]?.name ?? c.cat}
                        </p>
                        <p
                          className="tnum"
                          style={{ color: 'var(--color-text-3)', fontSize: 11, fontWeight: 600 }}
                        >
                          {data.expense > 0 ? Math.round((c.amount / data.expense) * 100) : 0}% ·{' '}
                          {c.deltaPct === null
                            ? `${prevWord} 없음`
                            : `${prevWord} ${fmtShort(c.prevAmount)}원`}
                        </p>
                      </div>
                      <div className="text-right">
                        <p
                          className="tnum"
                          style={{ color: 'var(--color-text-1)', fontSize: 14, fontWeight: 800 }}
                        >
                          {fmt(c.amount)}원
                        </p>
                        {c.deltaPct === 0 && (
                          <p
                            style={{ color: 'var(--color-text-3)', fontSize: 11, fontWeight: 700 }}
                          >
                            {asOf ? '지난 달 이맘때와 같음' : '지난 달과 같음'}
                          </p>
                        )}
                        {c.deltaPct !== null && c.deltaPct !== 0 && (
                          <p
                            className="tnum inline-flex items-center gap-0.5"
                            style={{ color: 'var(--color-text-2)', fontSize: 11, fontWeight: 800 }}
                          >
                            {c.deltaPct > 0 ? (
                              <TrendingUp size={11} strokeWidth={2.6} />
                            ) : (
                              <TrendingDown size={11} strokeWidth={2.6} />
                            )}
                            {Math.abs(c.deltaPct)}%
                          </p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}

          {/* Trivia — folded */}
          {(data.biggest || data.favoriteMerchant || data.peakWeekday) && (
            <section className="px-5 pb-3 print:hidden">
              <div className="rounded-2xl" style={{ background: 'var(--color-card)' }}>
                <button
                  type="button"
                  onClick={() => setMore((m) => !m)}
                  className="tap flex w-full items-center justify-between px-4 py-3.5"
                  aria-expanded={more}
                >
                  <SectionLabel>더 보기</SectionLabel>
                  <ChevronDown
                    size={16}
                    strokeWidth={2.4}
                    color="var(--color-text-3)"
                    style={{ transform: more ? 'rotate(180deg)' : 'none' }}
                  />
                </button>
                {more && (
                  <div className="space-y-3 px-4 pb-4">
                    {data.biggest && (
                      <Highlight
                        icon={<Crown size={16} strokeWidth={2.4} />}
                        color="#F59E0B"
                        title="가장 큰 지출"
                        href={`/merchant?name=${encodeURIComponent(data.biggest.merchant.trim())}`}
                      >
                        <b>{data.biggest.merchant}</b> {fmt(data.biggest.amount)}원 ·{' '}
                        {new Date(data.biggest.date).getMonth() + 1}월{' '}
                        {new Date(data.biggest.date).getDate()}일
                      </Highlight>
                    )}
                    {data.favoriteMerchant && data.favoriteMerchant.visits >= 2 && (
                      <Highlight
                        icon={<Heart size={16} strokeWidth={2.4} />}
                        color="#EC4899"
                        title="자주 간 곳"
                        href={`/merchant?name=${encodeURIComponent(data.favoriteMerchant.merchant)}`}
                      >
                        <b>{data.favoriteMerchant.merchant}</b> {data.favoriteMerchant.visits}번 ·{' '}
                        {fmt(data.favoriteMerchant.total)}원
                      </Highlight>
                    )}
                    {data.peakWeekday && (
                      <Highlight
                        icon={<CalendarDays size={16} strokeWidth={2.4} />}
                        color="#3182F6"
                        title="많이 쓴 요일"
                      >
                        <b>{data.peakWeekday.label}요일</b> · 하루 평균 {fmt(data.peakWeekday.avg)}
                        원
                      </Highlight>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}
        </>
      )}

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
      <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
        <div className="mb-3 flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <SectionLabel>골격 점검</SectionLabel>
            <p
              className="tnum"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', marginTop: 2 }}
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
              fontWeight: 800,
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
                fontWeight: 800,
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
                  fontWeight: 700,
                }}
              >
                {r.label}
              </p>
              <p
                className="tnum truncate"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 800,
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

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p
      style={{
        color: 'var(--color-text-3)',
        fontSize: 11,
        fontWeight: 800,
        letterSpacing: '0.04em',
      }}
    >
      {children}
    </p>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-2xl px-4 py-3.5" style={{ background: 'var(--color-card)' }}>
      <p style={{ color: 'var(--color-text-3)', fontSize: 11, fontWeight: 700 }}>{label}</p>
      <p
        className="tnum mt-1"
        style={{
          color: 'var(--color-text-1)',
          fontSize: 20,
          fontWeight: 900,
          letterSpacing: '-0.02em',
        }}
      >
        {value}
      </p>
      <p className="tnum" style={{ color: 'var(--color-text-3)', fontSize: 10, fontWeight: 600 }}>
        {sub}
      </p>
    </div>
  );
}

function Highlight({
  icon,
  color,
  title,
  href,
  children,
}: {
  icon: React.ReactNode;
  color: string;
  title: string;
  href?: string;
  children: React.ReactNode;
}) {
  const body = (
    <>
      <span
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
        style={{ background: `${color}1f`, color }}
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p style={{ color: 'var(--color-text-3)', fontSize: 11, fontWeight: 700 }}>{title}</p>
        <p
          className="tnum truncate"
          style={{ color: 'var(--color-text-1)', fontSize: 13, fontWeight: 600 }}
        >
          {children}
        </p>
      </div>
      {href && <ChevronRight size={16} strokeWidth={2.4} color="var(--color-text-4)" />}
    </>
  );
  return href ? (
    <Link href={href} className="tap flex items-center gap-3">
      {body}
    </Link>
  ) : (
    <div className="flex items-center gap-3">{body}</div>
  );
}
