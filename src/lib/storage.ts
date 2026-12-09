'use client';

import { useMemo, useSyncExternalStore } from 'react';
import { useMode } from '@/components/ModeProvider';
import {
  applyBalanceDeltas,
  applyTxToAccounts,
  balanceDeltas,
  reverseTxFromAccounts,
  transferPairIds,
} from '@/lib/integrity';
import { setStoredItem } from '@/lib/safe-storage';
import { SEED_TRANSACTIONS } from '@/lib/seed';
import { KEYS } from '@/lib/storage-keys';
import { subscribeToKey, useHydrated } from '@/lib/store-factory';
import { movePrincipal, settle, unsettle } from '@/lib/tx-effects';
import type { Transaction } from '@/lib/types';

const KEY = KEYS.transactions;

function normalize(list: Transaction[]): Transaction[] {
  return list.map((t) => (t.scope ? t : { ...t, scope: 'personal' }));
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
  commitTx(settle([...list, ...getCachedTx()], list));
  list.forEach((t) => applyTxToAccounts(t));
  movePrincipal(list, -1);
}

/**
 * Remove a transaction. If it's a transfer leg, the paired leg is removed too.
 * Returns the removed transaction(s) for undo support.
 */
export function removeTransaction(id: string): Transaction[] {
  const cur = getCachedTx();
  const target = cur.find((t) => t.id === id);
  if (!target) return [];
  const idsToRemove = target.transferPairId ? transferPairIds(target, cur) : [id];
  const removed = cur.filter((t) => idsToRemove.includes(t.id));
  commitTx(
    unsettle(
      cur.filter((t) => !idsToRemove.includes(t.id)),
      removed,
    ),
  );
  removed.forEach((t) => reverseTxFromAccounts(t));
  movePrincipal(removed, 1);
  return removed;
}

/** Remove several transactions (and the other leg of any transfer among them) in one write. */
export function removeTransactions(ids: string[]): Transaction[] {
  const cur = getCachedTx();
  const byId = new Map(cur.map((t) => [t.id, t]));
  const drop = new Set<string>();
  for (const id of ids) {
    const t = byId.get(id);
    if (!t) continue;
    for (const leg of t.transferPairId ? transferPairIds(t, cur) : [id]) drop.add(leg);
  }
  if (drop.size === 0) return [];
  const removed = cur.filter((t) => drop.has(t.id));
  commitTx(
    unsettle(
      cur.filter((t) => !drop.has(t.id)),
      removed,
    ),
  );
  removed.forEach((t) => reverseTxFromAccounts(t));
  movePrincipal(removed, 1);
  return removed;
}

/**
 * Edit a transaction. A transfer is two rows: amount, date and memo stay
 * identical on both legs (the amount with opposite sign), so editing one side
 * cannot leave money unaccounted for.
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
    apply(target, patch);
    const pair = target.transferPairId
      ? cur.find((t) => t.id !== id && t.transferPairId === target.transferPairId)
      : undefined;
    if (!pair) continue;
    const mirrored: Partial<Transaction> = {};
    if (patch.amount !== undefined) mirrored.amount = -patch.amount;
    if (patch.date !== undefined) mirrored.date = patch.date;
    if (patch.memo !== undefined) mirrored.memo = patch.memo;
    if (patch.acc !== undefined) mirrored.transferTo = patch.acc;
    if (Object.keys(mirrored).length > 0) apply(pair, mirrored);
  }
  if (changes.length === 0) return;
  commitTx(cur.map((t) => edited.get(t.id) ?? t));
  for (const [old, now] of changes) {
    if (now.amount !== old.amount || now.acc !== old.acc) {
      reverseTxFromAccounts(old);
      applyTxToAccounts(now);
    }
    if (now.amount !== old.amount) {
      movePrincipal([old], 1);
      movePrincipal([now], -1);
    }
  }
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
