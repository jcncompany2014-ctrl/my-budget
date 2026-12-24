import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isLocked, isSpendable } from '@/lib/account-kinds';
import { emergencyFund } from '@/lib/emergency';
import { ledgerIndex } from '@/lib/ledger-index';
import { splitCash } from '@/lib/net-worth';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Investment, RecurringItem } from '@/lib/types';

/**
 * Regressions for the 자산 package (findings C06, C76, C28, B1, B9). These use
 * only what existed before the fixes, so each one fails on the old code.
 */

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

const put = (key: string, value: unknown) =>
  window.localStorage.setItem(key, JSON.stringify(value));
const read = <T>(key: string): T => JSON.parse(window.localStorage.getItem(key) ?? 'null') as T;

async function netWorth() {
  vi.resetModules();
  window.localStorage.setItem('asset/quotes-cache/v1', '{}');
  return import('@/lib/net-worth');
}

describe('C06 — an investment account counts each won once', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('a balance kept from before holdings were linked is not added on top of them', async () => {
    const { computeNetWorth } = await netWorth();
    // Saved before 예수금 existed: the 잔액 typed in was the account's value.
    const sec = account('sec', 'investment', 6_900_000);
    const nw = computeNetWorth({
      accounts: [sec],
      investments: [holding({ currentValue: 6_900_000, linkedAccountId: 'sec' })],
      loans: [],
      creditLines: [],
      quotes: {},
    });
    expect(nw.accountValue(sec)).toBe(6_900_000);
    expect(nw.investment).toBe(6_900_000);
    expect(nw.net).toBe(6_900_000);
  });

  it('money sent in and then invested is counted once, in the holding', async () => {
    put(KEYS.accounts, [account('kb', 'bank', 3_000_000), account('sec', 'investment', 0)]);
    put(KEYS.transactions, []);
    vi.resetModules();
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
    expect(value([holding({ currentValue: 6_900_000, linkedAccountId: 'sec' })])).toBe(9_900_000);

    // 100만 from 국민 to the 증권 account, then the holding updated after the buy.
    const [kb, sec] = read<Account[]>(KEYS.accounts);
    storage.addTransactions(
      buildTransferLegs({
        fromAcc: kb,
        toAcc: sec,
        amount: 1_000_000,
        date: '2026-12-09T01:00:00Z',
      }),
    );
    expect(read<Account[]>(KEYS.accounts)[1].balance).toBe(1_000_000);
    expect(value([holding({ currentValue: 7_900_000, linkedAccountId: 'sec' })])).toBe(9_900_000);
  });
});

describe('C76 — an edit never creates an account', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('a check stamped on an account deleted meanwhile writes nothing', async () => {
    const toss = account('toss', 'bank', 500_000);
    put(KEYS.accounts, [toss]);
    const { updateAccount } = await import('@/lib/accounts');
    updateAccount('kb', { checkedAt: '2026-12-09T00:00:00.000Z' });
    updateAccount('kb', { checkedAt: undefined });
    expect(read<Account[]>(KEYS.accounts)).toEqual([toss]);
  });

  it('an entry without an id left by the old bug is not an account', async () => {
    const toss = account('toss', 'bank', 500_000);
    put(KEYS.accounts, [toss, { checkedAt: '2026-12-09T00:00:00.000Z', scope: 'personal' }]);
    const { findAccount, updateAccount } = await import('@/lib/accounts');
    expect(findAccount('toss')).toEqual(toss);
    updateAccount('toss', { checkedAt: '2026-12-09T00:00:00.000Z' });
    expect(read<Account[]>(KEYS.accounts)).toEqual([
      { ...toss, checkedAt: '2026-12-09T00:00:00.000Z' },
    ]);
  });
});

describe('C28 — savings saved under the editor default still lock their account', () => {
  const item = (over: Partial<RecurringItem>): RecurringItem => ({
    id: 'r',
    name: '청년도약계좌',
    emoji: '',
    amount: 700_000,
    day: 25,
    // What the 정기결제 editor starts every item on.
    cat: 'subs',
    scope: 'personal',
    acc: 'kb',
    toAcc: 'leap',
    ...over,
  });
  const leap = account('leap', 'bank', 5_000_000, { name: '청년도약계좌', bank: '은행' });

  it('a monthly transfer named as savings locks its target, whatever its category', () => {
    expect(isLocked(leap, [item({})])).toBe(true);
    expect(isSpendable(leap, [item({})])).toBe(false);
    // The target's name says it even when the item's doesn't.
    const house = account('house', 'bank', 1_200_000, { name: '청약 통장' });
    expect(isLocked(house, [item({ name: '매달 이체', toAcc: 'house' })])).toBe(true);
    // Cancelled: no longer paid into.
    expect(isLocked(leap, [item({ cancelledAt: '2026-11-01T00:00:00.000Z' })])).toBe(false);
    // The user's own word still wins.
    expect(isLocked({ ...leap, locked: false }, [item({})])).toBe(false);
  });

  it('a plain monthly transfer into an everyday account does not', () => {
    const kakao = account('kakao', 'bank', 900_000, {
      name: '생활비 통장',
      bank: '인터넷은행',
    });
    expect(isLocked(kakao, [item({ name: '생활비', toAcc: 'kakao' })])).toBe(false);
    // A 저축은행's 입출금 통장 is not savings.
    const sbi = account('sbi', 'bank', 300_000, { name: '입출금', bank: 'SBI저축은행' });
    expect(isLocked(sbi, [item({ name: '용돈', toAcc: 'sbi', cat: 'transfer' })])).toBe(false);
  });

  it('비상금 and 바로 쓸 돈 leave the savings out', () => {
    const kb = account('kb', 'bank', 1_000_000, { main: true });
    const recurring = [item({})];
    const fund = emergencyFund({
      idx: ledgerIndex([]),
      accounts: [kb, leap],
      recurring,
      budgets: {},
      principles: { spendCap: 2_000_000 },
      today: new Date(2026, 11, 9),
    });
    expect(fund.spendable).toBe(1_000_000);
    expect(splitCash([kb, leap], recurring).lockedTotal).toBe(5_000_000);
  });
});

describe('B1 — 바로 쓸 돈 is one figure: 통장·현금 less what the cards owe', () => {
  it('the wallet’s 바로 쓸 돈 is home’s (emergency.ts)', () => {
    const accounts = [
      account('kb', 'bank', 3_000_000, { main: true }),
      account('kakao', 'bank', 400_000),
      account('wallet', 'cash', 30_000),
      account('leap', 'bank', 5_000_000, { locked: true }),
      account('amex', 'card', -2_500_000),
      // A card in credit after a refund owes nothing.
      account('refund', 'card', 10_000),
      account('sec', 'investment', 80_000),
    ];
    const split = splitCash(accounts, []);
    const fund = emergencyFund({
      idx: ledgerIndex([]),
      accounts,
      recurring: [],
      budgets: {},
      principles: { spendCap: 0 },
      today: new Date(2026, 11, 9),
    });
    expect(split.spendableTotal).toBe(3_430_000);
    expect(split.cardOwed).toBe(2_500_000);
    expect(split.spendableNet).toBe(fund.spendable);
    expect(split.spendableNet).toBe(930_000);
  });
});

describe('B9 — business 순자산 counts 설비 at its book value', () => {
  it('net worth adds the equipment it is given', async () => {
    const { computeNetWorth } = await netWorth();
    const nw = computeNetWorth({
      accounts: [account('nh', 'bank', 5_000_000, { scope: 'business' })],
      investments: [],
      loans: [],
      creditLines: [],
      quotes: {},
      equipment: 6_400_000,
    });
    expect(nw.net).toBe(5_000_000 + 6_400_000);
  });
});
