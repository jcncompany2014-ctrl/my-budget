import { describe, expect, it } from 'vitest';
import { slashDay } from '@/lib/dates';
import {
  ageLabel,
  byAge,
  checkedLine,
  friendReceivables,
  monthsSince,
  promiseLine,
  receivableActivity,
  receivableLine,
  receivableSummary,
  repayProblem,
} from '@/lib/receivables';
import type { Account, Transaction } from '@/lib/types';

const today = new Date(2026, 11, 9, 12);

const friend = (id: string, balance: number, extra: Partial<Account> = {}): Account => ({
  id,
  name: id,
  bank: '빌려준 돈',
  type: 'receivable',
  balance,
  color: '#000',
  scope: 'personal',
  ...extra,
});

/** One leg of a transfer touching `acc` (positive = money into it). */
const leg = (
  acc: string,
  amount: number,
  date: Date,
  extra: Partial<Transaction> = {},
): Transaction => ({
  id: `t-${acc}-${date.getTime()}-${amount}`,
  date: date.toISOString(),
  amount,
  cat: 'transfer',
  merchant: '',
  acc,
  scope: 'personal',
  transferPairId: `p-${date.getTime()}`,
  ...extra,
});

describe('receivable dates', () => {
  it('counts whole months since the money was lent — a month once its day has come round', () => {
    // 6/20 → 12/9: the 20th of December has not come yet.
    expect(monthsSince('2025-06-20', today)).toBe(17);
    expect(monthsSince('2025-06-09', today)).toBe(18);
    expect(monthsSince('2026-12-01', today)).toBe(0);
    expect(monthsSince('2027-01-01', today)).toBe(0);
  });

  it('reads the age the way home does: days, then months, then years', () => {
    expect(ageLabel('2025-06-20', today)).toBe('17개월째');
    expect(ageLabel('2024-12-10', today)).toBe('23개월째');
    expect(ageLabel('2024-12-09', today)).toBe('2년째');
    expect(ageLabel('2026-11-30', today)).toBe('9일째');
    expect(ageLabel('2026-12-08', today)).toBe('1일째');
    // Lent today, or a day still ahead: nothing to say yet.
    expect(ageLabel('2026-12-09', today)).toBeNull();
    expect(ageLabel('2026-12-20', today)).toBeNull();
  });

  it('reads lending and repayment from transfers only', () => {
    const tx = [
      leg('a', 3_000_000, new Date(2025, 5, 20)),
      leg('a', 1_000_000, new Date(2025, 8, 1)),
      leg('a', -500_000, new Date(2026, 10, 2)),
      leg('a', -200_000, new Date(2026, 11, 7)),
      // A balance correction is not a repayment.
      leg('a', -50_000, new Date(2026, 11, 8), { transferPairId: undefined, cat: 'adjust' }),
      leg('b', 100_000, new Date(2026, 0, 3)),
    ];
    const act = receivableActivity(tx, new Set(['a']));
    expect(act.get('a')).toEqual({
      firstIn: new Date(2025, 5, 20).toISOString(),
      lastOut: new Date(2026, 11, 7).toISOString(),
    });
    expect(act.has('b')).toBe(false);
  });

  it('lists friends oldest first — lentAt, else the first transfer in, undated last', () => {
    const accounts = [
      friend('dated', 2_000_000, { lentAt: '2025-06-15' }),
      friend('fromLedger', 5_000_000),
      friend('noDate', 1_000_000),
      friend('bigNoDate', 4_000_000),
      friend('owner', 3_150_000, { name: '사업자 대여금' }),
      { ...friend('card', -10_000), type: 'card' as const },
    ];
    const tx = [leg('fromLedger', 5_000_000, new Date(2026, 1, 10, 12))];
    const list = friendReceivables(accounts, tx, today);
    expect(list.map((r) => r.account.id)).toEqual(['dated', 'fromLedger', 'bigNoDate', 'noDate']);
    expect(list[0]).toMatchObject({ since: '2025-06-15', months: 17, lastRepaid: null });
    expect(list[1]).toMatchObject({ since: '2026-02-10', months: 9 });
    expect(list[2]).toMatchObject({ since: null, months: null });
  });

  it('sorts by age, then by the larger amount', () => {
    const r = (id: string, since: string | null, balance: number) => ({
      account: friend(id, balance),
      since,
      lastRepaid: null,
      months: null,
    });
    const sorted = [
      r('c', null, 9),
      r('b', '2026-01-01', 1),
      r('a', '2025-01-01', 1),
      r('d', '2026-01-01', 5),
    ].sort(byAge);
    expect(sorted.map((x) => x.account.id)).toEqual(['a', 'd', 'b', 'c']);
  });
});

describe('receivable lines', () => {
  it('summarises who still owes, how much, and the oldest', () => {
    const list = friendReceivables(
      [
        friend('a', 7_000_000, { lentAt: '2025-06-01' }),
        friend('b', 6_000_000, { lentAt: '2026-03-01' }),
        friend('paid', 0, { lentAt: '2024-01-01' }),
      ],
      [],
      today,
    );
    // The paid-off one is older but owes nothing: not the oldest open loan.
    expect(receivableSummary(list)).toEqual({ count: 2, total: 13_000_000, oldest: '2025-06-01' });
    expect(receivableSummary([])).toEqual({ count: 0, total: 0, oldest: null });
  });

  it('never records more paid back than is owed', () => {
    const a = friend('a', 3_000_000);
    expect(repayProblem(a, 1_000_000)).toBeNull();
    expect(repayProblem(a, 3_000_000)).toBeNull();
    expect(repayProblem(a, 3_000_001)).toBe('남은 3,000,000원보다 많아요');
    // Nothing typed yet is not a problem to show.
    expect(repayProblem(a, 0)).toBeNull();
    // A friend who owes nothing can't pay anything back.
    expect(repayProblem(friend('b', 0), 10_000)).toBe('남은 0원보다 많아요');
  });

  it('says when it started and when it was last repaid', () => {
    const base = { account: friend('a', 1), months: 18 };
    expect(receivableLine({ ...base, since: '2025-06-20', lastRepaid: null }, today)).toBe(
      '2025년 6월부터 · 상환 없음',
    );
    expect(receivableLine({ ...base, since: '2025-06-20', lastRepaid: '2026-12-20' }, today)).toBe(
      '2025년 6월부터 · 마지막 상환 12/20',
    );
    expect(receivableLine({ ...base, since: null, lastRepaid: '2025-03-02' }, today)).toBe(
      '날짜 없음 · 마지막 상환 25/3/2',
    );
  });

  it('shows the last check and the promised day', () => {
    expect(slashDay('2026-11-14', today)).toBe('11/14');
    expect(checkedLine(new Date(2026, 10, 14, 15).toISOString(), today)).toBe('확인 11/14');
    expect(checkedLine(undefined, today)).toBeNull();
    expect(promiseLine(friend('a', 100, { promisedAt: '2027-01-31' }), today)).toBe('약속 1/31');
    expect(promiseLine(friend('a', 100, { promisedAt: '2026-11-30' }), today)).toBe(
      '약속 11/30 지남',
    );
    // Paid back: no longer late.
    expect(promiseLine(friend('a', 0, { promisedAt: '2026-11-30' }), today)).toBe('약속 11/30');
    expect(promiseLine(friend('a', 100), today)).toBeNull();
  });
});
