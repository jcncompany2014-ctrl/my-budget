'use client';

import { localDayKey } from '@/lib/dates';
import type { Account, Transaction } from '@/lib/types';

/**
 * What a transfer between two accounts means.
 *
 *  - plain   — between accounts of one ledger ('transfer' / 'biz_transfer').
 *  - capital — 출자: personal → business money the business never pays back
 *              (business in-leg 'biz_capital', personal out-leg 'transfer').
 *  - lend    — 대여: personal → business money the business pays back. Never
 *              worked out from the accounts — the owner picks it over 출자 —
 *              and written by owner-ledger's buildOwnerLoanAdvance, not here.
 *  - draw    — 대표 보수·인출: business → personal ('biz_owner_draw' / 'owner_pay').
 *  - deposit — 보증금: business cash ↔ the business receivable holding a lease
 *              deposit. The leg on the cash account is 'biz_deposit' (outside
 *              영업이익, 투자 in the cash flow), the receivable's leg a plain
 *              'biz_transfer'.
 */
export type TransferKind = 'plain' | 'capital' | 'lend' | 'draw' | 'deposit';

export const TRANSFER_KIND_LABEL: Record<TransferKind, string> = {
  plain: '이체',
  capital: '출자 (돌려받지 않음)',
  lend: '대여 (돌려받을 돈)',
  draw: '대표 보수·인출',
  deposit: '보증금',
};

/**
 * When a transfer is recorded: the moment it is saved, unless another day was
 * picked — then that day. A screen opened before midnight and saved after it
 * lands on the day it was saved.
 */
export function stampAt(picked: Date, touched: boolean, now: Date = new Date()): Date {
  return !touched || localDayKey(picked) === localDayKey(now) ? now : picked;
}

/** The business receivable a lease deposit is kept in. */
export const DEPOSIT_ACCOUNT_NAME = '임차보증금';

export const isDepositAccount = (a: Pick<Account, 'scope' | 'type' | 'name'>) =>
  a.scope === 'business' && a.type === 'receivable' && /보증금/.test(a.name ?? '');

const isCashLike = (a: Pick<Account, 'type'>) => a.type === 'bank' || a.type === 'cash';

export function transferKind(from: Account, to: Account): TransferKind {
  if (from.scope !== to.scope) return from.scope === 'personal' ? 'capital' : 'draw';
  if (from.scope === 'business') {
    if (isCashLike(from) && isDepositAccount(to)) return 'deposit';
    if (isDepositAccount(from) && isCashLike(to)) return 'deposit';
  }
  return 'plain';
}

/** The 임차보증금 account — created once, the first time a deposit is paid. */
export function findDepositAccount(accounts: readonly Account[]): Account | undefined {
  return accounts.find(isDepositAccount);
}

export function newDepositAccount(id = `acc-deposit-${Date.now().toString(36)}`): Account {
  return {
    id,
    name: DEPOSIT_ACCOUNT_NAME,
    bank: '보증금',
    type: 'receivable',
    balance: 0,
    color: '#64748B',
    scope: 'business',
  };
}

export type CreateTransferArgs = {
  fromAcc: Account;
  toAcc: Account;
  amount: number;
  date: string; // ISO
  memo?: string;
  /** Unique suffix for the ids; a timestamp when omitted. */
  seq?: string;
  /** Override the shop/description text of either leg. */
  merchants?: { from?: string; to?: string };
};

function categories(kind: TransferKind, from: Account, to: Account): [string, string] {
  switch (kind) {
    case 'capital':
      return ['transfer', 'biz_capital'];
    case 'draw':
      return ['biz_owner_draw', 'owner_pay'];
    case 'deposit':
      return isCashLike(from) ? ['biz_deposit', 'biz_transfer'] : ['biz_transfer', 'biz_deposit'];
    default:
      return from.scope === 'business' && to.scope === 'business'
        ? ['biz_transfer', 'biz_transfer']
        : ['transfer', 'transfer'];
  }
}

function merchants(kind: TransferKind, from: Account, to: Account): [string, string] {
  switch (kind) {
    case 'capital':
      return [`출자 → ${to.name}`, `출자 ← ${from.name}`];
    case 'draw':
      return [`대표 인출 → ${to.name}`, `대표 보수 ← ${from.name}`];
    case 'deposit':
      return isCashLike(from)
        ? [`보증금 → ${to.name}`, `보증금 ← ${from.name}`]
        : [`보증금 반환 → ${to.name}`, `보증금 반환 ← ${from.name}`];
    default:
      return [`→ ${to.name}`, `← ${from.name}`];
  }
}

/**
 * The two legs of an account-to-account transfer, categorised by what the
 * transfer means (see TransferKind). Both legs share a pair id; deleting one
 * deletes the other.
 */
export function buildTransferLegs(args: CreateTransferArgs): Transaction[] {
  const { fromAcc, toAcc, amount, date, memo } = args;
  const seq = args.seq ?? Date.now().toString(36);
  const pairId = `xfer-${seq}`;
  const crossMode = fromAcc.scope !== toAcc.scope;
  const kind = transferKind(fromAcc, toAcc);
  const [fromCat, toCat] = categories(kind, fromAcc, toAcc);
  const [fromName, toName] = merchants(kind, fromAcc, toAcc);

  const fromTx: Transaction = {
    id: `tn-${seq}-a`,
    date,
    amount: -Math.abs(amount),
    cat: fromCat,
    merchant: args.merchants?.from ?? fromName,
    memo: memo ?? '',
    acc: fromAcc.id,
    scope: fromAcc.scope,
    transferPairId: pairId,
    transferTo: toAcc.id,
    transferCrossMode: crossMode,
  };

  const toTx: Transaction = {
    id: `tn-${seq}-b`,
    date,
    amount: Math.abs(amount),
    cat: toCat,
    merchant: args.merchants?.to ?? toName,
    memo: memo ?? '',
    acc: toAcc.id,
    scope: toAcc.scope,
    transferPairId: pairId,
    transferTo: fromAcc.id,
    transferCrossMode: crossMode,
  };

  return [fromTx, toTx];
}
