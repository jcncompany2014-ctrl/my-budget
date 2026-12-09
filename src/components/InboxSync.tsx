'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { useToast } from '@/components/Toast';
import { findAccount } from '@/lib/accounts';
import {
  checkServerQueues,
  describeSync,
  fileAsBusiness,
  type SyncSummary,
  syncInbox,
} from '@/lib/inbox';
import { canReimburse } from '@/lib/reimburse';

const TICK_MS = 60_000;

/** The one personal card row a sync recorded, when it recorded exactly one. */
function singlePersonalRow(s: SyncSummary) {
  if (s.added !== 1 || s.rows.length !== 1) return undefined;
  const row = s.rows[0];
  const account = findAccount(row.acc);
  return account && canReimburse(row, [account]) ? row : undefined;
}

/**
 * Pulls card notifications the iPhone Shortcut queued on the server whenever
 * the app is in front: on open, on returning to the tab, and once a minute.
 * syncInbox is throttled + single-flight and a no-op until auto-record is set
 * up (or while it is paused). On open and on return it also asks the server
 * which queues are waiting (throttled to 10 minutes) — what the home screen's
 * capture-health line reads.
 */
export default function InboxSync() {
  const toast = useToast();
  const router = useRouter();
  // The toast context value is re-created on every toast; keep the effect stable.
  const latest = useRef({ toast, router });
  useEffect(() => {
    latest.current = { toast, router };
  });

  useEffect(() => {
    let alive = true;
    const run = () => {
      if (document.visibilityState !== 'visible') return;
      syncInbox().then((s) => {
        const msg = s && describeSync(s);
        if (!alive || !s || !msg) return;
        const { toast, router } = latest.current;
        // One card payment just recorded: the likeliest fix is that it was for the business.
        const one = singlePersonalRow(s);
        toast.show(msg, {
          variant: s.added || s.cancelled || s.refunds ? 'success' : 'info',
          action: one
            ? {
                label: '사업 대납',
                onClick: () => {
                  const undo = fileAsBusiness(one.id);
                  if (!undo) return;
                  latest.current.toast.show('사업 대납으로 옮겼어요', {
                    variant: 'success',
                    action: { label: '되돌리기', onClick: undo },
                  });
                },
              }
            : { label: '보기', onClick: () => router.push('/inbox') },
          durationMs: 6000,
          haptic: false, // background work, not a response to a tap
        });
      });
    };
    const look = () => {
      if (document.visibilityState === 'visible') void checkServerQueues();
    };
    const onOpen = () => {
      run();
      look();
    };

    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const idle =
      typeof w.requestIdleCallback === 'function'
        ? w.requestIdleCallback(onOpen, { timeout: 2000 })
        : window.setTimeout(onOpen, 300);
    document.addEventListener('visibilitychange', onOpen);
    window.addEventListener('online', run);
    const tick = window.setInterval(run, TICK_MS);

    return () => {
      alive = false;
      if (typeof w.cancelIdleCallback === 'function') w.cancelIdleCallback(idle);
      else window.clearTimeout(idle);
      document.removeEventListener('visibilitychange', onOpen);
      window.removeEventListener('online', run);
      window.clearInterval(tick);
    };
  }, []);

  return null;
}
