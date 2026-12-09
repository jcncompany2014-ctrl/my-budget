import { describe, expect, it } from 'vitest';
import { planImport } from '@/lib/inbox-import';
import { chargedAfterCancel } from '@/lib/subscriptions';
import type { Account, RecurringItem, Transaction } from '@/lib/types';

const amex: Account = {
  id: 'amex',
  name: '아멕스 그린',
  kind: 'card',
  balance: 0,
  scope: 'personal',
  issuer: '현대카드',
} as unknown as Account;

const row = (p: Partial<Transaction>): Transaction =>
  ({
    id: 'x',
    date: '2026-12-01T03:00:00.000Z',
    amount: -1000,
    cat: 'living',
    merchant: '',
    acc: 'amex',
    scope: 'personal',
    ...p,
  }) as Transaction;

describe('final round', () => {
  it('a 해지한 item is not flagged by another registered item charged on the same card', () => {
    const yt = {
      id: 'yt',
      name: '유튜브 프리미엄',
      amount: 14_900,
      cat: 'subs',
      acc: 'amex',
      scope: 'personal',
      day: 3,
      cancelledAt: '2026-11-03T00:00:00.000Z',
    } as unknown as RecurringItem;
    const nf = {
      id: 'nf',
      name: '넷플릭스',
      amount: 13_500,
      cat: 'subs',
      acc: 'amex',
      scope: 'personal',
      day: 17,
    } as unknown as RecurringItem;
    const charge = row({
      id: 'n1',
      date: '2026-12-17T03:00:00.000Z',
      amount: -13_500,
      cat: 'subs',
      merchant: '넷플릭스',
    });
    expect(chargedAfterCancel([yt, nf], [charge])).toEqual([]);
    const again = row({
      id: 'n2',
      date: '2026-12-03T03:00:00.000Z',
      amount: -14_900,
      cat: 'subs',
      merchant: 'GOOGLE*YOUTUBE PREMIUM',
    });
    expect(chargedAfterCancel([yt, nf], [again]).map((c) => c.row.id)).toEqual(['n2']);
  });

  it('a 부분취소 shrinks the one larger charge at that shop on that card', () => {
    const buy = row({
      id: 'ntf-a',
      date: '2026-12-05T03:00:00.000Z',
      amount: -54_800,
      cat: 'shopping',
      merchant: '쿠팡',
      source: 'notification',
    });
    const plan = planImport(
      [
        {
          id: 'c1',
          at: '2026-12-07T03:00:00.000Z',
          text: '[Web발신]\n현대카드 부분취소 19,900원 12/07 12:00 쿠팡',
        },
      ],
      {
        accounts: [amex],
        history: [buy],
        rules: [],
        customCategories: [],
        fxRate: () => null,
        log: [],
      },
    );
    const changed = plan.add.find((t) => t.id === 'ntf-a');
    expect(changed?.amount).toBe(-34_900);
    expect(plan.log[0]?.status).toBe('cancelled');
  });
});
