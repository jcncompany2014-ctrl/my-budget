import { describe, expect, it } from 'vitest';
import {
  addHold,
  decideAtLabel,
  HOLD_MS,
  holdLeftMs,
  holdsReady,
  leftLabel,
  MAX_HOLDS,
  makeHold,
  markPaidEarly,
  readHolds,
  skippedThisYear,
  withHold,
} from '@/lib/holds';
import type { Hold, Transaction } from '@/lib/types';

const NOW = new Date(2026, 11, 9, 14, 20, 0);
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const hold = (over: Partial<Hold>): Hold => ({
  id: 'h1',
  name: '에어팟',
  amount: 350_000,
  scope: 'personal',
  createdAt: hoursAgo(2),
  ...over,
});
const notice = (over: Partial<Transaction>): Transaction => ({
  id: `n${Math.random()}`,
  date: hoursAgo(1),
  amount: -349_000,
  cat: 'shopping',
  merchant: '애플코리아 에어팟',
  acc: 'card',
  scope: 'personal',
  source: 'notification',
  ...over,
});

describe('deciding after 24 hours', () => {
  it('is ready once 24 hours have passed, oldest first, undecided only', () => {
    const holds = [
      hold({ id: 'young', createdAt: hoursAgo(23) }),
      hold({ id: 'b', createdAt: hoursAgo(25) }),
      hold({ id: 'a', createdAt: hoursAgo(30) }),
      hold({ id: 'done', createdAt: hoursAgo(40), decision: 'skip' }),
    ];
    expect(holdsReady(holds, NOW.getTime()).map((h) => h.id)).toEqual(['a', 'b']);
  });

  it('counts down in hours and minutes, never early', () => {
    const h = hold({
      createdAt: new Date(NOW.getTime() - (10 * 3_600_000 + 40 * 60_000)).toISOString(),
    });
    expect(leftLabel(holdLeftMs(h, NOW.getTime()))).toBe('13:20');
    expect(leftLabel(59_001)).toBe('0:01');
    expect(holdLeftMs(hold({ createdAt: hoursAgo(25) }), NOW.getTime())).toBe(0);
  });

  it('says when it can be decided', () => {
    expect(decideAtLabel(NOW.toISOString(), NOW)).toBe('내일 14:20');
    const late = new Date(2026, 11, 31, 23, 0).toISOString();
    expect(decideAtLabel(late, new Date(2026, 11, 29))).toBe('1월 1일 23:00');
  });

  it('makes a hold from what was typed', () => {
    expect(makeHold({ name: ' 모니터 ', amount: 249_000.4, scope: 'personal' }, NOW)).toEqual({
      id: `h-${NOW.getTime().toString(36)}`,
      name: '모니터',
      amount: 249_000,
      scope: 'personal',
      createdAt: NOW.toISOString(),
    });
  });
});

describe('markPaidEarly', () => {
  it('a notice of at least 90% at the same shop within the 24 hours', () => {
    const holds = [hold({})];
    const marked = markPaidEarly(holds, [notice({})]);
    expect(marked[0].paidEarly).toBe(true);
  });

  it('matches the shop by brand too', () => {
    const holds = [hold({ name: '넷플릭스', amount: 17_000 })];
    expect(
      markPaidEarly(holds, [notice({ merchant: 'NETFLIX.COM', amount: -17_000 })])[0],
    ).toMatchObject({ paidEarly: true });
  });

  it('ignores hand entries, smaller charges, other shops and charges outside the window', () => {
    const holds = [hold({ createdAt: hoursAgo(30) })];
    const tx = [
      notice({ source: undefined, date: hoursAgo(29) }), // typed by hand
      notice({ amount: -300_000, date: hoursAgo(29) }), // under 90%
      notice({ merchant: '쿠팡', date: hoursAgo(29) }), // another shop
      notice({ date: hoursAgo(31) }), // before it was written down
      notice({ date: hoursAgo(5) }), // after the 24 hours
    ];
    const out = markPaidEarly(holds, tx);
    expect(out).toBe(holds);
  });
});

describe('올해 참은 돈', () => {
  it('adds up this year’s 안 살래요, not the ones paid for anyway', () => {
    const holds = [
      hold({ id: 'a', decision: 'skip', decidedAt: '2026-03-02T01:00:00.000Z' }),
      hold({ id: 'b', amount: 120_000, decision: 'skip', decidedAt: NOW.toISOString() }),
      hold({ id: 'c', decision: 'skip', decidedAt: '2025-12-20T01:00:00.000Z' }),
      hold({ id: 'd', decision: 'buy', decidedAt: NOW.toISOString() }),
      hold({ id: 'e', decision: 'skip', paidEarly: true, decidedAt: NOW.toISOString() }),
      hold({ id: 'f' }),
    ];
    expect(skippedThisYear(holds, NOW)).toEqual({ total: 470_000, count: 2 });
  });
});

describe('keeping at most 200 holds', () => {
  it('drops the oldest decided ones first', () => {
    const many = Array.from({ length: MAX_HOLDS }, (_, i) =>
      hold({
        id: `x${i}`,
        createdAt: new Date(NOW.getTime() - (MAX_HOLDS - i) * HOLD_MS).toISOString(),
        decision: i % 2 === 0 ? 'skip' : undefined,
      }),
    );
    const next = withHold(many, hold({ id: 'new', createdAt: NOW.toISOString() }));
    expect(next).toHaveLength(MAX_HOLDS);
    expect(next.some((h) => h.id === 'x0')).toBe(false); // oldest decided
    expect(next.some((h) => h.id === 'x1')).toBe(true); // older, but undecided
    expect(next[next.length - 1].id).toBe('new');
  });

  it('writes through to the store', () => {
    addHold(hold({ id: 'stored' }));
    expect(readHolds().map((h) => h.id)).toEqual(['stored']);
  });
});
