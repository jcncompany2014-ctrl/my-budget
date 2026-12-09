'use client';

import { KEYS } from '@/lib/storage-keys';
import { createListStore, readStorageValue } from '@/lib/store-factory';

/**
 * Monthly 돈 점검 — one record per month, frozen when the check is done (or
 * written automatically on day 8 if it was skipped). The snapshot's shape is
 * defined by buildMoneySnapshot below.
 *
 * (Foundation stub: the check screen and the snapshot builder fill this in.)
 */
export type MoneyCheck = {
  /** 'YYYY-MM' of the month the check is about. */
  id: string;
  /** When it was done (ISO). */
  doneAt: string;
  /** Written automatically because the check was skipped. */
  auto?: boolean;
  /** Balances confirmed in the check, of how many offered. */
  checked: number;
  total: number;
  snapshot: unknown;
};

export const useMoneyChecks = createListStore<MoneyCheck>(KEYS.moneyChecks, []);

export function readMoneyChecks(): MoneyCheck[] {
  return readStorageValue<MoneyCheck[]>(KEYS.moneyChecks, []);
}

export function checkFor(checks: readonly MoneyCheck[], ym: string): MoneyCheck | undefined {
  return checks.find((c) => c.id === ym);
}

/** Run from app maintenance: writes last month's record on day 8 if the check was skipped. */
export function ensureMonthlySnapshot(): void {}
