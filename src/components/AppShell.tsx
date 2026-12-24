'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useToast } from '@/components/Toast';
import { ensureAutoBackup } from '@/lib/auto-backup';
import { ensureAutoCardPayment } from '@/lib/auto-card-payment';
import { ensureAutoCreditLine } from '@/lib/auto-credit-line';
import { ensureAutoLoanPayment } from '@/lib/auto-loan-payment';
import { ensureAutoPayroll } from '@/lib/auto-payroll';
import { ensureAutoRecurring } from '@/lib/auto-recurring';
import { runDataFixes } from '@/lib/data-fixes';
import { todayKey } from '@/lib/dates';
import { ensureMonthlySnapshot } from '@/lib/money-check';
import { isFullscreenRoute } from '@/lib/nav';
import { postingHourPassed } from '@/lib/recurring';
import { STORAGE_FULL_EVENT } from '@/lib/safe-storage';
import BottomNav from './BottomNav';
import CloudSync from './CloudSync';
import InboxSync from './InboxSync';
import ServerBackupSync from './ServerBackupSync';
import ServiceWorker from './ServiceWorker';

// Idempotent maintenance, in order: one-off data fixes, the local backup copy,
// anything due today (인건비 · 정기결제 · 대출 상환 · 이자 · 카드대금), then
// last month's 돈 점검 record. Each step is on its own: one that throws is
// tried again on the next launch and does not keep the others from running.
const MAINTENANCE: (() => void)[] = [
  runDataFixes,
  ensureAutoBackup,
  ensureAutoPayroll,
  ensureAutoRecurring,
  ensureAutoLoanPayment,
  ensureAutoCreditLine,
  // Last of the generators: the bill is what the card owes after everything else has posted.
  ensureAutoCardPayment,
  ensureMonthlySnapshot,
];

function runMaintenance() {
  for (const step of MAINTENANCE) {
    try {
      step();
    } catch (e) {
      console.error('maintenance step failed', e);
    }
  }
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '/';
  const hideNav = isFullscreenRoute(pathname);
  const toast = useToast();
  // The installed app is rarely closed — it is resumed, often days later, with
  // every "today" on screen frozen at the day it was last opened. When the
  // date has changed on return, post what fell due and redraw the page; on the
  // same day, post what fell due at 09:00 since the last run.
  const [day, setDay] = useState('');
  const seenDay = useRef('');
  const lastRun = useRef(0);
  const fullscreen = useRef(hideNav);
  fullscreen.current = hideNav;

  useEffect(() => {
    const maintain = () => {
      lastRun.current = Date.now();
      runMaintenance();
    };
    // After first paint, not on the critical path: each step reads several
    // large localStorage values and may write back.
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    seenDay.current = todayKey();
    if (typeof w.requestIdleCallback === 'function') {
      w.requestIdleCallback(maintain, { timeout: 1500 });
    } else {
      setTimeout(maintain, 50);
    }

    const onResume = () => {
      if (document.visibilityState !== 'visible') return;
      const now = todayKey();
      if (now === seenDay.current) {
        // Opened before 09:00, back after it: today's payments are due now.
        if (lastRun.current > 0 && postingHourPassed(lastRun.current)) maintain();
        return;
      }
      seenDay.current = now;
      maintain();
      // A half-filled entry form keeps its state; everything else redraws.
      if (!fullscreen.current) setDay(now);
    };
    // Going back to an earlier page load brings that page back as it was left,
    // with the ledger it had read then — possibly older than what is saved now.
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
      else onResume();
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('pageshow', onShow);

    // A write that did not fit must never pass silently — the change is not saved.
    let lastWarned = 0;
    const onFull = () => {
      if (Date.now() - lastWarned < 10_000) return;
      lastWarned = Date.now();
      toast.show('저장 공간이 가득 차서 저장하지 못했어요', { variant: 'error', durationMs: 6000 });
    };
    window.addEventListener(STORAGE_FULL_EVENT, onFull);

    return () => {
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('pageshow', onShow);
      window.removeEventListener(STORAGE_FULL_EVENT, onFull);
    };
  }, [toast]);

  return (
    <div
      className="app-frame mx-auto flex min-h-dvh w-full max-w-[440px] flex-col shadow-[0_0_40px_rgba(0,0,0,0.06)]"
      style={{ background: 'var(--color-bg)' }}
    >
      <main key={day} className="flex flex-1 flex-col">
        {children}
      </main>
      {!hideNav && <BottomNav />}
      <InboxSync />
      <ServerBackupSync />
      <CloudSync />
      <ServiceWorker />
    </div>
  );
}
