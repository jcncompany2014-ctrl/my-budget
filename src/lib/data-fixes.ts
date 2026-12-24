'use client';

import { performAutoBackup } from '@/lib/auto-backup';
import { isIncomeCategory, isTransferCategory, suggestCategory } from '@/lib/categories';
import { refundedCategory } from '@/lib/flow';
import { DATA_FIXES } from '@/lib/persisted-keys';
import { DEBT_ONLY_CAT } from '@/lib/reimburse';
import { sameMerchant } from '@/lib/same-charge';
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
  {
    // Refunds used to be written as income (환급·환불). One that gives back a charge
    // in the ledger belongs under that charge's category, where it lowers spending.
    id: '2026-12-24-refund-to-its-spending',
    run() {
      const rows = allTransactions();
      for (const t of rows) {
        if (t.scope === 'business' || t.cat !== 'refund' || t.amount <= 0 || t.transferPairId)
          continue;
        const cat = refundedCategory(t, rows);
        if (cat) patchTransactions([t.id], { cat });
      }
    },
  },
  {
    // A business 승인취소 that found nothing to take back was written as 기타 매출. It
    // is a cost given back: under that shop's cost, or 환급·이자 when none is known.
    id: '2026-12-24-business-cancel-is-not-sales',
    run() {
      const rows = allTransactions();
      for (const t of rows) {
        if (t.scope !== 'business' || t.cat !== 'biz_other' || t.amount <= 0) continue;
        if (t.source !== 'notification' || !/승인취소/.test(t.memo ?? '')) continue;
        const charge = rows.find(
          (r) =>
            r.scope === 'business' &&
            r.amount < 0 &&
            !r.transferPairId &&
            !isTransferCategory(r.cat) &&
            sameMerchant(r.merchant, t.merchant),
        );
        const cat = charge?.cat ?? suggestCategory(t.merchant, 'business');
        patchTransactions([t.id], { cat: cat && !isIncomeCategory(cat) ? cat : 'biz_nonop' });
      }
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
  // As it was before any of them, to go back to (설정 → 자동 백업으로 되돌리기).
  if (allTransactions().length > 0) performAutoBackup();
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
