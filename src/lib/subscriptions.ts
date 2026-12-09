import type { RecurringItem, Transaction } from '@/lib/types';

/**
 * 구독 정리 helpers. (Foundation stub: detection and the cancellation watch are
 * filled in with the subscriptions screen.)
 */

/** A cancelled subscription that still charged after it was cancelled. */
export type ChargedAfterCancel = { item: RecurringItem; row: Transaction };

export function chargedAfterCancel(
  _items: readonly RecurringItem[],
  _tx: readonly Transaction[],
): ChargedAfterCancel[] {
  return [];
}
