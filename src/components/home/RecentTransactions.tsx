'use client';

import { type LucideIcon, NotebookPen, Receipt } from 'lucide-react';
import Link from 'next/link';
import { useMemo } from 'react';
import TxRow from '@/components/TxRow';
import { localDayKey, todayKey } from '@/lib/dates';
import type { Transaction } from '@/lib/types';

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
        style={{ background: `${iconColor}1f`, color: iconColor }}
      >
        <Icon size={18} strokeWidth={2.2} />
      </span>
      <p
        className="min-w-0 flex-1"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
      >
        {title}
      </p>
      {cta && (
        <Link
          href={cta.href}
          className="tap shrink-0 rounded-full px-3 py-1.5"
          style={{
            background: 'var(--color-primary-soft)',
            color: 'var(--color-primary)',
            fontSize: 'var(--text-xs)',
            fontWeight: 700,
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
  const { recent, today } = useMemo(() => {
    const end = new Date();
    end.setHours(23, 59, 59, 999);
    const limit = end.toISOString();
    const top: Transaction[] = [];
    for (const t of tx) {
      if (t.date > limit) continue;
      if (top.length === 4 && t.date <= top[3].date) continue;
      let i = top.length;
      while (i > 0 && top[i - 1].date < t.date) i--;
      top.splice(i, 0, t);
      if (top.length > 4) top.pop();
    }
    return { recent: top, today: todayKey() };
  }, [tx]);
  return (
    <section className="px-5 pb-3 pt-1">
      <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
        <div className="flex items-center justify-between px-5 pb-3 pt-5">
          <p
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 700 }}
          >
            {businessLabel ? '최근 거래' : '최근 내역'}
          </p>
          <Link
            href="/list"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
          >
            전체보기 ›
          </Link>
        </div>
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
            {recent.map((t, i, arr) => (
              <TxRow
                key={t.id}
                tx={t}
                showTime
                showDate={localDayKey(t.date) !== today}
                showAccount
                compact
                borderBottom={i < arr.length - 1}
              />
            ))}
            <div className="h-2" />
          </>
        )}
      </div>
    </section>
  );
}
