'use client';

import { installmentPlan } from '@/lib/card-billing';
import { notificationTwin } from '@/lib/dup-guard';
import { isHistoryOnly } from '@/lib/integrity';
import { isOwnerLoanDebt, isOwnerLoanReceivable } from '@/lib/owner-ledger';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { Account, Loan, Transaction } from '@/lib/types';

/**
 * What a row means beyond its own account balance — kept in step when the row
 * is deleted, restored or re-priced:
 *
 *  - a 대납 settlement transfer marks the rows it paid back as done, so taking
 *    the transfer out makes them owed again (and an undo settles them again);
 *  - an auto-posted (or adopted) principal repayment lowered its loan's
 *    remaining balance, so taking the row out — or re-filing it away from
 *    대출 원금 — gives that principal back;
 *  - a 대여금 돌려받기 or 대여 is one move in two ledgers (see linkKey), so
 *    deleting or re-pricing one of its rows does the same to the others.
 */

function settledBy(rows: Transaction[]): Set<string> {
  const ids = new Set<string>();
  for (const t of rows) for (const id of t.settles ?? []) ids.add(id);
  return ids;
}

function flip(ledger: Transaction[], ids: Set<string>, to: 'due' | 'done'): Transaction[] {
  if (ids.size === 0) return ledger;
  const from = to === 'due' ? 'done' : 'due';
  return ledger.map((t) => (ids.has(t.id) && t.reimburse === from ? { ...t, reimburse: to } : t));
}

/** `removed` left the ledger: what they had settled is owed again. */
export const unsettle = (ledger: Transaction[], removed: Transaction[]) =>
  flip(ledger, settledBy(removed), 'due');

/** `added` joined the ledger (a new settlement, or an undone delete): its rows are paid back. */
export const settle = (ledger: Transaction[], added: Transaction[]) =>
  flip(ledger, settledBy(added), 'done');

/**
 * The business 원금 row of a move between the owner and the business:
 * `loan-repay-{seq}-{loanId}` (대여금 돌려받기, owner-ledger.ts) or
 * `loan-lend-{seq}-{loanId}` (대여). Its personal side is the transfer pair
 * `xfer-{seq}` written with it.
 */
const OWNER_MOVE = /^loan-(?:repay|lend)-([^-]+)-/;

/** The business row of a 대여금 돌려받기 or 대여 — it moves the 대표 차입금. */
export const isOwnerMoveRow = (t: Pick<Transaction, 'id'>) => OWNER_MOVE.test(t.id);

/**
 * What a row shares with the rows that are deleted and re-priced with it: a
 * transfer leg its pair id; the business row of an owner-loan move the pair id
 * of its personal side, found from the ids alone (rows saved before the link
 * was known included). Undefined for a row that stands alone.
 */
export function linkKey(t: Pick<Transaction, 'id' | 'transferPairId'>): string | undefined {
  const m = OWNER_MOVE.exec(t.id);
  return m ? `xfer-${m[1]}` : t.transferPairId;
}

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

/**
 * Give back (`+1`, the rows were removed) or take again (`-1`, they were
 * restored) what principal rows did to their loans. A repayment (money out,
 * negative) lowered the remaining balance; money borrowed (in, positive — a
 * 대여 from the owner) raised it, and the principal with it.
 */
export function movePrincipal(rows: Transaction[], sign: 1 | -1) {
  shiftPrincipal(rows.map((t) => [t, sign] as const));
}

/**
 * Rows edited in place, as [before, after]: a loan row whose principal the
 * edit changed — re-priced, re-filed away from 대출 원금 (the loan gets it
 * back) or back to it (taken again), or its 원금 split changed — moves its loan
 * by the difference, all in one step (see shiftPrincipal). Two edits move
 * nothing: a rename, which is the engine adopting a recorded payment under the
 * payment's own id (the engine took that principal off the loan itself), and a
 * row turned history-only or back (a sync that keeps balances as they are).
 */
export function editPrincipal(changes: ReadonlyArray<readonly [Transaction, Transaction]>) {
  const moves: [Transaction, 1 | -1][] = [];
  for (const [before, after] of changes) {
    if (before.id !== after.id || isHistoryOnly(before) !== isHistoryOnly(after)) continue;
    if (principalOf(before) === principalOf(after)) continue;
    moves.push([before, 1], [after, -1]);
  }
  shiftPrincipal(moves);
}

/**
 * movePrincipal for rows going out (`+1`) and in (`-1`) at once, netted per
 * loan before a balance is held at zero: re-pricing a 대여 (the old row out,
 * the new one in) moves its loan by the difference, even after repayments
 * brought the loan below the old amount.
 *
 * The owner's loan (대표 차입금) is not held at zero at all: it is the
 * 사업자 대여금 seen from the business, and that receivable goes below zero
 * when a 대여 the business already paid back in part is deleted. Held there,
 * the loan would come back from the undo (or the 대여 entered again) higher
 * than the receivable.
 */
export function shiftPrincipal(moves: ReadonlyArray<readonly [Transaction, 1 | -1]>) {
  const mine: [id: string, sign: 1 | -1, amount: number][] = [];
  for (const [t, sign] of moves) {
    const amount = principalOf(t);
    if (amount !== 0) mine.push([t.id, sign, amount]);
  }
  if (mine.length === 0) return;
  const loans = readStorageValue<Loan[]>(KEYS.loans, []);
  let changed = false;
  const next = loans.map((l) => {
    let remaining = 0;
    let principal = 0;
    for (const [id, sign, amount] of mine) {
      if (!id.endsWith(`-${l.id}`) && !id.endsWith(`-${l.id}-p`)) continue;
      remaining -= sign * amount;
      if (amount > 0) principal -= sign * amount;
    }
    if (remaining === 0 && principal === 0) return l;
    changed = true;
    const floor = isOwnerLoanDebt(l) ? Number.NEGATIVE_INFINITY : 0;
    return {
      ...l,
      remaining: Math.max(floor, l.remaining + remaining),
      principal: principal === 0 ? l.principal : Math.max(floor, l.principal + principal),
    };
  });
  if (changed) writeStorageValue(KEYS.loans, next);
}

/**
 * 복사: the same purchase made again at `now` — a new row that moves its
 * balance like any other. What the original carried about its own history
 * stays behind: transfer links, a history-only mark, 할부 parts already billed,
 * settlement and collection state, the 증빙 attached to it.
 */
export function copyAsNew(item: Transaction, now: Date = new Date()): Transaction {
  return {
    ...item,
    id: `tn${now.getTime().toString(36)}`,
    date: now.toISOString(),
    // Typed by hand, now — what the card-notice import's same-day rule reads.
    createdAt: now.toISOString(),
    transferPairId: undefined,
    transferTo: undefined,
    transferCrossMode: undefined,
    source: undefined,
    opening: undefined,
    installment: item.installment ? { months: item.installment.months } : undefined,
    // Not yet settled, collected, or auto-posted.
    reimburse: item.reimburse ? 'due' : undefined,
    outstanding: undefined,
    recurring: undefined,
    settles: undefined,
    hasReceipt: undefined,
    taxDocId: undefined,
  };
}

/**
 * The card notice that may already have recorded `copy` — the purchase made
 * again just now — asked as the add screen asks (notificationTwin): the same
 * amount within the hour, in the copy's ledger or on its account. The row it
 * was copied from is not one: that is the row the user picked.
 */
export function copyTwin(
  rows: readonly Transaction[],
  from: Pick<Transaction, 'id'>,
  copy: Transaction,
): Transaction | undefined {
  return notificationTwin(
    rows.filter((t) => t.id !== from.id),
    {
      amount: copy.amount,
      date: copy.date,
      scope: copy.scope ?? 'personal',
      acc: copy.acc,
      backdated: false,
    },
  );
}

/**
 * The 할부 a card row is saved with: `months` parts and, for a row loaded with
 * the opening balances, the parts already paid — counted to the card's next
 * payment (installmentPlan's firstDue), so the bill picks up at the next part
 * whatever the row's date. Undefined for 일시불.
 */
export function installmentToSave(
  card: Account,
  picked: Transaction['installment'],
  now: Date = new Date(),
): Transaction['installment'] {
  if (!picked || !(picked.months > 1)) return undefined;
  return installmentPlan(card, picked.months, picked.paidBefore ?? 0, now);
}

/**
 * Accounts a recorded row can move to: its account's own ledger — a 대납 row
 * sits on a personal card, and on a business account the business would owe
 * me for its own payment. Spending and income never sit on a receivable; a
 * transfer leg may (a friend's loan, a 보증금), but never onto or off the
 * 사업자 대여금 — money there is a 대여 or its repayment, whose business side
 * would not follow. The row's own account is always offered. One rule for the
 * detail and the edit screen.
 */
export function accountChoices(row: Transaction, accounts: readonly Account[]): Account[] {
  const current = accounts.find((a) => a.id === row.acc);
  const scope = current?.scope ?? row.scope ?? 'personal';
  const leg = !!row.transferPairId;
  if (leg && current && isOwnerLoanReceivable(current)) return [current];
  return accounts.filter(
    (a) =>
      a.id === row.acc ||
      (a.scope === scope && (a.type !== 'receivable' || (leg && !isOwnerLoanReceivable(a)))),
  );
}
