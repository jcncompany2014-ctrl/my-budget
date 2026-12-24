'use client';

import { AlertTriangle, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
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
/** Shown before '더 보기'. */
const FIRST_ROWS = 3;

const dayWord = (days: number) => (days === 0 ? '오늘' : days === 1 ? '내일' : `${days}일 뒤`);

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
  /** What it is, when the name does not say ('카드값'). */
  what?: string;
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
        name: card.name,
        what: '카드값',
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
    // The 주거래 account goes without saying; another one is named.
    const names = new Map(accounts.filter((a) => a.id !== mainId).map((a) => [a.id, a.name]));
    return {
      upcoming: list.map((i) => ({ ...i, note: i.what ?? (i.from && names.get(i.from)) })),
      warnings: warn,
      // What leaves within the horizon — the figure the card's title carries.
      total: list.reduce((s, i) => s + i.amount, 0),
    };
  }, [items, loans, accounts, tx, mode, day, usdKrw]);

  const [all, setAll] = useState(false);
  if (!ready || upcoming.length === 0) return null;
  const rows = all ? upcoming : upcoming.slice(0, FIRST_ROWS);
  const rest = upcoming.length - rows.length;

  return (
    <section className="px-5 pb-3">
      <div className="rounded-2xl pb-2 pt-4" style={{ background: 'var(--color-card)' }}>
        <Link
          href="/settings/recurring"
          className="tap flex h-9 items-center justify-between gap-3 px-5"
        >
          <span
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}
          >
            곧 빠져나갈 돈
          </span>
          <span
            className="tnum flex shrink-0 items-center gap-1"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
          >
            {fmt(total)}원
            <ChevronRight size={16} strokeWidth={2.2} color="var(--color-text-3)" aria-hidden />
          </span>
        </Link>

        {warnings.map((w) => (
          <div
            key={w.account?.id}
            className="mx-5 mt-2 flex items-center gap-2.5 rounded-xl px-3.5 py-3"
            style={{ background: 'var(--color-danger-soft)' }}
          >
            <AlertTriangle
              size={18}
              strokeWidth={2.2}
              color="var(--color-danger-ink)"
              className="shrink-0"
            />
            <p
              className="min-w-0"
              style={{
                color: 'var(--color-danger-ink)',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              {w.account?.name} <span className="tnum">{fmt(w.short)}원</span> 부족 ·{' '}
              {dayWord(w.daysUntil)}
            </p>
          </div>
        ))}

        <div className="mt-1">
          {rows.map((r) => (
            <Link key={r.id} href={r.href} className="tap flex items-center gap-3 px-5 py-2.5">
              <MerchantAvatar merchant={r.name} catId={r.cat} size={40} />
              <span className="min-w-0 flex-1">
                <span
                  className="block truncate"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-base)',
                    fontWeight: 500,
                  }}
                >
                  {r.name}
                </span>
                <span
                  className="tnum block truncate"
                  style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
                >
                  {dayWord(r.daysUntil)}
                  {r.note ? ` · ${r.note}` : ''}
                </span>
              </span>
              <span
                className="tnum shrink-0"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-base)',
                  fontWeight: 600,
                }}
              >
                {fmt(r.amount)}원
              </span>
            </Link>
          ))}
        </div>
        {rest > 0 && (
          <button
            type="button"
            onClick={() => setAll(true)}
            className="tap h-11 w-full"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
          >
            {rest}건 더 보기
          </button>
        )}
      </div>
    </section>
  );
}
