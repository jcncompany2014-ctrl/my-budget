import { beforeEach, describe, expect, it, vi } from 'vitest';
import { billingLinkMissing, linksTo } from '@/lib/accounts';
import { depreciationIn, pnlByMonth } from '@/lib/biz-pnl';
import { holdingAccounts, tradeOf, tradeRow } from '@/lib/investments';
import { addMonthsKey, changedFields, savedLoan } from '@/lib/loan-edit';
import { businessOwed, equipmentValue } from '@/lib/net-worth';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Investment, Loan, Transaction } from '@/lib/types';

/** The 자산 package's fixes that come with new helpers (C06, C16, C68, C70, C72, C75, C78, B9). */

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
  id: 'h',
  name: '국내 ETF',
  scope: 'personal',
  kind: 'stock',
  currentValue: 0,
  color: '#000',
  ...extra,
});

const loan = (extra: Partial<Loan>): Loan => ({
  id: 'loan',
  name: '자동차 할부',
  emoji: '',
  scope: 'personal',
  lender: '캐피탈',
  principal: 20_000_000,
  remaining: 18_000_000,
  rate: 6.5,
  termMonths: 60,
  startDate: '2026-04-15',
  dueDate: '',
  color: '#000',
  ...extra,
});

const put = (key: string, value: unknown) =>
  window.localStorage.setItem(key, JSON.stringify(value));
const read = <T>(key: string): T => JSON.parse(window.localStorage.getItem(key) ?? 'null') as T;

describe('C06 — 예수금 follows the trades once confirmed', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('a share change is a buy or a sell; a new average alone is not', () => {
    const was = { shares: 10, avgPrice: 60_000, currentValue: 700_000 };
    // Bought 5 more at 70,000: the average moved to 63,333.33.
    expect(
      tradeOf(was, { shares: 15, avgPrice: 950_000 / 15 }, { costRate: 1, priceKRW: 70_000 }),
    ).toEqual({ kind: 'buy', amount: 350_000 });
    // No average typed: the shares bought at today's price.
    expect(tradeOf(was, { shares: 12, avgPrice: 0 }, { costRate: 1, priceKRW: 70_000 })).toEqual({
      kind: 'buy',
      amount: 140_000,
    });
    // Sold 4 at today's price; without a live quote, at what one share was last worth.
    expect(
      tradeOf(was, { shares: 6, avgPrice: 60_000 }, { costRate: 1, priceKRW: 70_000 }),
    ).toEqual({ kind: 'sell', amount: 280_000 });
    expect(tradeOf(was, { shares: 6, avgPrice: 60_000 }, { costRate: 1, priceKRW: null })).toEqual({
      kind: 'sell',
      amount: 280_000,
    });
    expect(tradeOf(was, { shares: 10, avgPrice: 58_000 }, { costRate: 1, priceKRW: 70_000 })).toBe(
      null,
    );
    // A dollar holding's cost at today's rate.
    expect(
      tradeOf(
        { shares: 2, avgPrice: 500, currentValue: 1_400_000 },
        { shares: 3, avgPrice: (2 * 500 + 520) / 3 },
        { costRate: 1_400, priceKRW: null },
      ),
    ).toEqual({ kind: 'buy', amount: 728_000 });
  });

  it('transfer in, buy, holding updated: 순자산 does not move', async () => {
    put(KEYS.accounts, [
      account('kb', 'bank', 3_000_000),
      account('sec', 'investment', 0, { depositConfirmed: true }),
    ]);
    put(KEYS.transactions, []);
    const storage = await import('@/lib/storage');
    const { buildTransferLegs } = await import('@/lib/transfers');
    const { computeNetWorth } = await import('@/lib/net-worth');
    const value = (investments: Investment[]) =>
      computeNetWorth({
        accounts: read<Account[]>(KEYS.accounts),
        investments,
        loans: [],
        creditLines: [],
        quotes: {},
      }).net;
    const before = holding({
      shares: 100,
      avgPrice: 60_000,
      currentValue: 6_000_000,
      linkedAccountId: 'sec',
    });
    expect(value([before])).toBe(9_000_000);

    const [kb, sec] = read<Account[]>(KEYS.accounts);
    storage.addTransactions(
      buildTransferLegs({
        fromAcc: kb,
        toAcc: sec,
        amount: 1_200_000,
        date: '2026-12-09T01:00:00Z',
      }),
    );
    // Confirmed 예수금: the money waiting in the account counts there.
    expect(value([before])).toBe(9_000_000);

    // 20 more at 60,000.
    const after = { ...before, shares: 120, currentValue: 7_200_000 };
    const trade = tradeOf(before, after, { costRate: 1, priceKRW: 60_000 });
    expect(trade).toEqual({ kind: 'buy', amount: 1_200_000 });
    const row = tradeRow(sec, after, trade as NonNullable<typeof trade>, new Date(2026, 11, 9, 10));
    expect(row).toMatchObject({
      amount: -1_200_000,
      cat: 'adjust',
      merchant: '매수 · 국내 ETF',
      acc: 'sec',
    });
    storage.addTransactions([row]);
    expect(read<Account[]>(KEYS.accounts)[1].balance).toBe(0);
    expect(value([after])).toBe(9_000_000);
  });

  it('confirmed 예수금 counts beside the holdings', async () => {
    const { computeNetWorth } = await import('@/lib/net-worth');
    const sec = account('sec', 'investment', 80_000, { depositConfirmed: true });
    const nw = computeNetWorth({
      accounts: [sec],
      investments: [holding({ currentValue: 2_900_000, linkedAccountId: 'sec' })],
      loans: [],
      creditLines: [],
      quotes: {},
    });
    expect(nw.accountValue(sec)).toBe(2_980_000);
  });
});

describe('C75 — a holding is kept in an investment account', () => {
  it('only investment accounts of the ledger are offered', () => {
    const accounts = [
      account('kb', 'bank', 1_000_000),
      account('sec', 'investment', 0),
      account('biz-sec', 'investment', 0, { scope: 'business' }),
    ];
    expect(holdingAccounts(accounts, 'personal').map((a) => a.id)).toEqual(['sec']);
  });
});

describe('C16 — an account moves to the other ledger with its rows', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('re-files spending for the new ledger, re-reads transfers, and undoes', async () => {
    const kb = account('kb', 'bank', 1_000_000, { main: true });
    const card = account('samsung', 'card', -40_000, {
      billingDay: 14,
      billingAccountId: 'kb',
      autoBilling: true,
    });
    put(KEYS.accounts, [kb, card]);
    const rows: Transaction[] = [
      {
        id: 'food',
        date: '2026-12-01T03:00:00Z',
        amount: -40_000,
        cat: 'food',
        merchant: '원할머니보쌈',
        acc: 'samsung',
        scope: 'personal',
      },
      {
        id: 'fix',
        date: '2026-12-02T03:00:00Z',
        amount: -1_000,
        cat: 'adjust',
        merchant: '잔액 보정',
        acc: 'samsung',
        scope: 'personal',
      },
      {
        id: 'pay-a',
        date: '2026-11-14T00:00:00Z',
        amount: -30_000,
        cat: 'transfer',
        merchant: '카드대금 → samsung',
        acc: 'kb',
        scope: 'personal',
        transferPairId: 'cardpay-x',
        transferTo: 'samsung',
      },
      {
        id: 'pay-b',
        date: '2026-11-14T00:00:00Z',
        amount: 30_000,
        cat: 'transfer',
        merchant: '카드대금 ← kb',
        acc: 'samsung',
        scope: 'personal',
        transferPairId: 'cardpay-x',
        transferTo: 'kb',
      },
    ];
    put(KEYS.transactions, rows);
    put(KEYS.investments, []);
    const { moveAccountToLedger } = await import('@/lib/account-move');

    const move = moveAccountToLedger('samsung', 'business');
    expect(move?.moved).toBe(3);
    const accounts = read<Account[]>(KEYS.accounts);
    const moved = accounts.find((a) => a.id === 'samsung');
    expect(moved?.scope).toBe('business');
    // Its bill was paid from a personal account: no auto payment across the
    // ledgers, and the card asks for a 결제 계좌 of its new one.
    expect(moved?.autoBilling).toBeUndefined();
    expect(billingLinkMissing(moved as Account, accounts)).toBe(true);
    expect(moved?.balance).toBe(-40_000);
    expect(accounts.find((a) => a.id === 'kb')).toEqual(kb);
    const after = new Map(read<Transaction[]>(KEYS.transactions).map((t) => [t.id, t]));
    expect(after.get('food')).toMatchObject({ scope: 'business', cat: 'biz_etc' });
    expect(after.get('fix')).toMatchObject({ scope: 'business', cat: 'adjust' });
    // Personal money paying the business's card is 출자.
    expect(after.get('pay-a')).toMatchObject({
      scope: 'personal',
      cat: 'transfer',
      transferCrossMode: true,
    });
    expect(after.get('pay-b')).toMatchObject({
      scope: 'business',
      cat: 'biz_capital',
      transferCrossMode: true,
    });

    move?.undo();
    expect(read<Account[]>(KEYS.accounts)).toEqual([kb, card]);
    const back = read<Transaction[]>(KEYS.transactions);
    expect(back.map((t) => [t.id, t.scope, t.cat, t.transferCrossMode])).toEqual(
      rows.map((t) => [t.id, t.scope, t.cat, t.transferCrossMode]),
    );
  });

  it('a 대납 row stays the business cost; paid by a business card, it is not owed to me', async () => {
    const capex: Transaction = {
      id: 'capex',
      date: '2026-10-21T05:00:00Z',
      amount: -1_500_000,
      cat: 'biz_capex',
      merchant: '포장기계',
      acc: 'amex',
      scope: 'business',
      reimburse: 'due',
    };
    put(KEYS.accounts, [account('amex', 'card', -1_500_000)]);
    put(KEYS.transactions, [capex, { ...capex, id: 'paid', reimburse: 'done' }]);
    const { moveAccountToLedger } = await import('@/lib/account-move');
    const rows = () => new Map(read<Transaction[]>(KEYS.transactions).map((t) => [t.id, t]));

    const move = moveAccountToLedger('amex', 'business');
    expect(move?.moved).toBe(1);
    expect(rows().get('capex')).toMatchObject({ scope: 'business', cat: 'biz_capex' });
    expect(rows().get('capex')?.reimburse).toBeUndefined();
    // Already paid back: the 정산 that did it stays as it was.
    expect(rows().get('paid')?.reimburse).toBe('done');

    move?.undo();
    expect(rows().get('capex')?.reimburse).toBe('due');
    // Back in the personal ledger, 대납 rows are what they were.
    expect(moveAccountToLedger('amex', 'personal')).toBeNull();
    expect(moveAccountToLedger('missing', 'business')).toBeNull();
  });
});

describe('C68 — the business card and tile say the same 대표에게 갚을 돈', () => {
  it('both take the 대표 차입금; a gap with the 사업자 대여금 is flagged', () => {
    expect(businessOwed({ reimburse: 1_500_000, loans: 3_000_000 }, 3_200_000)).toEqual({
      reimburse: 1_500_000,
      loans: 3_200_000,
      total: 4_700_000,
      flag: '대여금 300만과 다름',
    });
    expect(businessOwed({ reimburse: 1_500_000, loans: 3_200_000 }, 0).flag).toBe(
      '대표 차입금 미등록',
    );
    expect(businessOwed({ reimburse: 0, loans: 3_200_000 }, 3_200_000)).toMatchObject({
      total: 3_200_000,
      flag: null,
    });
    expect(businessOwed({ reimburse: 1_500_000, loans: 0 }, 0)).toMatchObject({
      total: 1_500_000,
      flag: null,
    });
  });
});

describe('C70 — what points at an account', () => {
  it('counts cards, loans and holdings, and spots a 결제 계좌 that is gone', () => {
    const kb = account('kb', 'bank', 0);
    const card = account('card', 'card', -10_000, { billingDay: 14, billingAccountId: 'kb' });
    expect(
      linksTo('kb', {
        accounts: [kb, card],
        loans: [loan({ linkedAccountId: 'kb', autoPayment: true })],
        creditLines: [],
        investments: [holding({ linkedAccountId: 'sec' })],
      }),
    ).toEqual({ cards: 1, loans: 1, holdings: 0 });
    expect(billingLinkMissing(card, [kb, card])).toBe(false);
    expect(billingLinkMissing(card, [card])).toBe(true);
    expect(billingLinkMissing({ ...card, billingAccountId: undefined }, [card])).toBe(false);
  });
});

describe('C72 / C78 / loans editor — what a save writes', () => {
  const now = new Date(2026, 11, 9, 10);

  it('a 대표 차입금 has no terms, no auto payment and keeps its own date', () => {
    const owner = loan({
      name: '대표 차입금',
      // Marked in the editor: a name alone never takes terms away (fix-assets-review).
      ownerLoan: true,
      scope: 'business',
      lender: '대표',
      principal: 3_200_000,
      remaining: 3_200_000,
      rate: 4,
      termMonths: 60,
      startDate: '2026-07-01',
      dueDate: '2027-07-01',
      autoPayment: true,
      paymentDay: 8,
    });
    expect(savedLoan(owner, { creating: false, wasAuto: true, now })).toMatchObject({
      rate: 0,
      termMonths: 0,
      autoPayment: undefined,
      postedThrough: undefined,
      dueDate: '2027-07-01',
    });
  });

  it('a bank loan stamps auto payment when switched on and ends on a real day', () => {
    const l = loan({ startDate: '2025-08-31', termMonths: 6, autoPayment: true });
    expect(savedLoan(l, { creating: false, wasAuto: false, now })).toMatchObject({
      postedThrough: now.toISOString(),
      dueDate: '2026-02-28',
    });
    // Already on: the generator's cursor stays as it is.
    expect(savedLoan(l, { creating: false, wasAuto: true, now }).postedThrough).toBeUndefined();
    expect(addMonthsKey('2026-04-15', 60)).toBe('2031-04-15');
    expect(addMonthsKey('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonthsKey('', 6)).toBeNull();
  });

  it('only the fields edited are written, so a payment posted meanwhile stays', () => {
    const opened = loan({ postedThrough: '2026-11-15T00:00:00.000Z' });
    const draft = { ...opened, rate: 7 };
    expect(
      changedFields(opened, savedLoan(draft, { creating: false, wasAuto: false, now })),
    ).toEqual({
      rate: 7,
      dueDate: '2031-04-15',
    });
  });
});

describe('B9 — 설비 at its 5-year straight-line book value', () => {
  const capex = (date: Date, amount: number): Transaction => ({
    id: `c-${date.getTime()}`,
    date: date.toISOString(),
    amount: -amount,
    cat: 'biz_capex',
    merchant: '설비',
    acc: 'nh',
    scope: 'business',
  });

  it('is the cost less what the 종소세 estimate has charged so far', () => {
    const months = pnlByMonth([capex(new Date(2026, 0, 5, 12), 6_000_000)]);
    // December 2026: 12 months charged, as the year's 감가상각 says.
    expect(equipmentValue(months, new Date(2026, 11, 9), 'simplified')).toBe(
      6_000_000 - depreciationIn(2026, months),
    );
    expect(equipmentValue(months, new Date(2026, 11, 9), 'simplified')).toBe(4_800_000);
    // The month it was bought already counts one month.
    expect(equipmentValue(months, new Date(2026, 0, 20), 'simplified')).toBe(5_900_000);
    expect(equipmentValue(months, new Date(2031, 0, 1), 'simplified')).toBe(0);
    expect(equipmentValue(months, new Date(2025, 11, 31), 'simplified')).toBe(0);
  });

  it('a refund lowers the cost, and personal rows never count', () => {
    const months = pnlByMonth([
      capex(new Date(2026, 8, 8, 12), 5_100_000),
      { ...capex(new Date(2026, 8, 20, 12), 0), amount: 100_000 },
      { ...capex(new Date(2026, 9, 1, 12), 999_000), scope: 'personal' },
    ]);
    // Sep–Dec: 4 of 60 months.
    expect(equipmentValue(months, new Date(2026, 11, 9), 'simplified')).toBe(
      Math.round(5_000_000 * (56 / 60)),
    );
  });
});

describe('BACKLOG5 — a new 받을 돈 lent out of an account', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('moves the money once: out of the 통장, into the 받을 돈', async () => {
    const kb = account('kb', 'bank', 1_000_000);
    put(KEYS.accounts, [kb]);
    put(KEYS.transactions, []);
    const { addLentAccount } = await import('@/lib/account-move');
    const lent = account('friend', 'receivable', 300_000, { lentAt: '2026-12-01' });

    addLentAccount(lent, kb, '2026-12-01T03:00:00.000Z');
    const accounts = read<Account[]>(KEYS.accounts);
    expect(accounts.map((a) => [a.id, a.balance])).toEqual([
      ['kb', 700_000],
      ['friend', 300_000],
    ]);
    const rows = read<Transaction[]>(KEYS.transactions);
    expect(rows).toHaveLength(2);
    expect(rows.every((t) => t.transferPairId === rows[0].transferPairId)).toBe(true);
    expect(rows.map((t) => [t.acc, t.amount]).sort()).toEqual([
      ['friend', 300_000],
      ['kb', -300_000],
    ]);
  });

  it('nothing to move: the account is added as typed', async () => {
    const kb = account('kb', 'bank', 1_000_000);
    put(KEYS.accounts, [kb]);
    put(KEYS.transactions, []);
    const { addLentAccount } = await import('@/lib/account-move');
    addLentAccount(account('friend', 'receivable', 0), kb, '2026-12-01T03:00:00.000Z');
    expect(read<Account[]>(KEYS.accounts).map((a) => [a.id, a.balance])).toEqual([
      ['kb', 1_000_000],
      ['friend', 0],
    ]);
    expect(read<Transaction[]>(KEYS.transactions)).toEqual([]);
  });
});
