'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { SkeletonHome } from '@/components/Skeleton';
import TopBar from '@/components/TopBar';
import { useAllTransactions } from '@/lib/storage';
import CalendarPanel from './CalendarPanel';
import IncomeTaxPanel from './IncomeTaxPanel';
import VatPanel from './VatPanel';

type Tab = 'vat' | 'income' | 'calendar';

const TABS: [Tab, string][] = [
  ['vat', '부가세'],
  ['income', '종소세'],
  ['calendar', '일정'],
];

/** 세금 — 부가세 · 종합소득세 · 세무 일정 on one screen (?tab=vat|income|calendar). */
export default function TaxPageWrap() {
  return (
    <Suspense fallback={<SkeletonHome />}>
      <TaxPage />
    </Suspense>
  );
}

function TaxPage() {
  const param = useSearchParams().get('tab');
  const tab: Tab = param === 'income' || param === 'calendar' ? param : 'vat';
  const { ready } = useAllTransactions();
  // The native history API syncs useSearchParams without a navigation (no server round trip).
  const pick = (k: Tab) => window.history.replaceState(null, '', `/business/tax?tab=${k}`);

  return (
    <>
      <TopBar back title="세금" />
      <section className="px-5 pb-3 pt-1">
        <div className="flex rounded-full p-[3px]" style={{ background: 'var(--color-gray-100)' }}>
          {TABS.map(([k, label]) => {
            const sel = tab === k;
            return (
              <button
                key={k}
                type="button"
                onClick={() => pick(k)}
                className="tap flex-1 rounded-full py-2"
                style={{
                  background: sel ? 'var(--color-card)' : 'transparent',
                  color: sel ? 'var(--color-text-1)' : 'var(--color-text-3)',
                  boxShadow: sel ? '0 1px 2px rgba(0,0,0,0.06)' : 'none',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 600,
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      </section>
      {!ready ? (
        <SkeletonHome />
      ) : tab === 'vat' ? (
        <VatPanel />
      ) : tab === 'income' ? (
        <IncomeTaxPanel />
      ) : (
        <CalendarPanel />
      )}
    </>
  );
}
