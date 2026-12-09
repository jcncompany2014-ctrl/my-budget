'use client';

import { CATEGORIES } from '@/lib/categories';
import type { CategoryRule } from '@/lib/category-rules';
import { defaultAccountId } from '@/lib/default-account';
import { canReimburse, toBusinessPatch } from '@/lib/reimburse';
import { KEYS } from '@/lib/storage-keys';
import { createListStore } from '@/lib/store-factory';
import type { Account, Favorite, Scope, Transaction } from '@/lib/types';

export const useFavorites = createListStore<Favorite>(KEYS.favorites);

/**
 * The savings account a personal 저축 entry paid from `acc` moves into: the
 * entry is saved as a transfer into it, which a ★ can't replay. Undefined for
 * an ordinary entry.
 */
export function savingsTransferTo(
  accounts: readonly Account[],
  entry: { scope: Scope; type: 'expense' | 'income'; cat: string; acc: string },
): Account | undefined {
  if (entry.scope !== 'personal' || entry.type !== 'expense' || entry.cat !== 'saving') {
    return undefined;
  }
  if (!accounts.some((a) => a.id === entry.acc)) return undefined;
  return accounts.find((a) => a.scope === 'personal' && a.savingsTarget && a.id !== entry.acc);
}

/**
 * The ★ an entry is saved as: its name, amount, category, account and ledger
 * — a 사업 대납 entry with its personal category in 개인, where it shows, and
 * marked to be filed as 대납 again. Null for a category the app doesn't know.
 */
export function favoriteOf(
  entry: {
    name: string;
    amount: number;
    cat: string;
    acc: string;
    scope: Scope;
    type: 'expense' | 'income';
    reimburse?: boolean;
  },
  now: Date = new Date(),
): Favorite | null {
  const cat = CATEGORIES[entry.cat];
  if (!cat) return null;
  return {
    id: `fav-${now.getTime().toString(36)}`,
    name: entry.name,
    emoji: cat.emoji,
    amount: entry.amount,
    cat: entry.cat,
    acc: entry.acc,
    scope: entry.scope,
    type: entry.type,
    ...(entry.reimburse ? { reimburse: true as const } : {}),
  };
}

/**
 * The row a ★ records when tapped: now, on the account it was saved with — one
 * since deleted gives way to the account last used for its kind in its ledger
 * (`accounts`: that ledger's) — and, saved from a 사업 대납 entry, filed as
 * 대납 again while that account is a personal one. Null when there is no
 * account to put it on.
 */
export function favoriteRow(
  f: Favorite,
  ctx: {
    accounts: Account[];
    allAccounts: Account[];
    history: Transaction[];
    rules: readonly CategoryRule[];
  },
  now: Date = new Date(),
): Transaction | null {
  const acc = ctx.allAccounts.some((a) => a.id === f.acc)
    ? f.acc
    : defaultAccountId(ctx.history, ctx.accounts, f.scope, f.type === 'income');
  if (!acc) return null;
  const at = now.toISOString();
  const tx: Transaction = {
    id: `tn-${now.getTime().toString(36)}`,
    date: at,
    amount: f.type === 'expense' ? -f.amount : f.amount,
    cat: f.cat,
    merchant: f.name,
    memo: '',
    acc,
    scope: f.scope,
    createdAt: at,
  };
  if (f.reimburse && canReimburse(tx, ctx.allAccounts)) {
    Object.assign(tx, toBusinessPatch(tx, ctx.history, ctx.rules));
  }
  return tx;
}
