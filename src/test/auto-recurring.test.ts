import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureAutoRecurring } from '@/lib/auto-recurring';
import { isExpense, isIncome } from '@/lib/format';
import {
  cycleLabel,
  defaultModeFor,
  dueOccurrences,
  isSubscription,
  modeOf,
  recurringTotals,
  usdLabel,
  yearlyKRW,
} from '@/lib/recurring';
import { KEYS } from '@/lib/storage-keys';
import type { Account, RecurringItem, Transaction } from '@/lib/types';

const account = (id: string, balance: number, extra: Partial<Account> = {}): Account => ({
  id,
  name: id,
  bank: '',
  type: 'bank',
  balance,
  color: '#000',
  scope: 'personal',
  ...extra,
});

const item = (extra: Partial<RecurringItem> = {}): RecurringItem => ({
  id: 'r1',
  name: '넷플릭스',
  emoji: '',
  amount: 17_000,
  day: 1,
  cat: 'subs',
  scope: 'personal',
  ...extra,
});

function seed(items: RecurringItem[], accounts: Account[], tx?: Transaction[]) {
  window.localStorage.setItem(KEYS.recurring, JSON.stringify(items));
  window.localStorage.setItem(KEYS.accounts, JSON.stringify(accounts));
  if (tx) window.localStorage.setItem(KEYS.transactions, JSON.stringify(tx));
}
const read = <T>(key: string): T => JSON.parse(window.localStorage.getItem(key) ?? '[]') as T;
const txs = () => read<Transaction[]>(KEYS.transactions);
const balance = (id: string) => read<Account[]>(KEYS.accounts).find((a) => a.id === id)?.balance;
const cursor = () => read<RecurringItem[]>(KEYS.recurring)[0].postedThrough;
const notice = (over: Partial<Transaction>): Transaction => ({
  id: `ntf-${Math.random()}`,
  date: new Date(2026, 11, 1, 8, 0).toISOString(),
  amount: -17_000,
  cat: 'subs',
  merchant: 'NETFLIX.COM',
  acc: 'card',
  scope: 'personal',
  source: 'notification',
  ...over,
});

/** Keys read from storage while `fn` runs. */
function readsDuring(fn: () => void): string[] {
  const spy = vi.spyOn(window.localStorage, 'getItem');
  fn();
  const keys = spy.mock.calls.map(([k]) => k);
  spy.mockRestore();
  return keys;
}

/** Keys written to storage while `fn` runs, in order. */
function writesDuring(fn: () => void): string[] {
  const spy = vi.spyOn(window.localStorage, 'setItem');
  fn();
  const keys = spy.mock.calls.map(([k]) => k);
  spy.mockRestore();
  return keys;
}

describe('recurring helpers', () => {
  it('labels the cycle and the dollar price', () => {
    expect(cycleLabel(item({ day: 14 }))).toBe('매월 14일');
    expect(cycleLabel(item({ day: 14, everyMonths: 12, month: 3 }))).toBe('매년 3월 14일');
    expect(usdLabel(48)).toBe('$48');
    expect(usdLabel(9.99)).toBe('$9.99');
    expect(yearlyKRW(item({ amount: 13_500 }))).toBe(162_000);
    expect(yearlyKRW(item({ usd: 120, everyMonths: 12 }), 1400)).toBe(168_000);
  });

  it('a card account defaults to 카드 결제, anything else to 자동이체', () => {
    expect(defaultModeFor({ type: 'card' })).toBe('card');
    expect(defaultModeFor({ type: 'bank' })).toBe('post');
    expect(defaultModeFor(undefined)).toBe('post');
    expect(modeOf(item())).toBe('post');
  });

  it('a subscription is 구독, card-paid or bundled — never a savings transfer', () => {
    expect(isSubscription(item())).toBe(true);
    expect(isSubscription(item({ cat: 'telecom', mode: 'card' }))).toBe(true);
    expect(isSubscription(item({ cat: 'culture', mode: 'none' }))).toBe(true);
    expect(isSubscription(item({ cat: 'living' }))).toBe(false);
    expect(isSubscription(item({ cat: 'saving', toAcc: 'leap', mode: 'card' }))).toBe(false);
  });

  it('adds up what still runs: 구독 a month and a year, savings, the rest', () => {
    const at = new Date(2026, 11, 9);
    const totals = recurringTotals(
      [
        item({ amount: 17_000 }),
        item({ id: 'y', usd: 120, everyMonths: 12, month: 3, mode: 'card', cat: 'education' }),
        item({ id: 's', amount: 700_000, cat: 'saving', toAcc: 'leap' }),
        item({ id: 'rent', amount: 500_000, cat: 'living' }),
        item({ id: 'gone', amount: 9_900, cancelledAt: '2026-12-01T00:00:00.000Z' }),
      ],
      null,
      at,
    );
    expect(totals).toEqual({
      subsMonthly: 17_000 + 14_000,
      subsYearly: (17_000 + 14_000) * 12,
      savingMonthly: 700_000,
      otherMonthly: 500_000,
      // The dollar item was priced at the fallback rate.
      estimated: true,
    });
  });

  it('lists the occurrences still to settle, oldest first, within three months', () => {
    const now = new Date(2026, 11, 15, 12);
    expect(dueOccurrences(item({ day: 31 }), now, 0)).toEqual([
      new Date(2026, 9, 31, 9),
      new Date(2026, 10, 30, 9),
    ]);
    expect(dueOccurrences(item({ day: 14 }), now, new Date(2026, 10, 20).getTime())).toEqual([
      new Date(2026, 11, 14, 9),
    ]);
    expect(dueOccurrences(item({ day: 14, until: '2026-12-01' }), now, 0)).toEqual([
      new Date(2026, 9, 14, 9),
      new Date(2026, 10, 14, 9),
    ]);
  });
});

describe('ensureAutoRecurring', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('does not backfill months before the item was created', () => {
    const created = new Date(2026, 10, 14, 15, 0, 0);
    seed([item({ postedThrough: created.toISOString() })], [account('main', 100_000)]);

    vi.setSystemTime(created);
    ensureAutoRecurring();
    expect(txs()).toHaveLength(0);

    vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
    ensureAutoRecurring();
    expect(txs().map((t) => t.id)).toEqual(['recur-2026-11-r1']);
  });

  it('debits the paying account', () => {
    seed(
      [item({ postedThrough: new Date(2026, 10, 14).toISOString() })],
      [account('main', 100_000, { main: true })],
    );
    vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
    ensureAutoRecurring();
    expect(balance('main')).toBe(83_000);
  });

  it('posts a transfer pair when the item pays into another account', () => {
    seed(
      [
        item({
          name: '청년도약계좌',
          amount: 700_000,
          cat: 'saving',
          acc: 'kb',
          toAcc: 'leap',
          postedThrough: new Date(2026, 10, 14).toISOString(),
        }),
      ],
      [account('kakao', 500_000, { main: true }), account('kb', 3_000_000), account('leap', 0)],
    );
    vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
    ensureAutoRecurring();

    const [out, into] = txs();
    expect(out).toMatchObject({ acc: 'kb', amount: -700_000, cat: 'saving', transferTo: 'leap' });
    expect(into).toMatchObject({ acc: 'leap', amount: 700_000, cat: 'transfer', transferTo: 'kb' });
    expect(into.transferPairId).toBe(out.transferPairId);
    expect(balance('kb')).toBe(2_300_000);
    expect(balance('leap')).toBe(700_000);
    expect(balance('kakao')).toBe(500_000);
    // Money moved between my own accounts — neither spending nor income.
    expect(txs().some((t) => isExpense(t) || isIncome(t))).toBe(false);
  });

  it('never regenerates an occurrence the user deleted', () => {
    seed(
      [item({ postedThrough: new Date(2026, 10, 14).toISOString() })],
      [account('main', 100_000)],
    );
    vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
    ensureAutoRecurring();
    window.localStorage.setItem(KEYS.transactions, '[]');

    vi.setSystemTime(new Date(2026, 11, 2, 10, 0, 0));
    ensureAutoRecurring();
    expect(txs()).toHaveLength(0);
  });

  it('keeps catching up items saved before postedThrough existed', () => {
    seed([item()], [account('main', 100_000)]);
    vi.setSystemTime(new Date(2026, 10, 14, 15, 0, 0));
    ensureAutoRecurring();
    // Sep / Oct / Nov — the 3-month window.
    expect(txs()).toHaveLength(3);
    expect(read<RecurringItem[]>(KEYS.recurring)[0].postedThrough).toBeDefined();
  });

  it('a row already posted under its id is not posted again, and the cursor catches up', () => {
    const posted = {
      ...notice({}),
      id: 'recur-2026-11-r1',
      recurring: true,
      source: undefined,
      acc: 'main',
    };
    seed(
      [item({ postedThrough: new Date(2026, 10, 14).toISOString() })],
      [account('main', 100_000)],
      [posted],
    );
    vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
    ensureAutoRecurring();
    expect(txs()).toHaveLength(1);
    expect(balance('main')).toBe(100_000);
    expect(cursor()).toBe(new Date(2026, 11, 1, 10, 0, 0).toISOString());
  });
});

describe('정기결제 v2', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('a yearly item posts in its own month only', () => {
    seed(
      [item({ everyMonths: 12, month: 3, day: 14, postedThrough: '2027-01-01T00:00:00.000Z' })],
      [account('main', 1_000_000)],
    );
    vi.setSystemTime(new Date(2027, 1, 20, 10, 0, 0));
    ensureAutoRecurring();
    expect(txs()).toHaveLength(0);

    vi.setSystemTime(new Date(2027, 2, 14, 10, 0, 0));
    ensureAutoRecurring();
    expect(txs().map((t) => t.id)).toEqual(['recur-2027-2-r1']);
  });

  it('stops after its last day', () => {
    seed(
      [item({ until: '2026-12-31', postedThrough: new Date(2026, 10, 14).toISOString() })],
      [account('main', 1_000_000)],
    );
    vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
    ensureAutoRecurring();
    vi.setSystemTime(new Date(2027, 0, 1, 10, 0, 0));
    ensureAutoRecurring();
    expect(txs().map((t) => t.id)).toEqual(['recur-2026-11-r1']);
  });

  it('a cancelled item is not posted any more', () => {
    seed(
      [
        item({
          cancelledAt: new Date(2026, 10, 20).toISOString(),
          postedThrough: new Date(2026, 10, 14).toISOString(),
        }),
      ],
      [account('main', 1_000_000)],
    );
    vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
    ensureAutoRecurring();
    expect(txs()).toHaveLength(0);
    expect(balance('main')).toBe(1_000_000);
  });

  it('a dollar item posts at the day’s rate and says when the rate is a guess', () => {
    seed(
      [item({ usd: 48, amount: 60_000, postedThrough: new Date(2026, 10, 14).toISOString() })],
      [account('main', 1_000_000)],
    );
    vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
    ensureAutoRecurring();
    // No live rate cached here: the fallback rate, marked as an estimate.
    expect(txs()[0]).toMatchObject({
      amount: -67_200,
      memo: '$48 (환율 추정)',
      fxAmount: 48,
      fxCurrency: 'USD',
    });
    expect(balance('main')).toBe(1_000_000 - 67_200);
  });

  it('a card-paid item is never posted; its cursor moves once the charge is in', () => {
    const due = new Date(2026, 11, 1, 9, 0, 0);
    seed(
      [item({ mode: 'card', acc: 'card', postedThrough: new Date(2026, 10, 14).toISOString() })],
      [account('main', 1_000_000, { main: true }), account('card', 0, { type: 'card' })],
      [],
    );
    vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
    ensureAutoRecurring();
    expect(txs()).toHaveLength(0);
    expect(cursor()).toBe(new Date(2026, 10, 14).toISOString());

    // The notice arrives (a dollar-ish price move of a few % still counts).
    window.localStorage.setItem(
      KEYS.transactions,
      JSON.stringify([notice({ amount: -17_400, date: new Date(2026, 11, 1, 11).toISOString() })]),
    );
    vi.setSystemTime(new Date(2026, 11, 1, 12, 0, 0));
    ensureAutoRecurring();
    expect(txs()).toHaveLength(1);
    expect(balance('card')).toBe(0);
    expect(cursor()).toBe(due.toISOString());
  });

  it('a card-paid item with no charge stops being waited for three days after its day', () => {
    seed(
      [item({ mode: 'card', acc: 'card', postedThrough: new Date(2026, 10, 14).toISOString() })],
      [account('card', 0, { type: 'card' })],
      [],
    );
    vi.setSystemTime(new Date(2026, 11, 3, 10, 0, 0));
    ensureAutoRecurring();
    expect(cursor()).toBe(new Date(2026, 10, 14).toISOString());

    vi.setSystemTime(new Date(2026, 11, 4, 10, 0, 0));
    // Settled from the dates alone — the ledger is not even read.
    expect(readsDuring(ensureAutoRecurring)).not.toContain(KEYS.transactions);
    expect(cursor()).toBe(new Date(2026, 11, 1, 9, 0, 0).toISOString());
    expect(txs()).toHaveLength(0);
  });

  it('a bundled item is neither posted nor waited for', () => {
    seed(
      [item({ mode: 'none', postedThrough: new Date(2026, 10, 14).toISOString() })],
      [account('main', 1_000_000)],
      [],
    );
    vi.setSystemTime(new Date(2026, 11, 5, 10, 0, 0));
    ensureAutoRecurring();
    expect(txs()).toHaveLength(0);
    expect(cursor()).toBe(new Date(2026, 10, 14).toISOString());
  });

  it('with no account set, a notice on any account of its ledger settles it', () => {
    const items = [item({ postedThrough: new Date(2026, 10, 14).toISOString() })];
    const accounts = [
      account('main', 1_000_000, { main: true }),
      account('card', -17_000, { type: 'card' }),
      account('biz-card', 0, { type: 'card', scope: 'business' }),
    ];
    seed(items, accounts, [notice({})]);
    vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
    ensureAutoRecurring();
    expect(txs()).toHaveLength(1);
    expect(balance('main')).toBe(1_000_000);

    // On the business card it is some other charge: posted.
    seed(items, accounts, [notice({ acc: 'biz-card', scope: 'business' })]);
    ensureAutoRecurring();
    expect(txs().filter((t) => t.recurring)).toHaveLength(1);
    expect(balance('main')).toBe(983_000);
  });

  it('writes the rows before the balances, and the cursors last', () => {
    seed(
      [item({ postedThrough: new Date(2026, 10, 14).toISOString() })],
      [account('main', 100_000)],
      [],
    );
    vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
    const keys = writesDuring(ensureAutoRecurring).filter((k) =>
      [KEYS.transactions, KEYS.accounts, KEYS.recurring].includes(k as never),
    );
    expect(keys).toEqual([KEYS.transactions, KEYS.accounts, KEYS.recurring]);
  });

  it('returns before reading the ledger or the accounts when nothing is due', () => {
    seed(
      [item({ day: 20, postedThrough: new Date(2026, 10, 20, 10).toISOString() })],
      [account('main', 100_000)],
      [],
    );
    vi.setSystemTime(new Date(2026, 11, 5, 10, 0, 0));
    const reads = readsDuring(ensureAutoRecurring);
    expect(reads).not.toContain(KEYS.transactions);
    expect(reads).not.toContain(KEYS.accounts);
    expect(writesDuring(ensureAutoRecurring)).toEqual([]);
  });
});

describe('through the ledger the screens share', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Loaded after the page exists, as in the app: the shared ledger follows storage.
    vi.resetModules();
  });

  it('posts through the shared copy, rows first, and moves each balance once', async () => {
    seed(
      [item({ postedThrough: new Date(2026, 10, 14).toISOString() })],
      [account('main', 100_000)],
      [notice({ id: 'old', amount: -5000, cat: 'food', merchant: '김밥', acc: 'main' })],
    );
    const storage = await import('@/lib/storage');
    const gen = await import('@/lib/auto-recurring');
    expect(storage.allTransactions()).toHaveLength(1); // the screens' copy, already parsed

    vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
    const keys = writesDuring(gen.ensureAutoRecurring).filter((k) =>
      [KEYS.transactions, KEYS.accounts, KEYS.recurring].includes(k as never),
    );
    expect(keys).toEqual([KEYS.transactions, KEYS.accounts, KEYS.recurring]);
    expect(storage.allTransactions().map((t) => t.id)).toEqual(['recur-2026-11-r1', 'old']);
    expect(txs().map((t) => t.id)).toEqual(['recur-2026-11-r1', 'old']);
    expect(balance('main')).toBe(83_000);
  });

  it('prices a dollar item at the live rate when one is cached', async () => {
    window.localStorage.setItem(
      'asset/quotes-cache/v1',
      JSON.stringify({
        'yahoo:USDKRW=X': { price: 1450, change: 0, currency: 'KRW', name: 'USD/KRW', ts: 0 },
      }),
    );
    seed(
      [item({ usd: 48, postedThrough: new Date(2026, 10, 14).toISOString() })],
      [account('main', 1_000_000)],
      [],
    );
    const gen = await import('@/lib/auto-recurring');
    vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
    gen.ensureAutoRecurring();
    expect(txs()[0]).toMatchObject({ amount: -69_600, memo: '$48' });
  });

  it('does not touch the ledger when nothing is due', async () => {
    seed(
      [item({ day: 20, postedThrough: new Date(2026, 10, 20, 10).toISOString() })],
      [account('main', 100_000)],
      [],
    );
    const gen = await import('@/lib/auto-recurring');
    vi.setSystemTime(new Date(2026, 11, 5, 10, 0, 0));
    expect(readsDuring(gen.ensureAutoRecurring)).not.toContain(KEYS.transactions);
  });
});
