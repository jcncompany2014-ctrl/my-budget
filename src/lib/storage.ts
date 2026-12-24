'use client';

import { useMemo, useSyncExternalStore } from 'react';
import { useMode } from '@/components/ModeProvider';
import {
  applyBalanceDeltas,
  applyTxToAccounts,
  balanceDeltas,
  isHistoryOnly,
  reverseTxFromAccounts,
} from '@/lib/integrity';
import { setStoredItem } from '@/lib/safe-storage';
import { SEED_TRANSACTIONS } from '@/lib/seed';
import { settlementsOf, withSettleGaps } from '@/lib/settle-gap';
import { KEYS } from '@/lib/storage-keys';
import { subscribeToKey, useHydrated } from '@/lib/store-factory';
import { linkKey, movePrincipal, settle, shiftPrincipal, unsettle } from '@/lib/tx-effects';
import type { Transaction } from '@/lib/types';

const KEY = KEYS.transactions;

/** Every row in one of the two ledgers: a scope that is neither (missing, mistyped) reads as mine. */
function normalize(list: Transaction[]): Transaction[] {
  return list.map((t) =>
    t.scope === 'personal' || t.scope === 'business' ? t : { ...t, scope: 'personal' },
  );
}

// ─── Module-level singleton ───
// Many components call useAllTransactions independently. Without a shared
// cache each one parses the entire transaction array on mount, and an
// add/remove only updates its own useState — other consumers see stale data
// until they remount. The singleton fixes both: one parse, one source of
// truth, listener fan-out on writes.

let cachedTx: Transaction[] | null = null;
const txListeners = new Set<() => void>();
const EMPTY_TX: Transaction[] = [];

function loadFromStorage(): Transaction[] {
  if (typeof window === 'undefined') return normalize(SEED_TRANSACTIONS);
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) return normalize(JSON.parse(raw) as Transaction[]);
  } catch {
    // fall through
  }
  return normalize(SEED_TRANSACTIONS);
}

function saveToStorage(tx: Transaction[]) {
  if (typeof window === 'undefined') return;
  setStoredItem(KEY, JSON.stringify(tx));
}

function getCachedTx(): Transaction[] {
  if (cachedTx === null) cachedTx = loadFromStorage();
  return cachedTx;
}

function commitTx(next: Transaction[]) {
  // Persist first: if the write fails the screen must not show rows that are not saved.
  saveToStorage(next);
  cachedTx = next;
  txListeners.forEach((fn) => fn());
}

// The ensureAuto* generators (recurring, payroll, loan payments, credit-line
// interest) and integrity helpers write this key through store-factory, which
// bypasses the singleton. Without this bridge the stale cache was written back
// on the next add/remove — silently deleting whatever they had generated.
if (typeof window !== 'undefined') {
  const invalidate = () => {
    cachedTx = null;
    txListeners.forEach((fn) => fn());
  };
  subscribeToKey(KEY, invalidate);
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) invalidate();
  });
}

/** Snapshot of every transaction (all scopes) — for non-React callers. */
export function allTransactions(): Transaction[] {
  return getCachedTx();
}

/** Insert transactions (newest-first order kept) and apply their balance effect. */
export function addTransactions(list: Transaction[]) {
  if (list.length === 0) return;
  // Rows before balances — a failed save must not leave a balance moved by a row that is gone.
  const next = settle([...list, ...getCachedTx()], list);
  commitTx(withSettleGaps(next, settlementsOf(next, list)));
  list.forEach((t) => applyTxToAccounts(t));
  movePrincipal(list, -1);
}

/**
 * `targets` and every row linked to one of them (tx-effects' linkKey): a
 * transfer's other leg, and the other ledger's side of a 대여금 돌려받기 or
 * 대여 — taken along only by a row that moved money: a history-only row
 * (a remote edit removing it "keeping balances") leaves the other ledger as it
 * is. One pass over the ledger.
 */
function withLinked(targets: readonly Transaction[], cur: readonly Transaction[]): Set<string> {
  const ids = new Set(targets.map((t) => t.id));
  const pairs = new Set<string>();
  const moves = new Set<string>();
  for (const t of targets) {
    if (t.transferPairId) pairs.add(t.transferPairId);
    const key = linkKey(t);
    if (key && !isHistoryOnly(t)) moves.add(key);
  }
  if (pairs.size === 0 && moves.size === 0) return ids;
  for (const t of cur) {
    if (t.transferPairId && pairs.has(t.transferPairId)) ids.add(t.id);
    else if (moves.size > 0) {
      const key = linkKey(t);
      if (key && moves.has(key)) ids.add(t.id);
    }
  }
  return ids;
}

/** Take `drop` out in one write, with everything they did to balances, 정산 flags and loans. */
function removeRows(cur: Transaction[], drop: Set<string>): Transaction[] {
  const removed = cur.filter((t) => drop.has(t.id));
  if (removed.length === 0) return [];
  const next = unsettle(
    cur.filter((t) => !drop.has(t.id)),
    removed,
  );
  commitTx(withSettleGaps(next, settlementsOf(next, removed)));
  removed.forEach((t) => reverseTxFromAccounts(t));
  movePrincipal(removed, 1);
  return removed;
}

/**
 * Remove a transaction. A transfer leg takes its pair with it, and one side of
 * a 대여금 돌려받기 or 대여 the other ledger's side. Returns the removed
 * transaction(s) for undo support.
 */
export function removeTransaction(id: string): Transaction[] {
  const cur = getCachedTx();
  const target = cur.find((t) => t.id === id);
  if (!target) return [];
  return removeRows(cur, withLinked([target], cur));
}

/** Remove several transactions (and the rows linked to any of them) in one write. */
export function removeTransactions(ids: string[]): Transaction[] {
  const cur = getCachedTx();
  const wanted = new Set(ids);
  const targets = cur.filter((t) => wanted.has(t.id));
  if (targets.length === 0) return [];
  return removeRows(cur, withLinked(targets, cur));
}

/**
 * Edit a transaction. A transfer is two rows: amount, date and memo stay
 * identical on both legs (the amount with opposite sign), so editing one side
 * cannot leave money unaccounted for. A 대여금 돌려받기 or 대여 is three: the
 * other ledger's row takes the same amount (its own sign) and date.
 */
export function updateTransaction(id: string, patch: Partial<Transaction>) {
  updateTransactions([[id, patch]]);
}

/**
 * Edit several rows in one write — moving a card's rows to another account
 * used to rewrite the whole ledger (and both accounts) once per row.
 */
export function updateTransactions(edits: Array<[id: string, patch: Partial<Transaction>]>) {
  const cur = getCachedTx();
  const byId = new Map(cur.map((t) => [t.id, t]));
  // Rows by link key, built the first time an edited row has one.
  let linked: Map<string, Transaction[]> | null = null;
  const linkedTo = (key: string) => {
    if (!linked) {
      linked = new Map();
      for (const t of cur) {
        const k = linkKey(t);
        if (!k) continue;
        const list = linked.get(k);
        if (list) list.push(t);
        else linked.set(k, [t]);
      }
    }
    return linked.get(key) ?? [];
  };
  const edited = new Map<string, Transaction>();
  const changes: [Transaction, Transaction][] = [];
  const apply = (row: Transaction, patch: Partial<Transaction>) => {
    const old = edited.get(row.id) ?? row;
    const now = { ...old, ...patch };
    edited.set(row.id, now);
    changes.push([old, now]);
  };
  for (const [id, patch] of edits) {
    const target = byId.get(id);
    if (!target) continue;
    const before = edited.get(id) ?? target;
    apply(target, patch);
    const key = linkKey(target);
    if (!key) continue;
    for (const other of linkedTo(key)) {
      if (other.id === id) continue;
      const pair = !!target.transferPairId && other.transferPairId === target.transferPairId;
      const mirrored: Partial<Transaction> = {};
      if (patch.amount !== undefined) {
        if (pair) mirrored.amount = -patch.amount;
        else {
          // The other ledger's row: the same amount with its own sign — flipped
          // only if this edit flipped the direction of the move.
          const flipped = Math.sign(patch.amount) !== Math.sign(before.amount);
          const sign = Math.sign((edited.get(other.id) ?? other).amount) || 1;
          mirrored.amount = (flipped ? -sign : sign) * Math.abs(patch.amount);
        }
      }
      if (patch.date !== undefined) mirrored.date = patch.date;
      if (pair && patch.memo !== undefined) mirrored.memo = patch.memo;
      if (pair && patch.acc !== undefined) mirrored.transferTo = patch.acc;
      if (Object.keys(mirrored).length > 0) apply(other, mirrored);
    }
  }
  if (changes.length === 0) return;
  const next = cur.map((t) => edited.get(t.id) ?? t);
  commitTx(withSettleGaps(next, settlementsOf(next, changes.flat())));
  const repriced: [Transaction, 1 | -1][] = [];
  for (const [old, now] of changes) {
    if (now.amount !== old.amount || now.acc !== old.acc) {
      reverseTxFromAccounts(old);
      applyTxToAccounts(now);
    }
    if (now.amount !== old.amount) repriced.push([old, 1], [now, -1]);
  }
  // In one step, so a loan moves by the difference (see shiftPrincipal).
  shiftPrincipal(repriced);
}

/**
 * Set the same non-monetary fields (flags, category, ledger) on several rows in
 * one write. Amount and account are excluded — those move balances and go
 * through updateTransaction.
 */
export function patchTransactions(
  ids: string[],
  patch: Omit<Partial<Transaction>, 'id' | 'amount' | 'acc'>,
) {
  if (ids.length === 0) return;
  const set = new Set(ids);
  commitTx(getCachedTx().map((t) => (set.has(t.id) ? { ...t, ...patch } : t)));
}

/**
 * Split one row into two that add up to it — e.g. a 대납 row the business pays
 * back in part. `part` (positive) becomes a new row with `piece` applied; the
 * original keeps the rest. No balance moves: the account saw the same total.
 * Returns [rest, piece], or null when the split makes no sense.
 */
export function splitTransaction(
  id: string,
  part: number,
  piece: Partial<Transaction> = {},
): [Transaction, Transaction] | null {
  const cur = getCachedTx();
  const t = cur.find((x) => x.id === id);
  if (!t || t.transferPairId || t.splits?.length) return null;
  const abs = Math.abs(t.amount);
  const p = Math.round(part);
  if (!(p > 0) || p >= abs) return null;
  const sign = t.amount < 0 ? -1 : 1;
  const rest: Transaction = { ...t, amount: sign * (abs - p) };
  const pieceRow: Transaction = {
    ...t,
    ...piece,
    id: `${t.id}-s${Date.now().toString(36)}`,
    amount: sign * p,
  };
  commitTx(cur.flatMap((x) => (x.id === id ? [pieceRow, rest] : [x])));
  return [rest, pieceRow];
}

/**
 * Rows the app generates itself (정기결제, 대출 상환, 카드값, 이자): one ledger
 * write and one accounts write, rows before balances, through the cached
 * array. No 대납/원금 side effects — a generator keeps its own cursor and
 * loan balance.
 */
export function commitGenerated(rows: Transaction[]) {
  if (rows.length === 0) return;
  commitTx([...rows, ...getCachedTx()]);
  applyBalanceDeltas(balanceDeltas(rows));
}

export function useTransactions() {
  const { mode } = useMode();
  const all = useAllTransactions();
  const tx = useMemo(() => all.tx.filter((t) => (t.scope ?? 'personal') === mode), [all.tx, mode]);
  return { ...all, tx, allTx: all.tx };
}

function subscribeTx(fn: () => void) {
  txListeners.add(fn);
  return () => {
    txListeners.delete(fn);
  };
}
const serverTx = () => EMPTY_TX;

export function useAllTransactions() {
  const tx = useSyncExternalStore(subscribeTx, getCachedTx, serverTx);
  const ready = useHydrated();

  const add = (t: Transaction) => addTransactions([t]);

  const remove = (id: string): Transaction[] => removeTransaction(id);

  const update = updateTransaction;

  /** Restore a previously removed transaction (used by undo). */
  const restore = (txs: Transaction[]) => addTransactions(txs);

  return { tx, ready, add, remove, update, restore };
}
