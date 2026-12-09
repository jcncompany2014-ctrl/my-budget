'use client';

import { addAccount, allAccounts, removeAccount, updateAccount } from '@/lib/accounts';
import { CATEGORIES } from '@/lib/categories';
import { CATEGORY_RULES_KEY, type CategoryRule } from '@/lib/category-rules';
import { localDayKey, todayKey } from '@/lib/dates';
import { isSpendingCategory } from '@/lib/format';
import { type ImportContext, resolveCategory } from '@/lib/inbox-import';
import { changedFields } from '@/lib/loan-edit';
import {
  addTransactions,
  allTransactions,
  removeTransactions,
  updateTransactions,
} from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue, writeStorageValue } from '@/lib/store-factory';
import { buildTransferLegs } from '@/lib/transfers';
import type {
  Account,
  CustomCategory,
  Investment,
  LineOfCredit,
  Loan,
  RecurringItem,
  Scope,
  Transaction,
} from '@/lib/types';

/**
 * Account changes that carry rows with them.
 *
 * Moving an account to the other ledger (개인 ↔ 사업) — a card added in the
 * wrong one, a 통장 that turned out to be the business's. Its rows go with it,
 * re-filed for that ledger (refile); moving it back files them as they were.
 * No amount or account changes, so no balance moves.
 *
 * A new 받을 돈 for money lent out of an account (addLentAccount).
 */

/**
 * Add 받을 돈 `a` for money sent from `from` at `date`: it starts at 0 and one
 * transfer moves its balance over, so the money is not counted in both.
 * Returns the undo — the transfer and the account taken back out — when money
 * moved, null when the account was only added.
 */
export function addLentAccount(a: Account, from: Account, date: string): (() => void) | null {
  if (!(a.balance > 0) || from.id === a.id) {
    addAccount(a);
    return null;
  }
  const fresh: Account = { ...a, balance: 0 };
  addAccount(fresh);
  const legs = buildTransferLegs({ fromAcc: from, toAcc: fresh, amount: a.balance, date });
  addTransactions(legs);
  return () => {
    // The rows first: taking them out puts the money back where it was.
    removeTransactions(legs.map((t) => t.id));
    removeAccount(a.id);
  };
}

/** The day each of `accounts` last had its balance confirmed: `checkedAt` or its latest 잔액 보정. */
export function confirmedDays(
  accounts: readonly Account[],
  rows: readonly Transaction[],
): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of accounts) if (a.checkedAt) out.set(a.id, localDayKey(a.checkedAt));
  const ids = new Set(accounts.map((a) => a.id));
  for (const t of rows) {
    if (t.cat !== 'adjust' || !ids.has(t.acc)) continue;
    const day = localDayKey(t.date);
    if (day > (out.get(t.acc) ?? '')) out.set(t.acc, day);
  }
  return out;
}

/**
 * Whether money lent on `day` ('YYYY-MM-DD'; none is now) can be taken out of
 * an account now: lent after the account's balance was last confirmed
 * (`confirmed`, from confirmedDays), or today from one never confirmed. A
 * balance confirmed since — or never, for money lent before today — may
 * already be without it, and taking it out again counts it twice. So may one
 * confirmed earlier today: its check (checkedAt or 잔액 보정) and the money
 * leaving both came before now, in an order nothing records.
 */
export function canLendFrom(
  day: string | undefined,
  confirmed: string | undefined,
  today: string = todayKey(),
): boolean {
  const lent = day ?? today;
  if (lent > today) return true;
  return confirmed ? confirmed < lent : lent === today;
}

/** Filed the same way in both ledgers (잔액 보정): it keeps its category. */
const KEEP_CATS = new Set(['adjust']);

/** A loan's interest in each ledger (older business rows used loan_payment). */
const INTEREST: Record<Scope, string> = {
  personal: 'loan_payment',
  business: 'biz_interest',
};

/** A loan's principal in each ledger: spending for me, no cost for the business. */
const PRINCIPAL: Record<Scope, string> = {
  personal: 'loan_principal',
  business: 'biz_loan_principal',
};

/** Transfer categories a move re-reads from the two accounts (transferKind). */
const TRANSFER_CATS = new Set([
  'transfer',
  'biz_transfer',
  'biz_capital',
  'biz_owner_draw',
  'owner_pay',
]);

/** 설비 and 보증금: business money that is no cost there — paid out by me, it is spent. */
const ASSET_CATS = new Set(['biz_capex', 'biz_deposit']);

/**
 * `cat` as ledger `scope` files it. One of that ledger is kept, a loan's
 * principal is that ledger's. Money that only moves (이체, 저축, 출자 …) stays
 * out of spending and income: a plain 이체. Money in under an income category
 * is no sale (이자, 월급): 영업외 수익 for the business, 기타 수입 for me.
 * Spending gets that ledger's category from my rules and history, else 기타 —
 * so does a 환불 (환급·환불), which nets against the spending it gives back,
 * and 설비 · 보증금 the row paid out of what is now my account (`spent`: a
 * lone outflow, not a leg of a transfer).
 */
function refile(
  cat: string,
  merchant: string,
  scope: Scope,
  ctx: ImportContext,
  spent = false,
): string {
  if (KEEP_CATS.has(cat)) return cat;
  if (cat === PRINCIPAL.personal || cat === PRINCIPAL.business) return PRINCIPAL[scope];
  if (cat === INTEREST.personal || cat === INTEREST.business) return INTEREST[scope];
  const known = CATEGORIES[cat] ?? ctx.customCategories.find((c) => c.id === cat);
  if (known?.scope === scope) return cat;
  if (cat === 'refund' || (spent && ASSET_CATS.has(cat))) {
    return resolveCategory(merchant, scope, ctx);
  }
  // 영업외 수익 is transfer-like only so it stays out of the P&L: it is income.
  if (cat !== 'biz_nonop' && !isSpendingCategory(cat)) {
    return scope === 'business' ? 'biz_transfer' : 'transfer';
  }
  if (known?.kind === 'income') return scope === 'business' ? 'biz_nonop' : 'income';
  return resolveCategory(merchant, scope, ctx);
}

/** The account in its new ledger, without what only meant something in the old one. */
function inLedger(a: Account, scope: Scope, accounts: readonly Account[]): Account {
  // Each ledger has its own 주거래; 저축 자동 이체 is a personal habit.
  const next: Account = { ...a, scope, main: undefined, savingsTarget: undefined };
  // 사업자 대여금 is personal money lent to the business.
  if (scope === 'business') next.ownerLoan = undefined;
  // A 목표 on a bank or cash account is the business's 여유비.
  if (scope === 'personal' && (a.type === 'bank' || a.type === 'cash')) next.target = undefined;
  // A bill is paid from an account of the card's own ledger: no auto payment
  // across the ledgers, and the card asks for a 결제 계좌 again (billingLinkMissing).
  const payer = accounts.find((x) => x.id === a.billingAccountId);
  if (payer && payer.scope !== scope) {
    next.autoBilling = undefined;
    next.billingPostedThrough = undefined;
  }
  return next;
}

export type LedgerMove = {
  /** Rows of the account that changed ledger. */
  moved: number;
  /**
   * Puts the account, its rows, its holdings, its 정기결제 and the cards,
   * loans and 마이너스 통장 it paid back.
   */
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
  /** One row of the account, filed for the new ledger — or as it was, when it comes back. */
  const fileRow = (t: Transaction) => {
    const was = t.beforeMove;
    // Money paid out, not to another account of mine.
    const spent = !t.transferPairId && t.amount < 0;
    if (was && was.from === scope) {
      const splits = t.splits?.map((s, i) => ({
        ...s,
        cat:
          was.splits?.length === t.splits?.length
            ? (was.splits?.[i] ?? s.cat)
            : refile(s.cat, t.merchant, was.scope, ctx, spent),
      }));
      edit(t, {
        scope: was.scope,
        cat: was.cat,
        ...(splits ? { splits } : {}),
        reimburse: was.reimburse,
        beforeMove: undefined,
      });
      moved += 1;
      return;
    }
    const own = t.scope ?? 'personal';
    const memo = {
      from: account.scope,
      scope: own,
      cat: t.cat,
      ...(t.splits ? { splits: t.splits.map((s) => s.cat) } : {}),
    };
    // A 사업 대납 row stays the business cost it is. Paid from what is now the
    // business's own account, one not yet paid back is no longer owed to me.
    if (t.reimburse !== undefined) {
      if (scope === 'business' && t.reimburse === 'due') {
        edit(t, { reimburse: undefined, beforeMove: { ...memo, reimburse: 'due' } });
        moved += 1;
      }
      return;
    }
    const cat = refile(t.cat, t.merchant, scope, ctx, spent);
    const splits = t.splits?.map((s) => ({
      ...s,
      cat: refile(s.cat, t.merchant, scope, ctx, spent),
    }));
    const same =
      own === scope &&
      cat === t.cat &&
      (splits ?? []).every((s, i) => s.cat === t.splits?.[i]?.cat);
    if (same) return;
    edit(t, { scope, cat, ...(splits ? { splits } : {}), beforeMove: memo });
    moved += 1;
  };

  const pairIds = new Set<string>();
  for (const t of tx) {
    if (t.acc !== id) continue;
    if (t.transferPairId) pairIds.add(t.transferPairId);
    else fileRow(t);
  }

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
      const out = pair.find((t) => t.amount < 0);
      const inn = pair.find((t) => t.amount > 0);
      const fromAcc = out && byId.get(out.acc);
      const toAcc = inn && byId.get(inn.acc);
      // A transfer is re-read from its two accounts: one that now crosses the
      // ledgers is 출자 or 대표 인출, one that no longer does is a plain 이체.
      // A leg filed on its own on the way out (a 보증금 leg) comes back as it was.
      if (
        pair.length === 2 &&
        !pairId.startsWith('settle-') &&
        pair.every((t) => TRANSFER_CATS.has(t.cat)) &&
        !pair.some((t) => t.acc === id && t.beforeMove?.from === scope) &&
        out &&
        inn &&
        fromAcc &&
        toAcc
      ) {
        const [a, b] = buildTransferLegs({
          fromAcc,
          toAcc,
          amount: 1,
          date: out.date,
          seq: 'move',
        });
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
        continue;
      }
      // 대납 정산, a 저축 or 정기 이체 leg, one whose other half is gone: the
      // leg in this account is filed for its new ledger like any row.
      for (const leg of pair) if (leg.acc === id) fileRow(leg);
    }
  }

  // Cards whose bills this account paid, left in the other ledger: no auto
  // payment across the ledgers; each asks for a 결제 계좌 again.
  const cardsBack: Array<[string, Partial<Account>]> = [];
  for (const c of accounts) {
    if (c.type !== 'card' || c.id === id || c.billingAccountId !== id || c.scope === scope)
      continue;
    if (!c.autoBilling && !c.billingPostedThrough) continue;
    cardsBack.push([
      c.id,
      { autoBilling: c.autoBilling, billingPostedThrough: c.billingPostedThrough },
    ]);
  }

  // Loans and 마이너스 통장 paid from it, left in the other ledger: the same —
  // no auto payment across the ledgers; each asks for its 출금 계좌 again (linkMissing).
  const loans = readStorageValue<Loan[]>(KEYS.loans, []);
  const loansBack = new Map<string, Pick<Loan, 'autoPayment'>>();
  for (const l of loans) {
    if (l.linkedAccountId === id && l.scope !== scope && l.autoPayment) {
      loansBack.set(l.id, { autoPayment: l.autoPayment });
    }
  }
  const lines = readStorageValue<LineOfCredit[]>(KEYS.creditLines, []);
  const linesBack = new Map<string, Pick<LineOfCredit, 'autoInterest' | 'postedThrough'>>();
  for (const l of lines) {
    if (l.linkedAccountId === id && l.scope !== scope && (l.autoInterest || l.postedThrough)) {
      linesBack.set(l.id, { autoInterest: l.autoInterest, postedThrough: l.postedThrough });
    }
  }

  updateAccount(id, changedFields(account, next));
  for (const [cardId] of cardsBack) {
    updateAccount(cardId, { autoBilling: undefined, billingPostedThrough: undefined });
  }
  updateTransactions(edits);
  if (loansBack.size > 0) {
    writeStorageValue(
      KEYS.loans,
      loans.map((l) => (loansBack.has(l.id) ? { ...l, autoPayment: undefined } : l)),
    );
  }
  if (linesBack.size > 0) {
    writeStorageValue(
      KEYS.creditLines,
      lines.map((l) =>
        linesBack.has(l.id) ? { ...l, autoInterest: undefined, postedThrough: undefined } : l,
      ),
    );
  }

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

  // 정기결제 paid from it post in its new ledger, under one of that ledger's categories.
  const recurring = readStorageValue<RecurringItem[]>(KEYS.recurring, []);
  const itemsBack = new Map<string, Pick<RecurringItem, 'scope' | 'cat'>>();
  for (const r of recurring) {
    if (r.acc === id && (r.scope ?? 'personal') !== scope) {
      itemsBack.set(r.id, { scope: r.scope, cat: r.cat });
    }
  }
  if (itemsBack.size > 0) {
    writeStorageValue(
      KEYS.recurring,
      recurring.map((r) =>
        itemsBack.has(r.id) ? { ...r, scope, cat: refile(r.cat, r.name, scope, ctx, !r.toAcc) } : r,
      ),
    );
  }

  return {
    moved,
    undo: () => {
      updateAccount(id, changedFields(next, account));
      for (const [cardId, patch] of cardsBack) updateAccount(cardId, patch);
      updateTransactions(back);
      if (loansBack.size > 0) {
        const now = readStorageValue<Loan[]>(KEYS.loans, []);
        writeStorageValue(
          KEYS.loans,
          now.map((l) => {
            const was = loansBack.get(l.id);
            return was ? { ...l, ...was } : l;
          }),
        );
      }
      if (linesBack.size > 0) {
        const now = readStorageValue<LineOfCredit[]>(KEYS.creditLines, []);
        writeStorageValue(
          KEYS.creditLines,
          now.map((l) => {
            const was = linesBack.get(l.id);
            return was ? { ...l, ...was } : l;
          }),
        );
      }
      if (carried.size > 0) {
        const now = readStorageValue<Investment[]>(KEYS.investments, []);
        writeStorageValue(
          KEYS.investments,
          now.map((i) =>
            carried.has(i.id) ? { ...i, scope: holdingScopes.get(i.id) ?? i.scope } : i,
          ),
        );
      }
      if (itemsBack.size > 0) {
        const now = readStorageValue<RecurringItem[]>(KEYS.recurring, []);
        writeStorageValue(
          KEYS.recurring,
          now.map((r) => {
            const was = itemsBack.get(r.id);
            return was ? { ...r, ...was } : r;
          }),
        );
      }
    },
  };
}
