'use client';

import { Handshake } from 'lucide-react';
import Link from 'next/link';
import { useMemo } from 'react';
import Money from '@/components/Money';
import TopBar from '@/components/TopBar';
import EmptyState from '@/components/ui/EmptyState';
import InitialAvatar from '@/components/ui/InitialAvatar';
import ListCard from '@/components/ui/ListCard';
import { CATEGORIES, isRevenueCategory, isTransferCategory } from '@/lib/categories';
import { useTransactions } from '@/lib/storage';
import { useVendors } from '@/lib/vendors';

export default function BusinessVendorsPage() {
  const { tx } = useTransactions();
  const { items: vendors } = useVendors();

  const businessVendors = vendors.filter((v) => v.scope === 'business');

  const totals = useMemo(() => {
    const map = new Map<string, { in: number; out: number; count: number }>();
    tx.forEach((t) => {
      const v = t.vendor;
      if (!v) return;
      if (!map.has(v)) map.set(v, { in: 0, out: 0, count: 0 });
      const s = map.get(v)!;
      // 매출 is sales only: a supplier's refund lowers 매입, a refunded sale 매출.
      // 투자금 · 환급·이자 and transfers are neither.
      if (isRevenueCategory(t.cat)) s.in += t.amount;
      else if (CATEGORIES[t.cat]?.kind !== 'income' && !isTransferCategory(t.cat)) {
        s.out -= t.amount;
      }
      s.count += 1;
    });
    return map;
  }, [tx]);

  const ranked = useMemo(() => {
    return businessVendors
      .map((v) => ({
        ...v,
        ...(totals.get(v.id) ?? { in: 0, out: 0, count: 0 }),
      }))
      .sort((a, b) => b.in + b.out - (a.in + a.out));
  }, [businessVendors, totals]);

  return (
    <>
      <TopBar
        back
        title="거래처 분석"
        right={
          <Link
            href="/settings/vendors"
            className="tap rounded-full px-3 py-2"
            style={{
              color: 'var(--color-primary-ink)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            관리
          </Link>
        }
      />

      {ranked.length === 0 ? (
        <section className="px-5 pt-2">
          <EmptyState
            icon={Handshake}
            title="거래처가 없어요"
            cta={{ href: '/settings/vendors', label: '거래처 등록' }}
          />
        </section>
      ) : (
        <ListCard>
          {ranked.map((v) => (
            <div key={v.id} className="flex items-center gap-3 px-5 py-3">
              <InitialAvatar name={v.name} color={v.color} />
              <div className="min-w-0 flex-1">
                <p
                  className="truncate"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-base)',
                    fontWeight: 500,
                  }}
                >
                  {v.name}
                </p>
                <p
                  className="tnum"
                  style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
                >
                  {v.kind === 'client' ? '매출처' : v.kind === 'supplier' ? '매입처' : '양쪽'}
                  {' · '}
                  {v.count > 0 ? `${v.count}건` : '거래 없음'}
                </p>
              </div>
              {/* A side with nothing in it is left out. */}
              <div className="shrink-0 text-right">
                {v.in !== 0 && <Side label="매출" value={v.in} />}
                {v.out !== 0 && <Side label="매입" value={v.out} />}
              </div>
            </div>
          ))}
        </ListCard>
      )}
    </>
  );
}

function Side({ label, value }: { label: string; value: number }) {
  return (
    <p className="flex items-baseline justify-end gap-1.5">
      <span style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}>{label}</span>
      <Money
        value={value}
        sign={value < 0 ? 'auto' : 'never'}
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 600 }}
      />
    </p>
  );
}
