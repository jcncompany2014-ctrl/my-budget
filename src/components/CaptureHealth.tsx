'use client';

import { AlertCircle, BellOff, ChevronRight, CirclePause, X } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useSyncExternalStore } from 'react';
import { captureHealth, type CaptureHealth as Health } from '@/lib/capture-health';
import {
  dismissCaptureRow,
  getServerQueues,
  subscribeServerQueues,
  useInboxKey,
  useInboxLog,
  useInboxPaused,
  useInboxStatus,
} from '@/lib/inbox';
import { useServerBackup } from '@/lib/server-backup';

const NONE: Health = { state: 'off', text: '', href: '', tone: 'muted', dismissible: false };

/**
 * Whether auto-record works, from stored status only: the last pulls, the
 * server backup, and the server's answer about waiting queues (asked by
 * InboxSync, kept in memory). No ledger scan.
 */
export function useCaptureHealth(): Health {
  const { value: key, ready } = useInboxKey();
  const { value: paused } = useInboxPaused();
  const { value: status } = useInboxStatus();
  const { value: backup } = useServerBackup();
  const { items: log } = useInboxLog();
  const server = useSyncExternalStore(
    subscribeServerQueues,
    () => getServerQueues(key),
    () => null,
  );
  // Before lastImportAt was kept, the newest log entry is the best record of it.
  const lastImportAt = status.lastImportAt ?? log[0]?.at;
  return useMemo(() => {
    if (!ready) return NONE;
    return captureHealth({
      now: Date.now(),
      hasKey: !!key,
      paused: paused === true,
      lastError: status.lastError,
      errorSince: status.errorSince,
      lastImportAt,
      held: !!key && !!backup.held && !backup.off,
      server,
      dismissed: status.dismissed,
    });
  }, [ready, key, paused, status, backup, lastImportAt, server]);
}

/** The one line that says auto-record has stopped, and what to do. Nothing while it works. */
export default function CaptureHealth({ health }: { health: Health }) {
  if (health.state === 'ok' || health.state === 'off') return null;
  const danger = health.tone === 'danger';
  const Icon = health.state === 'paused' ? CirclePause : danger ? AlertCircle : BellOff;
  const occurrence = health.occurrence;
  return (
    <div
      className="flex items-center rounded-2xl"
      style={{ background: danger ? 'var(--color-danger-soft)' : 'var(--color-card)' }}
    >
      <Link
        href={health.href}
        className="tap flex min-w-0 flex-1 items-center gap-2.5 py-3 pl-4 pr-3"
      >
        <Icon
          size={17}
          strokeWidth={2.4}
          color={danger ? 'var(--color-danger-ink)' : 'var(--color-text-3)'}
          className="shrink-0"
        />
        <span
          className="min-w-0 flex-1"
          style={{
            color: danger ? 'var(--color-danger-ink)' : 'var(--color-text-2)',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
            lineHeight: 1.4,
          }}
        >
          {health.text}
        </span>
        {!health.dismissible && (
          <ChevronRight
            size={18}
            strokeWidth={2.4}
            color={danger ? 'var(--color-danger-ink)' : 'var(--color-text-3)'}
            className="shrink-0"
          />
        )}
      </Link>
      {health.dismissible && occurrence && (
        <button
          type="button"
          onClick={() => dismissCaptureRow(occurrence)}
          aria-label="닫기"
          className="tap mr-1.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{ color: danger ? 'var(--color-danger-ink)' : 'var(--color-text-3)' }}
        >
          <X size={16} strokeWidth={2.6} />
        </button>
      )}
    </div>
  );
}
