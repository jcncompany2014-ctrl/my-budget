'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useMemo } from 'react';
import MonthLine from '@/components/home/MonthLine';
import { useAllAccounts } from '@/lib/accounts';
import { useLedgerBudgets } from '@/lib/budgets';
import { useAllCreditLines } from '@/lib/credit-lines';
import { todayKey } from '@/lib/dates';
import { fmtShort } from '@/lib/format';
import { useInvestments } from '@/lib/investments';
import { useLoans } from '@/lib/loans';
import {
  computeSkeleton,
  type SkeletonRow,
  type SkeletonTone,
  scanLedger,
} from '@/lib/money-skeleton';
import { computeNetWorth } from '@/lib/net-worth';
import { useNetWorthHistory, useRecordNetWorth } from '@/lib/net-worth-history';
import { usePrinciples } from '@/lib/principles';
import { FX_IDS, fxRateToKRW, type QuoteId, useQuotes } from '@/lib/quotes';
import { useAllRecurring } from '@/lib/recurring';
import { presetSearch } from '@/lib/search-view';
import { useAllTransactions } from '@/lib/storage';

const WARN = '#B45309';

const toneColor = (tone: SkeletonTone) =>
  tone === 'warn' ? WARN : tone === 'ok' ? 'var(--color-primary)' : 'var(--color-text-1)';

/**
 * 돈의 골격: the user's money rules measured against the ledger, with the
 * personal net worth on top. The only part of home that follows live quotes
 * (investment accounts move with them), so price ticks redraw this card and
 * nothing else. Also where the day's personal net worth is recorded.
 */
export default function SkeletonCard() {
  const { tx } = useAllTransactions();
  const { accounts, ready: accountsReady } = useAllAccounts();
  const { items: recurring } = useAllRecurring();
  const { items: loans, ready: loansReady } = useLoans();
  const { items: investments, ready: investmentsReady } = useInvestments();
  const { items: creditLines, ready: creditLinesReady } = useAllCreditLines();
  const { value: principles } = usePrinciples();
  // The personal plan, as the 돈 점검 reads it, whichever ledger is on screen.
  const { budgets } = useLedgerBudgets('personal');
  const { value: history } = useNetWorthHistory();
  const day = todayKey();
  // One Date per day: a fresh one every render would defeat the memo below.
  const today = useMemo(() => new Date(), [day]);

  const mine = useMemo(
    () => ({
      accounts: accounts.filter((a) => a.scope === 'personal'),
      investments: investments.filter((i) => i.scope === 'personal'),
      loans: loans.filter((l) => l.scope === 'personal'),
      creditLines: creditLines.filter((l) => l.scope === 'personal'),
    }),
    [accounts, investments, loans, creditLines],
  );
  const liveIds = useMemo<QuoteId[]>(() => {
    const ids = new Set<QuoteId>(FX_IDS);
    for (const i of mine.investments) if (i.autoQuote && i.quoteId) ids.add(i.quoteId as QuoteId);
    return Array.from(ids);
  }, [mine.investments]);
  const { quotes } = useQuotes(liveIds);

  const nw = computeNetWorth({
    accounts: mine.accounts,
    investments: mine.investments,
    loans: mine.loans,
    creditLines: mine.creditLines,
    quotes,
    // Cached per ledger array and day — the same pass the skeleton reads.
    owedToMe: scanLedger(tx, today).reimburseDue,
  });
  const debt = nw.loanDebt + nw.creditLineUsed - nw.cardDebt;
  const empty = mine.accounts.length === 0 && mine.investments.length === 0 && debt === 0;
  // Home is where the app opens, so this is where the day's value is kept —
  // never one worked out while a holding's exchange rate is missing.
  useRecordNetWorth(
    'personal',
    nw.net,
    accountsReady &&
      investmentsReady &&
      loansReady &&
      creditLinesReady &&
      !empty &&
      nw.fxWaiting === 0,
  );

  // The investment accounts' live values as one key: a tick that moves none of them recomputes nothing.
  const invKey = mine.accounts
    .filter((a) => a.type === 'investment')
    .map((a) => nw.accountValue(a))
    .join('|');
  const skeleton = useMemo(
    () =>
      computeSkeleton({
        tx,
        accounts,
        recurring,
        loans,
        investmentValueOf: nw.accountValue,
        principles,
        today,
        budgets,
        netWorthHistory: history,
        usdKrw: fxRateToKRW('USD'),
      }),
    [tx, accounts, recurring, loans, invKey, principles, today, budgets, history],
  );

  return (
    <section className="px-5 pb-3">
      <div className="rounded-2xl px-5 pb-4 pt-4" style={{ background: 'var(--color-card)' }}>
        <div className="mb-0.5 flex items-center justify-between gap-3">
          <Link
            href="/settings/principles"
            className="tap"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 800 }}
          >
            돈의 골격
          </Link>
          <Link
            href="/wallet"
            className="tap tnum flex shrink-0 items-center gap-1"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
          >
            순자산
            <span
              style={{
                color: nw.net < 0 ? 'var(--color-danger)' : 'var(--color-text-1)',
                fontWeight: 800,
              }}
            >
              {nw.net < 0 ? '−' : ''}
              {fmtShort(Math.abs(nw.net))}
              {Math.abs(nw.net) < 10_000 ? '원' : ''}
            </span>
            <ChevronRight size={14} strokeWidth={2.4} aria-hidden />
          </Link>
        </div>
        {skeleton.rows.map((row, i) => (
          <Row key={row.id} row={row} first={i === 0} />
        ))}
        <MonthLine footer={skeleton.footer} />
      </div>
    </section>
  );
}

function Row({ row, first }: { row: SkeletonRow; first: boolean }) {
  const search = row.search;
  return (
    <Link
      href={row.href}
      onClick={search ? () => presetSearch(search) : undefined}
      className="tap block py-2"
      style={{ borderTop: first ? 'none' : '1px solid var(--color-divider)' }}
    >
      <div className="flex items-center justify-between gap-3">
        <span
          className="shrink-0"
          style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
        >
          {row.label}
        </span>
        <span
          className="tnum flex min-w-0 items-center gap-1.5 text-right"
          style={{ color: toneColor(row.tone), fontSize: 'var(--text-sm)', fontWeight: 800 }}
        >
          {row.estimate && (
            <span
              className="shrink-0 rounded px-1 py-px"
              style={{
                background: 'var(--color-gray-100)',
                color: 'var(--color-text-3)',
                fontSize: 10,
                fontWeight: 700,
              }}
            >
              추정
            </span>
          )}
          <span className="truncate">{row.value}</span>
        </span>
      </div>
      {row.sub && (
        // Full width under both: a long 비상금 line wraps once, not three times.
        <p
          className="tnum mt-0.5"
          style={{
            color: 'var(--color-text-3)',
            fontSize: 'var(--text-xxs)',
            fontWeight: 500,
            lineHeight: 1.45,
          }}
        >
          {row.sub}
        </p>
      )}
    </Link>
  );
}
