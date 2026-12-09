'use client';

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
 * twice: import checks for the `ntf-<id>` row first.
 */
export function resetInboxSeen() {
  if (typeof window === 'undefined') return;
  writeStorageValue<string[]>(KEYS.inboxSeen, []);
  const status = readStorageValue<Record<string, unknown>>(KEYS.inboxStatus, {});
  if (status && typeof status === 'object' && 'lastDeepAt' in status) {
    const { lastDeepAt: _drop, ...rest } = status;
    writeStorageValue(KEYS.inboxStatus, rest);
  }
}
