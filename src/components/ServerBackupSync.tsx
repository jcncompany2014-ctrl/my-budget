'use client';

import { useEffect } from 'react';
import { syncPush } from '@/lib/push';
import { syncServerBackup } from '@/lib/server-backup';

const TICK_MS = 60_000;

/**
 * Keeps the server backup current: shortly after open, on returning to the
 * app, on a one-minute tick that only runs while the app is in front, and once
 * when it goes to the background. syncServerBackup does nothing until
 * auto-record has an address, answers "nothing changed" from write counters
 * without reading the ledger, and uploads at most once every few minutes.
 * The mornings the phone is to be told about (lib/push.ts) go on the same
 * beat; with notifications off that is one small read.
 */
export default function ServerBackupSync() {
  useEffect(() => {
    let timer: number | null = null;
    const tick = () => {
      void syncServerBackup();
      void syncPush();
    };
    const start = () => {
      if (timer === null) timer = window.setInterval(tick, TICK_MS);
    };
    const stop = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        tick();
        start();
      } else {
        stop();
        // Leaving: what changed since the last upload goes now.
        void syncServerBackup({ background: true });
        void syncPush();
      }
    };
    const onOnline = () => {
      if (document.visibilityState === 'visible') tick();
    };
    // After the launch generators have posted what fell due today.
    const first = window.setTimeout(() => {
      if (document.visibilityState !== 'visible') return;
      tick();
      start();
    }, 8000);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      window.clearTimeout(first);
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, []);
  return null;
}
