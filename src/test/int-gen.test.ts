import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Loan, RecurringItem, Transaction } from '@/lib/types';

// Generators and storage edits go through the transactions singleton, which
// caches the ledger per module instance: every test loads fresh modules.

const put = (key: string, value: unknown) =>
  window.localStorage.setItem(key, JSON.stringify(value));
const read = <T>(key: string, fallback: T): T => {
  const raw = window.localStorage.getItem(key);
  return raw ? (JSON.parse(raw) as T) : fallback;
};
const txs = () => read<Transaction[]>(KEYS.transactions, []);
const accounts = () => read<Account[]>(KEYS.accounts, []);
const balance = (id: string) => accounts().find((a) => a.id === id)?.balance;
const loans = () => read<Loan[]>(KEYS.loans, []);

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

describe('a history-only principal row never moves its loan', () => {
  const nh: Loan = {
    id: 'nh',
    name: 'NH 사업자대출',
    emoji: '',
    scope: 'business',
    lender: 'NH농협',
    principal: 40_000_000,
    remaining: 40_000_000,
    rate: 3.9,
    termMonths: 60,
    startDate: '2025-12-20',
    dueDate: '2030-12-20',
    color: '#000',
  };
  const principalRow = (extra: Partial<Transaction> = {}): Transaction => ({
    id: 'loan-2026-11-nh-p',
    date: new Date(2026, 11, 20, 9).toISOString(),
    amount: -1_000_000,
    cat: 'biz_loan_principal',
    merchant: 'NH 사업자대출',
    acc: 'biz',
    scope: 'business',
    recurring: true,
    ...extra,
  });
  const remaining = () => loans()[0].remaining;

  beforeEach(() => {
    vi.resetModules();
    put(KEYS.accounts, [account('biz', 5_000_000, { scope: 'business' })]);
    put(KEYS.loans, [nh]);
    put(KEYS.transactions, []);
  });

  it('an opening row: added, deleted or restored, the loan and the balance stay', async () => {
    const storage = await import('@/lib/storage');
    storage.addTransactions([principalRow({ opening: true })]);
    expect(remaining()).toBe(40_000_000);
    expect(balance('biz')).toBe(5_000_000);

    const removed = storage.removeTransaction('loan-2026-11-nh-p');
    expect(remaining()).toBe(40_000_000);
    storage.addTransactions(removed);
    expect(remaining()).toBe(40_000_000);
    expect(balance('biz')).toBe(5_000_000);
  });

  it('rows a sync brings in as history neither take principal nor give it back', async () => {
    const { applyRemoteOp } = await import('@/lib/cloud-sync');
    expect(applyRemoteOp({ type: 'tx.add', items: [principalRow()], keepBalances: true })).toBe(
      'ok',
    );
    expect(remaining()).toBe(40_000_000);
    expect(
      applyRemoteOp({ type: 'tx.remove', ids: ['loan-2026-11-nh-p'], keepBalances: true }),
    ).toBe('ok');
    expect(remaining()).toBe(40_000_000);
    expect(balance('biz')).toBe(5_000_000);
  });

  it('the repayment the generator posted still does', async () => {
    put(KEYS.transactions, [principalRow()]);
    const storage = await import('@/lib/storage');
    const removed = storage.removeTransaction('loan-2026-11-nh-p');
    expect(remaining()).toBe(41_000_000);
    storage.addTransactions(removed);
    expect(remaining()).toBe(40_000_000);
  });
});

describe('ensureAutoCardPayment', () => {
  let ensureAutoCardPayment: () => void;
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    ({ ensureAutoCardPayment } = await import('@/lib/auto-card-payment'));
  });

  const bank = () => account('kb', 3_000_000, { main: true });
  const card = (extra: Partial<Account> = {}) =>
    account('card', -500_000, {
      type: 'card',
      billingDay: 14,
      autoBilling: true,
      billingAccountId: 'kb',
      billingPostedThrough: new Date(2026, 10, 14, 15).toISOString(),
      ...extra,
    });
  const charge = (day: Date, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
    id: `c-${day.getTime()}-${amount}`,
    date: day.toISOString(),
    amount: -amount,
    cat: 'living',
    merchant: '가게',
    acc: 'card',
    scope: 'personal',
    ...extra,
  });
  const cardOf = () => accounts().find((a) => a.id === 'card');

  it('first sight only stamps the card — the ledger is not read', () => {
    vi.setSystemTime(new Date(2026, 10, 14, 15));
    put(KEYS.accounts, [bank(), card({ billingPostedThrough: undefined })]);
    expect(readsDuring(ensureAutoCardPayment)).toEqual([KEYS.accounts]);
    expect(cardOf()?.billingPostedThrough).toBe(new Date(2026, 10, 14, 15).toISOString());
    expect(txs()).toHaveLength(0);
  });

  it('nothing due: reads the accounts only, writes nothing', () => {
    vi.setSystemTime(new Date(2026, 10, 30, 10));
    put(KEYS.accounts, [bank(), card()]);
    put(KEYS.transactions, []);
    expect(readsDuring(ensureAutoCardPayment)).toEqual([KEYS.accounts]);
    expect(writesDuring(ensureAutoCardPayment)).toEqual([]);
  });

  it('pays the closed period once: rows, then balances, then the cursor — also on the next launch', async () => {
    // 500,000 outstanding from November; 80,000 charged on Dec 3 belongs to the next bill.
    const later = charge(new Date(2026, 11, 3), 80_000);
    put(KEYS.accounts, [bank(), card({ balance: -580_000 })]);
    put(KEYS.transactions, [later]);
    vi.setSystemTime(new Date(2026, 11, 14, 10));

    expect(writesDuring(ensureAutoCardPayment)).toEqual([
      KEYS.transactions,
      KEYS.accounts,
      KEYS.accounts,
    ]);
    expect(txs().map((t) => [t.id, t.acc, t.amount, t.date])).toEqual([
      ['cardpay-2026-11-card', 'kb', -500_000, new Date(2026, 11, 14, 9).toISOString()],
      ['cardpay-2026-11-card-in', 'card', 500_000, new Date(2026, 11, 14, 9).toISOString()],
      [later.id, 'card', -80_000, later.date],
    ]);
    expect(balance('kb')).toBe(2_500_000);
    expect(balance('card')).toBe(-80_000);
    expect(cardOf()?.billingPostedThrough).toBe(new Date(2026, 11, 14, 10).toISOString());

    expect(writesDuring(ensureAutoCardPayment)).toEqual([]);
    vi.resetModules();
    ({ ensureAutoCardPayment } = await import('@/lib/auto-card-payment'));
    vi.setSystemTime(new Date(2026, 11, 14, 22));
    ensureAutoCardPayment();
    expect(txs()).toHaveLength(3);
    expect(balance('kb')).toBe(2_500_000);
  });

  it('pays only the 할부 part due', () => {
    put(KEYS.accounts, [bank(), card({ balance: -350_000 })]);
    put(KEYS.transactions, [
      charge(new Date(2026, 10, 15, 12), 300_000, { installment: { months: 3 } }),
      charge(new Date(2026, 10, 10, 12), 50_000),
    ]);
    vi.setSystemTime(new Date(2026, 11, 14, 10));
    ensureAutoCardPayment();
    expect(balance('kb')).toBe(2_850_000);
    expect(balance('card')).toBe(-200_000);
  });

  it('a bill already in the ledger — paid on another phone — is not paid again', () => {
    const paid: Transaction[] = [
      { ...charge(new Date(2026, 11, 14, 9), 500_000), id: 'cardpay-2026-11-card', acc: 'kb' },
      {
        ...charge(new Date(2026, 11, 14, 9), -500_000),
        id: 'cardpay-2026-11-card-in',
        opening: true,
      },
    ];
    put(KEYS.accounts, [bank(), card()]);
    put(KEYS.transactions, paid);
    vi.setSystemTime(new Date(2026, 11, 14, 10));
    ensureAutoCardPayment();
    expect(txs()).toHaveLength(2);
    expect(balance('kb')).toBe(3_000_000);
    expect(balance('card')).toBe(-500_000);
    expect(cardOf()?.billingPostedThrough).toBe(new Date(2026, 11, 14, 10).toISOString());
  });

  it('a payment day past the month’s end pays on its last day, at 09:00', () => {
    put(KEYS.accounts, [
      bank(),
      card({ billingDay: 31, billingPostedThrough: new Date(2027, 0, 31, 15).toISOString() }),
    ]);
    put(KEYS.transactions, []);
    // Feb 28, 2027 is a Sunday: the card company takes it on Monday, Mar 1.
    vi.setSystemTime(new Date(2027, 1, 28, 10));
    ensureAutoCardPayment();
    vi.setSystemTime(new Date(2027, 2, 1, 8));
    ensureAutoCardPayment();
    expect(txs()).toHaveLength(0);

    vi.setSystemTime(new Date(2027, 2, 1, 10));
    ensureAutoCardPayment();
    expect(txs().map((t) => [t.id, t.date])).toEqual([
      ['cardpay-2027-1-card', new Date(2027, 2, 1, 9).toISOString()],
      ['cardpay-2027-1-card-in', new Date(2027, 2, 1, 9).toISOString()],
    ]);
  });

  it('switching auto payment off forgets the cursor without reading the ledger', () => {
    vi.setSystemTime(new Date(2026, 11, 14, 10));
    put(KEYS.accounts, [bank(), card({ autoBilling: false })]);
    expect(readsDuring(ensureAutoCardPayment)).not.toContain(KEYS.transactions);
    expect(cardOf()?.billingPostedThrough).toBeUndefined();
  });
});

describe('a launch runs every generator: each payment posts once', () => {
  const recurring: RecurringItem[] = [
    {
      id: 'telecom',
      name: 'SKT',
      emoji: '',
      amount: 55_000,
      day: 15,
      cat: 'telecom',
      scope: 'personal',
      acc: 'kb',
      postedThrough: new Date(2026, 10, 15, 12).toISOString(),
    },
    {
      id: 'netflix',
      name: '넷플릭스',
      emoji: '',
      amount: 17_000,
      day: 14,
      cat: 'subs',
      scope: 'personal',
      acc: 'card',
      mode: 'card',
      postedThrough: new Date(2026, 10, 14, 9).toISOString(),
    },
  ];
  const carLoan: Loan = {
    id: 'car',
    name: '자동차 할부',
    emoji: '',
    scope: 'personal',
    lender: '',
    principal: 25_000_000,
    remaining: 22_713_278,
    rate: 3.9,
    termMonths: 60,
    monthlyPayment: 459_285,
    startDate: '2026-04-14',
    dueDate: '2031-04-14',
    color: '#000',
    linkedAccountId: 'kb',
    paymentDay: 14,
    autoPayment: true,
    postedThrough: new Date(2026, 10, 14, 12).toISOString(),
  };
  // 4,000만 · 3.9% · 2년 거치 · 3개월마다 이자.
  const nhLoan: Loan = {
    id: 'nh',
    name: 'NH 사업자대출',
    emoji: '',
    scope: 'business',
    lender: 'NH농협',
    principal: 40_000_000,
    remaining: 40_000_000,
    rate: 3.9,
    termMonths: 60,
    startDate: '2025-12-20',
    dueDate: '2030-12-20',
    color: '#000',
    paymentEveryMonths: 3,
    paymentAnchor: '2026-12-20',
    graceUntil: '2027-12-20',
    linkedAccountId: 'biz',
    paymentDay: 20,
    autoPayment: true,
    postedThrough: new Date(2026, 10, 20, 12).toISOString(),
  };

  async function launch() {
    vi.resetModules();
    const steps = [
      (await import('@/lib/auto-payroll')).ensureAutoPayroll,
      (await import('@/lib/auto-recurring')).ensureAutoRecurring,
      (await import('@/lib/auto-loan-payment')).ensureAutoLoanPayment,
      (await import('@/lib/auto-credit-line')).ensureAutoCreditLine,
      (await import('@/lib/auto-card-payment')).ensureAutoCardPayment,
    ];
    return () => {
      for (const step of steps) step();
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    put(KEYS.accounts, [
      account('kb', 3_000_000, { main: true }),
      account('card', -500_000, {
        type: 'card',
        billingDay: 14,
        autoBilling: true,
        billingAccountId: 'kb',
        billingPostedThrough: new Date(2026, 10, 14, 15).toISOString(),
      }),
      account('biz', 5_000_000, { scope: 'business', main: true }),
    ]);
    put(KEYS.recurring, recurring);
    put(KEYS.loans, [carLoan, nhLoan]);
    put(KEYS.transactions, [
      // The card notice for 넷플릭스, and a statement row loaded with the opening balance.
      {
        id: 'ntf-netflix',
        date: new Date(2026, 11, 14, 8).toISOString(),
        amount: -17_000,
        cat: 'subs',
        merchant: 'NETFLIX.COM',
        acc: 'card',
        scope: 'personal',
        source: 'notification',
      },
      {
        id: 'imp-kb-1',
        date: new Date(2026, 11, 1, 12).toISOString(),
        amount: -120_000,
        cat: 'living',
        merchant: '관리비',
        acc: 'kb',
        scope: 'personal',
      },
    ] satisfies Transaction[]);
  });

  it('posts what came due, then nothing more — not on a second run, not on the next launch', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 12, 0, 0));
    const run = await launch();
    run();

    const ids = txs().map((t) => t.id);
    expect([...ids].sort()).toEqual(
      [
        'cardpay-2026-11-card',
        'cardpay-2026-11-card-in',
        'imp-kb-1',
        'loan-2026-11-car',
        'loan-2026-11-car-p',
        'loan-2026-11-nh',
        'ntf-netflix',
        'recur-2026-11-telecom',
      ].sort(),
    );
    const at = (id: string) => txs().find((t) => t.id === id);
    // 자동차 할부: 14일 09:00, 이자 + 원금 ≈ 46만.
    expect(at('loan-2026-11-car')).toMatchObject({
      amount: -73_818,
      date: new Date(2026, 11, 14, 9).toISOString(),
    });
    expect(at('loan-2026-11-car-p')?.amount).toBe(-385_467);
    // NH: 거치 중 분기 이자만 39만, 사업 통장에서.
    expect(at('loan-2026-11-nh')).toMatchObject({
      amount: -390_000,
      acc: 'biz',
      date: new Date(2026, 11, 20, 9).toISOString(),
    });
    expect(at('recur-2026-11-telecom')?.date).toBe(new Date(2026, 11, 15, 9).toISOString());
    // The bill leaves out what was charged after the period closed (넷플릭스 on the 14th).
    expect(at('cardpay-2026-11-card')?.amount).toBe(-483_000);

    const after = { kb: balance('kb'), biz: balance('biz'), card: balance('card') };
    expect(after).toEqual({
      kb: 3_000_000 - 55_000 - 459_285 - 483_000,
      biz: 5_000_000 - 390_000,
      card: -500_000 + 483_000,
    });
    expect(loans().map((l) => l.remaining)).toEqual([22_327_811, 40_000_000]);
    // 넷플릭스 is card-paid: settled by its notice, never posted.
    expect(read<RecurringItem[]>(KEYS.recurring, [])[1].postedThrough).toBe(
      new Date(2026, 11, 14, 9).toISOString(),
    );

    run();
    vi.setSystemTime(new Date(2026, 11, 20, 21, 0, 0));
    (await launch())();
    expect(txs().map((t) => t.id)).toEqual(ids);
    expect({ kb: balance('kb'), biz: balance('biz'), card: balance('card') }).toEqual(after);
    expect(loans().map((l) => l.remaining)).toEqual([22_327_811, 40_000_000]);
  });
});

describe('a foreign charge from the inbox is priced at the day’s rate', () => {
  const KEY = 'TestKey_0123456789abcdefghijklmnop';
  const CACHE_KEY = 'asset/quotes-cache/v1';
  const HOUR = 3_600_000;
  const usd = '[Web발신]\n신한카드(1234)해외승인 홍*동 USD 12.50 11/08 14:23 AMAZON.COM';
  const won = '[Web발신]\n신한카드(1234)승인 홍*동 12,500원(일시불)11/08 14:23 GS25 역삼점';
  let queue: Array<{ id: string; text: string; at: string }>;
  let asked: string[];

  const cached = (price: number, ageMs: number) =>
    put(CACHE_KEY, {
      'yahoo:USDKRW=X': {
        price,
        change: 0,
        currency: 'KRW',
        name: 'USD/KRW',
        ts: Date.now() - ageMs,
      },
    });

  beforeEach(() => {
    vi.resetModules();
    queue = [];
    asked = [];
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { method?: string } = {}) => {
        const json = (body: unknown) => ({
          ok: true,
          status: 200,
          json: async () => body,
          text: async () => JSON.stringify(body),
        });
        if (url.startsWith('/api/quotes')) {
          asked.push(decodeURIComponent(url.slice(url.indexOf('ids=') + 4)));
          return json({
            quotes: {
              'yahoo:USDKRW=X': {
                price: 1400,
                change: 0,
                currency: 'KRW',
                name: 'USD/KRW',
                ts: Date.now(),
              },
            },
            ts: Date.now(),
          });
        }
        if (url.startsWith('/api/inbox') && (init.method ?? 'GET') === 'GET') {
          return json({ items: queue });
        }
        return json({ ok: true });
      }),
    );
    put(KEYS.inboxKey, KEY);
    put(KEYS.accounts, [
      account('card', 0, { name: '신한카드', bank: '신한카드', type: 'card', last4: '1234' }),
      account('bank', 0, { name: '주거래', bank: '토스뱅크', main: true }),
    ]);
    put(KEYS.transactions, []);
  });

  afterEach(async () => {
    const { settled } = await import('@/lib/inbox');
    await settled();
  });

  const sync = async (text: string) => {
    queue = [{ id: 'm1aaaa-0000aaaa', text, at: '2026-11-08T05:24:00.000Z' }];
    const { syncInbox } = await import('@/lib/inbox');
    return syncInbox({ force: true });
  };

  it('with no rate cached, fetches it and prices the charge with it', async () => {
    const s = await sync(usd);
    expect(asked).toEqual(['yahoo:USDKRW=X']);
    expect(s?.rows[0]).toMatchObject({ amount: -17_500, fxAmount: 12.5, fxCurrency: 'USD' });
  });

  it('a rate cached within the day is used as it is', async () => {
    cached(1450, 2 * HOUR);
    const s = await sync(usd);
    expect(asked).toEqual([]);
    expect(s?.rows[0].amount).toBe(-18_125);
  });

  it('a rate cached more than a day ago is fetched again', async () => {
    cached(1300, 25 * HOUR);
    await sync(usd);
    expect(asked).toEqual(['yahoo:USDKRW=X']);
  });

  it('a charge in won asks for no rate', async () => {
    const s = await sync(won);
    expect(asked).toEqual([]);
    expect(s?.rows[0].amount).toBe(-12_500);
  });
});
