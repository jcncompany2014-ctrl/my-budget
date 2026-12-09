'use client';

import { DATA_FIXES } from '@/lib/persisted-keys';
import { DEBT_ONLY_CAT } from '@/lib/reimburse';
import { allTransactions, patchTransactions } from '@/lib/storage';

type Fix = { id: string; run: () => void };

/**
 * One-off corrections to data that is already on the device. Each runs once
 * (its id is remembered — and restored with the data it changed, see
 * lib/persisted-keys.ts) and does nothing where its rows do not exist. Rows
 * are changed through the storage primitives, so every screen sees the change
 * at once and no balance moves.
 */
const FIXES: Fix[] = [
  {
    // The opening 사업 대납 balance (a business purchase on the personal card,
    // paid in instalments) was loaded as a November business cost. It is a
    // debt the business owes, not this month's expense.
    id: '2026-11-14-opening-reimburse-as-debt',
    run() {
      const row = allTransactions().find((t) => t.id === 'reimb-open-20261114');
      if (!row || row.cat === DEBT_ONLY_CAT || !row.reimburse) return;
      patchTransactions([row.id], { cat: DEBT_ONLY_CAT });
    },
  },
];

export function runDataFixes() {
  if (typeof window === 'undefined') return;
  let done: string[] = [];
  try {
    const saved = JSON.parse(window.localStorage.getItem(DATA_FIXES) ?? '[]') as unknown;
    done = Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    done = [];
  }
  const pending = FIXES.filter((f) => !done.includes(f.id));
  if (pending.length === 0) return;
  for (const fix of pending) {
    try {
      fix.run();
      done.push(fix.id);
    } catch {
      // Left pending: it is tried again on the next launch.
    }
  }
  try {
    window.localStorage.setItem(DATA_FIXES, JSON.stringify(done));
  } catch {
    /* storage full — the fixes are idempotent and simply run again */
  }
}
