import type { Account, RecurringItem } from '@/lib/types';

/**
 * What kind of money an account holds, for the numbers that need to know
 * (비상금, 바로 쓸 돈, 묶인 돈). Inferred at read time, so no stored data has to
 * be migrated; the account's own `locked` flag always wins.
 */

/** 정기결제 categories that put savings into an account (적금 · 청약). A plain 이체 does not lock its target. */
const SAVING_CATS = new Set(['saving']);

/**
 * Savings that can't be spent without a loss: flagged `locked`, given a 만기,
 * or paid into every month by a savings 정기결제 (청년도약계좌, 청약). Only
 * bank-type accounts can be locked; investment and receivable accounts are
 * never spendable cash anyway.
 */
export function isLocked(a: Account, recurring: readonly RecurringItem[]): boolean {
  if (a.locked !== undefined) return a.locked;
  if (a.type !== 'bank') return false;
  if (a.maturity) return true;
  return recurring.some((r) => r.toAcc === a.id && !r.cancelledAt && SAVING_CATS.has(r.cat));
}

/** Money that can be spent today: bank and cash accounts that are not locked. */
export function isSpendable(a: Account, recurring: readonly RecurringItem[]): boolean {
  return (a.type === 'bank' || a.type === 'cash') && !isLocked(a, recurring);
}
