'use client';

import { useMemo, useSyncExternalStore } from 'react';
import { useMode } from '@/components/ModeProvider';
import { setStoredItem } from '@/lib/safe-storage';
import { SEED_ACCOUNTS } from '@/lib/seed';
import { subscribeToKey, useHydrated } from '@/lib/store-factory';
import type { Account, Investment, LineOfCredit, Loan, Scope } from '@/lib/types';

const KEY = 'asset/accounts/v2';

function normalize(list: Account[]): Account[] {
  return (
    list
      // An entry without an id can't be shown, edited or pointed at — an edit
      // that once landed on a deleted account wrote one. It is left out.
      .filter((a) => typeof a?.id === 'string' && a.id !== '')
      .map((a) => (a.scope ? a : { ...a, scope: 'personal' as Scope }))
  );
}

// ─── Module-level singleton ───
// Mirrors the transactions hook (storage.ts). Also reused by integrity.ts
// when transactions adjust account balances; the listener pattern means
// every consumer of useAllAccounts sees the new balance on the next paint
// without having to remount.

let cachedAccounts: Account[] | null = null;
const accListeners = new Set<() => void>();
const EMPTY_ACC: Account[] = [];

function load(): Account[] {
  if (typeof window === 'undefined') return normalize(SEED_ACCOUNTS);
  const seed = normalize(SEED_ACCOUNTS);
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) return normalize(JSON.parse(raw) as Account[]);
    const legacy = window.localStorage.getItem('asset/accounts/v1');
    if (legacy) {
      const migrated = normalize(JSON.parse(legacy) as Account[]);
      window.localStorage.setItem(KEY, JSON.stringify(migrated));
      return migrated;
    }
    // First run: persist the seed, because balance updates (integrity.ts) read
    // and rewrite this key directly and would otherwise save an empty list.
    window.localStorage.setItem(KEY, JSON.stringify(seed));
  } catch {
    // Unreadable data is left in place (never overwritten with the seed).
  }
  return seed;
}

function save(list: Account[]) {
  if (typeof window === 'undefined') return;
  setStoredItem(KEY, JSON.stringify(list));
}

function getCachedAccounts(): Account[] {
  if (cachedAccounts === null) cachedAccounts = load();
  return cachedAccounts;
}

function commitAccounts(next: Account[]) {
  save(next);
  cachedAccounts = next;
  accListeners.forEach((fn) => fn());
}

// integrity.ts moves balances through store-factory's writeStorageValue, which
// bypasses this singleton. One module-level bridge keeps the cache honest even
// when no account hook is mounted — a per-hook bridge left it stale on screens
// without one, and the next save wrote the stale balances back.
if (typeof window !== 'undefined') {
  const invalidate = () => {
    cachedAccounts = null;
    accListeners.forEach((fn) => fn());
  };
  subscribeToKey(KEY, invalidate);
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) invalidate();
  });
}

/** Account by id across both ledgers — a plain lookup for list rows, no subscription. */
export function findAccount(id: string): Account | undefined {
  return getCachedAccounts().find((a) => a.id === id);
}

/** Every account across both ledgers — a plain read for one-off work, no subscription. */
export function allAccounts(): readonly Account[] {
  return getCachedAccounts();
}

function subscribeAccounts(fn: () => void) {
  accListeners.add(fn);
  return () => {
    accListeners.delete(fn);
  };
}
const serverAccounts = () => EMPTY_ACC;

/**
 * `list` with one account patched (or appended when the id is new). A ledger
 * has one 주거래 account: when this edit makes one main, the others of its
 * ledger stop being it — in the same list, so it is one write. Other edits
 * leave 주거래 as it is.
 */
export function withAccountEdit(
  list: readonly Account[],
  id: string,
  patch: Partial<Account>,
): Account[] {
  const cur = list.find((a) => a.id === id);
  const next = cur ? { ...cur, ...patch } : (patch as Account);
  const out = cur ? list.map((a) => (a.id === id ? next : a)) : [...list, next];
  if (!patch.main) return out;
  return out.map((a) =>
    a.id !== id && a.main && a.scope === next.scope ? { ...a, main: false } : a,
  );
}

/**
 * Patch one account; see withAccountEdit. An edit never creates an account:
 * one deleted (or synced away) while a sheet was open stays gone.
 */
export function updateAccount(id: string, patch: Partial<Account>) {
  const list = getCachedAccounts();
  if (!list.some((a) => a.id === id)) return;
  commitAccounts(withAccountEdit(list, id, patch));
}

/** Add account `a` (or replace the one with its id). */
export function addAccount(a: Account) {
  commitAccounts(withAccountEdit(getCachedAccounts(), a.id, a));
}

/** Take account `id` out (an undo that put it in); the rows that used it are the caller's. */
export function removeAccount(id: string) {
  commitAccounts(getCachedAccounts().filter((a) => a.id !== id));
}

/**
 * A card's 결제 계좌 that is set but is no account of the card's ledger:
 * deleted, never synced here, or moved to the other ledger — a bill is paid
 * from the card's own ledger.
 */
export const billingLinkMissing = (card: Account, accounts: readonly Account[]) =>
  card.type === 'card' &&
  !!card.billingAccountId &&
  !accounts.some(
    (a) => a.id === card.billingAccountId && a.id !== card.id && a.scope === card.scope,
  );

/**
 * A loan's or 마이너스 통장's 출금 계좌 that is set but is no account of its
 * own ledger: deleted, never synced here, or moved to the other ledger. The
 * screens ask for one to be chosen again; an auto payment from an account
 * that is gone is held until then.
 */
export const linkMissing = (
  item: { scope: Scope; linkedAccountId?: string },
  accounts: readonly Account[],
) =>
  !!item.linkedAccountId &&
  !accounts.some((a) => a.id === item.linkedAccountId && a.scope === item.scope);

/**
 * What points at account `id`: cards whose bills it pays, loans and credit
 * lines paid from it, holdings kept in it. Deleting it leaves those links
 * waiting for another account.
 */
export function linksTo(
  id: string,
  from: {
    accounts: readonly Account[];
    loans: readonly Loan[];
    creditLines: readonly LineOfCredit[];
    investments: readonly Investment[];
  },
): { cards: number; loans: number; holdings: number } {
  return {
    cards: from.accounts.filter((a) => a.id !== id && a.billingAccountId === id).length,
    loans:
      from.loans.filter((l) => l.linkedAccountId === id).length +
      from.creditLines.filter((l) => l.linkedAccountId === id).length,
    holdings: from.investments.filter((i) => i.linkedAccountId === id).length,
  };
}

/**
 * Returns all accounts, regardless of mode.
 */
export function useAllAccounts() {
  const accounts = useSyncExternalStore(subscribeAccounts, getCachedAccounts, serverAccounts);
  const ready = useHydrated();

  const add = addAccount;
  const update = updateAccount;
  const remove = removeAccount;

  return { accounts, ready, add, update, remove };
}

/**
 * Returns accounts for the current mode only.
 */
export function useAccounts() {
  const all = useAllAccounts();
  const { mode } = useMode();
  const accounts = useMemo(
    () => all.accounts.filter((a) => a.scope === mode),
    [all.accounts, mode],
  );
  return { ...all, accounts, allAccounts: all.accounts };
}

// ─── "Open this account's editor next" ───
// Set by a screen that just created or pointed at an account (the "처음 보는
// 카드" prompt), read once by the accounts screen when it opens.
let accountToEdit: string | null = null;

export function editAccountNext(id: string) {
  accountToEdit = id;
}

export function takeAccountToEdit(): string | null {
  const id = accountToEdit;
  accountToEdit = null;
  return id;
}
