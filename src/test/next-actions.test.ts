import { describe, expect, it } from 'vitest';
import type { MoneyCheck } from '@/lib/money-check';
import {
  checkWindow,
  hideAction,
  type NextActionInput,
  nextActions,
  readHiddenActions,
  unhideAction,
  visibleActions,
} from '@/lib/next-actions';
import { PERSISTED } from '@/lib/persisted-keys';
import { DEFAULT_PRINCIPLES } from '@/lib/principles';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Hold, Loan, RecurringItem, Transaction } from '@/lib/types';

const acc = (over: Partial<Account> & { id: string }): Account => ({
  name: over.id,
  bank: '',
  type: 'bank',
  balance: 0,
  color: '',
  scope: 'personal',
  ...over,
});

const loan = (over: Partial<Loan> & { id: string }): Loan => ({
  name: over.id,
  emoji: '',
  scope: 'personal',
  lender: '',
  principal: 10_000_000,
  remaining: 10_000_000,
  rate: 4,
  termMonths: 60,
  startDate: '2026-01-01',
  dueDate: '2031-01-01',
  color: '',
  paymentDay: 14,
  ...over,
});

const hold = (over: Partial<Hold> & { id: string }): Hold => ({
  name: '모니터',
  amount: 250_000,
  scope: 'personal',
  createdAt: '2026-12-01T10:00:00.000Z',
  ...over,
});

const check = (over: Partial<MoneyCheck> & { id: string }): MoneyCheck => ({
  doneAt: '2026-12-02T10:00:00.000Z',
  checked: 3,
  total: 3,
  snapshot: null,
  ...over,
});

const netflix: RecurringItem = {
  id: 'netflix',
  name: '넷플릭스',
  emoji: '',
  amount: 17_000,
  day: 5,
  cat: 'subs',
  scope: 'personal',
  cancelledAt: '2026-11-20T00:00:00.000Z',
};
const charge = { id: 'n1', date: '2026-12-05T03:00:00.000Z' } as Transaction;

const base = (over: Partial<NextActionInput> = {}): NextActionInput => ({
  holds: [],
  checks: [],
  principles: DEFAULT_PRINCIPLES,
  accounts: [],
  recurring: [],
  loans: [],
  now: new Date(2026, 11, 3, 10, 0, 0),
  ...over,
});

describe('next actions', () => {
  it('lists what makes a number wrong or is due, most urgent first', () => {
    const actions = nextActions(
      base({
        holds: [
          hold({ id: 'h1' }),
          // Written down an hour ago: not 24 hours yet.
          hold({ id: 'h2', createdAt: new Date(2026, 11, 3, 9, 0).toISOString() }),
        ],
        accounts: [
          acc({ id: 'amex', name: '아멕스', type: 'card', balance: -1_600_000 }),
          acc({ id: 'kb', type: 'card', balance: -100_000, billingDay: 14 }),
          acc({ id: 'paid', type: 'card', balance: 0 }),
        ],
        loans: [
          loan({
            id: 'biz',
            name: '사업자대출',
            scope: 'business',
            rate: 0,
            paymentDay: undefined,
            graceUntil: '2027-02-20',
          }),
          loan({ id: 'owner', name: '대표 차입금', scope: 'business', rate: 0 }),
          loan({ id: 'car', name: '자동차 할부' }),
        ],
        afterCancel: [
          { item: netflix, row: charge },
          { item: netflix, row: { ...charge, id: 'n2' } },
        ],
      }),
    );
    expect(actions).toEqual([
      { id: 'hold:h1', text: '24시간 지났어요 · 모니터 25만 — 결정하기', href: '/holds' },
      { id: 'check:2026-11', text: '11월 돈 점검 · 2분', href: '/check' },
      {
        id: 'review:2026-12',
        text: '하반기 점검 · 보험 · 세금 · 고정비',
        href: '/check?review=1',
      },
      {
        id: 'card-billing:amex',
        text: '아멕스 결제일이 없어요 · 카드값이 출금 예정에서 빠져요',
        href: '/settings/accounts',
      },
      { id: 'loan-terms:biz', text: '사업자대출 조건이 비어 있어요', href: '/settings/loans' },
      {
        id: 'after-cancel:netflix',
        text: '해지한 넷플릭스가 또 결제됐어요',
        href: '/subscriptions',
      },
      { id: 'grace:biz', text: '사업자대출 원금 상환 D-79', href: '/settings/loans' },
    ]);
  });

  it('counts the other holds that are ready', () => {
    const [first] = nextActions(
      base({ holds: [hold({ id: 'h1' }), hold({ id: 'h2', name: '의자', amount: 400_000 })] }),
    );
    expect(first.text).toBe('24시간 지났어요 · 모니터 25만 외 1건 — 결정하기');
  });

  it('drops the check once done, and the review once a check carries it', () => {
    const ids = (checks: MoneyCheck[], now = new Date(2026, 11, 3, 10)) =>
      nextActions(base({ checks, now })).map((a) => a.id);
    expect(ids([check({ id: '2026-11' })])).toEqual(['review:2026-12']);
    expect(ids([check({ id: '2026-11', review: true })])).toEqual([]);
    // Not a review month, and past the first week: nothing.
    expect(ids([], new Date(2026, 10, 12, 10))).toEqual([]);
    // The first half's review is 상반기.
    expect(nextActions(base({ now: new Date(2026, 5, 10) }))[0].text).toBe(
      '상반기 점검 · 보험 · 세금 · 고정비',
    );
  });

  it('from day 8, balances nobody confirmed for 35 days — spendable accounts only', () => {
    const now = new Date(2026, 11, 9, 10);
    const actions = nextActions(
      base({
        now,
        principles: { ...DEFAULT_PRINCIPLES, reviewMonths: [6] },
        accounts: [
          acc({ id: 'main', checkedAt: '2026-10-01T00:00:00.000Z' }),
          acc({ id: 'sub', checkedAt: '2026-12-01T00:00:00.000Z' }),
          acc({ id: 'leap', maturity: '2030-01-01' }),
          acc({ id: 'biz', scope: 'business' }),
          acc({ id: 'sec', type: 'investment' }),
        ],
      }),
    );
    expect(actions).toEqual([{ id: 'balances:2026-12', text: '잔액 확인 2개', href: '/check' }]);
    // Days 1–7 belong to the monthly check instead.
    expect(
      nextActions(base({ now: new Date(2026, 11, 7), accounts: [acc({ id: 'main' })] })).map(
        (a) => a.id,
      ),
    ).not.toContain('balances:2026-12');
  });

  it("offers last month's check for the week from the check day", () => {
    const principles = { ...DEFAULT_PRINCIPLES, checkDay: 15, reviewMonths: [6] };
    const stale = [acc({ id: 'main', checkedAt: '2026-10-01T00:00:00.000Z' })];
    const at = (now: Date) => nextActions(base({ now, principles, accounts: stale }));
    // Before the 15th: no check yet; the stale balance shows instead.
    expect(at(new Date(2026, 11, 14, 22)).map((a) => a.id)).toEqual(['balances:2026-12']);
    // 15th–21st: November's check. The check screen would open December by
    // then, so the link names the month; the balances wait for the check.
    for (const day of [15, 21]) {
      expect(at(new Date(2026, 11, day, 10))).toEqual([
        { id: 'check:2026-11', text: '11월 돈 점검 · 2분', href: '/check?ym=2026-11' },
      ]);
    }
    expect(at(new Date(2026, 11, 22, 10)).map((a) => a.id)).toEqual(['balances:2026-12']);
    const on16th = (checks: MoneyCheck[]) =>
      nextActions(base({ now: new Date(2026, 11, 16), principles, checks })).map((a) => a.id);
    // The automatic record written on the 8th means skipped, not done.
    expect(on16th([check({ id: '2026-11', auto: true, checked: 0 })])).toEqual(['check:2026-11']);
    // Done: nothing more to offer that week.
    expect(on16th([check({ id: '2026-11' })])).toEqual([]);
  });

  it('keeps the check week inside the month', () => {
    expect(checkWindow(1, new Date(2027, 1, 10))).toEqual({ from: 1, to: 7 });
    expect(checkWindow(28, new Date(2027, 1, 10))).toEqual({ from: 28, to: 28 });
    expect(checkWindow(28, new Date(2026, 11, 10))).toEqual({ from: 28, to: 31 });
    expect(checkWindow(0, new Date(2026, 11, 10))).toEqual({ from: 1, to: 7 });
    expect(checkWindow(Number.NaN, new Date(2026, 11, 10))).toEqual({ from: 1, to: 7 });
    expect(checkWindow(31, new Date(2026, 11, 10))).toEqual({ from: 28, to: 31 });
    // February 28th with the check on the 28th: January's check, that day only.
    const principles = { ...DEFAULT_PRINCIPLES, checkDay: 28, reviewMonths: [6] };
    const ids = (now: Date) => nextActions(base({ now, principles })).map((a) => a.id);
    expect(ids(new Date(2027, 1, 28, 10))).toEqual(['check:2027-01']);
    expect(ids(new Date(2027, 2, 1, 10))).toEqual([]);
  });

  it('a grace period ending more than 90 days out, or already over, is not news', () => {
    const now = new Date(2026, 11, 9);
    const principles = { ...DEFAULT_PRINCIPLES, reviewMonths: [6] };
    const at = (graceUntil: string) =>
      nextActions(
        base({ now, principles, loans: [loan({ id: 'l', name: '대출', graceUntil })] }),
      ).map((a) => a.text);
    expect(at('2027-03-09')).toEqual(['대출 원금 상환 D-90']);
    expect(at('2027-03-10')).toEqual([]);
    expect(at('2026-12-08')).toEqual([]);
    expect(at('2026-12-09')).toEqual(['대출 원금 상환 D-day']);
  });

  it('picks 이 or 가 after the name', () => {
    const youtube = { ...netflix, id: 'yt', name: '유튜브 프리미엄' };
    expect(nextActions(base({ afterCancel: [{ item: youtube, row: charge }] }))[2].text).toBe(
      '해지한 유튜브 프리미엄이 또 결제됐어요',
    );
  });
});

describe('hiding an action for the month', () => {
  const dec = new Date(2026, 11, 9);
  const actions = [
    { id: 'check:2026-11', text: 'a', href: '/check' },
    { id: 'balances:2026-12', text: 'b', href: '/check' },
  ];

  it('hides it for the rest of the month only', () => {
    const hidden = hideAction({}, 'balances:2026-12', dec);
    expect(hidden).toEqual({ 'balances:2026-12': '2026-12' });
    expect(visibleActions(actions, hidden, dec).map((a) => a.id)).toEqual(['check:2026-11']);
    expect(visibleActions(actions, hidden, new Date(2027, 0, 2))).toHaveLength(2);
  });

  it('forgets earlier months when hiding, and undoes', () => {
    const hidden = hideAction({ old: '2026-11', kept: '2026-12' }, 'new', dec);
    expect(hidden).toEqual({ kept: '2026-12', new: '2026-12' });
    expect(unhideAction(hidden, 'new')).toEqual({ kept: '2026-12' });
  });

  it('is kept on this device only, and survives broken storage', () => {
    expect(PERSISTED.map((p) => p.key)).not.toContain(KEYS.hiddenActions);
    window.localStorage.setItem(KEYS.hiddenActions, JSON.stringify(['x']));
    expect(readHiddenActions()).toEqual({});
    window.localStorage.setItem(KEYS.hiddenActions, JSON.stringify({ a: '2026-12', b: 3 }));
    expect(readHiddenActions()).toEqual({ a: '2026-12' });
  });
});
