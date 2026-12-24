import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isLocked, isSpendable } from '@/lib/account-kinds';
import { notificationTwin } from '@/lib/dup-guard';
import { spendByCategory } from '@/lib/flow';
import { isExpense, isPersonalInflow } from '@/lib/format';
import { averageMonthlySpend, ledgerIndex, monthAgg } from '@/lib/ledger-index';
import { isOwnerLoanDebt, isOwnerLoanReceivable, ownerOwed } from '@/lib/owner-ledger';
import { MIRRORED, PERSISTED, REMOTE_LISTS, SERVER_WATCHED } from '@/lib/persisted-keys';
import { DEFAULT_PRINCIPLES, normalizePrinciples, principlesMarkdown } from '@/lib/principles';
import {
  chargeKRW,
  daysUntilDay,
  daysUntilNext,
  monthlyKRW,
  nextOccurrence,
} from '@/lib/recurring';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Loan, RecurringItem, Transaction } from '@/lib/types';

const row = (over: Partial<Transaction>): Transaction => ({
  id: over.id ?? `t${Math.random()}`,
  date: new Date(2026, 10, 10, 12).toISOString(),
  amount: -10_000,
  cat: 'food',
  merchant: 'x',
  acc: 'a',
  scope: 'personal',
  ...over,
});

describe('persisted key registry', () => {
  it('lists every key once and keeps the inbox secret off the server and the mirror', () => {
    const keys = PERSISTED.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(SERVER_WATCHED).not.toContain(KEYS.inboxKey);
    expect(MIRRORED).not.toContain(KEYS.inboxKey);
    // The stores this batch adds travel everywhere the user's data does.
    for (const k of [KEYS.holds, KEYS.moneyChecks, KEYS.principles]) {
      expect(keys).toContain(k);
      expect(SERVER_WATCHED).toContain(k);
    }
    expect(REMOTE_LISTS.holds).toBe(KEYS.holds);
  });

  it('a backup round trip restores every key it exported', async () => {
    const { exportAll, applyBackup } = await import('@/lib/backup');
    const sample: Record<string, unknown> = {
      [KEYS.transactions]: [row({ id: 'r1' })],
      [KEYS.accounts]: [
        { id: 'a', name: 'a', bank: '', type: 'bank', balance: 1, color: '', scope: 'personal' },
      ],
      [KEYS.holds]: [
        { id: 'h1', name: '모니터', amount: 250_000, scope: 'personal', createdAt: '2026-12-01' },
      ],
      [KEYS.principles]: { ...DEFAULT_PRINCIPLES, investTarget: 7_000_000 },
      [KEYS.moneyChecks]: [{ id: '2026-11' }],
      [KEYS.inboxKey]: 'k-secret',
    };
    for (const [k, v] of Object.entries(sample)) window.localStorage.setItem(k, JSON.stringify(v));
    const file = JSON.parse(JSON.stringify(exportAll()));
    window.localStorage.clear();
    applyBackup(file);
    for (const [k, v] of Object.entries(sample)) {
      expect(JSON.parse(window.localStorage.getItem(k) ?? 'null')).toEqual(v);
    }
  });
});

describe('restore keeps what only this device knows', () => {
  beforeEach(() => vi.resetModules());

  it('keeps notice rows newer than the file, with their balance, and forgets which notices were seen', async () => {
    const account = {
      id: 'card',
      name: '카드',
      bank: '',
      type: 'card',
      balance: -100_000,
      color: '',
      scope: 'personal',
    };
    const late = row({
      id: 'ntf-late',
      acc: 'card',
      amount: -5_000,
      source: 'notification',
      date: '2026-12-09T03:00:00.000Z',
    });
    window.localStorage.setItem(KEYS.transactions, JSON.stringify([late]));
    window.localStorage.setItem(KEYS.inboxSeen, JSON.stringify(['late']));
    window.localStorage.setItem(
      KEYS.inboxStatus,
      JSON.stringify({ lastDeepAt: '2026-12-09T00:00:00Z', lastSyncAt: 'x' }),
    );
    const { applyBackup } = await import('@/lib/backup');
    applyBackup({
      version: 6,
      exportedAt: '2026-12-08T00:00:00.000Z',
      transactions: [row({ id: 'old' })],
      accounts: [account],
      recurring: [],
      goals: [],
      budgets: {},
    });
    const txs = JSON.parse(window.localStorage.getItem(KEYS.transactions) ?? '[]') as Transaction[];
    expect(txs.map((t) => t.id)).toEqual(['ntf-late', 'old']);
    const accounts = JSON.parse(window.localStorage.getItem(KEYS.accounts) ?? '[]') as Account[];
    expect(accounts[0].balance).toBe(-105_000);
    expect(JSON.parse(window.localStorage.getItem(KEYS.inboxSeen) ?? 'null')).toEqual([]);
    expect(JSON.parse(window.localStorage.getItem(KEYS.inboxStatus) ?? '{}')).toEqual({
      lastSyncAt: 'x',
    });
  });

  it('drops the data-fix record when the file does not carry one, so the guarded fixes run again', async () => {
    window.localStorage.setItem('asset/data-fixes/v1', JSON.stringify(['fix-a']));
    const { applyBackup } = await import('@/lib/backup');
    applyBackup({ version: 6, exportedAt: '2026-11-14T00:00:00Z', transactions: [] });
    expect(window.localStorage.getItem('asset/data-fixes/v1')).toBeNull();
  });
});

describe('ledger index', () => {
  const tx: Transaction[] = [
    row({ id: 'a', amount: -10_000, cat: 'food', date: new Date(2026, 10, 3, 12).toISOString() }),
    row({
      id: 'b',
      amount: -60_000,
      cat: 'living',
      splits: [
        { cat: 'food', amount: 40_000 },
        { cat: 'living', amount: 20_000 },
      ],
      date: new Date(2026, 10, 4, 12).toISOString(),
    }),
    row({
      id: 'c',
      amount: 500_000,
      cat: 'owner_pay',
      transferPairId: 'p1',
      date: new Date(2026, 10, 5, 12).toISOString(),
    }),
    row({
      id: 'd',
      amount: 300_000,
      cat: 'owner_pay',
      transferPairId: 'settle-x',
      date: new Date(2026, 10, 6, 12).toISOString(),
    }),
    row({
      id: 'e',
      amount: -700_000,
      cat: 'saving',
      transferPairId: 'p2',
      date: new Date(2026, 10, 1, 9).toISOString(),
    }),
    row({
      id: 'f',
      amount: 120_000,
      cat: 'biz_sales_sub',
      scope: 'business',
      date: new Date(2026, 10, 7, 12).toISOString(),
    }),
  ];

  it('matches the per-category spending the screens computed before, splits included', () => {
    const m = monthAgg(ledgerIndex(tx), 'personal', '2026-11');
    expect(m.byCat).toEqual(
      spendByCategory(tx.filter((t) => (t.scope ?? 'personal') === 'personal')),
    );
    expect(m.expense).toBe(70_000);
    expect(m.saving).toBe(700_000);
    // 대표 보수 counts as money in for the personal ledger; a 대납 settlement does not.
    expect(m.inflow).toBe(500_000);
    expect(monthAgg(ledgerIndex(tx), 'business', '2026-11').inflow).toBe(120_000);
  });

  it('is computed once per ledger array', () => {
    expect(ledgerIndex(tx)).toBe(ledgerIndex(tx));
    expect(ledgerIndex([...tx])).not.toBe(ledgerIndex(tx));
  });

  it('averages only months whose records look complete', () => {
    const today = new Date(2026, 11, 9);
    const full: Transaction[] = [];
    for (let d = 1; d <= 30; d++) {
      full.push(row({ amount: -10_000, date: new Date(2026, 9, d, 12).toISOString() }));
    }
    // November has two rows only — capture was down.
    const thin = [row({ amount: -5_000, date: new Date(2026, 10, 2, 12).toISOString() })];
    const avg = averageMonthlySpend(ledgerIndex([...full, ...thin]), 'personal', { today });
    expect(avg).toEqual({ avg: 300_000, months: ['2026-10'] });
    expect(averageMonthlySpend(ledgerIndex(thin), 'personal', { today })).toBeNull();
  });
});

describe('recurring dates', () => {
  const item = (over: Partial<RecurringItem>): RecurringItem => ({
    id: 'r',
    name: 'x',
    emoji: '',
    amount: 10_000,
    day: 1,
    cat: 'subs',
    scope: 'personal',
    ...over,
  });

  it('clamps a 30th or 31st to the month length', () => {
    expect(daysUntilDay(30, new Date(2027, 1, 27, 10))).toBe(1); // Feb 28
    expect(daysUntilDay(31, new Date(2026, 10, 30, 8))).toBe(0); // Nov 30
    expect(
      daysUntilNext(31, new Date(2026, 10, 30, 9, 1).toISOString(), new Date(2026, 10, 30, 10)),
    ).toBe(31);
  });

  it('a yearly item is due in its own month only; ended and cancelled items are not due', () => {
    const today = new Date(2026, 11, 9);
    expect(nextOccurrence(item({ everyMonths: 12, month: 3, day: 14 }), today)).toEqual(
      new Date(2027, 2, 14, 9),
    );
    expect(nextOccurrence(item({ day: 30, until: '2026-12-30' }), today)).toEqual(
      new Date(2026, 11, 30, 9),
    );
    expect(nextOccurrence(item({ day: 31, until: '2026-12-30' }), today)).toBeNull();
    expect(nextOccurrence(item({ cancelledAt: '2026-12-01T00:00:00Z' }), today)).toBeNull();
  });

  it('prices dollar items at the rate given, a yearly one a twelfth a month', () => {
    expect(chargeKRW(item({ usd: 48 }), 1450)).toBe(69_600);
    expect(monthlyKRW(item({ usd: 48, everyMonths: 12 }), 1450)).toBe(5_800);
    expect(chargeKRW(item({ amount: 14_900 }))).toBe(14_900);
  });
});

describe('principles', () => {
  it('fills missing or broken fields from the defaults', () => {
    const p = normalizePrinciples({
      investTarget: 5_000_000,
      emergency: { floor: 4, target: 2 },
      reviewMonths: [13, 7, 7],
    });
    expect(p.investTarget).toBe(5_000_000);
    expect(p.emergency).toEqual({ floor: 4, target: 4 });
    expect(p.reviewMonths).toEqual([7]);
    expect(p.bigSpend).toEqual(DEFAULT_PRINCIPLES.bigSpend);
    expect(principlesMarkdown(p)).toContain('비상금 4개월치부터 4개월치까지');
  });
});

describe('kinds of money', () => {
  const acc = (over: Partial<Account>): Account => ({
    id: 'x',
    name: 'x',
    bank: '',
    type: 'bank',
    balance: 0,
    color: '',
    scope: 'personal',
    ...over,
  });
  const recurring = [
    {
      id: 'r',
      name: '청년도약',
      emoji: '',
      amount: 700_000,
      day: 1,
      cat: 'saving',
      scope: 'personal',
      toAcc: 'leap',
    } as RecurringItem,
  ];

  it('savings paid into by a savings 정기결제 are locked; the explicit flag wins', () => {
    expect(isLocked(acc({ id: 'leap' }), recurring)).toBe(true);
    expect(isSpendable(acc({ id: 'leap' }), recurring)).toBe(false);
    expect(isSpendable(acc({ id: 'leap', locked: false }), recurring)).toBe(true);
    expect(isSpendable(acc({ id: 'kakao' }), recurring)).toBe(true);
    expect(isSpendable(acc({ id: 'sec', type: 'investment' }), recurring)).toBe(false);
  });

  it('recognises the owner loan on both sides and adds the 대납 still owed', () => {
    const lent = acc({
      id: 'l',
      type: 'receivable',
      name: '사업자 대여금',
      bank: '내 사업자에 빌려준 돈',
      balance: 3_150_000,
    });
    const friend = acc({
      id: 'f',
      type: 'receivable',
      name: '친구',
      bank: '빌려준 돈',
      balance: 5_000_000,
    });
    expect(isOwnerLoanReceivable(lent)).toBe(true);
    expect(isOwnerLoanReceivable(friend)).toBe(false);
    const loan = {
      id: 'loan-owner',
      name: '대표 차입금',
      lender: '대표 개인자금',
      scope: 'business',
    } as Loan;
    expect(isOwnerLoanDebt(loan)).toBe(true);
    const due = row({
      amount: -1_597_722,
      reimburse: 'due',
      scope: 'business',
      cat: 'biz_transfer',
    });
    expect(ownerOwed([due], [lent, friend])).toEqual({
      reimburse: 1_597_722,
      loans: 3_150_000,
      total: 4_747_722,
    });
  });
});

describe('hand entries next to notice rows', () => {
  it('finds the notice row of the same amount within an hour, whatever the shop name', () => {
    const notice = row({
      id: 'n',
      amount: -4_500,
      merchant: '스타벅스 역삼점',
      source: 'notification',
      date: '2026-12-09T05:23:00.000Z',
    });
    expect(
      notificationTwin([notice], {
        amount: -4_500,
        date: '2026-12-09T05:40:00.000Z',
        scope: 'personal',
      })?.id,
    ).toBe('n');
    expect(
      notificationTwin([notice], {
        amount: -4_500,
        date: '2026-12-09T07:40:00.000Z',
        scope: 'personal',
      }),
    ).toBeUndefined();
    expect(
      notificationTwin([notice], {
        amount: -4_500,
        date: '2026-12-09T05:40:00.000Z',
        scope: 'business',
      }),
    ).toBeUndefined();
  });
});

describe('format', () => {
  it('a settlement leg is not personal income; 대표 보수 is', () => {
    expect(isPersonalInflow(row({ amount: 300_000, cat: 'owner_pay', transferPairId: 'p' }))).toBe(
      true,
    );
    expect(
      isPersonalInflow(row({ amount: 300_000, cat: 'owner_pay', transferPairId: 'settle-1' })),
    ).toBe(false);
    expect(isExpense(row({ amount: -7_000_000, cat: 'biz_capex', scope: 'business' }))).toBe(false);
  });
});
