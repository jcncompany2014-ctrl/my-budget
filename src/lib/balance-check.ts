import { isSpendable } from '@/lib/account-kinds';
import { fmt } from '@/lib/format';
import type { Account, RecurringItem, Transaction } from '@/lib/types';

/**
 * 잔액 맞추기 — confirming the app's balances against the bank and card apps.
 *
 * The 돈 점검 offers a short list of accounts; each is either confirmed as it
 * is (`checkedAt` stamped) or corrected with one 잔액 보정 row, the same row
 * the wallet posts. (The wallet still carries its own copy of the correction
 * until it switches to this one.)
 */

/** At most this many accounts are offered — the check must stay a two-minute job. */
export const CHECK_LIMIT = 8;

/**
 * 0 — personal money that can be spent today (bank/cash, not locked savings),
 * 1 — personal cards, 2 — business bank accounts. Null: not offered.
 * An empty cash wallet (the seed 기본 지갑, say) is nothing to confirm.
 */
function group(a: Account, recurring: readonly RecurringItem[]): number | null {
  if (a.scope === 'personal') {
    if (a.type === 'card') return 1;
    if (!isSpendable(a, recurring)) return null;
    return a.type === 'cash' && a.balance === 0 ? null : 0;
  }
  if (a.type === 'bank') return 2;
  // A business "통장" kept as a cash account (the seed one) counts once it holds money.
  return a.type === 'cash' && a.balance !== 0 ? 2 : null;
}

/**
 * Accounts the check asks about: spendable personal bank/cash accounts,
 * personal cards and business bank accounts — main accounts first, then in
 * that order, at most `limit`. The order does not depend on balances, so a
 * row does not jump after it is corrected.
 */
export function checkableAccounts(
  accounts: readonly Account[],
  recurring: readonly RecurringItem[],
  limit = CHECK_LIMIT,
): Account[] {
  const offered: { a: Account; g: number; i: number }[] = [];
  accounts.forEach((a, i) => {
    const g = group(a, recurring);
    if (g !== null) offered.push({ a, g, i });
  });
  return offered
    .sort((x, y) => Number(!x.a.main) - Number(!y.a.main) || x.g - y.g || x.i - y.i)
    .slice(0, limit)
    .map((x) => x.a);
}

/** The figure a bank or card app shows: a card shows what is owed as a positive amount. */
export const shownBalance = (a: Pick<Account, 'type' | 'balance'>) =>
  a.type === 'card' ? -a.balance : a.balance;

/** What a typed figure means as a stored balance: a card's amount owed is negative. */
export const storedBalance = (a: Pick<Account, 'type'>, typed: number) =>
  a.type === 'card' ? -typed : typed;

/**
 * The 잔액 보정 row that brings `account` to `actual` (a stored balance):
 * category 'adjust', so it is neither income nor spending. Null when the
 * balance already matches.
 */
export function correctionRow(
  account: Account,
  actual: number,
  now: Date = new Date(),
): Transaction | null {
  const diff = Math.round((actual - account.balance) * 100) / 100;
  if (diff === 0 || !Number.isFinite(diff)) return null;
  return {
    id: `corr-${now.getTime().toString(36)}`,
    date: now.toISOString(),
    amount: diff,
    cat: 'adjust',
    merchant: '잔액 보정',
    memo: `${fmt(account.balance)} → ${fmt(actual)}`,
    acc: account.id,
    scope: account.scope,
  };
}

/** Whether the balance was confirmed at or after `since`. */
export function checkedSince(a: Pick<Account, 'checkedAt'>, since: Date): boolean {
  if (!a.checkedAt) return false;
  const t = Date.parse(a.checkedAt);
  return Number.isFinite(t) && t >= since.getTime();
}
