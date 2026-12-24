import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isExpense } from '@/lib/format';
import { dueTotal } from '@/lib/reimburse';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Transaction } from '@/lib/types';

const read = () =>
  JSON.parse(window.localStorage.getItem(KEYS.transactions) ?? '[]') as Transaction[];

// The fixes change rows through the transactions singleton (cached per module
// instance), so each test starts from fresh modules.
let runDataFixes: () => void;

describe('runDataFixes', () => {
  beforeEach(async () => {
    vi.resetModules();
    ({ runDataFixes } = await import('@/lib/data-fixes'));
  });

  const opening: Transaction = {
    id: 'reimb-open-20261114',
    date: '2026-11-14T03:00:00.000Z',
    amount: -1_597_722,
    cat: 'biz_etc',
    merchant: '이전 카드 대납분',
    acc: 'acc-card',
    scope: 'business',
    reimburse: 'due',
  };
  const other: Transaction = { ...opening, id: 'x', amount: -45_000, merchant: '오피스디포' };

  it('turns the opening 대납 row into debt only, once, and leaves other rows alone', () => {
    window.localStorage.setItem(KEYS.transactions, JSON.stringify([opening, other]));

    runDataFixes();
    const [fixed, untouched] = read();
    expect(isExpense(fixed)).toBe(false);
    expect(dueTotal([fixed])).toBe(1_597_722);
    expect(untouched).toEqual(other);

    // The user counts it as a cost again later — the fix must not undo that.
    window.localStorage.setItem(KEYS.transactions, JSON.stringify([opening, other]));
    runDataFixes();
    expect(read()[0].cat).toBe('biz_etc');
  });

  it('moves no balance', () => {
    const card: Account = {
      id: 'acc-card',
      name: '카드',
      bank: '',
      type: 'card',
      balance: -1_597_722,
      color: '',
      scope: 'personal',
    };
    window.localStorage.setItem(KEYS.accounts, JSON.stringify([card]));
    window.localStorage.setItem(KEYS.transactions, JSON.stringify([opening]));
    runDataFixes();
    expect(JSON.parse(window.localStorage.getItem(KEYS.accounts) ?? '[]')[0].balance).toBe(
      -1_597_722,
    );
  });

  it('does nothing on a device without that row', () => {
    runDataFixes();
    expect(read()).toEqual([]);
    expect(JSON.parse(window.localStorage.getItem('asset/data-fixes/v1') ?? '[]')).toEqual([
      '2026-11-14-opening-reimburse-as-debt',
      '2026-12-24-refund-to-its-spending',
      '2026-12-24-business-cancel-is-not-sales',
    ]);
  });
});
