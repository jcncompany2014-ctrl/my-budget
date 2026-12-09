import { beforeEach, describe, expect, it, vi } from 'vitest';
import { withAccountEdit } from '@/lib/accounts';
import { splitCash } from '@/lib/net-worth';
import { fxIdOf, missDelay, quoteIdsFor } from '@/lib/quotes';
import type { Account, Investment, Loan, RecurringItem } from '@/lib/types';

const account = (
  id: string,
  type: Account['type'],
  balance: number,
  extra: Partial<Account> = {},
): Account => ({
  id,
  name: id,
  bank: '',
  type,
  balance,
  color: '#000',
  scope: 'personal',
  ...extra,
});
const holding = (extra: Partial<Investment>): Investment => ({
  id: 'i',
  name: 'x',
  scope: 'personal',
  kind: 'stock',
  currentValue: 0,
  color: '#000',
  ...extra,
});
const quote = (price: number, currency: string) => ({
  price,
  currency,
  change: 0,
  name: '',
  ts: 1,
});

async function load(cache: Record<string, unknown> = {}) {
  vi.resetModules();
  window.localStorage.setItem('asset/quotes-cache/v1', JSON.stringify(cache));
  return import('@/lib/net-worth');
}

describe('computeNetWorth', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('adds cash, receivables and holdings, subtracts cards, loans and credit lines', async () => {
    const { computeNetWorth } = await load();
    const nw = computeNetWorth({
      accounts: [
        account('kb', 'bank', 3_000_000),
        account('wallet', 'cash', 50_000),
        account('friend', 'receivable', 5_000_000),
        account('card', 'card', -2_337_650),
        account('sec', 'investment', 0),
        account('noran', 'investment', 1_850_000),
      ],
      investments: [
        holding({
          id: 'a',
          shares: 30,
          avgPrice: 69_172,
          currentValue: 1_405_500,
          linkedAccountId: 'sec',
        }),
        holding({ id: 'b', shares: 1, avgPrice: 100, currentValue: 90 }),
      ],
      loans: [{ remaining: 22_327_811 } as Loan],
      creditLines: [],
      quotes: {},
    });
    expect(nw.cash).toBe(3_050_000);
    expect(nw.receivable).toBe(5_000_000);
    // Linked account = its holdings; unlinked account = typed balance; plus the loose holding.
    expect(nw.investment).toBe(1_405_500 + 1_850_000 + 90);
    expect(nw.investmentCost).toBe(30 * 69_172 + 100);
    expect(nw.unlinked.map((i) => i.id)).toEqual(['b']);
    expect(nw.net).toBe(3_050_000 + 5_000_000 + 3_255_590 - 2_337_650 - 22_327_811);
  });

  it('counts a holding linked to a non-investment account instead of dropping it', async () => {
    const { computeNetWorth } = await load();
    const nw = computeNetWorth({
      accounts: [account('kb', 'bank', 1000)],
      investments: [holding({ currentValue: 500, linkedAccountId: 'kb' })],
      loans: [],
      creditLines: [],
      quotes: {},
    });
    expect(nw.net).toBe(1500);
  });

  it('converts live foreign quotes, and holds back until the FX rate is known', async () => {
    const usd = holding({
      shares: 108,
      avgPrice: 13.952,
      currentValue: 670_570,
      currency: 'USD',
      quoteId: 'yahoo:SMR',
      autoQuote: true,
    });
    const quotes = { 'yahoo:SMR': quote(4.66, 'USD') };

    const cold = await load();
    const before = cold.valueInvestment(usd, quotes);
    expect(before.valueKRW).toBe(670_570);
    expect(before.costKRW).toBeNull();

    const warm = await load({ 'yahoo:USDKRW=X': quote(1336.2, 'KRW') });
    const after = warm.valueInvestment(usd, quotes);
    expect(Math.round(after.valueKRW)).toBe(Math.round(4.66 * 1336.2 * 108));
    expect(Math.round(after.costKRW ?? 0)).toBe(Math.round(13.952 * 1336.2 * 108));
  });
});

describe('investment accounts and 투자 손익', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('an account is worth its holdings plus the cash waiting in it (예수금)', async () => {
    const { computeNetWorth } = await load();
    // 예수금 counts once the user confirmed the balance is that (C06).
    const sec = { ...account('sec', 'investment', 120_000), depositConfirmed: true };
    const nw = computeNetWorth({
      accounts: [sec, account('noran', 'investment', 1_850_000)],
      investments: [
        holding({
          id: 'a',
          shares: 30,
          avgPrice: 69_172,
          currentValue: 1_405_500,
          linkedAccountId: 'sec',
        }),
        holding({ id: 'b', shares: 1, avgPrice: 100, currentValue: 90 }),
        // No cost entered: counts in the value, not in the gain.
        holding({ id: 'c', currentValue: 10_000, linkedAccountId: 'sec' }),
      ],
      loans: [],
      creditLines: [],
      quotes: {},
    });
    expect(nw.accountValue(sec)).toBe(1_405_500 + 10_000 + 120_000);
    expect(nw.accountHoldings(sec)).toBe(2);
    expect(nw.investment).toBe(1_535_500 + 1_850_000 + 90);
    // The gain is over holdings with a cost only — no 예수금, no typed balances.
    expect(nw.pnl).toEqual({ value: 1_405_500 + 90, cost: 30 * 69_172 + 100 });
    expect(nw.accountPnl(sec)).toEqual({ value: 1_405_500, cost: 30 * 69_172 });
    expect(nw.accountPnl(account('noran', 'investment', 1_850_000))).toBeNull();
    expect(nw.fxWaiting).toBe(0);
  });

  it('a live foreign quote without its rate counts the cached value and says so', async () => {
    const { computeNetWorth, valueInvestment } = await load();
    const usd = holding({
      shares: 10,
      avgPrice: 5,
      currentValue: 70_000,
      currency: 'USD',
      quoteId: 'yahoo:SMR',
      autoQuote: true,
    });
    const quotes = { 'yahoo:SMR': quote(6, 'USD') };
    expect(valueInvestment(usd, quotes)).toMatchObject({ valueKRW: 70_000, fxWaiting: true });
    const nw = computeNetWorth({
      accounts: [],
      investments: [usd],
      loans: [],
      creditLines: [],
      quotes,
    });
    expect(nw.fxWaiting).toBe(1);
    expect(nw.pnl).toBeNull();
    expect(nw.investment).toBe(70_000);
  });

  it('a holding with no cost needs no rate', async () => {
    const { valueInvestment } = await load();
    const v = valueInvestment(holding({ currency: 'USD', currentValue: 5_000 }), {});
    expect(v.costKRW).toBe(0);
    expect(v.fxWaiting).toBe(false);
  });
});

describe('바로 쓸 돈 / 묶인 돈', () => {
  const saving = (toAcc: string, extra: Partial<RecurringItem> = {}): RecurringItem => ({
    id: `r-${toAcc}`,
    name: toAcc,
    emoji: '',
    amount: 700_000,
    day: 1,
    cat: 'saving',
    scope: 'personal',
    toAcc,
    ...extra,
  });

  it('splits bank and cash money by whether it can be spent today', () => {
    const accounts = [
      account('kb', 'bank', 3_000_000, { main: true }),
      account('wallet', 'cash', 50_000),
      account('leap', 'bank', 7_000_000), // 청년도약계좌: paid into every month
      account('house', 'bank', 240_000, { maturity: '2030-01-31' }), // 청약
      account('noran', 'bank', 600_000, { locked: true }),
      account('kakao', 'bank', 900_000, { locked: false }), // the user's word wins
      account('old', 'bank', 10_000),
      account('card', 'card', -200_000),
      account('sec', 'investment', 6_900_000),
    ];
    const recurring = [
      saving('leap'),
      saving('kakao'),
      // A cancelled 적금 no longer locks its account.
      saving('old', { cancelledAt: '2026-01-01T00:00:00.000Z' }),
    ];
    const split = splitCash(accounts, recurring);
    expect(split.spendable.map((a) => a.id)).toEqual(['kb', 'wallet', 'kakao', 'old']);
    expect(split.locked.map((a) => a.id)).toEqual(['leap', 'house', 'noran']);
    expect(split.spendableTotal).toBe(3_960_000);
    expect(split.lockedTotal).toBe(7_840_000);
  });
});

describe('quote subscriptions', () => {
  it('backs off an id that keeps missing, up to an hour', () => {
    expect(missDelay(1)).toBe(60_000);
    expect(missDelay(2)).toBe(120_000);
    expect(missDelay(3)).toBe(240_000);
    expect(missDelay(7)).toBe(3_600_000);
    expect(missDelay(50)).toBe(3_600_000);
  });

  it('asks only for the rates of currencies actually held', () => {
    expect(fxIdOf('USDT')).toBe('yahoo:USDKRW=X');
    expect(fxIdOf('KRW')).toBeNull();
    const ids = quoteIdsFor(
      [
        holding({ autoQuote: true, quoteId: 'yahoo:005930.KS', currency: 'KRW' }),
        holding({ autoQuote: true, quoteId: 'yahoo:SMR', currency: 'USD' }),
        // The cached quote knows better than an unset product currency.
        holding({ autoQuote: true, quoteId: 'yahoo:7203.T' }),
        // A manual holding still needs the rate its cost is in.
        holding({ kind: 'fund', shares: 1, avgPrice: 100, currency: 'EUR' }),
        holding({ kind: 'fund', currentValue: 1_000_000 }),
      ],
      { 'yahoo:7203.T': quote(2500, 'JPY') },
    );
    expect(ids.sort()).toEqual(
      [
        'yahoo:005930.KS',
        'yahoo:SMR',
        'yahoo:USDKRW=X',
        'yahoo:7203.T',
        'yahoo:JPYKRW=X',
        'yahoo:EURKRW=X',
      ].sort(),
    );
  });
});

describe('주거래 account', () => {
  it('turning it on takes it off the other accounts of the same ledger, in one list', () => {
    const list = [
      account('kb', 'bank', 0, { main: true }),
      account('kakao', 'bank', 0),
      account('biz', 'bank', 0, { scope: 'business', main: true }),
    ];
    const next = withAccountEdit(list, 'kakao', { main: true });
    expect(next.filter((a) => a.main).map((a) => a.id)).toEqual(['kakao', 'biz']);
    // Other edits leave 주거래 alone.
    const renamed = withAccountEdit(list, 'kakao', { name: '카카오' });
    expect(renamed.filter((a) => a.main).map((a) => a.id)).toEqual(['kb', 'biz']);
    // A new main account is appended and takes over.
    const added = withAccountEdit(list, 'toss', account('toss', 'bank', 0, { main: true }));
    expect(added.map((a) => a.id)).toEqual(['kb', 'kakao', 'biz', 'toss']);
    expect(added.filter((a) => a.main).map((a) => a.id)).toEqual(['biz', 'toss']);
    // Data that already has two is not tidied up behind the user's back by another edit.
    const two = [account('a', 'bank', 0, { main: true }), account('b', 'bank', 0, { main: true })];
    expect(withAccountEdit(two, 'a', { name: 'A' }).filter((x) => x.main)).toHaveLength(2);
  });
});

describe('computeNetWorth — 사업 대납', () => {
  const base = { accounts: [], investments: [], loans: [], creditLines: [], quotes: {} };

  it('is money owed to me on the personal side', async () => {
    const { computeNetWorth } = await load();
    const nw = computeNetWorth({ ...base, owedToMe: 1_597_722 });
    expect(nw.receivable).toBe(1_597_722);
    expect(nw.ownerPayable).toBe(0);
    expect(nw.net).toBe(1_597_722);
  });

  it('is a debt of the business on the other side', async () => {
    const { computeNetWorth } = await load();
    const nw = computeNetWorth({ ...base, owedToOwner: 1_597_722 });
    expect(nw.receivable).toBe(0);
    expect(nw.ownerPayable).toBe(1_597_722);
    expect(nw.net).toBe(-1_597_722);
  });
});
