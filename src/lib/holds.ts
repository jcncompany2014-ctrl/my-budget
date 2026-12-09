'use client';

import { KEYS } from '@/lib/storage-keys';
import { createListStore, readStorageValue } from '@/lib/store-factory';
import type { Hold } from '@/lib/types';

/**
 * 큰 지출 룰: a big purchase is written down first and decided after 24 hours.
 * (Foundation: the store and the "ready to decide" rule; the screens build on it.)
 */
export const HOLD_MS = 24 * 3_600_000;

export const useHolds = createListStore<Hold>(KEYS.holds, []);

export function readHolds(): Hold[] {
  return readStorageValue<Hold[]>(KEYS.holds, []);
}

/** Holds whose 24 hours are up and that are still undecided, oldest first. */
export function holdsReady(holds: readonly Hold[], now = Date.now()): Hold[] {
  return holds
    .filter((h) => !h.decision && now - Date.parse(h.createdAt) >= HOLD_MS)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
