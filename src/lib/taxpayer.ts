'use client';

import { KEYS } from '@/lib/storage-keys';
import { createValueStore, readStorageValue } from '@/lib/store-factory';
import { SIMPLIFIED_INPUT_RATE, SIMPLIFIED_VALUE_ADDED, vatOf } from '@/lib/vat';

/**
 * 과세 유형 — the one place it is kept. (BusinessProfile.taxClass is an old
 * copy that nothing reads any more.)
 */
export type TaxpayerType = 'general' | 'simplified';

export const TAXPAYER_LABEL: Record<TaxpayerType, string> = {
  general: '일반과세자',
  simplified: '간이과세자',
};

const valid = (v: unknown): TaxpayerType | null =>
  v === 'general' || v === 'simplified' ? v : null;

export const useTaxpayerType = createValueStore<TaxpayerType>(KEYS.taxpayerType, 'general', {
  validate: valid,
});

/** Current type for non-React callers. */
export function readTaxpayerType(): TaxpayerType {
  return valid(readStorageValue<unknown>(KEYS.taxpayerType, null)) ?? 'general';
}

/**
 * VAT to pay on `revenue` and deductible `purchase` (both VAT included),
 * floored at zero. Kept for older callers — the 세금 screen uses the signed
 * estimate in lib/vat.ts, which also shows a refund.
 */
export function estimateVAT(revenue: number, purchase: number, type: TaxpayerType) {
  if (type === 'simplified') {
    return Math.max(
      0,
      Math.round(revenue * SIMPLIFIED_VALUE_ADDED * 0.1) -
        Math.round(Math.max(0, purchase) * SIMPLIFIED_INPUT_RATE),
    );
  }
  return Math.max(0, vatOf(revenue) - vatOf(purchase));
}
