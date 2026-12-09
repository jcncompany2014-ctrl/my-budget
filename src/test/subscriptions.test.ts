import { describe, expect, it } from 'vitest';
import {
  chargedAfterCancel,
  createdAtOf,
  detectSubscriptions,
  priceChange,
  reviewSubscriptions,
  sameShop,
} from '@/lib/subscriptions';
import type { RecurringItem, Transaction } from '@/lib/types';

const NOW = new Date(2026, 11, 9, 12, 0, 0);
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
let seq = 0;
const row = (over: Partial<Transaction>): Transaction => ({
  id: `t${seq++}`,
  date: daysAgo(1),
  amount: -13_500,
  cat: 'subs',
  merchant: 'NETFLIX.COM',
  acc: 'card',
  scope: 'personal',
  source: 'notification',
  ...over,
});
const item = (over: Partial<RecurringItem>): RecurringItem => ({
  id: 'r1',
  name: '넷플릭스',
  emoji: '',
  amount: 13_500,
  day: 8,
  cat: 'subs',
  scope: 'personal',
  acc: 'card',
  mode: 'card',
  ...over,
});
const monthly = (over: Partial<Transaction>, ago: number[]) =>
  ago.map((n) => row({ ...over, date: daysAgo(n) }));

describe('sameShop', () => {
  it('matches by name or by brand, never an empty name', () => {
    expect(sameShop('스타벅스 역삼점', '스타벅스')).toBe(true);
    expect(sameShop('NETFLIX.COM', '넷플릭스')).toBe(true);
    expect(sameShop('쿠팡', '넷플릭스')).toBe(false);
    expect(sameShop('', '넷플릭스')).toBe(false);
  });
});

describe('detectSubscriptions', () => {
  it('finds a shop charging about the same price about once a month', () => {
    const found = detectSubscriptions(
      monthly({ merchant: '헬스장', cat: 'health', amount: -59_000, acc: 'amex' }, [62, 32, 2]),
      [],
      NOW,
    );
    expect(found).toEqual([
      expect.objectContaining({
        merchant: '헬스장',
        amount: 59_000,
        cat: 'health',
        acc: 'amex',
        count: 3,
        scope: 'personal',
      }),
    ]);
  });

  it('looks back 120 days only', () => {
    const rows = monthly(
      { merchant: '헬스장', cat: 'health', amount: -59_000 },
      [185, 155, 125, 95, 65, 35, 5],
    );
    expect(detectSubscriptions(rows, [], NOW)[0].count).toBe(4);
    // A subscription that ended months ago is not "found".
    const ended = monthly(
      { merchant: '요가', cat: 'health', amount: -80_000 },
      [170, 140, 110, 80],
    );
    expect(detectSubscriptions(ended, [], NOW)).toEqual([]);
  });

  it('a daily coffee, a one-off purchase or a changing bill is not a subscription', () => {
    const rows = [
      ...monthly({ merchant: '스타벅스', cat: 'cafe', amount: -4500 }, [1, 2, 3, 4, 5, 6, 30, 31]),
      row({ merchant: '이케아', cat: 'shopping', amount: -250_000, date: daysAgo(20) }),
      ...monthly({ merchant: '전기요금', cat: 'living' }, [60, 30]).map((t, i) => ({
        ...t,
        amount: i === 0 ? -30_000 : -52_000,
      })),
    ];
    expect(detectSubscriptions(rows, [], NOW)).toEqual([]);
  });

  it('leaves out shops already registered, by brand or by category at that price', () => {
    const rows = [
      ...monthly({}, [62, 32, 2]),
      ...monthly({ merchant: 'PADDLE.NET* TOOL', amount: -9900 }, [61, 31, 1]),
    ];
    expect(
      detectSubscriptions(rows, [], NOW)
        .map((f) => f.merchant)
        .sort(),
    ).toEqual(['NETFLIX.COM', 'PADDLE.NET* TOOL']);
    const registered = [item({}), item({ id: 'r2', name: '툴 구독', amount: 9900 })];
    expect(detectSubscriptions(rows, registered, NOW)).toEqual([]);
  });

  it('ignores rows the app posted itself', () => {
    const rows = monthly({ merchant: '관리비', cat: 'living', recurring: true }, [62, 32, 2]);
    expect(detectSubscriptions(rows, [], NOW)).toEqual([]);
  });
});

describe('reviewSubscriptions', () => {
  it('shows the last charge and flags a price change over 2%', () => {
    const tx = [row({ amount: -17_000, date: daysAgo(1) }), row({ date: daysAgo(31) })];
    const [r] = reviewSubscriptions([item({})], tx, null, NOW);
    expect(r.last?.amount).toBe(-17_000);
    expect(r.priceChanged).toBe(true);
    expect(r.change).toBeCloseTo(17_000 / 13_500 - 1);
    expect(r.monthly).toBe(13_500);
    expect(r.yearly).toBe(162_000);

    const [same] = reviewSubscriptions([item({})], [row({ amount: -13_700 })], null, NOW);
    expect(same.priceChanged).toBe(false);
  });

  it('a category match alone needs the price and the account', () => {
    const other = [
      row({ merchant: 'X STREAM', amount: -14_000, acc: 'card' }),
      row({ merchant: 'Y STREAM', amount: -13_500, acc: 'other-card', date: daysAgo(0.5) }),
    ];
    const [r] = reviewSubscriptions([item({ name: '스트리밍' })], other, null, NOW);
    expect(r.last?.merchant).toBe('X STREAM');
    const [none] = reviewSubscriptions(
      [item({ name: '스트리밍' })],
      [row({ merchant: 'Z', amount: -30_000 })],
      null,
      NOW,
    );
    expect(none.last).toBeUndefined();
    expect(none.priceChanged).toBe(false);
  });

  it('judges a dollar price by the dollars the notice carried, or not at all', () => {
    const usd = item({ name: 'Claude', usd: 20, amount: 28_000 });
    expect(
      priceChange(usd, { amount: -30_000, fxAmount: 22, fxCurrency: 'USD' }, null),
    ).toBeCloseTo(0.1);
    expect(priceChange(usd, { amount: -29_000, fxAmount: 20, fxCurrency: 'USD' }, null)).toBe(0);
    // Won only, no live rate: an exchange-rate move would read as a price change.
    expect(priceChange(usd, { amount: -29_000 }, null)).toBeNull();
    expect(priceChange(usd, { amount: -29_000 }, 1450)).toBe(0);
  });

  it('asks about a trial that just turned into a charge', () => {
    const added = (days: number) => `r-${(NOW.getTime() - days * 86_400_000).toString(36)}`;
    const fresh = item({ id: added(20) });
    const [trial] = reviewSubscriptions([fresh], [row({ date: daysAgo(3) })], null, NOW);
    expect(trial.trial).toBe(true);
    const [old] = reviewSubscriptions([item({ id: added(200) })], [row({})], null, NOW);
    expect(old.trial).toBe(false);
    // Added lately, but charging for months already: not a trial.
    const [long] = reviewSubscriptions(
      [fresh],
      [row({ date: daysAgo(3) }), row({ date: daysAgo(64) })],
      null,
      NOW,
    );
    expect(long.trial).toBe(false);
    expect(createdAtOf({ id: 'r1' }, NOW)).toBeNull();
  });

  it('leaves savings transfers and plain 자동이체 bills out', () => {
    const items = [
      item({ id: 'save', name: '적금', cat: 'saving', toAcc: 'leap', mode: undefined }),
      item({ id: 'rent', name: '월세', cat: 'living', mode: undefined }),
      item({ id: 'bundle', name: '우주패스', cat: 'culture', mode: 'none' }),
    ];
    expect(reviewSubscriptions(items, [], null, NOW).map((r) => r.item.id)).toEqual(['bundle']);
  });
});

describe('chargedAfterCancel', () => {
  const cancelled = item({ cancelledAt: daysAgo(10) });

  it('reports a charge that came after the cancellation', () => {
    const late = row({ amount: -13_500, date: daysAgo(2) });
    const tx = [
      late,
      row({ amount: -13_500, date: daysAgo(40) }), // before it was cancelled
      row({ merchant: '쿠팡', cat: 'shopping', amount: -13_500, date: daysAgo(1) }),
      row({ amount: -27_000, date: daysAgo(1) }), // not its price
    ];
    expect(chargedAfterCancel([cancelled, item({ id: 'r2', name: '유튜브' })], tx)).toEqual([
      { item: cancelled, row: late },
    ]);
  });

  it('a category-only match has to be on the item account', () => {
    const tx = [row({ merchant: 'X STREAM', acc: 'other-card', date: daysAgo(2) })];
    expect(chargedAfterCancel([cancelled], tx)).toEqual([]);
    const own = row({ merchant: 'X STREAM', acc: 'card', date: daysAgo(2) });
    expect(chargedAfterCancel([cancelled], [own])).toEqual([{ item: cancelled, row: own }]);
  });

  it('nothing cancelled, nothing to report', () => {
    expect(chargedAfterCancel([item({})], [row({})])).toEqual([]);
  });
});
