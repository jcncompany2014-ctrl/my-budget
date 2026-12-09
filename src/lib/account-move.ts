'use client';

import { addAccount, allAccounts, updateAccount } from '@/lib/accounts';
import { fallbackCategory } from '@/lib/auto-categorize';
import { CATEGORIES } from '@/lib/categories';
import { CATEGORY_RULES_KEY, type CategoryRule } from '@/lib/category-rules';
import { type ImportContext, resolveCategory } from '@/lib/inbox-import';
import { changedFields } from '@/lib/loan-edit';
import { addTransactions, allTransactions, updateTransactions } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue, writeStorageValue } from '@/lib/store-factory';
import { buildTransferLegs } from '@/lib/transfers';
import type { Account, CustomCategory, Investment, Scope, Transaction } from '@/lib/types';

/**
 * Account changes that carry rows with them.
 *
 * Moving an account to the other ledger (개인 ↔ 사업) — a card added in the
 * wrong one, a 통장 that turned out to be the business's. Its rows go with it,
 * re-filed for that ledger the way a card's waiting rows are when the card is
 * linked (inbox.ts linkCard): spending gets that ledger's category from my
 * rules and history, else 기타. No amount or account changes, so no balance
 * moves.
 *
 * A new 받을 돈 for money lent out of an account (addLentAccount).
 */

/**
 * Add 받을 돈 `a` for money sent from `from` at `date`: it starts at 0 and one
 * transfer moves its balance over, so the money is not counted in both.
 */
export function addLentAccount(a: Account, from: Account, date: string) {
  if (!(a.balance > 0) || from.id === a.id) {
    addAccount(a);
    return;
  }
  const fresh: Account = { ...a, balance: 0 };
  addAccount(fresh);
  addTransactions(buildTransferLegs({ fromAcc: from, toAcc: fresh, amount: a.balance, date }));
}

/** Neither spending nor income in either ledger: they keep their category. */
const KEEP_CATS = new Set(['adjust', 'loan_payment', 'loan_principal', 'biz_loan_principal']);

/** Transfer categories a move re-reads from the two accounts (transferKind). */
const TRANSFER_CATS = new Set([
  'transfer',
  'biz_transfer',
  'biz_capital',
  'biz_owner_draw',
  'owner_pay',
]);

function refile(cat: string, amount: number, merchant: string, scope: Scope, ctx: ImportContext) {
  if (KEEP_CATS.has(cat)) return cat;
  const own = CATEGORIES[cat]?.scope ?? ctx.customCategories.find((c) => c.id === cat)?.scope;
  if (own === scope) return cat;
  return amount < 0 ? resolveCategory(merchant, scope, ctx) : fallbackCategory(scope, 'income');
}

/** The account in its new ledger, without what only meant something in the old one. */
function inLedger(a: Account, scope: Scope, accounts: readonly Account[]): Account {
  // Each ledger has its own 주거래; 저축 자동 이체 is a personal habit.
  const next: Account = { ...a, scope, main: undefined, savingsTarget: undefined };
  // 사업자 대여금 is personal money lent to the business.
  if (scope === 'business') next.ownerLoan = undefined;
  // A 목표 on a bank or cash account is the business's 여유비.
  if (scope === 'personal' && (a.type === 'bank' || a.type === 'cash')) next.target = undefined;
  // A bill is paid from an account of the card's own ledger: one left in the old one is picked again.
  const payer = accounts.find((x) => x.id === a.billingAccountId);
  if (payer && payer.scope !== scope) {
    next.billingAccountId = undefined;
    next.autoBilling = undefined;
    next.billingPostedThrough = undefined;
  }
  return next;
}

export type LedgerMove = {
  /** Rows of the account that changed ledger. */
  moved: number;
  /** Puts the account, its rows and its holdings back. */
  undo: () => void;
};

/** Move account `id` and its rows to `scope`; null when there is nothing to move. */
export function moveAccountToLedger(id: string, scope: Scope): LedgerMove | null {
  const accounts = allAccounts();
  const account = accounts.find((a) => a.id === id);
  if (!account || account.scope === scope) return null;
  const next = inLedger(account, scope, accounts);
  const after = accounts.map((a) => (a.id === id ? next : a));
  const tx = allTransactions();
  const ctx: ImportContext = {
    accounts: after,
    history: tx,
    rules: readStorageValue<CategoryRule[]>(CATEGORY_RULES_KEY, []),
    customCategories: readStorageValue<CustomCategory[]>(KEYS.customCategories, []),
    fxRate: () => null,
  };

  const edits: Array<[string, Partial<Transaction>]> = [];
  const back: Array<[string, Partial<Transaction>]> = [];
  const edit = (t: Transaction, patch: Partial<Transaction>) => {
    const was: Record<string, unknown> = {};
    for (const k of Object.keys(patch)) was[k] = (t as Record<string, unknown>)[k];
    edits.push([t.id, patch]);
    back.push([t.id, was as Partial<Transaction>]);
  };

  let moved = 0;
  const pairIds = new Set<string>();
  for (const t of tx) {
    if (t.acc !== id) continue;
    if (t.transferPairId) {
      pairIds.add(t.transferPairId);
      continue;
    }
    // A 사업 대납 row stays the business cost it is. Paid from what is now the
    // business's own account, one not yet paid back is no longer owed to me.
    if (t.reimburse !== undefined) {
      if (scope === 'business' && t.reimburse === 'due') {
        edit(t, { reimburse: undefined });
        moved += 1;
      }
      continue;
    }
    const cat = refile(t.cat, t.amount, t.merchant, scope, ctx);
    const splits = t.splits?.map((s) => ({
      ...s,
      cat: refile(s.cat, t.amount, t.merchant, scope, ctx),
    }));
    const same =
      (t.scope ?? 'personal') === scope &&
      cat === t.cat &&
      (splits ?? []).every((s, i) => s.cat === t.splits?.[i]?.cat);
    if (same) continue;
    edit(t, splits ? { scope, cat, splits } : { scope, cat });
    moved += 1;
  }

  // A transfer is re-read from its two accounts: one that now crosses the
  // ledgers is 출자 or 대표 인출, one that no longer does is a plain 이체.
  // 대납 정산 and other pairs (a 정기 이체's 저축 leg …) keep what they are.
  if (pairIds.size > 0) {
    const legs = new Map<string, Transaction[]>();
    for (const t of tx) {
      if (!t.transferPairId || !pairIds.has(t.transferPairId)) continue;
      const list = legs.get(t.transferPairId);
      if (list) list.push(t);
      else legs.set(t.transferPairId, [t]);
    }
    const byId = new Map(after.map((a) => [a.id, a]));
    for (const [pairId, pair] of legs) {
      if (pair.length !== 2 || pairId.startsWith('settle-')) continue;
      if (!pair.every((t) => TRANSFER_CATS.has(t.cat))) continue;
      const out = pair.find((t) => t.amount < 0);
      const inn = pair.find((t) => t.amount > 0);
      const fromAcc = out && byId.get(out.acc);
      const toAcc = inn && byId.get(inn.acc);
      if (!out || !inn || !fromAcc || !toAcc) continue;
      const [a, b] = buildTransferLegs({ fromAcc, toAcc, amount: 1, date: out.date, seq: 'move' });
      const cross = fromAcc.scope !== toAcc.scope;
      for (const [leg, cat] of [
        [out, a.cat],
        [inn, b.cat],
      ] as const) {
        const patch: Partial<Transaction> = { cat, transferCrossMode: cross };
        if (leg.acc === id) {
          patch.scope = scope;
          moved += 1;
        } else if (leg.cat === cat && !!leg.transferCrossMode === cross) {
          continue;
        }
        edit(leg, patch);
      }
    }
  }

  updateAccount(id, changedFields(account, next));
  updateTransactions(edits);
  // Holdings kept in an investment account go with it.
  const investments = readStorageValue<Investment[]>(KEYS.investments, []);
  const carried = new Set(
    investments.filter((i) => i.linkedAccountId === id && i.scope !== scope).map((i) => i.id),
  );
  const holdingScopes = new Map(investments.map((i) => [i.id, i.scope]));
  if (carried.size > 0) {
    writeStorageValue(
      KEYS.investments,
      investments.map((i) => (carried.has(i.id) ? { ...i, scope } : i)),
    );
  }

  return {
    moved,
    undo: () => {
      updateAccount(id, changedFields(next, account));
      updateTransactions(back);
      if (carried.size === 0) return;
      const now = readStorageValue<Investment[]>(KEYS.investments, []);
      writeStorageValue(
        KEYS.investments,
        now.map((i) =>
          carried.has(i.id) ? { ...i, scope: holdingScopes.get(i.id) ?? i.scope } : i,
        ),
      );
    },
  };
}
