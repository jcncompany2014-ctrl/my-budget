const formatter = new Intl.NumberFormat('ko-KR');

export const fmt = (n: number) => formatter.format(Math.round(Math.abs(n)));
export const fmtKRW = (n: number) => fmt(n) + '원';
export const fmtSigned = (n: number) => (n < 0 ? '-' : '+') + fmt(n) + '원';

export const fmtShort = (n: number) => {
  const a = Math.abs(n);
  // One sign rule for every size: −5,000 is '-5,000', as −50,000 is '-5만'.
  const sign = n < 0 && Math.round(a) > 0 ? '-' : '';
  if (a >= 100_000_000) return sign + (a / 100_000_000).toFixed(1).replace(/\.0$/, '') + '억';
  // One decimal below 100만 — whole-만 rounding showed 14,900 as "1만" and 15,000 as "2만".
  if (a >= 1_000_000) return sign + formatter.format(Math.round(a / 10_000)) + '만';
  if (a >= 10_000) return sign + (a / 10_000).toFixed(1).replace(/\.0$/, '') + '만';
  return sign + fmt(a);
};

/**
 * Money that moves without being spending or income: transfers, 대표 인출 ·
 * 대표 보수 (cross-ledger, see owner-ledger.ts), 투자·출자금, savings, loan
 * principal on the business side and 잔액 보정. 설비 · 보증금 · 환급·이자 are
 * business money that is neither the month's cost nor 매출 — the P&L and the
 * cash flow show them on their own lines.
 */
const TRANSFER_LIKE_CATS = new Set([
  'transfer',
  'biz_transfer',
  'biz_owner_draw',
  'biz_capital',
  'owner_pay',
  'saving',
  'biz_loan_principal',
  'adjust',
  // Business money that is neither this month's cost nor revenue
  'biz_capex',
  'biz_deposit',
  'biz_nonop',
]);

/** Business categories are all 'biz_…' — none of them is ever part of a personal figure. */
const isBusinessCat = (catId: string) => catId.startsWith('biz_');

/** Categories a budget can meaningfully cap — i.e. ones whose rows count as spending. */
export const isSpendingCategory = (catId: string) => !TRANSFER_LIKE_CATS.has(catId);

/**
 * Returns true when the transaction represents real spending (operating expense).
 * Excludes transfers, owner draws/contributions, and saving moves.
 */
export const isExpense = (t: { amount: number; cat: string; transferPairId?: string }) =>
  t.amount < 0 && !TRANSFER_LIKE_CATS.has(t.cat) && !t.transferPairId;

/**
 * Returns true when the transaction represents real income (operating revenue).
 */
export const isIncome = (t: { amount: number; cat: string; transferPairId?: string }) =>
  t.amount > 0 && !TRANSFER_LIKE_CATS.has(t.cat) && !t.transferPairId;

/**
 * Money that came in for the personal ledger: income, plus what the owner
 * draws from the business (대표 보수) — the user lives on that. A 대납 정산
 * transfer (pair id 'settle-…') is the business paying back what it owed, not
 * income. A row under a business category never counts, whatever its ledger.
 */
export const isPersonalInflow = (t: { amount: number; cat: string; transferPairId?: string }) =>
  !isBusinessCat(t.cat) &&
  (isIncome(t) ||
    (t.cat === 'owner_pay' && t.amount > 0 && !t.transferPairId?.startsWith('settle-')));

/**
 * Expand a transaction into category-amount pairs, honoring splits if present.
 * If splits exist, each split is its own (cat, amount). Otherwise the whole tx.
 */
export function expandByCategory(t: {
  cat: string;
  amount: number;
  splits?: { cat: string; amount: number }[];
}): { cat: string; amount: number }[] {
  if (t.splits && t.splits.length > 0) {
    return t.splits.map((s) => ({
      cat: s.cat,
      amount: t.amount < 0 ? -Math.abs(s.amount) : Math.abs(s.amount),
    }));
  }
  return [{ cat: t.cat, amount: t.amount }];
}

/**
 * Spending per category: real expenses only, each split counted under its own
 * category. The one definition behind budgets, alerts and category rankings.
 */
export function spendByCategory(
  txs: {
    amount: number;
    cat: string;
    transferPairId?: string;
    splits?: { cat: string; amount: number }[];
  }[],
): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of txs) {
    if (!isExpense(t)) continue;
    for (const part of expandByCategory(t)) {
      map.set(part.cat, (map.get(part.cat) ?? 0) + Math.abs(part.amount));
    }
  }
  return map;
}
