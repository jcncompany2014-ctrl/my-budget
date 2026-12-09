import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isExpense, isIncome } from '@/lib/format';
import {
  buildSettlement,
  canReimburse,
  costPatch,
  dueTotal,
  isCosted,
  oldestFirst,
  planPartialSettlement,
  splitPiecePatch,
  toBusinessPatch,
  toPersonalPatch,
  usuallyReimbursed,
} from '@/lib/reimburse';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Transaction } from '@/lib/types';

const account = (id: string, scope: Account['scope'], type: Account['type'] = 'bank'): Account => ({
  id,
  name: id,
  bank: '',
  type,
  balance: 0,
  color: '#000',
  scope,
});
const accounts = [account('card', 'personal', 'card'), account('biz', 'business')];

const tx = (extra: Partial<Transaction> = {}): Transaction => ({
  id: 't1',
  date: '2026-11-14T03:00:00.000Z',
  amount: -33_000,
  cat: 'food',
  merchant: '다이소 역삼점',
  acc: 'card',
  scope: 'personal',
  ...extra,
});

describe('사업 대납', () => {
  it('only personal expenses on a personal account can be flagged', () => {
    expect(canReimburse(tx(), accounts)).toBe(true);
    expect(canReimburse(tx({ amount: 5000 }), accounts)).toBe(false);
    expect(canReimburse(tx({ transferPairId: 'x' }), accounts)).toBe(false);
    expect(canReimburse(tx({ scope: 'business' }), accounts)).toBe(false);
    expect(canReimburse(tx({ acc: 'biz' }), accounts)).toBe(false);
  });

  it('moves the row to the business ledger and back, keeping the account', () => {
    const biz = { ...tx(), ...toBusinessPatch(tx(), []) };
    expect(biz).toMatchObject({ scope: 'business', acc: 'card', reimburse: 'due', cat: 'biz_etc' });
    expect(dueTotal([biz, tx()])).toBe(33_000);

    const back = { ...biz, ...toPersonalPatch(biz, []) };
    expect(back.scope).toBe('personal');
    expect(back.reimburse).toBeUndefined();
    expect(dueTotal([back])).toBe(0);
  });

  it('reuses the business category this merchant was given before', () => {
    const history = [tx({ id: 'old', scope: 'business', cat: 'biz_supplies', reimburse: 'done' })];
    expect(toBusinessPatch(tx(), history).cat).toBe('biz_supplies');
  });

  it('settles with one business → personal transfer for the total due', () => {
    const rows = [
      tx({ id: 'a', scope: 'business', reimburse: 'due', amount: -33_000 }),
      tx({ id: 'b', scope: 'business', reimburse: 'due', amount: -7_000 }),
      tx({ id: 'c', scope: 'business', reimburse: 'done', amount: -9_000 }),
    ];
    const [out, into] = buildSettlement({
      rows,
      from: accounts[1],
      to: account('kb', 'personal'),
      date: '2026-11-20T00:00:00.000Z',
      seq: 'x1',
    });
    expect(out).toMatchObject({ acc: 'biz', scope: 'business', amount: -40_000 });
    expect(into).toMatchObject({ acc: 'kb', scope: 'personal', amount: 40_000 });
    expect(out.transferPairId).toBe(into.transferPairId);
    expect([out, into].some((t) => isExpense(t) || isIncome(t))).toBe(false);
  });

  it('builds nothing when nothing is due', () => {
    expect(
      buildSettlement({ rows: [tx()], from: accounts[1], to: accounts[0], date: '', seq: 'x' }),
    ).toEqual([]);
  });
});

describe('usuallyReimbursed', () => {
  const row = (date: string, flagged: boolean, merchant = '오피스디포'): Transaction => ({
    id: date,
    date,
    amount: -10_000,
    cat: flagged ? 'biz_etc' : 'living',
    merchant,
    acc: 'card',
    scope: flagged ? 'business' : 'personal',
    reimburse: flagged ? 'due' : undefined,
  });

  it('needs the last two purchases there to be 대납', () => {
    expect(usuallyReimbursed('오피스디포', [row('2026-11-01', true)])).toBe(false);
    expect(
      usuallyReimbursed('오피스디포', [row('2026-11-01', true), row('2026-11-05', true)]),
    ).toBe(true);
  });

  it('a personal purchase among the last three switches it off', () => {
    const history = [
      row('2026-10-01', true),
      row('2026-10-10', true),
      row('2026-11-01', false),
      row('2026-11-05', true),
    ];
    expect(usuallyReimbursed('오피스디포', history)).toBe(false);
    // …and three business ones in a row switch it back on, whatever came before.
    expect(
      usuallyReimbursed('오피스디포', [
        ...history,
        row('2026-11-08', true),
        row('2026-11-09', true),
      ]),
    ).toBe(true);
  });

  it('settled rows count, other shops and refunds do not', () => {
    const done = { ...row('2026-11-02', true), reimburse: 'done' as const };
    const refund = { ...row('2026-11-09', false), amount: 10_000 };
    const other = row('2026-11-10', false, '스타벅스');
    expect(usuallyReimbursed(' 오피스디포 ', [row('2026-11-01', true), done, refund, other])).toBe(
      true,
    );
  });
});

describe('a 대납 row carried as debt only', () => {
  const row: Transaction = {
    id: 'open',
    date: '2026-11-14T03:00:00.000Z',
    amount: -1_597_722,
    cat: 'biz_etc',
    merchant: '이전 카드 대납분',
    acc: 'card',
    scope: 'business',
    reimburse: 'due',
  };

  it('stays owed but leaves spending and P&L', () => {
    const debt = { ...row, ...costPatch(row, false, []) };
    expect(isCosted(row)).toBe(true);
    expect(isCosted(debt)).toBe(false);
    expect(isExpense(debt)).toBe(false);
    expect(dueTotal([debt])).toBe(1_597_722);
  });

  it('can be counted as a cost again', () => {
    const debt = { ...row, ...costPatch(row, false, []) };
    const back = { ...debt, ...costPatch(debt, true, []) };
    expect(back.cat).toBe('biz_etc');
    expect(isExpense(back)).toBe(true);
  });
});

describe('일부 돌려받기', () => {
  const due = (id: string, day: number, amount: number, over: Partial<Transaction> = {}) =>
    ({
      id,
      date: new Date(2026, 10, day, 12).toISOString(),
      amount,
      cat: 'biz_purchase',
      merchant: id,
      acc: 'card',
      scope: 'business',
      reimburse: 'due',
      ...over,
    }) as Transaction;

  it('settles the oldest rows whole and cuts the one where the money runs out', () => {
    const rows = [due('new', 20, -50_000), due('old', 1, -300_000), due('mid', 10, -200_000)];
    expect(oldestFirst(rows).map((t) => t.id)).toEqual(['old', 'mid', 'new']);
    const plan = planPartialSettlement(rows, 400_000);
    expect(plan.whole.map((t) => t.id)).toEqual(['old']);
    expect(plan.split).toMatchObject({ row: { id: 'mid' }, part: 100_000 });
    expect(plan.settled).toBe(400_000);
    // Exactly the oldest two: nothing to cut.
    expect(planPartialSettlement(rows, 500_000)).toMatchObject({ split: null, settled: 500_000 });
    // More than is owed settles what is owed.
    expect(planPartialSettlement(rows, 9_000_000).settled).toBe(550_000);
  });

  it('passes over a row that cannot be cut, and settled rows are not owed', () => {
    const rows = [
      due('split', 1, -300_000, {
        splits: [
          { cat: 'biz_purchase', amount: 200_000 },
          { cat: 'biz_packaging', amount: 100_000 },
        ],
      }),
      due('done', 2, -100_000, { reimburse: 'done' }),
      due('plain', 3, -200_000),
    ];
    const plan = planPartialSettlement(rows, 150_000);
    expect(plan.whole).toEqual([]);
    expect(plan.split).toMatchObject({ row: { id: 'plain' }, part: 150_000 });
  });

  it('the cut piece of an opening row stays an opening row', () => {
    expect(splitPiecePatch(due('reimb-open-20261114', 1, -1_597_722))).toEqual({ opening: true });
    expect(splitPiecePatch(due('x', 1, -1, { opening: true }))).toEqual({ opening: true });
    expect(splitPiecePatch(due('x', 1, -1))).toEqual({});
  });

  describe('recorded', () => {
    beforeEach(() => vi.resetModules());

    const put = (key: string, value: unknown) =>
      window.localStorage.setItem(key, JSON.stringify(value));
    const rows = () =>
      JSON.parse(window.localStorage.getItem(KEYS.transactions) ?? '[]') as Transaction[];
    const balance = (id: string) =>
      (JSON.parse(window.localStorage.getItem(KEYS.accounts) ?? '[]') as Account[]).find(
        (a) => a.id === id,
      )?.balance;

    it('cuts the last row, marks only the paid part done, and undo puts the row back whole', async () => {
      const biz = { ...account('biz', 'business'), balance: 1_000_000 };
      const kb = account('kb', 'personal');
      put(KEYS.accounts, [account('card', 'personal', 'card'), biz, kb]);
      const opening = due('reimb-open-20261114', 5, -1_597_722, { cat: 'biz_transfer' });
      put(KEYS.transactions, [due('new', 20, -50_000), opening, due('old', 1, -300_000)]);
      const { settlePartially } = await import('@/lib/use-reimburse');

      const done = settlePartially({
        amount: 400_000,
        from: biz,
        to: kb,
        date: new Date(2026, 11, 9, 12).toISOString(),
        seq: 'p1',
      });
      expect(done?.amount).toBe(400_000);
      const after = rows();
      const piece = after.find((t) => t.id.startsWith('reimb-open-20261114-s'));
      expect(piece).toMatchObject({ amount: -100_000, reimburse: 'done', opening: true });
      expect(after.find((t) => t.id === 'reimb-open-20261114')).toMatchObject({
        amount: -1_497_722,
        reimburse: 'due',
      });
      expect(after.find((t) => t.id === 'old')?.reimburse).toBe('done');
      expect(after.find((t) => t.id === 'new')?.reimburse).toBe('due');
      const out = after.find((t) => t.id === 'settle-p1-a');
      expect(out?.settles?.slice().sort()).toEqual(['old', piece?.id ?? ''].sort());
      expect(out?.transferPairId).toBe('settle-p1');
      expect(balance('biz')).toBe(600_000);
      expect(balance('kb')).toBe(400_000);
      // The opening row's card balance never moved.
      expect(balance('card')).toBe(0);
      expect(dueTotal(after)).toBe(1_597_722 + 50_000 - 100_000);

      done?.undo();
      const back = rows();
      expect(back.map((t) => [t.id, t.amount, t.reimburse])).toEqual([
        ['new', -50_000, 'due'],
        ['reimb-open-20261114', -1_597_722, 'due'],
        ['old', -300_000, 'due'],
      ]);
      expect(balance('biz')).toBe(1_000_000);
      expect(balance('kb')).toBe(0);
      expect(balance('card')).toBe(0);
    });
  });
});
