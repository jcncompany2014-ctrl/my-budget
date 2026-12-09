import { describe, expect, it } from 'vitest';
import { deriveTemplates } from './templates';
import type { Transaction } from './types';

const NOW = new Date(2026, 10, 8, 12);
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86400000).toISOString();
let seq = 0;
const tx = (o: Partial<Transaction>): Transaction => ({
  id: `t${seq++}`,
  date: daysAgo(1),
  amount: -4500,
  cat: 'cafe',
  merchant: '스타벅스',
  acc: 'a1',
  scope: 'personal',
  ...o,
});

const opts = { scope: 'personal' as const, kind: 'expense' as const, now: NOW };

describe('deriveTemplates', () => {
  it('needs at least 3 uses before a merchant becomes a template', () => {
    expect(deriveTemplates([tx({}), tx({})], opts)).toEqual([]);
    expect(deriveTemplates([tx({}), tx({}), tx({})], opts)).toHaveLength(1);
  });

  it('picks the most common amount for the merchant', () => {
    const r = deriveTemplates(
      [tx({ amount: -4500 }), tx({ amount: -4500 }), tx({ amount: -6100 })],
      opts,
    );
    expect(r[0]).toMatchObject({ merchant: '스타벅스', amount: 4500, cat: 'cafe', count: 3 });
  });

  it('groups merchants case/whitespace-insensitively', () => {
    const r = deriveTemplates(
      [tx({ merchant: 'GS25' }), tx({ merchant: 'gs25 ' }), tx({ merchant: ' Gs25' })],
      opts,
    );
    expect(r).toHaveLength(1);
    expect(r[0].count).toBe(3);
  });

  it('orders by frequency', () => {
    const r = deriveTemplates(
      [
        ...Array.from({ length: 3 }, () => tx({ merchant: 'A', cat: 'food', amount: -9000 })),
        ...Array.from({ length: 5 }, () => tx({ merchant: 'B', cat: 'cafe' })),
      ],
      opts,
    );
    expect(r.map((t) => t.merchant)).toEqual(['B', 'A']);
  });

  it('skips other scopes, income, recurring rows, transfers, and old history', () => {
    const r = deriveTemplates(
      [
        ...Array.from({ length: 3 }, () => tx({ scope: 'business' })),
        ...Array.from({ length: 3 }, () =>
          tx({ merchant: '회사', amount: 3_000_000, cat: 'salary' }),
        ),
        ...Array.from({ length: 3 }, () =>
          tx({ merchant: '넷플릭스', recurring: true, cat: 'subs' }),
        ),
        ...Array.from({ length: 3 }, () => tx({ merchant: '저축', cat: 'transfer' })),
        ...Array.from({ length: 3 }, () => tx({ merchant: '옛날집', date: daysAgo(200) })),
      ],
      opts,
    );
    expect(r).toEqual([]);
  });

  it('skips what records itself: card-notice rows and shops registered as 정기결제', () => {
    const r = deriveTemplates(
      [
        ...Array.from({ length: 3 }, () => tx({ merchant: '스타벅스', source: 'notification' })),
        ...Array.from({ length: 3 }, () => tx({ merchant: 'NETFLIX.COM', cat: 'subs' })),
        ...Array.from({ length: 3 }, () => tx({ merchant: '동네빵집', cat: 'food' })),
      ],
      { ...opts, recurring: [{ name: '넷플릭스', scope: 'personal', amount: 4500 }] },
    );
    expect(r.map((t) => t.merchant)).toEqual(['동네빵집']);
  });

  it('a 정기결제 of the other ledger does not hide a shop', () => {
    const r = deriveTemplates(
      Array.from({ length: 3 }, () => tx({ merchant: '쿠팡', cat: 'shopping' })),
      { ...opts, recurring: [{ name: '쿠팡', scope: 'business', amount: 4500 }] },
    );
    expect(r.map((t) => t.merchant)).toEqual(['쿠팡']);
  });

  it('a 정기결제 hides only its own price at the shop', () => {
    const r = deriveTemplates(
      Array.from({ length: 3 }, () => tx({ merchant: '쿠팡', cat: 'shopping', amount: -32_000 })),
      { ...opts, recurring: [{ name: '쿠팡 와우', scope: 'personal', amount: 7890 }] },
    );
    expect(r.map((t) => t.merchant)).toEqual(['쿠팡']);
  });

  it('mines income templates when asked', () => {
    const r = deriveTemplates(
      Array.from({ length: 3 }, () => tx({ merchant: '과외', amount: 300_000, cat: 'side' })),
      { ...opts, kind: 'income' },
    );
    expect(r[0]).toMatchObject({ merchant: '과외', amount: 300_000 });
  });
});
