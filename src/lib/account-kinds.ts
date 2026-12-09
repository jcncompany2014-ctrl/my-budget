import type { Account, RecurringItem } from '@/lib/types';

/**
 * What kind of money an account holds, for the numbers that need to know
 * (비상금, 바로 쓸 돈, 묶인 돈). Inferred at read time, so no stored data has to
 * be migrated; the account's own `locked` flag always wins.
 */

/** 정기결제 categories that put savings into an account (적금 · 청약). A plain 이체 does not lock its target. */
const SAVING_CATS = new Set(['saving']);

/**
 * Names that say a monthly transfer is savings that can't be touched — 적금,
 * 청약, 청년도약, 공제, 연금, 노란우산 — whatever category it was saved under
 * (the 정기결제 editor starts every item on 구독). '저축' alone says nothing:
 * 비상금 저축 is money kept at hand, a 저축은행 통장 an everyday account.
 */
const SAVING_NAME = /적금|청약|도약|공제|연금|노란\s*우산/;

/** An account named as money kept at hand: never locked by what is paid into it. */
const AT_HAND = /비상금|파킹/;

/**
 * Savings that can't be spent without a loss: flagged `locked`, given a 만기,
 * or paid into every month by a savings 정기결제 (청년도약계좌, 청약) — one
 * filed as 저축, or one whose name or target's name says savings. A 비상금 or
 * 파킹 통장 is not, whatever goes into it. Only bank-type accounts can be
 * locked; investment and receivable accounts are never spendable cash anyway.
 */
export function isLocked(a: Account, recurring: readonly RecurringItem[]): boolean {
  if (a.locked !== undefined) return a.locked;
  if (a.type !== 'bank') return false;
  if (a.maturity) return true;
  const own = `${a.name} ${a.bank ?? ''}`;
  if (AT_HAND.test(own) && !SAVING_NAME.test(own)) return false;
  return recurring.some(
    (r) =>
      r.toAcc === a.id &&
      !r.cancelledAt &&
      (SAVING_CATS.has(r.cat) || SAVING_NAME.test(`${r.name} ${own}`)),
  );
}

/**
 * Whether an account offers a 목표 금액: an investment account works toward
 * one. The business's 여유비 is a principle (원칙 · 사업 여유비), not a
 * target on one of its accounts; one typed there before is not read.
 */
export const offersTarget = (a: Pick<Account, 'type'>) => a.type === 'investment';

/** Money that can be spent today: bank and cash accounts that are not locked. */
export function isSpendable(a: Account, recurring: readonly RecurringItem[]): boolean {
  return (a.type === 'bank' || a.type === 'cash') && !isLocked(a, recurring);
}
