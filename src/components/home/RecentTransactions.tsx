'use client';

import { ChevronRight, type LucideIcon, NotebookPen, Receipt } from 'lucide-react';
import Link from 'next/link';
import { useMemo } from 'react';
import TxRow from '@/components/TxRow';
import { localDayKey, todayKey } from '@/lib/dates';
import { tint } from '@/lib/tint';
import { foldTransfers } from '@/lib/transfer-rows';
import type { Transaction } from '@/lib/types';

/** Rows on the card. */
const SHOWN = 4;

export function EmptyInline({
  icon: Icon,
  iconColor = 'var(--color-text-3)',
  title,
  cta,
}: {
  icon: LucideIcon;
  iconColor?: string;
  title: string;
  cta?: { href: string; label: string };
}) {
  return (
    // One compact row: an empty card should not cost more height than a filled one.
    <div className="flex items-center gap-3">
      <span
        aria-hidden
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
        style={{ background: tint(iconColor), color: iconColor }}
      >
        <Icon size={18} strokeWidth={2.2} />
      </span>
      <p
        className="min-w-0 flex-1"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
      >
        {title}
      </p>
      {cta && (
        <Link
          href={cta.href}
          className="tap shrink-0 rounded-full px-3 py-1.5"
          style={{
            background: 'var(--color-primary-soft)',
            color: 'var(--color-primary-ink)',
            fontSize: 'var(--text-xs)',
            fontWeight: 600,
          }}
        >
          {cta.label}
        </Link>
      )}
    </div>
  );
}

export default function RecentTransactions({
  tx,
  businessLabel,
}: {
  tx: Transaction[];
  businessLabel?: boolean;
}) {
  // The store keeps entry order, not date order: a backdated row or one a
  // generator posted would sit on top. Rows dated ahead (planned) are left out.
  const { recent, into, today } = useMemo(() => {
    const end = new Date();
    end.setHours(23, 59, 59, 999);
    const limit = end.toISOString();
    const top: Transaction[] = [];
    for (const t of tx) {
      if (t.date > limit) continue;
      // Twice what is shown: a transfer's two rows fold into one below.
      if (top.length === SHOWN * 2 && t.date <= top[top.length - 1].date) continue;
      let i = top.length;
      while (i > 0 && top[i - 1].date < t.date) i--;
      top.splice(i, 0, t);
      if (top.length > SHOWN * 2) top.pop();
    }
    const folded = foldTransfers(top);
    return { recent: folded.rows.slice(0, SHOWN), into: folded.into, today: todayKey() };
  }, [tx]);
  return (
    <section className="px-5 pb-3">
      <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
        <Link href="/list" className="tap flex items-center justify-between px-5 pb-2 pt-5">
          <span
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}
          >
            {businessLabel ? '최근 거래' : '최근 내역'}
          </span>
          <ChevronRight size={16} strokeWidth={2.2} color="var(--color-text-3)" aria-hidden />
        </Link>
        {tx.length === 0 ? (
          <div className="px-5 pb-5">
            <EmptyInline
              icon={businessLabel ? Receipt : NotebookPen}
              iconColor={businessLabel ? '#F59E0B' : '#3182F6'}
              title="거래 내역이 없어요"
            />
          </div>
        ) : (
          <>
            {recent.map((t) => (
              <TxRow
                key={t.id}
                tx={t}
                into={into.get(t.id)}
                showTime
                showDate={localDayKey(t.date) !== today}
                showAccount
                compact
              />
            ))}
            <div className="h-2" />
          </>
        )}
      </div>
    </section>
  );
}
