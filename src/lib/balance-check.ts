import { isSpendable } from '@/lib/account-kinds';
import { fmt } from '@/lib/format';
import type { Account, RecurringItem, Transaction } from '@/lib/types';

/**
 * 잔액 맞추기 — confirming the app's balances against the bank and card apps.
 *
 * The 돈 점검 offers a short list of accounts and the wallet opens any one of
 * them. Either way an account is confirmed as it is ('맞아요') or corrected
 * with one 잔액 보정 row — the same row from both screens — and `checkedAt`
 * is stamped; undoing takes the row back out and puts the earlier stamp back.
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
 * The figure a check starts from: what the bank or card app shows, as whole
 * won and a sign — a 마이너스 account, or a card in credit after a refund.
 * Typed back unchanged (`neg ? -won : won`) it is the stored balance again,
 * to the won.
 */
export function shownFigure(a: Pick<Account, 'type' | 'balance'>): { won: number; neg: boolean } {
  const shown = shownBalance(a);
  return { won: Math.round(Math.abs(shown)), neg: shown < 0 };
}

/** A balance in whole won as the screens print it: the size rounded, the sign kept. */
const wonShown = (x: number) => Math.sign(x) * Math.round(Math.abs(x));

/**
 * What a 잔액 보정 to `actual` (a stored balance) posts: the difference to the
 * cent, or 0 when the two read the same to the won — a figure the bank's
 * screen and this one both print alike is not corrected.
 */
export function correctionAmount(account: Pick<Account, 'balance'>, actual: number): number {
  const diff = Math.round((actual - account.balance) * 100) / 100;
  if (!Number.isFinite(diff) || wonShown(actual) === wonShown(account.balance)) return 0;
  return diff;
}

const signed = (won: number) => `${won < 0 ? '−' : ''}${fmt(won)}`;

/**
 * The 잔액 보정 row that brings `account` to `actual` (a stored balance):
 * category 'adjust', so it is neither income nor spending. Null when the
 * balance already matches. The memo keeps both signs — a 마이너스 account
 * corrected to a positive balance must read that way.
 */
export function correctionRow(
  account: Account,
  actual: number,
  now: Date = new Date(),
): Transaction | null {
  const amount = correctionAmount(account, actual);
  if (amount === 0) return null;
  return {
    id: `corr-${now.getTime().toString(36)}`,
    date: now.toISOString(),
    amount,
    cat: 'adjust',
    merchant: '잔액 보정',
    memo: `${signed(account.balance)} → ${signed(actual)}`,
    acc: account.id,
    scope: account.scope,
  };
}

/**
 * One balance check, ready to write: the 잔액 보정 row (none for '맞아요', or
 * when the typed figure already matches), the `checkedAt` stamp, and the patch
 * that puts the previous stamp back when it is undone. Write the row before
 * the stamp, so the stamp lands on the corrected balance; undo removes the row
 * and writes `unstamp`.
 */
export type BalanceCheck = {
  row: Transaction | null;
  stamp: { checkedAt: string };
  unstamp: { checkedAt: string | undefined };
};

/** '맞아요' (no row) or a 잔액 보정 — `correctionRow(account, storedBalance(account, typed))`. */
export function balanceCheck(
  account: Pick<Account, 'checkedAt'>,
  row: Transaction | null = null,
  now: Date = new Date(),
): BalanceCheck {
  return {
    row,
    stamp: { checkedAt: now.toISOString() },
    unstamp: { checkedAt: account.checkedAt },
  };
}

/* ─── The accounts editor ───────────────────────────────────────────────── */

/**
 * What an edit in the accounts editor writes: only the fields it changed. A
 * balance a notice moved, a card learned from one, or a `checkedAt` stamped by
 * a balance check while the editor was open stays as the store has it.
 */
export function editedFields(before: Account, after: Account): Partial<Account> {
  const was = before as unknown as Record<string, unknown>;
  const now = after as unknown as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (now[k] !== was[k]) patch[k] = now[k];
  }
  return patch as Partial<Account>;
}

/**
 * What the editor saves: the draft without the fields its final kind does not
 * have, so a kind changed on the way leaves nothing behind that would still
 * count — a 주거래 flag on a card, a 묶인 돈 flag that hides cash from 바로 쓸
 * 돈, billing on a card without a payment day. Only the kind decides; while
 * the sheet is open nothing is dropped, so switching kinds back loses nothing.
 */
export function savedAccount(draft: Account): Account {
  const t = draft.type;
  const a: Account = { ...draft };
  // Billing only means something on a card with a payment day.
  if (!(t === 'card' && draft.billingDay)) {
    a.billingDay = undefined;
    a.cycleStartDay = undefined;
    a.billingAccountId = undefined;
    a.autoBilling = undefined;
    a.billingPostedThrough = undefined;
  }
  // 주거래 and 저축 자동 이체 are a bank's (the seed wallets are cash and main).
  if (t !== 'bank' && t !== 'cash') {
    a.main = undefined;
    a.savingsTarget = undefined;
  }
  if (t !== 'bank' && t !== 'investment') {
    a.locked = undefined;
    a.maturity = undefined;
  }
  if (t === 'card' || t === 'receivable') a.target = undefined;
  if (t !== 'receivable') {
    a.lentAt = undefined;
    a.promisedAt = undefined;
    a.ownerLoan = undefined;
  }
  return a;
}

/** Whether the balance was confirmed at or after `since`. */
export function checkedSince(a: Pick<Account, 'checkedAt'>, since: Date): boolean {
  if (!a.checkedAt) return false;
  const t = Date.parse(a.checkedAt);
  return Number.isFinite(t) && t >= since.getTime();
}

/**
 * What a tap on '맞아요' writes. Not confirmed since `since`: a stamp, and
 * `visit` remembers the stamp it replaced (once per visit — a 고치기 records
 * it too). Confirmed: off again — back to that remembered stamp when it was
 * not a confirmation itself, else no stamp, with `undo` holding the one that
 * was there so the caller can offer it back. A confirmation from before the
 * visit is never erased silently.
 */
export function confirmTap(
  a: Pick<Account, 'id' | 'checkedAt'>,
  since: Date,
  visit: Map<string, string | undefined>,
  now: Date = new Date(),
): { checkedAt: string | undefined; undo?: string } {
  if (!checkedSince(a, since)) {
    if (!visit.has(a.id)) visit.set(a.id, a.checkedAt);
    return { checkedAt: now.toISOString() };
  }
  const before = visit.get(a.id);
  if (visit.has(a.id) && !checkedSince({ checkedAt: before }, since)) return { checkedAt: before };
  return { checkedAt: undefined, undo: a.checkedAt };
}
