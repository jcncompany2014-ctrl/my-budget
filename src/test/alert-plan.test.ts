import { describe, expect, it } from 'vitest';
import { cleanPlan } from '@/lib/alert-day';
import { type AlertInput, alertPlan } from '@/lib/alert-plan';
import { DEFAULT_PRINCIPLES } from '@/lib/principles';
import type { Account, Hold, Loan, RecurringItem } from '@/lib/types';

// Friday, in the evening: the next notice is tomorrow's.
const NOW = new Date(2026, 11, 25, 20, 0);

const account = (a: Partial<Account>): Account => ({
  id: 'main',
  name: '주거래',
  bank: '은행',
  type: 'bank',
  balance: 5_000_000,
  color: '#000',
  scope: 'personal',
  main: true,
  ...a,
});
const bill = (r: Partial<RecurringItem>): RecurringItem => ({
  id: 'r1',
  name: '월세',
  emoji: '',
  amount: 500_000,
  day: 28,
  cat: 'home',
  scope: 'personal',
  acc: 'main',
  ...r,
});
const hold = (h: Partial<Hold>): Hold => ({
  id: 'h1',
  name: '노트북',
  amount: 1_500_000,
  scope: 'personal',
  createdAt: new Date(2026, 11, 25, 19, 0).toISOString(),
  ...h,
});
const plan = (x: Partial<AlertInput> = {}) =>
  alertPlan({
    accounts: [account({})],
    tx: [],
    recurring: [],
    loans: [],
    holds: [],
    // Nothing to check: each case below is about one thing.
    checks: ['2026-11', '2026-12', '2027-01'].map((id) => ({
      id,
      doneAt: new Date(2027, 5, 1).toISOString(),
      checked: 1,
      total: 1,
      snapshot: null,
    })),
    principles: DEFAULT_PRINCIPLES,
    taxpayer: 'general',
    hasEmployees: false,
    now: NOW,
    ...x,
  });

describe('alertPlan', () => {
  it('says nothing when nothing is due', () => {
    expect(plan()).toEqual([]);
  });

  it('tells what leaves tomorrow, all of one day together', () => {
    const days = plan({
      recurring: [
        bill({}),
        bill({ id: 'r2', name: '통신비', amount: 33_000 }),
        bill({ id: 'r3', name: '보험', amount: 120_000 }),
        bill({ id: 'r4', name: '적금', amount: 300_000, cat: 'saving' }),
      ],
    });
    expect(days[0]).toEqual({
      day: '2026-12-27',
      title: '내일 95.3만원 나가요',
      body: '월세 50만 · 적금 30만 · 보험 12만 외 1건',
      href: '/',
    });
    // The month after too, in case the app is not opened until then.
    expect(days.map((d) => d.day)).toEqual(['2026-12-27', '2027-01-27']);
  });

  it('a payment due today or tomorrow morning is not told after the fact', () => {
    expect(plan({ recurring: [bill({ day: 26, until: '2026-12-31' })] })).toEqual([]);
    const early = plan({
      recurring: [bill({ day: 26, until: '2026-12-31' })],
      now: new Date(2026, 11, 25, 8, 0),
    });
    expect(early.map((d) => d.day)).toEqual(['2026-12-25']);
  });

  it('leaves out what a card pays: the card’s own bill is told', () => {
    const card = account({
      id: 'card',
      name: '신용카드',
      type: 'card',
      main: false,
      balance: -840_000,
      billingDay: 30,
      billingAccountId: 'main',
      announcedBill: { amount: 840_000, due: '2026-12-30', at: NOW.toISOString() },
    });
    const days = plan({
      accounts: [account({}), card],
      recurring: [bill({ name: '넷플릭스', amount: 17_000, acc: 'card', cat: 'subs' })],
    });
    expect(days[0]).toMatchObject({
      day: '2026-12-29',
      title: '내일 84만원 나가요',
      body: '신용카드 카드값 84만',
    });
    expect(days.some((d) => d.body?.includes('넷플릭스'))).toBe(false);
  });

  it('warns three days ahead when an account will not cover it — by what is missing that day', () => {
    const days = plan({
      accounts: [account({ balance: 400_000 })],
      recurring: [bill({ day: 31 }), bill({ id: 'r2', name: '보험', amount: 200_000, day: 3 })],
    });
    expect(days[0]).toEqual({
      day: '2026-12-28',
      title: '주거래에 10만원 모자라요',
      body: '12/31 월세',
      href: '/',
    });
    // Said once, on the day it first runs short.
    expect(days.filter((d) => d.title.includes('모자라요'))).toHaveLength(1);
  });

  it('when a day has more than one thing, the most pressing one leads', () => {
    const days = plan({
      accounts: [account({ balance: 100_000 })],
      recurring: [bill({ day: 27 })],
    });
    expect(days[0]).toEqual({
      day: '2026-12-26',
      title: '주거래에 40만원 모자라요',
      body: '12/27 월세\n내일 50만원 나가요 · 월세 50만',
      href: '/',
    });
  });

  it('a purchase on hold: the first morning after its 24 hours', () => {
    const [d] = plan({ holds: [hold({})] });
    expect(d).toEqual({
      day: '2026-12-27',
      title: '노트북, 살지 정할 때예요',
      body: '150만원',
      href: '/holds',
    });
    const morning = hold({ createdAt: new Date(2026, 11, 25, 7, 0).toISOString() });
    expect(plan({ holds: [morning] })[0].day).toBe('2026-12-26');
    expect(plan({ holds: [hold({ decision: 'skip' }), hold({ paidEarly: true })] })).toEqual([]);
  });

  it('tax days, only with a business: a week ahead and the day before', () => {
    const shop = account({ id: 'biz', name: '사업', scope: 'business' });
    const days = plan({ accounts: [account({}), shop] });
    expect(days.map((d) => [d.day, d.title])).toEqual([
      ['2027-01-18', '부가세 2기 확정 1/25까지'],
      ['2027-01-24', '부가세 2기 확정 내일까지'],
    ]);
    const lastDay = plan({
      accounts: [account({}), shop],
      now: new Date(2027, 0, 25, 7, 0),
    });
    expect(lastDay[0].title).toBe('부가세 2기 확정 오늘까지');
  });

  it('money promised back, a rare renewal, the end of a grace period', () => {
    const lent = account({
      id: 'lent',
      name: '친구',
      type: 'receivable',
      main: false,
      balance: 300_000,
      promisedAt: '2026-12-30',
    });
    const loan = {
      id: 'l1',
      name: '정책자금',
      scope: 'personal',
      principal: 10_000_000,
      remaining: 10_000_000,
      rate: 2,
      graceUntil: '2027-01-15',
    } as unknown as Loan;
    const days = plan({
      accounts: [account({}), lent],
      loans: [loan],
      recurring: [
        bill({ name: '도메인', amount: 25_000, day: 10, everyMonths: 12, month: 1, cat: 'subs' }),
      ],
    });
    expect(days.map((d) => [d.day, d.title, d.href])).toEqual([
      ['2026-12-30', '친구 받기로 한 날이에요', '/receivables'],
      ['2027-01-03', '도메인 1/10에 결제돼요', '/subscriptions'],
      ['2027-01-08', '정책자금 원금 상환이 1/15부터예요', '/settings/loans'],
      ['2027-01-09', '내일 2.5만원 나가요', '/'],
    ]);
  });

  it('the check of the month that closed, until it is done', () => {
    const days = plan({ checks: [], principles: { ...DEFAULT_PRINCIPLES, checkDay: 1 } });
    expect(days).toEqual([
      { day: '2027-01-01', title: '12월 돈 점검하는 날이에요', href: '/check' },
    ]);
  });

  it('is always something the server takes: one a day, in order', () => {
    const days = plan({
      accounts: [account({ balance: 0 }), account({ id: 'b', scope: 'business', name: '사업' })],
      checks: [],
      holds: Array.from({ length: 30 }, (_, i) => hold({ id: `h${i}`, name: `물건 ${i}` })),
      recurring: Array.from({ length: 28 }, (_, i) => bill({ id: `r${i}`, day: i + 1 })),
    });
    const keys = days.map((d) => d.day);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual(keys);
    expect(keys.length).toBeLessThanOrEqual(36);
    expect(cleanPlan(days)).toHaveLength(days.length);
  });
});
