'use client';

import { useEffect, useRef } from 'react';
import { useToast } from '@/components/Toast';
import { type AppliedBatch, syncCloud } from '@/lib/cloud-sync';

const TICK_MS = 60_000;

/**
 * Keeps the cloud mirror current and applies edits Claude queued from a chat
 * session: shortly after open, on returning to the app, every minute while it
 * is in front (the timer stops when it leaves), once more when it goes to the
 * background, and straight away when the network comes back. After failed
 * round trips the scheduled ones back off (20 s → 10 min). syncCloud is
 * single-flight, skips keys nobody wrote, and is a no-op until the sync
 * backend is configured.
 */
export default function CloudSync() {
  const toast = useToast();
  // The toast context value is re-created on every toast; keep the effect stable.
  const latest = useRef(toast);
  useEffect(() => {
    latest.current = toast;
  });

  useEffect(() => {
    let alive = true;
    let timer: number | null = null;

    const report = (batch: AppliedBatch) => {
      const n = batch.notes.length;
      const msg =
        n === 0
          ? `Claude 수정 ${batch.failed}건을 반영하지 못했어요`
          : n === 1
            ? `Claude: ${batch.notes[0]}`
            : `Claude가 ${n}건을 반영했어요`;
      latest.current.show(msg, {
        variant: n === 0 ? 'error' : 'info',
        action:
          n === 0
            ? undefined
            : {
                label: '되돌리기',
                onClick: () => {
                  batch.undo();
                  latest.current.show('되돌렸어요', 'info');
                },
              },
        durationMs: 7000,
        haptic: false, // background work, not a response to a tap
      });
    };
    const run = (opts: { keepalive?: boolean; scheduled?: boolean }) => {
      syncCloud(opts).then((batch) => {
        if (alive && batch) report(batch);
      });
    };
    const start = () => {
      if (timer === null) timer = window.setInterval(() => run({ scheduled: true }), TICK_MS);
    };
    const stop = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    };
    // Both directions: pull edits when the app comes forward, flush changes when it leaves.
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        run({ scheduled: true });
        start();
      } else {
        stop();
        run({ keepalive: true, scheduled: true });
      }
    };
    // Back online: retry now, whatever the backoff says.
    const onOnline = () => {
      if (document.visibilityState === 'visible') run({});
    };
    const first = () => {
      if (document.visibilityState !== 'visible') return;
      run({ scheduled: true });
      start();
    };

    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const idle =
      typeof w.requestIdleCallback === 'function'
        ? w.requestIdleCallback(first, { timeout: 2500 })
        : window.setTimeout(first, 400);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);

    return () => {
      alive = false;
      if (typeof w.cancelIdleCallback === 'function') w.cancelIdleCallback(idle);
      else window.clearTimeout(idle);
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  return null;
}
