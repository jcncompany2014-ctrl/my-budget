'use client';

import { type InboxLogEntry, settledNoticeIds } from '@/lib/inbox-import';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue, writeStorageValue } from '@/lib/store-factory';

/**
 * Forget which queued notices this device has already imported, and make the
 * next pull a full read of the queue.
 *
 * Called after every restore. A restore can bring back an older ledger that
 * lacks rows this device imported; without this, their notices — still on the
 * server — would be skipped as "already imported" and then acknowledged, i.e.
 * deleted without ever reaching the ledger. Rows that do exist are not added
 * twice: import checks for the `ntf-<id>` row first — and for the row the
 * notice's own log entry points at, under whatever id the app gave it since
 * (a 정기결제 or loan payment it took the row as, a row typed by hand).
 *
 * Notices the restored log says were dealt with without a row to bring back
 * (matched to another row, cancelled, skipped) stay seen: planning one again
 * would undo what was decided.
 */
export function resetInboxSeen() {
  if (typeof window === 'undefined') return;
  const log = readStorageValue<InboxLogEntry[]>(KEYS.inboxLog, []);
  writeStorageValue<string[]>(KEYS.inboxSeen, Array.isArray(log) ? settledNoticeIds(log) : []);
  const status = readStorageValue<Record<string, unknown>>(KEYS.inboxStatus, {});
  if (status && typeof status === 'object' && 'lastDeepAt' in status) {
    const { lastDeepAt: _drop, ...rest } = status;
    writeStorageValue(KEYS.inboxStatus, rest);
  }
}
