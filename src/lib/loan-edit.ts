import { localDayKey, parseLocalDay } from '@/lib/dates';
import { isOwnerLoanDebt } from '@/lib/owner-ledger';
import type { Loan } from '@/lib/types';

/**
 * What the loans editor writes. Only the fields the sheet changed are saved
 * (changedFields), so an auto payment or a sync that lands while it is open
 * keeps its `remaining` and `postedThrough`.
 */

/** The fields `after` changes from `before`; one it drops is kept as undefined, so it is removed. */
export function changedFields<T extends object>(before: T, after: T): Partial<T> {
  const was = before as unknown as Record<string, unknown>;
  const now = after as unknown as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (now[k] !== was[k]) patch[k] = now[k];
  }
  return patch as Partial<T>;
}

/**
 * A loan as the loans list reads it: what is still owed, what was repaid past
 * zero (`over` — a 대표 차입금 can be, mirroring a 사업자 대여금 below zero:
 * no debt, 초과 상환), what was repaid, and how much of the principal that is
 * (0–100).
 */
export function loanProgress(l: Pick<Loan, 'principal' | 'remaining'>): {
  owed: number;
  over: number;
  paid: number;
  pct: number;
} {
  const paid = Math.max(0, l.principal - l.remaining);
  return {
    owed: Math.max(0, l.remaining),
    over: Math.max(0, -l.remaining),
    paid,
    pct: l.principal > 0 ? Math.min(100, Math.round((paid / l.principal) * 100)) : 0,
  };
}

/**
 * `start` ('YYYY-MM-DD') plus `months`, on the same day — or on the last day
 * of a shorter month (08-31 + 6 → 02-28, not 03-03). Null when `start` does
 * not parse.
 */
export function addMonthsKey(start: string, months: number): string | null {
  const d = parseLocalDay(start);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = d.getMonth() + months;
  const last = new Date(y, m + 1, 0).getDate();
  return localDayKey(new Date(y, m, Math.min(d.getDate(), last)));
}

/**
 * The loan as the editor saves it.
 *  - A bank loan: switching auto payment on starts from now (`remaining` as
 *    typed already reflects every payment so far), and the maturity follows
 *    the loan date and the term.
 *  - A 대표 차입금 is repaid on 정산, together with the personal 사업자
 *    대여금, and keeps the date typed for it. Marked as one (`ownerLoan`), it
 *    has no terms: no rate, no term, no auto payment. One only named like it
 *    keeps what was typed — a name never erases a bank loan's terms.
 */
export function savedLoan(
  l: Loan,
  opts: { creating: boolean; wasAuto: boolean; now?: Date },
): Loan {
  if (isOwnerLoanDebt(l)) {
    if (l.ownerLoan !== true) return l;
    return {
      ...l,
      rate: 0,
      termMonths: 0,
      monthlyPayment: undefined,
      autoPayment: undefined,
      postedThrough: undefined,
    };
  }
  const stamped =
    l.autoPayment && (opts.creating || !opts.wasAuto)
      ? { ...l, postedThrough: (opts.now ?? new Date()).toISOString() }
      : l;
  const due = stamped.termMonths > 0 ? addMonthsKey(stamped.startDate, stamped.termMonths) : null;
  return due ? { ...stamped, dueDate: due } : stamped;
}
