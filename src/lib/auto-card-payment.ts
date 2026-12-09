'use client';

import { billAmount, hasBilling, payDateOf, payDayOf, paySettled } from '@/lib/card-billing';
import { allTransactions, commitGenerated } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { Account, Scope, Transaction } from '@/lib/types';

const isOn = (a: Account) => hasBilling(a) && !!a.autoBilling && !!a.billingAccountId;

/**
 * An account's ledger as the accounts store reads it: one saved before the two
 * ledgers has none, and is personal. The accounts here are read as stored.
 */
const ledgerOf = (a: Account): Scope => a.scope || 'personal';

/**
 * The account a card's bill leaves: its 결제 계좌, in the card's own ledger
 * (accounts.billingLinkMissing reads it the same way). One deleted, or moved
 * to the other ledger, pays nothing until another is picked.
 */
const payerOf = (card: Account, accounts: readonly Account[]) =>
  accounts.find(
    (a) => a.id === card.billingAccountId && a.id !== card.id && ledgerOf(a) === ledgerOf(card),
  );

type Due = { card: Account; payDate: Date; at: Date; id: string };

/**
 * 카드대금 자동 결제. On a card's payment day the bill for the usage period
 * that just closed moves from the paying account to the card — a transfer, not
 * spending: each purchase was already counted on the day it was made. The bill
 * takes only the 할부 parts due that day, and the amount the card company
 * announced when there is one (see lib/card-billing.ts). The money leaves on
 * the day the card company moved the payment to, else on the payment day or
 * the Monday after a weekend one.
 *
 * `billingPostedThrough` on the card is the cursor. A card seen for the first
 * time with auto payment on is only stamped; payment days from then on post.
 * Switching it off drops the cursor. After a long absence only the latest
 * payment day is settled, with the bill as it stands now. A card whose 결제
 * 계좌 is gone, or in the other ledger, keeps its bill due (the cursor waits)
 * until one of its own ledger is picked.
 *
 * What is due is worked out from the cards and their cursors first; on most
 * launches nothing is, and the ledger is not read. Rows go through the parsed
 * ledger the screens share (commitGenerated: rows first, then their balances
 * in one write), and the cursors are written last — a run cut short in between
 * finds its rows by id and never pays a bill twice.
 */
export function ensureAutoCardPayment() {
  if (typeof window === 'undefined') return;

  const accounts = readStorageValue<Account[]>(KEYS.accounts, []);
  const now = new Date();
  const stamp = now.toISOString();

  const cursor = new Map<string, string | undefined>();
  const due: Due[] = [];
  for (const card of accounts) {
    if (card.type !== 'card') continue;
    if (!isOn(card)) {
      if (card.billingPostedThrough) cursor.set(card.id, undefined);
      continue;
    }
    if (!card.billingPostedThrough) {
      cursor.set(card.id, stamp);
      continue;
    }
    // The latest payment that has come due: this month's, else last month's.
    let payDate = payDateOf(card.billingDay as number, now, 0);
    let at = payDayOf(card, payDate);
    if (at > now) {
      payDate = payDateOf(card.billingDay as number, now, -1);
      at = payDayOf(card, payDate);
    }
    if (at > now || paySettled(card, payDate)) continue;
    // No 결제 계좌 in the card's ledger: the bill stays due until one is picked.
    if (!payerOf(card, accounts)) continue;
    cursor.set(card.id, stamp);
    due.push({
      card,
      payDate,
      at,
      id: `cardpay-${payDate.getFullYear()}-${payDate.getMonth()}-${card.id}`,
    });
  }
  if (cursor.size === 0) return;

  const rows = due.length > 0 ? billRows(due, accounts, now) : [];
  commitGenerated(rows);

  // On top of the balances the rows just moved.
  const latest = rows.length > 0 ? readStorageValue<Account[]>(KEYS.accounts, []) : accounts;
  writeStorageValue(
    KEYS.accounts,
    latest.map((a) => {
      if (!cursor.has(a.id)) return a;
      const next = { ...a };
      const value = cursor.get(a.id);
      if (value) next.billingPostedThrough = value;
      else delete next.billingPostedThrough;
      return next;
    }),
  );
}

/** The transfer pair paying each due bill, skipping one already in the ledger. */
function billRows(due: Due[], accounts: Account[], now: Date): Transaction[] {
  const ledger = allTransactions();
  const wanted = new Set(due.map((d) => d.id));
  const existing = new Set<string>();
  for (const t of ledger) if (wanted.has(t.id)) existing.add(t.id);

  const rows: Transaction[] = [];
  for (const { card, payDate, at, id } of due) {
    const from = payerOf(card, accounts);
    if (!from || existing.has(id)) continue;
    const amount = billAmount(card, ledger, payDate, now);
    if (amount <= 0) continue;

    const date = at.toISOString();
    const memo = '카드대금 (자동)';
    // Paid within the card's own ledger (payerOf): never across ledgers.
    const scope = ledgerOf(card);
    const cat = scope === 'business' ? 'biz_transfer' : 'transfer';
    rows.push(
      {
        id,
        date,
        amount: -amount,
        cat,
        merchant: `카드대금 → ${card.name}`,
        memo,
        acc: from.id,
        scope,
        recurring: true,
        transferPairId: id,
        transferTo: card.id,
        transferCrossMode: false,
      },
      {
        id: `${id}-in`,
        date,
        amount,
        cat,
        merchant: `카드대금 ← ${from.name}`,
        memo,
        acc: card.id,
        scope,
        recurring: true,
        transferPairId: id,
        transferTo: from.id,
        transferCrossMode: false,
      },
    );
  }
  return rows;
}
