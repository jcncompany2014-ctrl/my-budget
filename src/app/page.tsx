'use client';

import Link from 'next/link';
import BusinessHome from '@/components/BusinessHome';
import BudgetCard from '@/components/home/BudgetCard';
import NextActionRow from '@/components/home/NextActionRow';
import RecentTransactions from '@/components/home/RecentTransactions';
import SkeletonCard from '@/components/home/SkeletonCard';
import InboxPrompt from '@/components/InboxPrompt';
import { useMode } from '@/components/ModeProvider';
import ModeToggle from '@/components/ModeToggle';
import { SkeletonHome } from '@/components/Skeleton';
import UpcomingRecurring from '@/components/UpcomingRecurring';
import { todayKey } from '@/lib/dates';
import { dayAgg, ledgerIndex } from '@/lib/ledger-index';
import { useTransactions } from '@/lib/storage';

/**
 * Home. Each card subscribes to its own stores and reads the cached ledger
 * index, so this component does no work over rows itself. On the personal
 * home, live quotes are followed inside the 돈의 골격 card only.
 */
export default function HomePage() {
  const { tx, allTx, ready } = useTransactions();
  const { mode } = useMode();

  if (!ready) {
    return <SkeletonHome />;
  }

  const recordedToday = dayAgg(ledgerIndex(allTx), mode, todayKey()).count > 0;

  return (
    <div className="pb-6">
      {/* Which ledger, then calendar and settings. */}
      <header
        className="sticky top-0 z-30 flex h-14 items-center justify-between pl-3.5 pr-3"
        style={{ background: 'var(--color-bg)' }}
      >
        <ModeToggle />
        <div className="flex items-center gap-1">
          <Link
            href="/calendar"
            className="tap relative flex h-11 w-11 items-center justify-center rounded-full"
            aria-label="캘린더"
          >
            <svg viewBox="0 0 24 24" fill="none" width={24} height={24}>
              <rect
                x={3.5}
                y={5.5}
                width={17}
                height={15}
                rx={3}
                stroke="var(--color-text-1)"
                strokeWidth={1.8}
              />
              <path
                d="M3.5 10h17M8 3v4M16 3v4"
                stroke="var(--color-text-1)"
                strokeWidth={1.8}
                strokeLinecap="round"
              />
            </svg>
            {recordedToday && (
              <span
                className="absolute"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 999,
                  background: 'var(--color-primary)',
                  top: 8,
                  right: 8,
                }}
              />
            )}
          </Link>
          <Link
            href="/settings"
            className="tap flex h-11 w-11 items-center justify-center rounded-full"
            aria-label="설정"
          >
            <svg viewBox="0 0 24 24" fill="none" width={24} height={24}>
              <circle cx={12} cy={12} r={3} stroke="var(--color-text-1)" strokeWidth={1.8} />
              <path
                d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06A2 2 0 1 1 7.04 4.29l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
                stroke="var(--color-text-1)"
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </Link>
        </div>
      </header>

      {/* Capture health (when broken) and new cards first: everything below depends on them. */}
      <InboxPrompt />

      {/* Personal: today's money, the one next thing, the money rules, what is coming, what came. */}
      {mode === 'personal' ? (
        <>
          <BudgetCard />
          <NextActionRow />
          <SkeletonCard />
          <UpcomingRecurring />
          <RecentTransactions tx={tx} />
        </>
      ) : (
        <BusinessHome tx={tx} />
      )}
    </div>
  );
}
