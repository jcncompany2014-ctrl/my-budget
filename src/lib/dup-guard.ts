import { localDayKey } from '@/lib/dates';
import type { Scope, Transaction } from '@/lib/types';

/** A hand entry this close to a notification row of the same amount is probably the same payment. */
export const HAND_TWIN_MS = 60 * 60_000;

/**
 * The row a card notice already recorded for a payment being typed by hand:
 * same amount, within an hour, whatever the shop is called (the notice says
 * '스타벅스 역삼점', the hand entry '스타벅스'). Undefined when none.
 *
 * The row counts when it is in the draft's ledger, when it is a 사업 대납 row
 * (my own money) and the draft is personal, or when it is on the draft's own
 * account (`acc`), whichever ledger it was filed in. A draft dated from the
 * calendar (`backdated`) carries no real time of day: the whole day is looked at.
 */
export function notificationTwin(
  rows: readonly Transaction[],
  draft: { amount: number; date: string; scope: Scope; acc?: string; backdated?: boolean },
  windowMs = HAND_TWIN_MS,
): Transaction | undefined {
  const at = Date.parse(draft.date);
  if (!Number.isFinite(at) || draft.amount === 0) return undefined;
  const day = draft.backdated ? localDayKey(new Date(at)) : undefined;
  let best: Transaction | undefined;
  let bestDt = Number.POSITIVE_INFINITY;
  for (const t of rows) {
    if (t.source !== 'notification' || t.amount !== draft.amount) continue;
    const ledger =
      (t.scope ?? 'personal') === draft.scope ||
      (t.reimburse !== undefined && draft.scope === 'personal') ||
      (draft.acc !== undefined && t.acc === draft.acc);
    if (!ledger) continue;
    const when = Date.parse(t.date);
    const dt = Math.abs(when - at);
    const near = day ? localDayKey(new Date(when)) === day : dt <= windowMs;
    if (near && dt < bestDt) {
      best = t;
      bestDt = dt;
    }
  }
  return best;
}

/**
 * The row a card notice already recorded for a line saved in 빠른 입력: in its
 * ledger or on its own account (a 사업 대납 line is on my own card), near its
 * time — or anywhere on its day for a line dated from the calendar, whose
 * clock time is only when it was typed.
 */
export function handEntryTwin(
  rows: readonly Transaction[],
  tx: Pick<Transaction, 'amount' | 'date' | 'scope' | 'acc' | 'reimburse'>,
  now: Date = new Date(),
): Transaction | undefined {
  const draft = { amount: tx.amount, date: tx.date, scope: tx.scope ?? 'personal', acc: tx.acc };
  const backdated = localDayKey(tx.date) !== localDayKey(now);
  const twinOf = (d: typeof draft) =>
    notificationTwin(rows, d) ??
    (backdated ? notificationTwin(rows, { ...d, backdated }) : undefined);
  return twinOf(draft) ?? (tx.reimburse ? twinOf({ ...draft, scope: 'personal' }) : undefined);
}
