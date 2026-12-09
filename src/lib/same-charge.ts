import { findBrand } from '@/lib/brands';

export function merchantKey(s: string): string {
  return s.toLowerCase().replace(/[\s()[\]·.,_*-]/g, '');
}

/** "스타벅스" and "스타벅스코리아(주)" are the same shop; an empty name matches nothing. */
export function sameMerchant(a: string, b: string): boolean {
  const x = merchantKey(a);
  const y = merchantKey(b);
  return x.length > 0 && y.length > 0 && (x.includes(y) || y.includes(x));
}

/** One brand under two spellings: "넷플릭스" · "NETFLIX.COM", "Claude" · "ANTHROPIC". */
export function sameBrand(a: string, b: string): boolean {
  const brand = findBrand(a);
  return !!brand && brand.id === findBrand(b)?.id;
}

/**
 * Whether two records of a charge agree on *what* it was, beyond the amount:
 * filed under the same category, named alike, or the same brand under two
 * spellings ("넷플릭스" · "NETFLIX.COM").
 *
 * An equal amount on the same account a few days apart is otherwise just a
 * coincidence — and treating a coincidence as "already recorded" drops a real
 * payment without a trace.
 */
export function sameCharge(
  a: { merchant: string; cat: string },
  b: { merchant: string; cat: string },
): boolean {
  if (a.cat === b.cat) return true;
  if (sameMerchant(a.merchant, b.merchant)) return true;
  return sameBrand(a.merchant, b.merchant);
}

const VARIABLE_CATS = new Set([
  'telecom',
  'insurance',
  'biz_utility',
  'biz_insurance',
  'biz_cloud',
]);
const TELECOM_BRANDS = new Set(['skt', 'kt', 'lguplus']);

/** A bill whose amount moves from month to month: phone, 관리비·공과금, insurance. */
export function isVariableBill(t: { cat: string; merchant: string }): boolean {
  if (VARIABLE_CATS.has(t.cat)) return true;
  if (TELECOM_BRANDS.has(findBrand(t.merchant)?.id ?? '')) return true;
  return t.cat === 'living' && /관리비|전기|수도|가스/.test(t.merchant);
}

type Money = { krw: number; fxAmount?: number; fxCurrency?: string };

/**
 * What the app posted for a 정기결제 against what was charged for it.
 * A fixed won price is the same to the won. A bill that varies may be 10% off
 * (at least 1,000원). A dollar price is compared in dollars when both sides
 * carry them (10%), else in won converted at some day's rate (7%).
 */
export function postedAmountMatches(
  posted: Money & { variable?: boolean },
  charged: Money,
): boolean {
  const p = Math.abs(posted.krw);
  const c = Math.abs(charged.krw);
  if (posted.fxCurrency && posted.fxAmount) {
    if (charged.fxCurrency === posted.fxCurrency && charged.fxAmount) {
      return Math.abs(charged.fxAmount - posted.fxAmount) <= Math.abs(posted.fxAmount) * 0.1;
    }
    return Math.abs(c - p) <= p * 0.07;
  }
  if (posted.variable) return Math.abs(c - p) <= Math.max(p * 0.1, 1_000);
  return c === p;
}
