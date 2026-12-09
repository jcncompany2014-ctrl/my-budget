import type { Scope, Transaction } from '@/lib/types';

/** A hand entry this close to a notification row of the same amount is probably the same payment. */
export const HAND_TWIN_MS = 60 * 60_000;

/**
 * The row a card notice already recorded for a payment being typed by hand:
 * same amount, same ledger, within an hour, whatever the shop is called (the
 * notice says '스타벅스 역삼점', the hand entry '스타벅스'). Undefined when none.
 */
export function notificationTwin(
  rows: readonly Transaction[],
  draft: { amount: number; date: string; scope: Scope },
  windowMs = HAND_TWIN_MS,
): Transaction | undefined {
  const at = Date.parse(draft.date);
  if (!Number.isFinite(at) || draft.amount === 0) return undefined;
  let best: Transaction | undefined;
  let bestDt = Number.POSITIVE_INFINITY;
  for (const t of rows) {
    if (t.source !== 'notification' || t.amount !== draft.amount) continue;
    if ((t.scope ?? 'personal') !== draft.scope) continue;
    const dt = Math.abs(Date.parse(t.date) - at);
    if (dt <= windowMs && dt < bestDt) {
      best = t;
      bestDt = dt;
    }
  }
  return best;
}
