import { isHistoryOnly } from '@/lib/integrity';
import type { Transaction } from '@/lib/types';

const PRINCIPAL_CATS = new Set(['loan_principal', 'biz_loan_principal']);

/**
 * The principal a row moved its loan by, signed like the row (0 for any other
 * row). Only the app's own loan rows count: the generator's
 * `loan-{year}-{month}-{loanId}` (or `…-p`), a recorded payment the engine
 * adopted under those ids, and an owner-loan move's `loan-repay-…` /
 * `loan-lend-…`. A row split by hand counts its 대출 원금 parts — the engine
 * took those off the loan when it adopted the row — any other row its whole
 * amount while it is filed as 대출 원금. A history-only copy (an opening row,
 * a statement import, a row a synced device kept as history) never moved its
 * loan, so it never moves it back.
 *
 * tx-effects keeps loans in step with these rows; reimburse keeps them out of
 * 사업 대납, which would file them as a business cost.
 */
export function principalOf(t: Transaction): number {
  if (!t.id.startsWith('loan-') || isHistoryOnly(t)) return 0;
  if (t.splits && t.splits.length > 0) {
    let parts = 0;
    for (const s of t.splits) if (PRINCIPAL_CATS.has(s.cat)) parts += Math.abs(s.amount);
    return t.amount < 0 ? -parts : parts;
  }
  return PRINCIPAL_CATS.has(t.cat) ? t.amount : 0;
}
