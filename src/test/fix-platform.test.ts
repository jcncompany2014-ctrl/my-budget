import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Loan, Transaction } from '@/lib/types';

const put = (key: string, value: unknown) =>
  window.localStorage.setItem(key, JSON.stringify(value));
const read = <T>(key: string): T => JSON.parse(window.localStorage.getItem(key) ?? 'null') as T;
const rows = () => read<Transaction[]>(KEYS.transactions) ?? [];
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

/* ─── C11 + C18: 되돌리기 takes back only what the Claude edit did ───────── */

describe('undoing a Claude edit', () => {
  const NOTICE = '[Web발신]\n신한카드(1234)승인 홍*동 12,500원(일시불)11/08 14:23 GS25 역삼점';
  const approved = { status: 'approved', code: 'AB12', ops: [] };
  let replies: object[];
  let queue: { id: string; text: string; at: string }[];

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'pk');
    Object.assign(window, { location: { host: 'test' } });
    vi.stubGlobal('navigator', { onLine: true });
    replies = [];
    queue = [];
    vi.stubGlobal('fetch', async (url: string, init: { method?: string } = {}) => {
      const json = (body: unknown, ok = true) => ({
        ok,
        status: ok ? 200 : 500,
        json: async () => body,
        text: async () => JSON.stringify(body),
      });
      if (url.startsWith('https://example.supabase.co')) {
        const reply = replies.shift();
        return reply ? json(reply) : json({}, false);
      }
      if (url.startsWith('/api/inbox') && (init.method ?? 'GET') === 'GET') {
        return json({ items: queue });
      }
      return json({ ok: true });
    });
    put(KEYS.syncStatus, { status: 'approved', code: 'AB12', at: '' });
    put(KEYS.inboxKey, 'TestKey_0123456789abcdefghijklmnop');
    put(KEYS.accounts, [
      account('kb', 1000, { main: true }),
      account('card', 0, { type: 'card', bank: '신한카드', last4: '1234' }),
    ]);
    put(KEYS.transactions, []);
  });

  afterEach(async () => {
    const { settled } = await import('@/lib/inbox');
    await settled();
    vi.unstubAllEnvs();
  });

  it('keeps a card notice imported while the toast was up, and its balance', async () => {
    const { syncCloud } = await import('@/lib/cloud-sync');
    const { syncInbox } = await import('@/lib/inbox');
    replies.push(
      {
        ...approved,
        ops: [
          {
            id: 1,
            note: '잔액 수정',
            op: { type: 'patch', key: 'accounts', id: 'kb', patch: { balance: 2000 } },
          },
          { id: 2, note: '거래 추가', op: { type: 'tx.add', items: [tx('c1', -300, 'kb')] } },
        ],
      },
      approved,
    );
    const batch = await syncCloud();
    expect(balanceOf('kb')).toBe(1700);

    // The app came to the front: the queued notices are imported on the same wake-up.
    queue = [{ id: 'm1aaaa-0000aaaa', text: NOTICE, at: '2026-11-08T05:24:00.000Z' }];
    expect((await syncInbox({ force: true }))?.added).toBe(1);
    expect(balanceOf('card')).toBe(-12_500);

    batch?.undo();
    expect(rows().map((t) => t.id)).toEqual(['ntf-m1aaaa-0000aaaa']);
    expect(balanceOf('card')).toBe(-12_500);
    expect(balanceOf('kb')).toBe(1000);
  });

  it('a value the edit created goes away again; one written since is kept', async () => {
    const { syncCloud } = await import('@/lib/cloud-sync');
    replies.push(
      {
        ...approved,
        ops: [
          {
            id: 1,
            note: '연간 목표',
            op: { type: 'set', key: 'yearlyGoals', value: { 2027: ['저축'] } },
          },
          {
            id: 2,
            note: '예산',
            op: { type: 'set', key: 'budgets', value: { food: { limit: 500_000 } } },
          },
        ],
      },
      approved,
    );
    const batch = await syncCloud();
    expect(window.localStorage.getItem(KEYS.yearlyGoals)).not.toBeNull();
    const { writeStorageValue } = await import('@/lib/store-factory');
    writeStorageValue(KEYS.budgets, { food: { limit: 600_000 } }); // typed on the device since

    batch?.undo();
    expect(window.localStorage.getItem(KEYS.yearlyGoals)).toBeNull();
    expect(read(KEYS.budgets)).toEqual({ food: { limit: 600_000 } });
  });

  it('an edited row gets back only the fields the edit changed', async () => {
    put(KEYS.transactions, [tx('r1', -5000, 'kb', { memo: '' })]);
    const { syncCloud } = await import('@/lib/cloud-sync');
    const storage = await import('@/lib/storage');
    replies.push(
      {
        ...approved,
        ops: [
          {
            id: 1,
            note: '메모',
            op: { type: 'tx.patch', id: 'r1', patch: { memo: '점심', cat: 'cafe' } },
          },
        ],
      },
      approved,
    );
    const batch = await syncCloud();
    // The user fixes the category and the amount on the device meanwhile.
    storage.updateTransaction('r1', { cat: 'food', amount: -6000 });
    expect(balanceOf('kb')).toBe(0);

    batch?.undo();
    batch?.undo(); // a second tap does nothing more
    // (scope: the ledger reads a row without one as 개인, and writes it so.)
    expect(rows()).toEqual([tx('r1', -6000, 'kb', { memo: '', scope: 'personal' })]);
    expect(balanceOf('kb')).toBe(0);
  });

  it('a hand-set balance goes back by what the edit moved it, not to a copy', async () => {
    const { syncCloud } = await import('@/lib/cloud-sync');
    const storage = await import('@/lib/storage');
    replies.push(
      {
        ...approved,
        ops: [
          {
            id: 1,
            note: '잔액',
            op: { type: 'patch', key: 'accounts', id: 'kb', patch: { balance: 5000 } },
          },
        ],
      },
      approved,
    );
    const batch = await syncCloud();
    storage.addTransactions([tx('typed', -700, 'kb')]);
    expect(balanceOf('kb')).toBe(4300);
    batch?.undo();
    expect(balanceOf('kb')).toBe(300);
    expect(rows().map((t) => t.id)).toEqual(['typed']);
  });
});

/* ─── C26: only ledgers the app has ──────────────────────────────────── */

describe('a remote edit or a restore with an unknown ledger', () => {
  beforeEach(() => {
    vi.resetModules();
    put(KEYS.accounts, [account('kb', 1000)]);
  });

  it('a remote edit is refused, and moves nothing', async () => {
    const { applyRemoteOp } = await import('@/lib/cloud-sync');
    expect(
      applyRemoteOp({
        type: 'tx.add',
        items: [tx('a', -300, 'kb', { scope: 'Personal' as never })],
      }),
    ).toMatch(/^error/);
    expect(
      applyRemoteOp({ type: 'tx.add', items: [tx('b', -300, 'kb', { date: 'soon' })] }),
    ).toMatch(/^error/);
    expect(balanceOf('kb')).toBe(1000);
    expect(applyRemoteOp({ type: 'tx.add', items: [tx('c', -300, 'kb')] })).toBe('ok');
    expect(applyRemoteOp({ type: 'tx.patch', id: 'c', patch: { scope: 'biz' } })).toMatch(/^error/);
    expect(
      applyRemoteOp({
        type: 'upsert',
        key: 'accounts',
        items: [account('x', 0, { scope: 'Business' as never })],
      }),
    ).toMatch(/^error/);
    expect(
      applyRemoteOp({ type: 'patch', key: 'accounts', id: 'kb', patch: { scope: 'biz' } }),
    ).toMatch(/^error/);
    expect(read<Account[]>(KEYS.accounts)).toEqual([account('kb', 700)]);
  });

  it('a backup file reads another spelling as the ledger it means, and a row without a date is refused whole', async () => {
    const { applyBackup } = await import('@/lib/backup');
    applyBackup({
      version: 6,
      exportedAt: '2026-12-08T00:00:00.000Z',
      transactions: [
        tx('a', -1, 'kb', { scope: 'Business' as never }),
        tx('b', -1, 'kb', { scope: 'x' as never }),
      ],
      accounts: [account('kb', 5, { scope: 'BUSINESS' as never })],
    });
    expect(rows().map((t) => t.scope)).toEqual(['business', 'personal']);
    expect(read<Account[]>(KEYS.accounts)[0].scope).toBe('business');

    expect(() =>
      applyBackup({
        version: 6,
        transactions: [tx('c', -1, 'kb', { date: '' })],
        accounts: [account('other', 9)],
      }),
    ).toThrow('잘못된 백업 파일이에요');
    // Nothing of that file was written.
    expect(rows().map((t) => t.id)).toEqual(['a', 'b']);
    expect(read<Account[]>(KEYS.accounts)[0].id).toBe('kb');
  });
});

/* ─── C51: a remote 원칙 / 과세 유형 is whole and valid ─────────────────── */

describe('a store with a validator', () => {
  beforeEach(() => {
    vi.resetModules();
    // The hooks, outside React: a snapshot is read on every call.
    vi.doMock('react', async (importOriginal) => ({
      ...(await importOriginal<typeof import('react')>()),
      useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
    }));
  });
  afterEach(() => {
    vi.doUnmock('react');
  });

  it('checks a value written since launch on its next read, not only the first', async () => {
    const { usePrinciples } = await import('@/lib/principles');
    const { useTaxpayerType } = await import('@/lib/taxpayer');
    const { writeStorageValue } = await import('@/lib/store-factory');
    expect(usePrinciples().value.emergency).toEqual({ floor: 3, target: 6 });
    expect(useTaxpayerType().value).toBe('general');

    // A restore or another writer hands over a partial / unknown value.
    writeStorageValue(KEYS.principles, { spendCap: 2_000_000 });
    writeStorageValue(KEYS.taxpayerType, 'corporate');
    const read = usePrinciples().value;
    expect(read.spendCap).toBe(2_000_000);
    expect(read.emergency).toEqual({ floor: 3, target: 6 });
    expect(read.bigSpend).toEqual({ personal: 300_000, business: 1_000_000 });
    expect(useTaxpayerType().value).toBe('general');
    // One object per write, as useSyncExternalStore needs.
    expect(usePrinciples().value).toBe(read);
  });
});

describe('remote values are made whole before they are written', () => {
  beforeEach(() => vi.resetModules());

  it('a partial 원칙 is filled from the defaults; an unknown 과세 유형 is refused', async () => {
    const { applyRemoteOp } = await import('@/lib/cloud-sync');
    expect(applyRemoteOp({ type: 'set', key: 'principles', value: { spendCap: 2_000_000 } })).toBe(
      'ok',
    );
    const stored = read<{ spendCap: number; emergency: unknown }>(KEYS.principles);
    expect(stored.spendCap).toBe(2_000_000);
    expect(stored.emergency).toEqual({ floor: 3, target: 6 });
    expect(applyRemoteOp({ type: 'set', key: 'taxpayerType', value: 'corporate' })).toMatch(
      /^error/,
    );
    expect(window.localStorage.getItem(KEYS.taxpayerType)).toBeNull();
    expect(applyRemoteOp({ type: 'set', key: 'taxpayerType', value: 'simplified' })).toBe('ok');
  });
});

/* ─── F1: plain-text keys travel as text ─────────────────────────────── */

describe('the mode and the generators’ last run in a backup', () => {
  beforeEach(() => vi.resetModules());

  it('go out as the text they are, and come back as it — never JSON-quoted', async () => {
    window.localStorage.setItem(KEYS.mode, 'business');
    window.localStorage.setItem(KEYS.autoLoanLast, '2026-12-08T00:00:00.000Z');
    const { exportAll, applyBackup } = await import('@/lib/backup');
    const file = exportAll();
    expect(file.mode).toBe('business');
    expect(file.autoLoanLast).toBe('2026-12-08T00:00:00.000Z');
    expect(file.autoRecurringLast).toBeNull();

    window.localStorage.clear();
    applyBackup(JSON.parse(JSON.stringify(file)));
    expect(window.localStorage.getItem(KEYS.mode)).toBe('business');
    expect(window.localStorage.getItem(KEYS.autoLoanLast)).toBe('2026-12-08T00:00:00.000Z');
    expect(window.localStorage.getItem(KEYS.autoRecurringLast)).toBeNull();

    // A value the app could not read is not written.
    applyBackup({ version: 6, mode: 'Business', autoLoanLast: 'yesterday' });
    expect(window.localStorage.getItem(KEYS.mode)).toBe('business');
    expect(window.localStorage.getItem(KEYS.autoLoanLast)).toBe('2026-12-08T00:00:00.000Z');
  });

  it('a re-added app does not post loan payments the restored ledger already counted', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 9, 12));
    // Saved before loans had their own cursor: it runs on the generator's last run.
    const loan: Loan = {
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
    const { applyBackup } = await import('@/lib/backup');
    applyBackup({
      version: 6,
      exportedAt: '2026-12-08T00:00:00.000Z',
      transactions: [],
      accounts: [account('kb', 1_000_000)],
      recurring: [],
      loans: [loan],
      autoLoanLast: '2026-12-08T00:00:00.000Z',
    });
    const { ensureAutoLoanPayment } = await import('@/lib/auto-loan-payment');
    ensureAutoLoanPayment();
    expect(rows()).toEqual([]);
    expect(balanceOf('kb')).toBe(1_000_000);
    expect(read<Loan[]>(KEYS.loans)[0].remaining).toBe(8_000_000);
  });
});

/* ─── CONT2: a restore keeps what the file never saw ─────────────────── */

describe('restoring a file made before notices this device recorded', () => {
  beforeEach(() => vi.resetModules());

  const card = (balance: number) => account('card', balance, { type: 'card' });
  const charge = tx('ntf-c1', -12_500, 'card', {
    source: 'notification',
    merchant: 'GS25',
    date: '2026-12-07T05:00:00.000Z',
  });
  const entry = (id: string, status: string, over: object = {}) => ({
    id,
    at: '2026-12-08T09:00:00.000Z',
    raw: 'notice',
    status,
    summary: status,
    ...over,
  });
  const file = {
    version: 6,
    exportedAt: '2026-12-08T00:00:00.000Z',
    transactions: [charge],
    accounts: [card(-12_500)],
    inboxLog: [entry('c1', 'added', { at: '2026-12-07T05:00:00.000Z', txId: 'ntf-c1' })],
  };

  it('keeps a backlog row, takes a cancelled charge out again, and keeps the unread notice', async () => {
    // On the device since the file: a backlog from 11/08, imported late; the
    // 12,500 charge cancelled (money back); a notice it could not read.
    const backlog = tx('ntf-b1', -8_000, 'card', {
      source: 'notification',
      date: '2026-11-08T05:00:00.000Z',
    });
    put(KEYS.transactions, [backlog]);
    put(KEYS.accounts, [card(-8_000)]);
    put(KEYS.inboxLog, [
      entry('u1', 'unparsed'),
      entry('x1', 'cancelled', { txId: 'ntf-c1', removed: [charge] }),
      entry('b1', 'added', { txId: 'ntf-b1' }),
      ...file.inboxLog,
    ]);
    const { applyBackup } = await import('@/lib/backup');
    applyBackup(JSON.parse(JSON.stringify(file)));

    expect(rows().map((t) => t.id)).toEqual(['ntf-b1']);
    expect(balanceOf('card')).toBe(-8_000);
    expect(read<{ id: string }[]>(KEYS.inboxLog).map((e) => e.id)).toEqual([
      'u1',
      'x1',
      'b1',
      'c1',
    ]);
  });

  it('a row the file knew about and did not have stays gone; one neither log knows goes by its date', async () => {
    const deleted = tx('ntf-d1', -3_000, 'card', { source: 'notification' });
    const old = tx('ntf-o1', -1_000, 'card', {
      source: 'notification',
      date: '2026-10-01T05:00:00.000Z',
    });
    const recent = tx('ntf-r1', -2_000, 'card', {
      source: 'notification',
      date: '2026-12-08T05:00:00.000Z',
    });
    put(KEYS.transactions, [recent, deleted, old, charge]);
    const { applyBackup } = await import('@/lib/backup');
    applyBackup({
      ...file,
      inboxLog: [...file.inboxLog, entry('d1', 'added', { txId: 'ntf-d1' })],
    });
    expect(rows().map((t) => t.id)).toEqual(['ntf-r1', 'ntf-c1']);
    expect(balanceOf('card')).toBe(-14_500);
  });
});

/* ─── C19: rows of a deleted account ─────────────────────────────────── */

describe('데이터 점검 and a deleted account', () => {
  beforeEach(() => {
    vi.resetModules();
    put(KEYS.accounts, [
      account('kb', 1_000_000, { main: true }),
      account('biz', 500_000, { scope: 'business', main: true }),
    ]);
    put(KEYS.transactions, [
      tx('r1', -50_000, 'gone'),
      // 대납: business ledger, paid with a personal account that was deleted.
      tx('r2', -30_000, 'gone', { scope: 'business', cat: 'biz_etc', reimburse: 'due' }),
      tx('r3', -10_000, 'gone', { cat: 'transfer', transferPairId: 'p1', transferTo: 'kb' }),
      tx('r4', 10_000, 'kb', { cat: 'transfer', transferPairId: 'p1', transferTo: 'gone' }),
    ]);
  });

  it('notes the rows; a move is history on the account it lands on', async () => {
    const { applyRepairs, checkDataIntegrity } = await import('@/lib/data-check');
    const issues = checkDataIntegrity().issues.filter((i) => i.kind === 'tx_unknown_account');
    expect(
      issues.map((i) => [
        i.refId,
        i.severity,
        i.title,
        i.repair && 'toAccId' in i.repair ? i.repair.toAccId : null,
      ]),
    ).toEqual([
      ['r1', 'warning', '삭제된 계좌의 거래', 'kb'],
      ['r2', 'warning', '삭제된 계좌의 거래', 'kb'],
      ['r3', 'warning', '삭제된 계좌의 거래', null],
    ]);

    expect(applyRepairs(issues)).toBe(2);
    expect(
      rows()
        .filter((t) => t.acc === 'kb' && t.opening)
        .map((t) => t.id),
    ).toEqual(['r1', 'r2']);
    expect(balanceOf('kb')).toBe(1_000_000);

    const storage = await import('@/lib/storage');
    storage.updateTransaction('r2', { amount: -40_000 });
    storage.removeTransaction('r1');
    expect(balanceOf('kb')).toBe(1_000_000);
    expect(balanceOf('biz')).toBe(500_000);
  });

  it('a refunded sale under a 매출 category is not flagged', async () => {
    put(KEYS.transactions, [
      tx('s1', -20_000, 'biz', { scope: 'business', cat: 'biz_sales_card' }),
    ]);
    const { checkDataIntegrity } = await import('@/lib/data-check');
    expect(checkDataIntegrity().issues).toEqual([]);
  });
});

/* ─── C21 + C74: the first one can be added ──────────────────────────── */

describe('설정', () => {
  it('always shows the rows that add a first 마이너스 통장 and a first 직원', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'settings', 'page.tsx'), 'utf8');
    for (const route of ['/settings/credit-line', '/settings/employees']) {
      const row = new RegExp(`<Row[^<]*?go\\('${route.replace(/\//g, '\\/')}'\\)`).exec(src);
      expect(row, route).not.toBeNull();
      // Nothing gates the row itself: the code right before it is not a `cond && (`.
      expect(
        src
          .slice(0, row?.index ?? 0)
          .trimEnd()
          .endsWith('&& ('),
        route,
      ).toBe(false);
    }
  });
});

/* ─── C20: CSV 가져오기 ──────────────────────────────────────────────── */

describe('CSV 가져오기', () => {
  it('has a way in from a screen', () => {
    const app = path.join(__dirname, '..', 'app');
    const users: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (
          /\.tsx?$/.test(e.name) &&
          fs.readFileSync(p, 'utf8').includes("'@/lib/csv-import'")
        ) {
          users.push(path.relative(app, p));
        }
      }
    };
    walk(app);
    expect(users.length).toBeGreaterThan(0);
  });

  const accounts = [account('kb', 0, { name: '국민은행', main: true })];
  const ctx = { accounts, scope: 'personal' as const, existing: [] };

  it('reads a statement with separate 출금 and 입금 columns by column', async () => {
    const { parseTransactionsCSV } = await import('@/lib/csv-import');
    const csv = [
      '거래일시,적요,출금액(원),입금액(원),잔액(원)',
      '2026-12-01 09:10,편의점,"4,500",0,"95,500"',
      '2026-12-02 10:00,급여,0,"3,000,000","3,095,500"',
      '2026-12-03 11:00,이상한 줄,"1,000","1,000","3,095,500"',
    ].join('\n');
    const { rows: back, skipped } = parseTransactionsCSV(csv, ctx);
    expect(back.map((t) => [t.merchant, t.amount, t.cat])).toEqual([
      ['편의점', -4_500, 'etc'],
      ['급여', 3_000_000, 'income'],
    ]);
    expect(skipped).toBe(1);
  });

  it('round-trips my own categories, refunds and a deleted account', async () => {
    const { transactionsToCSV } = await import('@/lib/csv');
    const { parseTransactionsCSV } = await import('@/lib/csv-import');
    const custom = [
      { id: 'custom-1', name: '강아지', emoji: '', color: '#000', scope: 'personal' as const },
    ];
    const out = [
      tx('a', -9_000, 'kb', {
        cat: 'custom-1',
        merchant: '사료',
        date: new Date(2026, 11, 1, 0, 30).toISOString(),
      }),
      tx('b', 4_000, 'kb', {
        cat: 'cafe',
        merchant: '환불',
        date: new Date(2026, 11, 2, 9).toISOString(),
      }),
      tx('c', -1_000, 'gone', {
        cat: 'food',
        merchant: '빵',
        date: new Date(2026, 11, 3, 9).toISOString(),
      }),
    ];
    const csv = transactionsToCSV(out, { kb: { name: '국민은행' } }, custom);
    expect(csv).toContain('"강아지"');
    expect(csv).toContain('"삭제된 계좌"');
    const back = parseTransactionsCSV(csv, { ...ctx, customCategories: custom }).rows;
    expect(back.map((t) => [t.cat, t.amount, t.acc, t.date])).toEqual([
      ['custom-1', -9_000, 'kb', new Date(2026, 11, 1, 0, 30).toISOString()],
      ['cafe', 4_000, 'kb', new Date(2026, 11, 2, 9).toISOString()],
      ['food', -1_000, 'kb', new Date(2026, 11, 3, 9).toISOString()],
    ]);
  });

  it('reads 오전 12시 as just past midnight', async () => {
    const { parseTransactionsCSV } = await import('@/lib/csv-import');
    const csv = ['일자,시간,구분,금액,소비처', '2026. 12. 1.,오전 12:30,지출,-4500,야식'].join(
      '\n',
    );
    expect(parseTransactionsCSV(csv, ctx).rows[0].date).toBe(
      new Date(2026, 11, 1, 0, 30).toISOString(),
    );
  });
});

/* ─── C52: the local copy and its date go together ───────────────────── */

describe('a full storage', () => {
  it('drops the local copy with its date, so 설정 never offers a copy that is gone', async () => {
    vi.resetModules();
    window.localStorage.setItem('asset/auto-backup/v1', '{"version":6}');
    window.localStorage.setItem('asset/auto-backup-meta/v1', '2026-12-03T00:00:00.000Z');
    const { lastAutoBackupAt } = await import('@/lib/auto-backup');
    expect(lastAutoBackupAt()).not.toBeNull();

    // The next write does not fit until the copy is gone.
    const storage = window.localStorage;
    const setItem = storage.setItem.bind(storage);
    let full = true;
    vi.spyOn(storage, 'setItem').mockImplementation((k: string, v: string) => {
      if (full && k === KEYS.transactions) {
        full = false;
        throw new Error('QuotaExceededError');
      }
      setItem(k, v);
    });
    const { setStoredItem } = await import('@/lib/safe-storage');
    setStoredItem(KEYS.transactions, '[]');
    expect(storage.getItem(KEYS.transactions)).toBe('[]');
    expect(storage.getItem('asset/auto-backup/v1')).toBeNull();
    expect(storage.getItem('asset/auto-backup-meta/v1')).toBeNull();
    expect(lastAutoBackupAt()).toBeNull();

    // A date left without its copy (by an older build) is no restore point either.
    storage.setItem('asset/auto-backup-meta/v1', '2026-12-03T00:00:00.000Z');
    expect(lastAutoBackupAt()).toBeNull();
  });
});
