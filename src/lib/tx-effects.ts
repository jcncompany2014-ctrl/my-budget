'use client';

import { hasBilling, installmentPlan, installmentProgress } from '@/lib/card-billing';
import { notificationTwin } from '@/lib/dup-guard';
import { isHistoryOnly } from '@/lib/integrity';
import { principalOf } from '@/lib/loan-principal';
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

/**
 * Give back (`+1`, the rows were removed) or take again (`-1`, they were
 * restored) what principal rows (principalOf) did to their loans. A repayment
 * (money out, negative) lowered the remaining balance; money borrowed (in,
 * positive — a 대여 from the owner) raised it, and the principal with it.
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

type Installment = Transaction['installment'];

/**
 * The parts of a 할부 row billed before the card's next payment — the 이미 낸
 * 회차 the 할부 sheet starts from. Counted as the bill counts them, so a count
 * saved months ago reads as what it is now, and saved again (installmentToSave
 * counts to that same next payment) the plan stays where it was. With no
 * payment day to count to, the count as it was saved.
 */
export function paidSoFar(card: Account, row: Transaction, now: Date = new Date()): number {
  const progress = installmentProgress(card, row, now);
  if (progress) return progress.months - progress.left;
  return Math.max(0, Math.floor(row.installment?.paidBefore ?? 0));
}

/**
 * The 할부 a card row is saved with: `months` parts and, for a row loaded with
 * the opening balances, the parts paid by now (paidSoFar) — counted to the
 * card's next payment (installmentPlan's firstDue), so the bill picks up at the
 * next part whatever the row's date. A card with no payment day has no next
 * payment: a count left as it `was` keeps the payment it was counted to.
 * Undefined for 일시불.
 */
export function installmentToSave(
  card: Account,
  picked: Installment,
  now: Date = new Date(),
  was?: Installment,
): Installment {
  if (!picked || !(picked.months > 1)) return undefined;
  const paid = picked.paidBefore ?? 0;
  if (!hasBilling(card) && was && paid > 0 && paid === (was.paidBefore ?? 0)) {
    return {
      months: picked.months,
      paidBefore: paid,
      ...(was.firstDue ? { firstDue: was.firstDue } : {}),
    };
  }
  return installmentPlan(card, picked.months, paid, now);
}

/** Whether two 할부 plans are the same: months, parts paid, and the payment they are counted to. */
export function samePlan(a: Installment, b: Installment): boolean {
  const months = (i: Installment) => (i && i.months > 1 ? i.months : 1);
  const paid = (i: Installment) => (months(i) > 1 ? (i?.paidBefore ?? 0) : 0);
  const due = (i: Installment) => (paid(i) > 0 ? (i?.firstDue ?? '') : '');
  return months(a) === months(b) && paid(a) === paid(b) && due(a) === due(b);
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
