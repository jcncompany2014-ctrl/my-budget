import { describe, expect, it } from 'vitest';
import { foldTransfers, splitTransferName } from './transfer-rows';
import type { Transaction } from './types';

const row = (id: string, amount: number, pair?: string, date = '2026-12-01T01:00:00.000Z') =>
  ({
    id,
    amount,
    date,
    merchant: id,
    cat: 'transfer',
    acc: 'a',
    ...(pair ? { transferPairId: pair } : {}),
  }) as unknown as Transaction;

describe('foldTransfers', () => {
  it('shows a move between two accounts once, as the row that left', () => {
    const shop = row('shop', -3000);
    const { rows, into } = foldTransfers([shop, row('b', 500, 'p'), row('a', -500, 'p')]);
    expect(rows.map((t) => t.id)).toEqual(['shop', 'a']);
    expect(into.get('a')?.id).toBe('b');
  });

  it('keeps a leg whose other half is in another ledger, on another day or of another amount', () => {
    expect(foldTransfers([row('b', 500, 'p')]).rows).toHaveLength(1);
    const other = row('b', 500, 'p', '2026-12-02T01:00:00.000Z');
    expect(foldTransfers([row('a', -500, 'p'), other]).rows).toHaveLength(2);
    expect(foldTransfers([row('a', -500, 'p'), row('b', 400, 'p')]).rows).toHaveLength(2);
  });

  it('returns the same array when nothing is a transfer', () => {
    const rows = [row('x', -1), row('y', 2)];
    expect(foldTransfers(rows).rows).toBe(rows);
  });
});

describe('splitTransferName', () => {
  it('reads what it was and the other account', () => {
    expect(splitTransferName('카드대금 → 아멕스 그린')).toEqual({
      title: '카드대금',
      other: '아멕스 그린',
      out: true,
    });
    expect(splitTransferName('← KB 주거래통장')).toEqual({
      title: '',
      other: 'KB 주거래통장',
      out: false,
    });
    expect(splitTransferName('노란우산공제')).toBeNull();
  });
});
