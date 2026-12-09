'use client';

import { AlertTriangle } from 'lucide-react';
import Link from 'next/link';
import { useMemo } from 'react';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import { useMode } from '@/components/ModeProvider';
import { useAllAccounts } from '@/lib/accounts';
import { nextBill, type Outflow, shortfalls } from '@/lib/card-billing';
import { todayKey } from '@/lib/dates';
import { fmt } from '@/lib/format';
import { nextLoanDue, useLoans } from '@/lib/loans';
import { isOwnerLoanDebt } from '@/lib/owner-ledger';
import { fxIdOf, fxRateToKRW, type QuoteId, useQuotes } from '@/lib/quotes';
import { chargeKRW, daysUntilItem, useRecurring } from '@/lib/recurring';
import { useAllTransactions } from '@/lib/storage';

/** Only what leaves within this many days. */
const HORIZON_DAYS = 31;

const USD = fxIdOf('USD') as QuoteId;
const USD_ONLY: QuoteId[] = [USD];
const NONE: QuoteId[] = [];

/**
 * The won rate for USD-priced 정기결제 — the quote /subscriptions and /budget
 * read — subscribed, so a rate that arrives later redraws what uses it.
 * Nothing is fetched unless `watch`.
 */
export function useUsdKrw(watch: boolean): number | null {
  const { quotes } = useQuotes(watch ? USD_ONLY : NONE);
  return quotes[USD]?.price ?? (watch ? fxRateToKRW('USD') : null);
}

type Item = {
  id: string;
  name: string;
  cat: string;
  amount: number;
  daysUntil: number;
  /** Account the money leaves, when known. */
  from?: string;
  href: string;
};

/**
 * The fixed outflows of the next 31 days — 정기결제 (yearly ones in their
 * month, card-paid ones as expected charges; ended, cancelled and bundled
 * ones not at all), auto-paid loan instalments and card bills — and a warning
 * when an account will not cover what is about to leave it.
 */
export default function UpcomingRecurring() {
  const { mode } = useMode();
  const { items, ready } = useRecurring();
  const { items: loans } = useLoans();
  const { accounts } = useAllAccounts();
  const { tx } = useAllTransactions();
  const day = todayKey();
  const usdKrw = useUsdKrw(items.some((r) => !!r.usd));

  const { upcoming, warnings, total } = useMemo(() => {
    const now = new Date();
    const mainId = accounts.find((a) => a.scope === mode && a.main)?.id;
    const list: Item[] = [];
    for (const r of items) {
      // Bundled into another bill: that bill is what leaves the account.
      if ((r.mode ?? 'post') === 'none') continue;
      const daysUntil = daysUntilItem(r, now);
      if (daysUntil === null || daysUntil > HORIZON_DAYS) continue;
      list.push({
        id: r.id,
        name: r.name,
        cat: r.cat,
        amount: chargeKRW(r, usdKrw),
        daysUntil,
        from: r.acc ?? mainId,
        href: '/settings/recurring',
      });
    }
    for (const l of loans) {
      // The owner's own loan is paid back through 정산, never on a day.
      if (l.scope !== mode || !l.autoPayment || isOwnerLoanDebt(l)) continue;
      const due = nextLoanDue(l, now);
      // What auto payment will post; nothing when it works out to no amount.
      if (!due || due.daysUntil > HORIZON_DAYS || !(due.interest + due.principal > 0)) continue;
      list.push({
        id: l.id,
        name: l.name,
        cat: 'loan_payment',
        amount: due.interest + due.principal,
        daysUntil: due.daysUntil,
        from: l.linkedAccountId,
        href: '/settings/loans',
      });
    }
    for (const card of accounts) {
      if (card.scope !== mode) continue;
      const bill = nextBill(card, tx, now);
      if (!bill || bill.amount <= 0 || bill.daysUntil > HORIZON_DAYS) continue;
      list.push({
        id: `bill-${card.id}`,
        name: `${card.name} 카드값`,
        cat: 'transfer',
        amount: bill.amount,
        daysUntil: bill.daysUntil,
        from: card.billingAccountId,
        href: '/settings/accounts',
      });
    }
    list.sort((a, b) => a.daysUntil - b.daysUntil || b.amount - a.amount);

    const outflows: Outflow[] = list
      .filter((i) => i.from)
      .map((i) => ({ accountId: i.from as string, amount: i.amount, daysUntil: i.daysUntil }));
    const short = shortfalls(outflows, accounts);
    const warn = [...short.entries()]
      .map(([id, s]) => ({ account: accounts.find((a) => a.id === id), ...s }))
      .filter((w) => w.account && (w.account.type === 'bank' || w.account.type === 'cash'));
    const names = new Map(accounts.map((a) => [a.id, a.name]));
    return {
      upcoming: list.map((i) => ({ ...i, fromName: i.from && names.get(i.from) })),
      warnings: warn,
      // What leaves within the horizon — the figure the strip's title carries.
      total: list.reduce((s, i) => s + i.amount, 0),
    };
  }, [items, loans, accounts, tx, mode, day, usdKrw]);

  if (!ready || upcoming.length === 0) return null;

  return (
    <section className="px-5 pb-3">
      <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
        <Link href="/settings/recurring" className="mb-3 flex items-center justify-between">
          <p className="text-sm font-bold" style={{ color: 'var(--color-text-1)' }}>
            곧 빠져나갈 돈
          </p>
          <span
            className="tnum ml-auto mr-1 text-sm font-bold"
            style={{ color: 'var(--color-text-2)' }}
          >
            {fmt(total)}원
          </span>
          <svg viewBox="0 0 24 24" width={18} height={18} fill="none" aria-hidden="true">
            <path
              d="M9 6l6 6-6 6"
              stroke="var(--color-text-3)"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </Link>

        {warnings.map((w) => (
          <div
            key={w.account?.id}
            className="mb-3 flex items-center gap-2.5 rounded-xl px-3.5 py-3"
            style={{ background: 'var(--color-danger-soft)' }}
          >
            <AlertTriangle
              size={16}
              strokeWidth={2.4}
              color="var(--color-danger)"
              className="shrink-0"
            />
            <p
              className="min-w-0"
              style={{ color: 'var(--color-danger)', fontSize: 'var(--text-xs)', fontWeight: 700 }}
            >
              {w.account?.name} <span className="tnum">{fmt(w.short)}원</span> 부족 ·{' '}
              {w.daysUntil === 0 ? '오늘' : `${w.daysUntil}일 뒤`}
            </p>
          </div>
        ))}

        <div className="flex gap-2 overflow-x-auto pb-1" style={{ scrollbarWidth: 'none' }}>
          {upcoming.map((r) => {
            const urgent = r.daysUntil <= 3;
            return (
              <Link
                key={r.id}
                href={r.href}
                className="tap flex w-[150px] shrink-0 flex-col gap-2 rounded-2xl p-3.5"
                style={{
                  background: 'var(--color-gray-50)',
                  boxShadow: urgent ? 'inset 0 0 0 1.5px var(--color-danger)' : 'none',
                }}
              >
                <div className="flex items-center justify-between">
                  <MerchantAvatar merchant={r.name} catId={r.cat} size={32} />
                  <span
                    className="tnum rounded-full px-2 py-0.5"
                    style={{
                      background: urgent ? 'var(--color-danger)' : 'var(--color-gray-100)',
                      color: urgent ? '#fff' : 'var(--color-text-2)',
                      fontSize: 10,
                      fontWeight: 800,
                      letterSpacing: '-0.01em',
                    }}
                  >
                    {r.daysUntil === 0 ? '오늘' : `D-${r.daysUntil}`}
                  </span>
                </div>
                <p className="truncate text-sm font-bold" style={{ color: 'var(--color-text-1)' }}>
                  {r.name}
                </p>
                <div>
                  <p
                    className="tnum text-sm font-semibold"
                    style={{ color: 'var(--color-text-2)' }}
                  >
                    {fmt(r.amount)}원
                  </p>
                  {r.fromName && (
                    <p className="truncate" style={{ color: 'var(--color-text-3)', fontSize: 11 }}>
                      {r.fromName}
                    </p>
                  )}
                </div>
              </Link>
            );
          })}
        </div>
      </div>
    </section>
  );
}
