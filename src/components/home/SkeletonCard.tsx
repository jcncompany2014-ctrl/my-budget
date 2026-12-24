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

const toneInk = (tone: SkeletonTone) =>
  tone === 'warn'
    ? 'var(--color-warn-ink)'
    : tone === 'ok'
      ? 'var(--color-primary-ink)'
      : 'var(--color-text-1)';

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

  // 비상금 across the top — the rule everything else rests on — the others two by two.
  const [emergency, ...others] = skeleton.rows;

  return (
    <section className="px-5 pb-3">
      <div className="rounded-2xl px-5 pb-5 pt-4" style={{ background: 'var(--color-card)' }}>
        <div className="flex items-center justify-between gap-3">
          <Link
            href="/settings/principles"
            className="tap py-1"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}
          >
            돈의 골격
          </Link>
          <Link
            href="/wallet"
            className="tap tnum flex shrink-0 items-center gap-1 py-1"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
          >
            순자산
            <span
              style={{
                color: nw.net < 0 ? 'var(--color-danger-ink)' : 'var(--color-text-1)',
                fontWeight: 600,
              }}
            >
              {nw.net < 0 ? '−' : ''}
              {fmtShort(Math.abs(nw.net))}
              {Math.abs(nw.net) < 10_000 ? '원' : ''}
            </span>
            <ChevronRight size={16} strokeWidth={2.2} aria-hidden />
          </Link>
        </div>
        <div className="mt-3">
          <Rule row={emergency} wide />
        </div>
        <div className="mt-5 grid grid-cols-2 gap-x-5 gap-y-5">
          {others.map((row, i) => (
            <div
              key={row.id}
              // An odd one out at the end takes the whole row rather than half of it.
              className={
                i === others.length - 1 && others.length % 2 === 1 ? 'col-span-2' : 'min-w-0'
              }
            >
              <Rule row={row} />
            </div>
          ))}
        </div>
        <MonthLine footer={skeleton.footer} />
      </div>
    </section>
  );
}

function Rule({ row, wide }: { row: SkeletonRow; wide?: boolean }) {
  const search = row.search;
  return (
    <Link
      href={row.href}
      onClick={search ? () => presetSearch(search) : undefined}
      className="tap block min-w-0"
    >
      <div className={wide ? 'flex items-baseline justify-between gap-3' : ''}>
        <p
          className="flex items-center gap-1.5"
          style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
        >
          {row.label}
          {row.estimate && (
            <span
              className="rounded px-1"
              style={{
                background: 'var(--color-gray-100)',
                color: 'var(--color-text-3)',
                fontSize: 'var(--text-xxs)',
                fontWeight: 500,
              }}
            >
              추정
            </span>
          )}
        </p>
        <p
          className={`tnum ${wide ? 'shrink-0' : 'mt-0.5'}`}
          style={{
            color: toneInk(row.tone),
            fontSize: wide ? 'var(--text-lg)' : 'var(--text-base)',
            fontWeight: 700,
            lineHeight: 1.35,
          }}
        >
          {row.value}
        </p>
      </div>
      {row.progress !== undefined && (
        <span
          className={`block overflow-hidden rounded-full ${wide ? 'mt-2 h-2' : 'mt-2 h-1.5'}`}
          style={{ background: 'var(--color-gray-150)' }}
        >
          <span
            className="block h-full rounded-full"
            style={{
              width: `${row.progress * 100}%`,
              background: row.tone === 'warn' ? 'var(--color-warn)' : 'var(--color-primary)',
            }}
          />
        </span>
      )}
      {row.sub && (
        <p
          className="tnum mt-1.5"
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
