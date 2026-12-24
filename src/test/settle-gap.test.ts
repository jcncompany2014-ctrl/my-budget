import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dueTotal, isDue } from '@/lib/reimburse';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Transaction } from '@/lib/types';

// A fresh ledger per test: the store keeps its rows in memory.
let store: typeof import('@/lib/storage');
let settling: typeof import('@/lib/use-reimburse');

const acc = (over: Partial<Account>): Account =>
  ({
    id: 'kb',
    name: 'KB',
    type: 'bank',
    balance: 1_000_000,
    scope: 'personal',
    ...over,
  }) as Account;
const kb = acc({});
const card = acc({ id: 'amex', name: '아멕스', type: 'card', balance: 0 });
const nh = acc({ id: 'nh', name: 'NH', scope: 'business' });

const lunch = (id: string, amount: number): Transaction => ({
  id,
  date: '2026-12-04T10:00:00.000Z',
  amount,
  cat: 'biz_etc',
  merchant: '쿠팡',
  memo: '',
  acc: 'amex',
  scope: 'business',
  reimburse: 'due',
});

const owed = () => dueTotal(store.allTransactions());
const gap = () => store.allTransactions().find((t) => t.id.startsWith('gap-'));
const balance = (id: string) =>
  (JSON.parse(window.localStorage.getItem(KEYS.accounts) ?? '[]') as Account[]).find(
    (a) => a.id === id,
  )?.balance;
const pay = () =>
  settling.settleRows({
    rows: store.allTransactions().filter(isDue),
    from: nh,
    to: kb,
    date: '2026-12-06T10:00:00.000Z',
    seq: `s${store.allTransactions().length}`,
  });

describe('정산 차액', () => {
  beforeEach(async () => {
    vi.resetModules();
    window.localStorage.setItem(KEYS.accounts, JSON.stringify([kb, card, nh]));
    store = await import('@/lib/storage');
    settling = await import('@/lib/use-reimburse');
    store.addTransactions([lunch('a', -23_000), lunch('b', -86_400)]);
    pay();
  });

  it('a settled 대납 that is refunded is owed back to the business, and an undo takes it back', () => {
    expect(owed()).toBe(0);
    const removed = store.removeTransaction('b');
    expect(owed()).toBe(-86_400);
    expect(gap()).toMatchObject({ amount: 86_400, scope: 'business', acc: 'kb', opening: true });
    // The claim itself moves no money.
    expect([balance('kb'), balance('nh')]).toEqual([1_109_400, 890_600]);
    store.addTransactions(removed);
    expect(gap()).toBeUndefined();
    expect(owed()).toBe(0);
  });

  it('a 정산 corrected to what was really sent leaves the shortfall owed', () => {
    const leg = store.allTransactions().find((t) => t.settles);
    store.updateTransaction(leg?.id ?? '', { amount: -100_000 });
    expect(owed()).toBe(9_400);
    store.updateTransaction(leg?.id ?? '', { amount: -109_400 });
    expect(owed()).toBe(0);
  });

  it('a settled row corrected afterwards leaves the difference', () => {
    store.updateTransaction('a', { amount: -20_000 });
    expect(owed()).toBe(-3_000);
  });

  it('the next 정산 nets it off, and later changes do not open it twice', () => {
    store.removeTransaction('a');
    store.addTransactions([lunch('c', -50_000)]);
    expect(owed()).toBe(27_000);
    expect(pay()?.amount).toBe(27_000);
    expect(owed()).toBe(0);
    store.updateTransaction('b', { amount: -80_000 });
    expect(owed()).toBe(-6_400);
  });

  it('owing the business more than it owes me, I pay it back', () => {
    store.removeTransaction('b');
    const r = pay();
    expect(r?.amount).toBe(-86_400);
    expect([balance('kb'), balance('nh')]).toEqual([1_023_000, 977_000]);
    expect(owed()).toBe(0);
    r?.undo();
    expect(owed()).toBe(-86_400);
  });

  it('taking the 정산 out leaves its rows owed and no claim beside them', () => {
    store.removeTransaction('b');
    store.removeTransaction(store.allTransactions().find((t) => t.settles)?.id ?? '');
    expect(gap()).toBeUndefined();
    expect(owed()).toBe(23_000);
  });

  it('정산 완료 · 되돌리기 on one row opens no difference', () => {
    settling.reopenSettled('a');
    expect(gap()).toBeUndefined();
    expect(owed()).toBe(23_000);
  });
});
