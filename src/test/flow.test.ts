import { describe, expect, it } from 'vitest';
import { flowOf, refundedCategory, spendByCategory, spendByMerchant } from '@/lib/flow';
import { dayAgg, ledgerIndex, monthAgg } from '@/lib/ledger-index';
import type { Transaction } from '@/lib/types';

let n = 0;
const row = (over: Partial<Transaction> & { amount: number; cat: string }): Transaction => ({
  id: `t${++n}`,
  date: '2026-12-10T12:00:00+09:00',
  merchant: '쿠팡',
  memo: '',
  acc: 'a',
  scope: 'personal',
  ...over,
});

describe('money back lowers the spending it came from', () => {
  const tx = [
    row({ amount: -89_000, cat: 'shopping', date: '2026-12-08T12:00:00+09:00' }),
    row({ amount: 29_000, cat: 'shopping' }),
  ];

  it('counts 60,000 spent and nothing in', () => {
    const m = monthAgg(ledgerIndex(tx), 'personal', '2026-12');
    expect(m.expense).toBe(60_000);
    expect(m.inflow).toBe(0);
    expect(m.byCat.get('shopping')).toBe(60_000);
    expect(dayAgg(ledgerIndex(tx), 'personal', '2026-12-10').expense).toBe(-29_000);
    expect(spendByCategory(tx).get('shopping')).toBe(60_000);
    expect(spendByMerchant(tx)).toEqual([{ name: '쿠팡', total: 60_000, count: 1 }]);
  });

  it('a month of refunds only shows them as money in, not as negative spending', () => {
    const m = monthAgg(ledgerIndex([tx[1]]), 'personal', '2026-12');
    expect([m.expense, m.inflow]).toEqual([0, 29_000]);
  });

  it('a tax refund stays income', () => {
    expect(flowOf(row({ amount: 120_000, cat: 'refund', merchant: '국세청' }))).toMatchObject({
      spend: 0,
      income: 120_000,
    });
  });
});

describe('the business ledger reads as its P&L', () => {
  it('a sale given back lowers 매출, 채무만 counts nowhere', () => {
    const tx = [
      row({ amount: 500_000, cat: 'biz_sales_sub', scope: 'business' }),
      row({ amount: -50_000, cat: 'biz_sales_sub', scope: 'business' }),
      row({ amount: -200_000, cat: 'biz_purchase', scope: 'business' }),
      row({ amount: 30_000, cat: 'biz_purchase', scope: 'business' }),
      row({ amount: 9_000, cat: 'biz_nonop', scope: 'business' }),
      row({
        amount: -70_000,
        cat: 'biz_transfer',
        scope: 'business',
        splits: [{ cat: 'biz_purchase', amount: -70_000 }],
      }),
    ];
    const m = monthAgg(ledgerIndex(tx), 'business', '2026-12');
    expect([m.inflow, m.expense]).toEqual([450_000, 170_000]);
  });
});

describe('refundedCategory', () => {
  const buy = row({ amount: -89_000, cat: 'shopping', date: '2026-12-08T12:00:00+09:00' });
  const back = { merchant: '쿠팡', amount: 29_000, date: '2026-12-10T12:00:00+09:00' };

  it('takes the newest charge at that shop that is large enough', () => {
    const older = row({ amount: -99_000, cat: 'living', date: '2026-11-08T12:00:00+09:00' });
    expect(refundedCategory(back, [older, buy])).toBe('shopping');
  });

  it('finds nothing after the refund, too small, in the business, or at another shop', () => {
    const none = [
      { ...buy, date: '2026-12-11T12:00:00+09:00' },
      { ...buy, amount: -20_000 },
      { ...buy, scope: 'business' as const },
      { ...buy, merchant: '국세청' },
    ];
    expect(refundedCategory(back, none)).toBeNull();
  });
});
