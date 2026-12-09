'use client';

import { KEYS } from '@/lib/storage-keys';
import { createListStore } from '@/lib/store-factory';
import type { Account, Investment, Transaction } from '@/lib/types';

export const useInvestments = createListStore<Investment>(KEYS.investments);

/** A holding can be kept only in an investment account of its own ledger. */
export const holdingAccounts = (accounts: readonly Account[], scope: Investment['scope']) =>
  accounts.filter((a) => a.scope === scope && a.type === 'investment');

/** What a holding's edit does to the 예수금 of the account it is kept in. */
export type Trade = { kind: 'buy' | 'sell'; amount: number };

/**
 * A change in the number of shares is a trade: a buy takes its cost out of the
 * account's 예수금, a sell puts the proceeds back. A buy costs what the
 * position's cost grew by (shares × 평균 매수가, at today's rate) when the
 * average was known before and moved; otherwise — no average before, or one
 * left as it was — the shares bought at today's price (at the average when
 * there is no price). A sell brings in the shares sold at today's price. A new
 * 평균 매수가 with the same shares is a correction, not a trade. Null when
 * nothing moves or a figure is unknown.
 *
 * `before` is the stored holding (null for a new one); `costRate` is KRW per
 * unit of the holding's currency; `priceKRW` one share's price now in KRW.
 */
export function tradeOf(
  before: Pick<Investment, 'shares' | 'avgPrice' | 'currentValue'> | null,
  after: Pick<Investment, 'shares' | 'avgPrice'>,
  opts: { costRate: number | null; priceKRW: number | null },
): Trade | null {
  const was = before?.shares ?? 0;
  const now = after.shares ?? 0;
  if (now === was || !Number.isFinite(now) || now < 0) return null;
  // Today's price: the live quote, else what the holding was last worth per share.
  const price =
    opts.priceKRW ??
    (before && was > 0 && before.currentValue > 0 ? before.currentValue / was : null);
  if (now > was) {
    const rate = opts.costRate;
    const avgWas = before?.avgPrice ?? 0;
    const avgNow = after.avgPrice ?? 0;
    // The growth of the cost is the price paid only when both averages are real
    // and the new one says something about this buy.
    const grew =
      rate !== null && avgNow > 0 && (was === 0 || (avgWas > 0 && avgNow !== avgWas))
        ? (now * avgNow - was * avgWas) * rate
        : 0;
    const each = price ?? (rate !== null && avgNow > 0 ? avgNow * rate : null);
    const amount = Math.round(grew > 0 ? grew : each !== null ? (now - was) * each : 0);
    return amount > 0 ? { kind: 'buy', amount } : null;
  }
  if (price === null) return null;
  const amount = Math.round((was - now) * price);
  return amount > 0 ? { kind: 'sell', amount } : null;
}

/**
 * A 펀드 · 기타 holding has no price to read a trade from: a new 평가액 may be
 * money put in (a buy) or taken out (a sell) — or only the market moving, so
 * it is offered, never taken unless switched on.
 */
export function valueTradeOf(before: number, after: number): Trade | null {
  const diff = Math.round(after - before);
  if (!Number.isFinite(diff) || diff === 0) return null;
  return diff > 0 ? { kind: 'buy', amount: diff } : { kind: 'sell', amount: -diff };
}

/**
 * The row a trade posts on the account: a 잔액 보정 ('adjust' — neither
 * spending nor income) named after the holding, so the history says why
 * 예수금 moved and deleting it takes the move back.
 */
export function tradeRow(
  account: Pick<Account, 'id' | 'scope'>,
  holding: Pick<Investment, 'name'>,
  trade: Trade,
  now: Date = new Date(),
): Transaction {
  return {
    id: `trade-${now.getTime().toString(36)}`,
    date: now.toISOString(),
    amount: trade.kind === 'buy' ? -trade.amount : trade.amount,
    cat: 'adjust',
    merchant: `${trade.kind === 'buy' ? '매수' : '매도'} · ${holding.name}`,
    acc: account.id,
    scope: account.scope,
  };
}
