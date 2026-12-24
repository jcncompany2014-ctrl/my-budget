'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { useMode } from '@/components/ModeProvider';
import { useAccounts } from '@/lib/accounts';
import { pnlByMonth } from '@/lib/biz-pnl';
import { useCreditLines } from '@/lib/credit-lines';
import { fmtShort } from '@/lib/format';
import { useInvestments } from '@/lib/investments';
import { useLoans } from '@/lib/loans';
import { computeNetWorth, equipmentValue } from '@/lib/net-worth';
import { useRecordNetWorth } from '@/lib/net-worth-history';
import { useHoldingQuotes } from '@/lib/quotes';
import { useAllTransactions } from '@/lib/storage';
import { useTaxpayerType } from '@/lib/taxpayer';
import { useReimburseDue } from '@/lib/use-reimburse';

/**
 * Home tile: net worth of the current ledger — the same figure the 자산 tab
 * shows. Subscribes to quotes itself (and only to the rates of currencies
 * actually held) so a price tick re-renders this tile, not the whole home page.
 */
export default function NetWorthCard() {
  const { mode } = useMode();
  const { accounts, ready: accountsReady } = useAccounts();
  const { items: investments, ready: investmentsReady } = useInvestments();
  const { items: loans, ready: loansReady } = useLoans();
  const { items: creditLines, ready: creditLinesReady } = useCreditLines();

  const mine = useMemo(() => investments.filter((i) => i.scope === mode), [investments, mode]);
  const { quotes } = useHoldingQuotes(mine);

  const reimburseDue = useReimburseDue();
  // The business's 설비 at book value, as the 자산 tab counts it.
  const { tx } = useAllTransactions();
  const { value: taxpayer } = useTaxpayerType();
  const equipment = useMemo(
    () => (mode === 'business' ? equipmentValue(pnlByMonth(tx), new Date(), taxpayer) : 0),
    [tx, mode, taxpayer],
  );
  const nw = computeNetWorth({
    accounts,
    investments: mine,
    loans: loans.filter((l) => l.scope === mode),
    creditLines: creditLines.filter((l) => l.scope === mode),
    quotes,
    owedToMe: mode === 'personal' ? reimburseDue : 0,
    owedToOwner: mode === 'business' ? reimburseDue : 0,
    equipment,
  });
  // What is owed on cards — a card in credit after a refund does not shrink the debt.
  const cardOwed = useMemo(
    () => accounts.reduce((s, a) => (a.type === 'card' && a.balance < 0 ? s - a.balance : s), 0),
    [accounts],
  );
  const debt = nw.loanDebt + nw.creditLineUsed + cardOwed + nw.ownerPayable;
  const empty = accounts.length === 0 && mine.length === 0 && debt === 0;
  // The home screen is where the app opens, so this is where the daily value is
  // kept — never one worked out while a holding's exchange rate is missing.
  useRecordNetWorth(
    mode,
    nw.net,
    accountsReady &&
      investmentsReady &&
      loansReady &&
      creditLinesReady &&
      !empty &&
      nw.fxWaiting === 0,
  );

  return (
    <Link
      href="/wallet"
      className="tap flex items-center justify-between gap-3 rounded-2xl px-5 py-4"
      style={{ background: 'var(--color-card)' }}
    >
      <span className="min-w-0">
        <span
          className="block"
          style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 600 }}
        >
          순자산
        </span>
        <span
          className="tnum block truncate"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
        >
          {empty
            ? '계좌 없음'
            : nw.fxWaiting > 0
              ? '환율 대기'
              : debt > 0
                ? `부채 ${fmtShort(debt)}원 포함`
                : `계좌 ${accounts.length}개`}
        </span>
      </span>
      <span
        className="tnum shrink-0"
        style={{
          color: nw.net < 0 ? 'var(--color-danger-ink)' : 'var(--color-text-1)',
          fontSize: 'var(--text-lg)',
          fontWeight: 700,
        }}
      >
        {nw.net < 0 ? '−' : ''}
        {fmtShort(Math.abs(nw.net))}원
      </span>
    </Link>
  );
}
