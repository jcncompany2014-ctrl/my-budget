import { isSpendable } from '@/lib/account-kinds';
import { fallbackCategory, guessCategory } from '@/lib/auto-categorize';
import { CATEGORIES, isIncomeCategory, isTransferCategory } from '@/lib/categories';
import type { CategoryRule } from '@/lib/category-rules';
import { isHistoryOnly } from '@/lib/integrity';
import { principalOf } from '@/lib/loan-principal';
import type { Account, RecurringItem, Scope, Transaction } from '@/lib/types';

/**
 * 사업 대납 — business expenses paid with personal money.
 *
 * The row moves to the business ledger (so it counts as a business expense and
 * stops counting as personal spending) but keeps its personal account, whose
 * balance it already reduced. Until the business pays it back it is an amount
 * the business owes me: an asset on the personal side, a liability on the
 * business side. Settling posts one business → personal transfer.
 */

/**
 * Rows still open between me and the business: what it owes me for (minus), and
 * money I owe it back (plus — a 정산 차액, see lib/settle-gap.ts).
 */
export const isDue = (t: Transaction) => t.reimburse === 'due' && t.amount !== 0;

export const dueTotal = (txs: Transaction[]) =>
  txs.reduce((s, t) => (isDue(t) ? s - t.amount : s), 0);

/**
 * Can this row be flagged as paid on behalf of the business? Never a loan
 * repayment the app took off its loan (principalOf): filed as a business cost,
 * it would no longer be the 원금 that paid the loan down.
 */
export function canReimburse(t: Transaction, accounts: Account[]): boolean {
  if (t.amount >= 0 || t.transferPairId || isTransferCategory(t.cat)) return false;
  if ((t.scope ?? 'personal') !== 'personal') return false;
  if (principalOf(t) !== 0) return false;
  return accounts.find((a) => a.id === t.acc)?.scope === 'personal';
}

/** A cost moving to `scope`'s ledger: my rules, then how the shop was filed there, else 기타. */
function categoryFor(
  merchant: string,
  scope: Scope,
  history: readonly Transaction[],
  rules: readonly CategoryRule[],
): string {
  const fits = (cat: string) =>
    CATEGORIES[cat]?.scope === scope && !isTransferCategory(cat) && !isIncomeCategory(cat);
  return (
    guessCategory(merchant, scope, history, rules, 'expense', fits) ??
    fallbackCategory(scope, 'expense')
  );
}

/**
 * Whether a new charge at `merchant` should be filed as 대납 without asking:
 * the last purchases there (two or more, up to three) were all paid for the
 * business. One personal purchase in between switches it off again.
 */
export function usuallyReimbursed(merchant: string, history: Transaction[]): boolean {
  const key = merchant.trim().toLowerCase();
  if (!key) return false;
  const last: Transaction[] = [];
  for (const t of history) {
    if (t.amount >= 0 || t.transferPairId || t.merchant.trim().toLowerCase() !== key) continue;
    let i = last.length;
    while (i > 0 && last[i - 1].date < t.date) i--;
    if (i < 3) {
      last.splice(i, 0, t);
      if (last.length > 3) last.pop();
    }
  }
  return last.length >= 2 && last.every((t) => t.reimburse !== undefined);
}

/**
 * A 대납 row is normally a business cost. One that is not — an instalment
 * purchase the business will pay back over time, say — is carried as debt only:
 * it stays on the 정산 list and in both ledgers' net worth, but under a transfer
 * category, so it is in nobody's spending or P&L.
 */
export const DEBT_ONLY_CAT = 'biz_transfer';
export const isCosted = (t: Transaction) => t.cat !== DEBT_ONLY_CAT;

/** Carry a 대납 row as debt only, or count it as a business cost again. */
export function costPatch(
  t: Transaction,
  costed: boolean,
  history: readonly Transaction[],
  rules: readonly CategoryRule[] = [],
): Partial<Transaction> {
  return costed
    ? { cat: categoryFor(t.merchant, 'business', history, rules) }
    : { cat: DEBT_ONLY_CAT, splits: undefined };
}

/** A split row changing ledgers: the parts belong to the old one, so the row goes over whole. */
const wholeRow = (t: Transaction) => (t.splits ? { splits: undefined } : {});

/** The fields to change so a personal expense becomes a business one I am owed for. */
export function toBusinessPatch(
  t: Transaction,
  history: readonly Transaction[],
  rules: readonly CategoryRule[] = [],
): Partial<Transaction> {
  return {
    scope: 'business',
    cat: categoryFor(t.merchant, 'business', history, rules),
    reimburse: 'due',
    ...wholeRow(t),
  };
}

/** …and back: it was my own spending after all. */
export function toPersonalPatch(
  t: Transaction,
  history: readonly Transaction[],
  rules: readonly CategoryRule[] = [],
): Partial<Transaction> {
  return {
    scope: 'personal',
    cat: categoryFor(t.merchant, 'personal', history, rules),
    reimburse: undefined,
    ...wholeRow(t),
  };
}

/**
 * The accounts a 정산 pays out of (business) or into (personal): bank and cash
 * that can be spent today — never locked savings (청년도약 · 청약 · 공제), a
 * receivable or a card.
 */
export function payoutAccounts(
  accounts: readonly Account[],
  recurring: readonly RecurringItem[],
  scope: Scope,
): Account[] {
  return accounts.filter((a) => a.scope === scope && isSpendable(a, recurring));
}

/**
 * The transfer that settles `rows`: one leg on the business account, one on the
 * personal account, both outside income and expense. The business pays me —
 * or, when what I owe it back is more than it owes me, I pay the business.
 */
export function buildSettlement(args: {
  rows: Transaction[];
  from: Account;
  to: Account;
  /** ISO timestamp for both legs. */
  date: string;
  /** Unique suffix for the ids (callers pass a timestamp). */
  seq: string;
  memo?: string;
}): Transaction[] {
  const { rows, from, to, date, seq } = args;
  const amount = dueTotal(rows);
  if (amount === 0) return [];
  const back = amount < 0;
  const pairId = `settle-${seq}`;
  const memo = args.memo ?? `대납 ${rows.filter(isDue).length}건 정산`;
  const leg = (biz: boolean): Transaction => ({
    id: `${pairId}-${biz ? 'a' : 'b'}`,
    date,
    amount: biz ? -amount : amount,
    // 사장 인출 / 사장 보수 are the cross-ledger transfer categories — neither is income nor expense.
    cat: biz ? 'biz_owner_draw' : 'owner_pay',
    merchant: `대납 정산 ${biz === back ? '←' : '→'} ${biz ? to.name : from.name}`,
    memo,
    acc: biz ? from.id : to.id,
    scope: biz ? from.scope : to.scope,
    transferPairId: pairId,
    transferTo: biz ? to.id : from.id,
    transferCrossMode: from.scope !== to.scope,
    // Adding this leg marks the rows paid back; deleting it makes them owed again.
    ...(biz ? { settles: rows.filter(isDue).map((t) => t.id) } : {}),
  });
  return [leg(true), leg(false)];
}

// ─── 일부 돌려받기 ───

/** Oldest first — the order a part payment settles rows in (ties by id, so it is stable). */
export function oldestFirst(rows: readonly Transaction[]): Transaction[] {
  return [...rows].sort((a, b) =>
    a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? -1 : 1,
  );
}

/** storage.splitTransaction can cut this row in two (not a transfer leg, no category splits). */
export const canSplit = (t: Transaction) => !t.transferPairId && !(t.splits && t.splits.length > 0);

const dueTotalBack = (back: readonly Transaction[]) => back.reduce((s, t) => s + t.amount, 0);

export type PartialSettlement = {
  /** Rows paid back whole, oldest first. */
  whole: Transaction[];
  /** The row paid back in part, and the part. */
  split: { row: Transaction; part: number } | null;
  /** What the plan settles — the amount, unless no row can take the rest. */
  settled: number;
};

/**
 * The business paid back `amount` of what it owes: the oldest rows are settled
 * whole, and the row where the money runs out is cut so only the paid part is
 * marked done (a row that can't be cut is passed over for the next one).
 */
export function planPartialSettlement(
  rows: readonly Transaction[],
  amount: number,
): PartialSettlement {
  // What I owe the business back is taken off first: it pays for that much more.
  const back = rows.filter((t) => isDue(t) && t.amount > 0);
  const whole: Transaction[] = [...back];
  let split: PartialSettlement['split'] = null;
  let left = Math.round(amount) + dueTotalBack(back);
  for (const t of oldestFirst(rows.filter((r) => isDue(r) && r.amount < 0))) {
    if (left <= 0) break;
    const owed = -t.amount;
    if (owed <= left) {
      whole.push(t);
      left -= owed;
    } else if (canSplit(t)) {
      split = { row: t, part: left };
      left = 0;
      break;
    }
  }
  return { whole, split, settled: Math.round(amount) - Math.max(0, left) };
}

/**
 * Fields of the paid-back piece cut from `row`: a row whose amount was already
 * in the balances when it was recorded (an opening row) stays that way, so
 * deleting the piece later never moves a balance.
 *
 * A 할부 purchase keeps its plan on both pieces, each billed in the same parts
 * of its own amount — see splitFamily for keeping the plan one. Each piece is
 * rounded on its own, so while parts remain, the 할부 left (and what has been
 * billed so far) of a purchase cut into n pieces can differ from the whole
 * purchase's by up to ⌊n/2⌋ won, one month's bill by up to twice that; once
 * every part is billed it is exact.
 */
export function splitPiecePatch(row: Transaction): Partial<Transaction> {
  return isHistoryOnly(row) ? { opening: true } : {};
}

/** storage.splitTransaction's piece ids: `{id}-s{base36}`, cut again `…-s{…}-s{…}`. */
const SPLIT_SUFFIX = /(?:-s[0-9a-z]+)+$/;

/**
 * The rows one purchase was cut into by 일부 돌려받기 — `row` alone when it was
 * never cut. They are one purchase on the card, so a 할부 change on one is a
 * change on all of them. Pieces share the purchase's account, date and shop.
 */
export function splitFamily(row: Transaction, all: readonly Transaction[]): Transaction[] {
  if (row.transferPairId) return [row];
  const root = row.id.replace(SPLIT_SUFFIX, '');
  const piece = (t: Transaction) =>
    (t.id === root || t.id.startsWith(`${root}-s`)) &&
    t.id.replace(SPLIT_SUFFIX, '') === root &&
    !t.transferPairId &&
    t.acc === row.acc &&
    t.date === row.date &&
    t.merchant === row.merchant;
  const family = all.filter((t) => t.id === row.id || piece(t));
  return family.length > 0 ? family : [row];
}
