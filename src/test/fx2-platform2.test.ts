import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Hold, LineOfCredit, Loan, RecurringItem, Transaction } from '@/lib/types';

const SRC = path.join(__dirname, '..');
const ROOT = path.join(SRC, '..');

const put = (key: string, value: unknown) =>
  window.localStorage.setItem(key, JSON.stringify(value));
const read = <T>(key: string): T => JSON.parse(window.localStorage.getItem(key) ?? 'null') as T;
const rows = () => read<Transaction[]>(KEYS.transactions) ?? [];
const ids = () =>
  rows()
    .map((t) => t.id)
    .sort();
const balanceOf = (id: string) => read<Account[]>(KEYS.accounts).find((a) => a.id === id)?.balance;

const account = (id: string, balance: number, over: Partial<Account> = {}): Account => ({
  id,
  name: id,
  bank: '',
  type: 'bank',
  balance,
  color: '#000',
  scope: 'personal',
  ...over,
});
const tx = (id: string, amount: number, acc: string, over: Partial<Transaction> = {}) =>
  ({
    id,
    date: '2026-12-01T03:00:00.000Z',
    amount,
    cat: 'food',
    merchant: 'test',
    acc,
    ...over,
  }) as Transaction;

/** Saved before loans had their own cursor: it counts from the generator's last run. */
const legacyLoan: Loan = {
  id: 'l1',
  name: '대출',
  emoji: '',
  scope: 'personal',
  lender: '',
  principal: 10_000_000,
  remaining: 8_000_000,
  rate: 5,
  termMonths: 48,
  monthlyPayment: 230_000,
  startDate: '2026-01-05',
  dueDate: '2030-01-05',
  color: '#000',
  linkedAccountId: 'kb',
  paymentDay: 5,
  autoPayment: true,
};

/* ─── C26-residue: every restored list is filed under a ledger the app has ─ */

describe('a backup whose lists spell a ledger another way', () => {
  beforeEach(() => vi.resetModules());

  it('files every item under the ledger it means, so a generator never posts a row in no ledger', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 9, 12));
    const item: RecurringItem = {
      id: 'r1',
      name: '클라우드',
      emoji: '',
      amount: 30_000,
      day: 5,
      cat: 'biz_cloud',
      scope: 'Business' as never,
      acc: 'biz',
      postedThrough: '2026-11-20T00:00:00.000Z',
    };
    const line: LineOfCredit = {
      id: 'c1',
      name: '마이너스',
      emoji: '',
      scope: 'biz' as never,
      bank: '',
      limit: 5_000_000,
      used: 0,
      rate: 6,
      color: '#000',
    };
    const hold: Hold = {
      id: 'h1',
      name: '오븐',
      amount: 1_200_000,
      scope: ' BUSINESS ' as never,
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const { applyBackup } = await import('@/lib/backup');
    applyBackup({
      version: 6,
      exportedAt: '2026-12-08T00:00:00.000Z',
      transactions: [],
      accounts: [account('biz', 1_000_000, { scope: 'business', main: true })],
      recurring: [item],
      loans: [{ ...legacyLoan, scope: 'Business' }],
      creditLines: [line],
      holds: [hold],
      categoryRules: [{ id: 'rule', match: 'x', cat: 'food' }],
    });

    // The 정기결제 comes due: its row lands in the business ledger, which every screen can index.
    const { ensureAutoRecurring } = await import('@/lib/auto-recurring');
    ensureAutoRecurring();
    const { allTransactions } = await import('@/lib/storage');
    const { ledgerIndex, monthAgg } = await import('@/lib/ledger-index');
    const posted = allTransactions();
    expect(monthAgg(ledgerIndex(posted), 'business', '2026-12').expense).toBe(30_000);
    expect(posted.map((t) => [t.id, t.scope])).toEqual([['recur-2026-11-r1', 'business']]);

    expect(read<RecurringItem[]>(KEYS.recurring)[0].scope).toBe('business');
    expect(read<Loan[]>(KEYS.loans)[0].scope).toBe('business');
    // A name the app does not know is read as 개인, where it shows and can be fixed.
    expect(read<LineOfCredit[]>(KEYS.creditLines)[0].scope).toBe('personal');
    expect(read<Hold[]>(KEYS.holds)[0].scope).toBe('business');
    // An item that names no ledger is left as it was.
    expect(read<unknown[]>(KEYS.categoryRules)).toEqual([{ id: 'rule', match: 'x', cat: 'food' }]);
  });
});

/* ─── restore-throw: one bad row never keeps a backup from coming back ─── */

describe('a backup with rows the screens cannot show', () => {
  beforeEach(() => vi.resetModules());

  it('restores the rest, and says how many it left out', async () => {
    const { applyBackup, unreadableRows } = await import('@/lib/backup');
    const file = {
      version: 6,
      exportedAt: '2026-12-08T00:00:00.000Z',
      transactions: [
        tx('a', -1_000, 'kb'),
        tx('b', -2_000, 'kb', { date: 'not a date' }),
        { ...tx('c', 0, 'kb'), amount: null },
        tx('d', 3_000, 'kb'),
      ],
      accounts: [account('kb', 5_000)],
      loans: [legacyLoan],
    };
    const r = applyBackup(JSON.parse(JSON.stringify(file)));
    expect(r.unreadable).toBe(2);
    expect(unreadableRows(file)).toBe(2);
    expect(r.transactions).toBe(2);
    expect(rows().map((t) => t.id)).toEqual(['a', 'd']);
    // The balances are the file's own: leaving a row out moves none.
    expect(balanceOf('kb')).toBe(5_000);
    expect(read<Loan[]>(KEYS.loans).map((l) => l.id)).toEqual(['l1']);
    expect(applyBackup({ version: 6, transactions: [tx('e', -1, 'kb')] }).unreadable).toBe(0);
  });

  it('still refuses a file not one of whose rows can be read, before writing anything', async () => {
    put(KEYS.transactions, [tx('mine', -500, 'kb')]);
    put(KEYS.accounts, [account('kb', 700)]);
    const { applyBackup } = await import('@/lib/backup');
    expect(() =>
      applyBackup({
        version: 6,
        transactions: [{ 날짜: '2026-12-01', 금액: '1000' }],
        accounts: [account('other', 9)],
      }),
    ).toThrow('잘못된 백업 파일이에요');
    expect(rows().map((t) => t.id)).toEqual(['mine']);
    expect(read<Account[]>(KEYS.accounts).map((a) => a.id)).toEqual(['kb']);
  });

  it('a server backup restored from 설정: a failure is caught and said, and so is what was left out', () => {
    const src = fs.readFileSync(path.join(SRC, 'app', 'settings', 'page.tsx'), 'utf8');
    expect(src).toMatch(
      /try\s*\{\s*restoreServerBackup\(data, inboxKey\);\s*\}\s*catch\s*\{\s*toast\.show\('백업으로 복원하지 못했어요', 'error'\);/,
    );
    expect(src).toContain('unreadableRows(data)');
    expect(src).toContain('건은 읽지 못해 뺐어요');
  });
});

describe('restoring the local auto-backup', () => {
  beforeEach(() => vi.resetModules());

  it('tells no copy from a copy that cannot be read', async () => {
    const { restoreLastAutoBackup } = await import('@/lib/auto-backup');
    expect(restoreLastAutoBackup()).toBe('none');

    window.localStorage.setItem('asset/auto-backup/v1', '{"version":6,"transactions":[{"id"');
    expect(restoreLastAutoBackup()).toBe('unreadable');
    window.localStorage.setItem('asset/auto-backup/v1', 'null');
    expect(restoreLastAutoBackup()).toBe('unreadable');

    window.localStorage.setItem(
      'asset/auto-backup/v1',
      JSON.stringify({
        version: 6,
        transactions: [tx('a', -1, 'kb'), tx('b', -1, 'kb', { date: '' })],
        accounts: [account('kb', 0)],
      }),
    );
    const r = restoreLastAutoBackup();
    expect(typeof r === 'object' ? r.unreadable : r).toBe(1);
    expect(rows().map((t) => t.id)).toEqual(['a']);

    const src = fs.readFileSync(path.join(SRC, 'app', 'settings', 'page.tsx'), 'utf8');
    expect(src).toContain("'자동 백업을 읽지 못했어요'");
  });
});

/* ─── undo-stamps: 되돌리기 puts the generators' last runs back ─────────── */

describe('undoing a Claude edit', () => {
  const approved = { status: 'approved', code: 'AB12', ops: [] };
  const edit = {
    ...approved,
    ops: [
      {
        id: 1,
        note: '연간 목표',
        op: { type: 'set', key: 'yearlyGoals', value: { 2027: ['저축'] } },
      },
    ],
  };
  const LAST = '2026-11-20T00:00:00.000Z';
  let replies: object[];

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'pk');
    Object.assign(window, { location: { host: 'test' } });
    vi.stubGlobal('navigator', { onLine: true });
    replies = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const reply = url.startsWith('https://example.supabase.co') ? replies.shift() : { ok: true };
      return {
        ok: !!reply,
        status: reply ? 200 : 500,
        json: async () => reply ?? {},
        text: async () => JSON.stringify(reply ?? {}),
      };
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 9, 12));
    put(KEYS.syncStatus, { status: 'approved', code: 'AB12', at: '' });
    put(KEYS.accounts, [account('kb', 1_000_000, { main: true })]);
    put(KEYS.transactions, []);
    // Both saved before items had their own cursor: they count from the last runs.
    put(KEYS.loans, [legacyLoan]);
    put(KEYS.recurring, [
      {
        id: 'r1',
        name: '헬스장',
        emoji: '',
        amount: 50_000,
        day: 5,
        cat: 'health',
        scope: 'personal',
      },
    ]);
    window.localStorage.setItem(KEYS.autoLoanLast, LAST);
    window.localStorage.setItem(KEYS.autoRecurringLast, LAST);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const POSTED = ['loan-2026-11-l1', 'loan-2026-11-l1-p', 'recur-2026-11-r1'];

  it('puts the last runs back, so the payments it took out are posted again', async () => {
    replies.push(edit, approved);
    const { syncCloud } = await import('@/lib/cloud-sync');
    const batch = await syncCloud();
    // The batch's generator run posted December's payments and moved the last runs.
    expect(ids()).toEqual(POSTED);
    expect(window.localStorage.getItem(KEYS.autoLoanLast)).not.toBe(LAST);
    expect(window.localStorage.getItem(KEYS.autoRecurringLast)).not.toBe(LAST);

    batch?.undo();
    expect(rows()).toEqual([]);
    expect(balanceOf('kb')).toBe(1_000_000);
    expect(read<Loan[]>(KEYS.loans)).toEqual([legacyLoan]);
    expect(window.localStorage.getItem(KEYS.autoLoanLast)).toBe(LAST);
    expect(window.localStorage.getItem(KEYS.autoRecurringLast)).toBe(LAST);

    // The next run posts them again, as if the edit had never come.
    const { ensureAutoLoanPayment } = await import('@/lib/auto-loan-payment');
    const { ensureAutoRecurring } = await import('@/lib/auto-recurring');
    ensureAutoLoanPayment();
    ensureAutoRecurring();
    expect(ids()).toEqual(POSTED);
  });

  it('a last run a generator moved again since is kept', async () => {
    replies.push(edit, approved);
    const { syncCloud } = await import('@/lib/cloud-sync');
    const batch = await syncCloud();
    const later = '2026-12-09T05:00:00.000Z';
    window.localStorage.setItem(KEYS.autoLoanLast, later);
    batch?.undo();
    expect(window.localStorage.getItem(KEYS.autoLoanLast)).toBe(later);
    expect(window.localStorage.getItem(KEYS.autoRecurringLast)).toBe(LAST);
  });
});

/* ─── CSV 가져오기 ─────────────────────────────────────────────────────── */

describe('CSV 가져오기', () => {
  beforeEach(() => vi.resetModules());

  const accounts = [
    account('kb', 0, { name: '국민은행', main: true }),
    account('card', 0, { name: '신한카드', type: 'card' }),
    account('biz', 0, { name: '사업 통장', scope: 'business', main: true }),
  ];
  const ctx = { accounts, scope: 'personal' as const, existing: [] };

  it('files business 대출 이자 under the business’s own interest category', async () => {
    const { CATEGORIES } = await import('@/lib/categories');
    const { parseTransactionsCSV } = await import('@/lib/csv-import');
    const csv = [
      '일자,구분,카테고리,소비처,금액,계좌',
      '2026-12-05,지출,대출 이자,은행,-120000,사업 통장',
      '2026-12-05,지출,대출 이자,은행,-30000,국민은행',
    ].join('\n');
    const real = CATEGORIES.biz_interest;
    // Until the category is there, the one 대출 이자 category there is.
    expect(parseTransactionsCSV(csv, ctx).rows[0].cat).toBe(real ? 'biz_interest' : 'loan_payment');
    // As the category arrives (lib/categories.ts); only its id matters here.
    CATEGORIES.biz_interest = real ?? {
      id: 'biz_interest',
      name: '이자비용',
      emoji: '',
      color: '#000',
      scope: 'business',
    };
    try {
      expect(parseTransactionsCSV(csv, ctx).rows.map((t) => [t.scope, t.cat])).toEqual([
        ['business', 'biz_interest'],
        ['personal', 'loan_payment'],
      ]);
    } finally {
      if (!real) delete CATEGORIES.biz_interest;
    }
  });

  it('keeps a refunded sale and a refund under their categories through export and import', async () => {
    const { transactionsToCSV } = await import('@/lib/csv');
    const { parseTransactionsCSV } = await import('@/lib/csv-import');
    const out = [
      tx('s', -20_000, 'biz', {
        scope: 'business',
        cat: 'biz_sales_card',
        merchant: '주문 취소',
        date: new Date(2026, 11, 2, 9).toISOString(),
      }),
      tx('f', 4_000, 'kb', {
        cat: 'food',
        merchant: '환불',
        date: new Date(2026, 11, 3, 9).toISOString(),
      }),
    ];
    const csv = transactionsToCSV(
      out,
      { biz: { name: '사업 통장' }, kb: { name: '국민은행' } },
      [],
    );
    expect(parseTransactionsCSV(csv, ctx).rows.map((t) => [t.scope, t.cat, t.amount])).toEqual([
      ['business', 'biz_sales_card', -20_000],
      ['personal', 'food', 4_000],
    ]);
  });

  it('reads a card statement’s unsigned 이용금액 as spending on the card', async () => {
    const { parseTransactionsCSV } = await import('@/lib/csv-import');
    const statement = [
      '이용일자,가맹점명,이용금액,이용카드',
      '2026-12-01,GS25,"4,500",신한카드',
      '2026-12-02,스타벅스,"6,000",신한카드',
    ].join('\n');
    expect(parseTransactionsCSV(statement, ctx).rows.map((t) => [t.acc, t.amount, t.cat])).toEqual([
      ['card', -4_500, 'etc'],
      ['card', -6_000, 'etc'],
    ]);

    // A column with signs keeps them; off a card an unsigned amount is read as before.
    const signed = [
      '이용일자,가맹점명,이용금액,이용카드',
      '2026-12-01,GS25,"-4,500",신한카드',
      '2026-12-02,환불,"6,000",신한카드',
      '2026-12-03,이자,"1,000",국민은행',
    ].join('\n');
    expect(parseTransactionsCSV(signed, ctx).rows.map((t) => [t.acc, t.amount])).toEqual([
      ['card', -4_500],
      ['card', 6_000],
      ['kb', 1_000],
    ]);
    const bank = ['일자,적요,금액,계좌', '2026-12-03,이자,"1,000",국민은행'].join('\n');
    expect(parseTransactionsCSV(bank, ctx).rows.map((t) => [t.acc, t.amount])).toEqual([
      ['kb', 1_000],
    ]);
  });
});

/* ─── 데이터 점검 ─────────────────────────────────────────────────────── */

describe('데이터 점검', () => {
  beforeEach(() => vi.resetModules());

  it('does not flag a refunded sale under any 매출 category; money out under other income still is', async () => {
    const { REVENUE_CATS } = await import('@/lib/categories');
    put(KEYS.accounts, [
      account('kb', 0, { main: true }),
      account('biz', 0, { scope: 'business', main: true }),
    ]);
    put(
      KEYS.transactions,
      [...REVENUE_CATS].map((cat, i) => tx(`s${i}`, -10_000, 'biz', { scope: 'business', cat })),
    );
    const { checkDataIntegrity } = await import('@/lib/data-check');
    expect(REVENUE_CATS.size).toBeGreaterThan(0);
    expect(checkDataIntegrity().issues).toEqual([]);

    put(KEYS.transactions, [tx('n', -10_000, 'kb', { cat: 'salary' })]);
    expect(checkDataIntegrity().issues.map((i) => i.kind)).toEqual(['category_sign_mismatch']);
  });
});

/* ─── The service worker on a server error ─────────────────────────────── */

describe('service worker', () => {
  const ORIGIN = 'https://app.test';
  const SW = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');

  /** The worker, a saved copy of /tx, and a network that answers `answer`. */
  function worker(answer: () => Promise<Response>) {
    const listeners = new Map<string, (e: unknown) => void>();
    const saved = new Map<string, Response>([[`${ORIGIN}/tx`, new Response('<p>saved</p>')]]);
    const cache = {
      match: async (key: unknown) => saved.get(String(key))?.clone(),
      put: async () => {},
      add: async () => {},
      keys: async () => [],
      delete: async () => true,
    };
    const context = vm.createContext({
      self: {
        location: { origin: ORIGIN },
        addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
        skipWaiting: () => {},
        clients: { claim: async () => {} },
      },
      caches: { open: async () => cache, keys: async () => [], delete: async () => true },
      fetch: () => answer(),
      URL,
      Response,
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    });
    vm.runInContext(SW, context);
    return async (pathname: string): Promise<Response> => {
      let response: Promise<Response> | undefined;
      listeners.get('fetch')?.({
        request: { url: `${ORIGIN}${pathname}`, method: 'GET', mode: 'navigate' },
        respondWith: (p: Promise<Response>) => {
          response = p;
        },
        waitUntil: () => {},
      });
      if (!response) throw new Error('not answered');
      return response;
    };
  }

  afterEach(() => vi.useRealTimers());

  it('opens the saved page when the server answers with a 5xx, as when there is no network', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (const status of [500, 502, 503]) {
      const open = worker(async () => new Response('down', { status }));
      expect(await (await open('/tx?id=a')).text(), String(status)).toBe('<p>saved</p>');
    }
    const offline = worker(() => Promise.reject(new TypeError('offline')));
    expect(await (await offline('/tx')).text()).toBe('<p>saved</p>');

    // A page the server has (or knows it lacks) is its own answer.
    const ok = worker(async () => new Response('<p>new</p>'));
    expect(await (await ok('/tx')).text()).toBe('<p>new</p>');
    const gone = worker(async () => new Response('missing', { status: 404 }));
    expect((await gone('/tx')).status).toBe(404);
    // Nothing saved: the server's own answer, error or not.
    const nothing = worker(async () => new Response('down', { status: 503 }));
    expect((await nothing('/stats')).status).toBe(503);
  });
});

/* ─── Claude 연결 ──────────────────────────────────────────────────────── */

describe('Claude 연결', () => {
  it('the status card is the state and, under it, the device code — no standing explanation', () => {
    const src = fs.readFileSync(path.join(SRC, 'app', 'settings', 'claude', 'page.tsx'), 'utf8');
    const from = src.indexOf('{headline}');
    const card = src.slice(from, src.indexOf('</section>', from));
    expect(from).toBeGreaterThan(0);
    expect(card).toContain('기기 코드');
    expect(card.match(/<p\b/g)).toHaveLength(1);
  });
});
