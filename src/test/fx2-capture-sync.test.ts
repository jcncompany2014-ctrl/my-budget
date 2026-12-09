import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportContext, InboxLogEntry } from '@/lib/inbox-import';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Loan, RecurringItem, Transaction } from '@/lib/types';

/**
 * fx2 capture, through the client: what a sync writes when the app posted the
 * payment first, 기록 on a notice it could not read, the seen list, the server
 * backup's state, and handing a notice to 빠른 입력.
 */

const KEY = 'TestKey_0123456789abcdefghijklmnop';
const SERVER_BACKUP_KEY = 'asset/server-backup/v1';

const account = (over: Partial<Account>): Account => ({
  id: 'x',
  name: 'x',
  bank: '',
  type: 'bank',
  balance: 0,
  color: '#000',
  scope: 'personal',
  ...over,
});
const shinhan = account({
  id: 'card',
  name: '신한카드',
  bank: '신한카드',
  type: 'card',
  last4: '1234',
});
const bank = account({ id: 'bank', name: '주거래', bank: '토스뱅크', main: true });
const hyundai = account({
  id: 'hd',
  name: '현대카드',
  bank: '현대카드',
  type: 'card',
  last4: '1234',
});
const notice = (amount: string, hhmm: string, shop = 'GS25 역삼점') =>
  `[Web발신]\n신한카드(1234)승인 홍*동 ${amount}원(일시불)11/08 ${hhmm} ${shop}`;

type Item = { id: string; text: string; at: string };
type Call = { url: string; method: string; key?: string; body?: string };

let calls: Call[];
let boxes: Map<string, Item[]>;
let backupAnswer: number;

const put = (key: string, value: unknown) =>
  window.localStorage.setItem(key, JSON.stringify(value));
const read = <T>(key: string): T => JSON.parse(window.localStorage.getItem(key) ?? 'null') as T;
const queueOf = (key: string): Item[] => {
  let q = boxes.get(key);
  if (!q) {
    q = [];
    boxes.set(key, q);
  }
  return q;
};
const acked = () =>
  calls
    .filter((c) => c.method === 'DELETE' && c.url.startsWith('/api/inbox'))
    .flatMap((c) => (JSON.parse(c.body ?? '{}') as { ids: string[] }).ids);
const rows = () => read<Transaction[]>(KEYS.transactions) ?? [];
const log = () => read<InboxLogEntry[]>(KEYS.inboxLog) ?? [];
const balance = (id: string) => read<Account[]>(KEYS.accounts)?.find((a) => a.id === id)?.balance;
const statusError = () => read<{ lastError?: string } | null>(KEYS.inboxStatus)?.lastError;

beforeEach(() => {
  vi.resetModules();
  calls = [];
  boxes = new Map();
  backupAnswer = 200;
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (
        url: string,
        init: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
      ) => {
        const method = init.method ?? 'GET';
        const key = init.headers?.['x-inbox-key'];
        const body = typeof init.body === 'string' ? init.body : undefined;
        calls.push({ url, method, key, body });
        const json = (data: unknown, status = 200) => ({
          ok: status < 300,
          status,
          json: async () => data,
          text: async () => JSON.stringify(data),
        });
        if (url.startsWith('/api/inbox?status')) {
          return json({
            configured: true,
            backend: 'memory',
            waiting: [],
            mine: { waiting: false },
          });
        }
        if (url.startsWith('/api/inbox') && method === 'GET') {
          return json({ items: [...queueOf(key ?? '')] });
        }
        if (url.startsWith('/api/inbox') && method === 'DELETE') {
          const ids = new Set((JSON.parse(body ?? '{}') as { ids: string[] }).ids);
          boxes.set(
            key ?? '',
            queueOf(key ?? '').filter((i) => !ids.has(i.id)),
          );
          return json({ ok: true });
        }
        if (url.startsWith('/api/backup') && method === 'PUT') return json({}, backupAnswer);
        return json({ ok: true });
      },
    ),
  );
  put(KEYS.inboxKey, KEY);
  put(KEYS.accounts, [bank, shinhan]);
  put(KEYS.transactions, []);
});

afterEach(async () => {
  const { settled } = await import('@/lib/inbox');
  await settled();
  vi.useRealTimers();
});

/** Pull, and wait for the acknowledgement that follows it. */
async function sync() {
  const { settled, syncInbox } = await import('@/lib/inbox');
  const s = await syncInbox({ force: true });
  await settled();
  return s;
}

// ── C09 · the app posted the payment, then its notice came in ─────

describe('fx2 C09 — a notice after the payment the app posted, end to end', () => {
  const kb = account({ id: 'kb', name: '국민은행', bank: 'KB국민은행', main: true });
  const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).toISOString();

  it('a loan: one payment, the account and the loan moved once, at the bank’s figure', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const loan: Loan = {
      id: 'car',
      name: '자동차 할부',
      emoji: '',
      scope: 'personal',
      lender: '한빛캐피탈',
      principal: 20_000_000,
      remaining: 12_000_000,
      rate: 6,
      termMonths: 60,
      monthlyPayment: 360_000,
      startDate: '2024-12-17',
      dueDate: '2029-12-17',
      color: '#000',
      autoPayment: true,
      paymentDay: 17,
      linkedAccountId: 'kb',
      postedThrough: new Date(2026, 10, 17, 12).toISOString(),
    };
    put(KEYS.accounts, [{ ...kb, balance: 2_000_000 }]);
    put(KEYS.loans, [loan]);
    vi.setSystemTime(new Date(2026, 11, 17, 10));
    (await import('@/lib/auto-loan-payment')).ensureAutoLoanPayment();
    expect(rows().map((t) => [t.id, t.amount])).toEqual([
      ['loan-2026-11-car', -60_000],
      ['loan-2026-11-car-p', -300_000],
    ]);
    expect(balance('kb')).toBe(1_640_000);

    vi.setSystemTime(new Date(2026, 11, 17, 10, 31));
    queueOf(KEY).push({
      id: 'm1loan-0000aaaa',
      text: '[KB]12/17 10:30 123***456 출금 361,250 잔액 1,638,750 한빛캐피탈',
      at: at(17, 10, 30),
    });
    const s = await sync();
    expect(
      rows()
        .map((t) => [t.id, t.amount])
        .sort(),
    ).toEqual([
      ['loan-2026-11-car', -60_000],
      ['loan-2026-11-car-p', -301_250],
    ]);
    expect(balance('kb')).toBe(1_638_750);
    expect(read<Loan[]>(KEYS.loans)[0].remaining).toBe(11_698_750);
    expect(log()[0]).toMatchObject({ status: 'duplicate', txId: 'loan-2026-11-car' });
    const { describeSync } = await import('@/lib/inbox');
    // (The account also takes the notice's account number as its own.)
    expect(s && describeSync(s)).toMatch(/^카드 알림 1건은 이미 적은 거래라 건너뛰었어요/);
    expect(s).toMatchObject({ added: 0, duplicates: 1, matched: 1 });
  });

  it('a savings transfer: the 출금 is its out-leg, nothing more is recorded', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const save = account({ id: 'save', name: '적금 통장', bank: '우리은행', balance: 1_000_000 });
    const item: RecurringItem = {
      id: 'sv',
      name: '정기적금',
      emoji: '',
      amount: 300_000,
      day: 25,
      cat: 'saving',
      scope: 'personal',
      acc: 'kb',
      toAcc: 'save',
      postedThrough: new Date(2026, 10, 25, 12).toISOString(),
    };
    put(KEYS.accounts, [{ ...kb, balance: 2_000_000 }, save]);
    put(KEYS.recurring, [item]);
    vi.setSystemTime(new Date(2026, 11, 25, 10));
    (await import('@/lib/auto-recurring')).ensureAutoRecurring();
    expect(
      rows()
        .map((t) => t.id)
        .sort(),
    ).toEqual(['recur-2026-11-sv', 'recur-2026-11-sv-in']);

    vi.setSystemTime(new Date(2026, 11, 25, 10, 31));
    queueOf(KEY).push({
      id: 'm1save-0000aaaa',
      text: '[KB]12/25 10:30 123***456 출금 300,000 잔액 1,700,000 정기적금',
      at: at(25, 10, 30),
    });
    await sync();
    expect(
      rows()
        .map((t) => t.id)
        .sort(),
    ).toEqual(['recur-2026-11-sv', 'recur-2026-11-sv-in']);
    expect(balance('kb')).toBe(1_700_000);
    expect(balance('save')).toBe(1_300_000);
    expect(log()[0]).toMatchObject({ status: 'duplicate', txId: 'recur-2026-11-sv' });
  });

  it('a 관리비 the 정기결제 posts each month: the bank’s figure replaces the estimate', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const item: RecurringItem = {
      id: 'apt',
      name: '아파트 관리비',
      emoji: '',
      amount: 250_000,
      day: 25,
      cat: 'etc',
      scope: 'personal',
      acc: 'kb',
      postedThrough: new Date(2026, 10, 25, 12).toISOString(),
    };
    put(KEYS.accounts, [{ ...kb, balance: 1_000_000 }]);
    put(KEYS.recurring, [item]);
    vi.setSystemTime(new Date(2026, 11, 25, 10));
    (await import('@/lib/auto-recurring')).ensureAutoRecurring();
    expect(rows().map((t) => [t.id, t.amount])).toEqual([['recur-2026-11-apt', -250_000]]);

    vi.setSystemTime(new Date(2026, 11, 25, 10, 31));
    queueOf(KEY).push({
      id: 'm1apt0-0000aaaa',
      text: '[KB]12/25 10:30 123***456 출금 243,120 잔액 756,880 아파트관리비',
      at: at(25, 10, 30),
    });
    await sync();
    expect(rows().map((t) => [t.id, t.amount])).toEqual([['recur-2026-11-apt', -243_120]]);
    expect(balance('kb')).toBe(756_880);
  });
});

// ── 6 · the 승인취소 before its approval, through a sync ─────────

describe('fx2 capimp-cancel-then-approval — through the client', () => {
  it('the cancel waits for its approval; then no row, both entries closed, home asks nothing', async () => {
    const VOID = '[Web발신]\n신한카드(1234)승인취소 홍*동 50,000원(일시불)11/08 19:40 한우마을';
    const APPROVE = '[Web발신]\n신한카드(1234)승인 홍*동 50,000원(일시불)11/08 19:30 한우마을';
    queueOf(KEY).push({
      id: 'm1void-0000aaaa',
      text: VOID,
      at: new Date(2026, 10, 8, 19, 41).toISOString(),
    });
    let s = await sync();
    expect(s?.unparsed).toBe(1);
    const { describeSync, unreadLabels } = await import('@/lib/inbox');
    expect(unreadLabels(log())).toEqual(['취소할 거래 없음 1건']);

    queueOf(KEY).push({
      id: 'm1appr-0000aaaa',
      text: APPROVE,
      at: new Date(2026, 10, 8, 19, 42).toISOString(),
    });
    s = await sync();
    expect(rows()).toEqual([]);
    expect(s && describeSync(s)).toBe('카드 알림 1건 취소 반영');
    const byId = new Map(log().map((e) => [e.id, e]));
    expect(byId.get('m1void-0000aaaa')).toMatchObject({
      status: 'cancelled',
      txId: 'ntf-m1appr-0000aaaa',
    });
    expect(byId.get('m1appr-0000aaaa')).toMatchObject({
      status: 'added',
      txId: 'ntf-m1appr-0000aaaa',
    });
    expect(unreadLabels(log())).toEqual([]);
  });
});

// ── 8A · 기록, once ─────────────────────────────────────────────

describe('fx2 capsync A — 기록 runs once, and never on an entry closed meanwhile', () => {
  const melon: Transaction = {
    id: 'recur-2026-10-melon',
    date: new Date(2026, 10, 29, 9).toISOString(),
    amount: -10_900,
    cat: 'subs',
    merchant: '멜론',
    memo: '정기결제 (자동)',
    acc: 'hd',
    scope: 'personal',
    recurring: true,
  };
  const unread = async () => {
    put(KEYS.accounts, [bank, hyundai]);
    put(KEYS.transactions, [melon]);
    queueOf(KEY).push({
      id: 'm1melo-0000aaaa',
      text: '[Web발신] 현대카드1234 승인 홍*동 11/29 14:23 멜론',
      at: new Date(2026, 10, 29, 14, 24).toISOString(),
    });
    await sync();
    const entry = log()[0];
    expect(entry).toMatchObject({ status: 'unparsed', reason: 'no-amount' });
    return entry;
  };

  it('a stale second tap after the first found the posted payment records nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 2, 9));
    const entry = await unread();
    const { recordLogEntry } = await import('@/lib/inbox');
    expect(await recordLogEntry(entry, 10_900)).toMatchObject({
      ok: true,
      entry: { status: 'duplicate', txId: melon.id },
    });
    // The page still holds the entry as it was.
    expect(await recordLogEntry(entry, 10_900)).toMatchObject({
      ok: true,
      entry: { status: 'duplicate', txId: melon.id },
    });
    expect(rows().map((t) => t.id)).toEqual([melon.id]);
    expect(log()).toHaveLength(1);
  });

  it('two taps at once record once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 2, 9));
    const entry = await unread();
    const { recordLogEntry } = await import('@/lib/inbox');
    const [a, b] = await Promise.all([
      recordLogEntry(entry, 10_900),
      recordLogEntry(entry, 10_900),
    ]);
    expect(a).toEqual(b);
    expect(rows().map((t) => t.id)).toEqual([melon.id]);
  });
});

// ── 8B · totals are not the shop ─────────────────────────────────

describe('fx2 capsync B — 기록 with an amount, on a notice that prints totals', () => {
  it('누적 and 총누적 figures are taken out before the amount goes in', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 2, 9));
    put(KEYS.accounts, [bank, hyundai]);
    queueOf(KEY).push(
      {
        id: 'm1tot1-0000aaaa',
        text: '[Web발신] 현대카드1234 승인 홍*동 11/29 14:23 스타벅스 누적 1,234,567',
        at: new Date(2026, 10, 29, 14, 24).toISOString(),
      },
      {
        id: 'm1tot2-0000aaaa',
        text: '[Web발신]\n현대카드1234승인\n홍*동\n11/29 15:40\n이디야\n총누적1,234,567원',
        at: new Date(2026, 10, 29, 15, 41).toISOString(),
      },
    );
    await sync();
    const { recordLogEntry } = await import('@/lib/inbox');
    const amounts: Record<string, number> = { 'm1tot1-0000aaaa': 5_000, 'm1tot2-0000aaaa': 6_000 };
    for (const e of log()) {
      expect(e).toMatchObject({ status: 'unparsed', reason: 'no-amount' });
      expect((await recordLogEntry(e, amounts[e.id])).ok).toBe(true);
    }
    expect(
      rows()
        .map((t) => [t.merchant, t.amount])
        .sort(),
    ).toEqual([
      ['스타벅스', -5_000],
      ['이디야', -6_000],
    ]);
  });
});

// ── 8D · the seen list ─────────────────────────────────────────────

describe('fx2 capsync D — what the server still lists stays seen', () => {
  it('a queue longer than the seen list: a row deleted since does not come back', async () => {
    // Acknowledgements held: every notice stays queued.
    backupAnswer = 413;
    for (let i = 0; i < 305; i++) {
      queueOf(KEY).push({
        id: `s${String(i).padStart(3, '0')}-0000aaaa`,
        text: notice((1_000 + i * 10).toLocaleString('en-US'), '09:00'),
        at: new Date(2026, 10, 8, 9, 1).toISOString(),
      });
    }
    await sync();
    expect(rows()).toHaveLength(305);
    expect(acked()).toEqual([]);

    const last = 'ntf-s304-0000aaaa';
    const { removeTransaction } = await import('@/lib/storage');
    removeTransaction(last);
    await sync();
    expect(rows()).toHaveLength(304);
    expect(rows().some((t) => t.id === last)).toBe(false);
  });
});

// ── 8E · the backup's own state ───────────────────────────────────

describe('fx2 capsync E — the server backup, as server-backup keeps it', () => {
  it('another address’s refused backup says nothing about this one', async () => {
    put(SERVER_BACKUP_KEY, {
      tag: 'other',
      lastError: 'http-413',
      fails: 1,
      lastTryAt: new Date().toISOString(),
    });
    // This address's own upload fails once: a retry under way, not news.
    backupAnswer = 502;
    queueOf(KEY).push({
      id: 'm1aaaa-0000aaaa',
      text: notice('9,000', '09:00'),
      at: '2026-11-08T00:01:00.000Z',
    });
    await sync();
    expect(rows()).toHaveLength(1);
    expect(statusError()).toBeUndefined();
  });

  it('one 503 can be a deploy under way; a second in a row stops the backup', async () => {
    backupAnswer = 503;
    queueOf(KEY).push({
      id: 'm1aaaa-0000aaaa',
      text: notice('9,000', '09:00'),
      at: '2026-11-08T00:01:00.000Z',
    });
    await sync();
    expect(acked()).toEqual([]);
    expect(statusError()).toBeUndefined();
    const { serverBackupState } = await import('@/lib/server-backup');
    expect(serverBackupState()).toMatchObject({ lastError: 'http-503', fails: 1, streak: 1 });

    // The retry gap has passed.
    put(SERVER_BACKUP_KEY, {
      ...read<Record<string, unknown>>(SERVER_BACKUP_KEY),
      lastTryAt: '2000-01-01T00:00:00.000Z',
    });
    await sync();
    expect(statusError()).toBe('backup');
    expect(serverBackupState()).toMatchObject({ fails: 2, streak: 2 });
  });

  it('a 502 and then a 503 are not two 503s', async () => {
    put(KEYS.transactions, [
      {
        id: 'a',
        date: new Date(2026, 10, 1, 12).toISOString(),
        amount: -1_000,
        cat: 'food',
        merchant: 'a',
        acc: 'bank',
        scope: 'personal',
      },
    ]);
    const { syncServerBackup, backupUnusable } = await import('@/lib/server-backup');
    backupAnswer = 502;
    expect(await syncServerBackup({ force: true })).toBe('failed');
    put(SERVER_BACKUP_KEY, {
      ...read<Record<string, unknown>>(SERVER_BACKUP_KEY),
      lastTryAt: '2000-01-01T00:00:00.000Z',
    });
    backupAnswer = 503;
    expect(await syncServerBackup({ force: true })).toBe('failed');
    expect(backupUnusable({ lastError: 'http-503', streak: 1 })).toBe(false);
    expect(backupUnusable({ lastError: 'http-413', streak: 1 })).toBe(true);
  });
});

// ── 8F · 빠른 입력 gets the notice through this tab only ───────────

describe('fx2 capsync F — handing a notice to 빠른 입력', () => {
  it('goes through this tab’s storage, is read once, and never through the address', async () => {
    const store = new Map<string, string>();
    Object.assign(window, {
      sessionStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    const { handNoticeToQuickAdd, takeQuickAddNotice } = await import('@/lib/inbox');
    const raw = '[Web발신] 현대카드1234 승인 홍*동 11/29 14:23 스타벅스';
    handNoticeToQuickAdd({ id: 'm1hand-0000aaaa', raw });
    expect(takeQuickAddNotice()).toEqual({ id: 'm1hand-0000aaaa', text: raw });
    expect(takeQuickAddNotice()).toBeNull();

    const page = readFileSync(new URL('../app/inbox/page.tsx', import.meta.url), 'utf8');
    expect(page).not.toMatch(/quick-add\?text=/);
    expect(page).toMatch(/handNoticeToQuickAdd/);
  });

  it('without that storage, nothing is handed and nothing breaks', async () => {
    const { handNoticeToQuickAdd, takeQuickAddNotice } = await import('@/lib/inbox');
    expect(() => handNoticeToQuickAdd({ id: 'm1', raw: 'x' })).not.toThrow();
    expect(takeQuickAddNotice()).toBeNull();
  });
});

// ── 9 · what a sync says ─────────────────────────────────────────

describe('fx2 sync wording — notices that found their charge already written down', () => {
  const none = {
    added: 0,
    cancelled: 0,
    refunds: 0,
    duplicates: 0,
    matched: 0,
    unparsed: 0,
    skipped: 0,
    bills: 0,
    linked: [],
    asks: 0,
    rows: [],
  };

  it('describeSync says how many it skipped as already written', async () => {
    const { describeSync } = await import('@/lib/inbox');
    expect(describeSync({ ...none, duplicates: 2, matched: 2 })).toBe(
      '카드 알림 2건은 이미 적은 거래라 건너뛰었어요',
    );
    expect(describeSync({ ...none, added: 1, duplicates: 1, matched: 1 })).toBe(
      '카드 알림 1건 기록 · 1건은 이미 적은 거래라 건너뛰었어요',
    );
    // The same charge told twice within one pull is no news.
    expect(describeSync({ ...none, added: 1, duplicates: 1 })).toBe('카드 알림 1건 기록');
    expect(describeSync({ ...none, duplicates: 1 })).toBeNull();
  });

  it('a notice for a charge typed by hand is counted; one told twice in the pull is not', async () => {
    put(KEYS.transactions, [
      {
        id: 'hand-1',
        date: new Date(2026, 10, 8, 9, 5).toISOString(),
        amount: -9_000,
        cat: 'food',
        merchant: 'GS25',
        acc: 'card',
        scope: 'personal',
      },
    ]);
    queueOf(KEY).push(
      {
        id: 'm1aaaa-0000aaaa',
        text: notice('9,000', '09:00'),
        at: new Date(2026, 10, 8, 9, 1).toISOString(),
      },
      {
        id: 'm1bbbb-0000bbbb',
        text: notice('12,500', '14:23'),
        at: new Date(2026, 10, 8, 14, 24).toISOString(),
      },
      {
        id: 'm1cccc-0000cccc',
        text: 'GS25 역삼점에서 12,500원 결제했어요',
        at: new Date(2026, 10, 8, 14, 24, 30).toISOString(),
      },
    );
    const s = await sync();
    expect(s).toMatchObject({ added: 1, duplicates: 2, matched: 1 });
  });

  it('a notice whose row was deleted is not counted as written down', async () => {
    queueOf(KEY).push({
      id: 'm1aaaa-0000aaaa',
      text: notice('9,000', '09:00'),
      at: new Date(2026, 10, 8, 9, 1).toISOString(),
    });
    await sync();
    const { removeTransaction } = await import('@/lib/storage');
    removeTransaction('ntf-m1aaaa-0000aaaa');
    // The same SMS again under another id.
    queueOf(KEY).push({
      id: 'm1dddd-0000dddd',
      text: notice('9,000', '09:00'),
      at: new Date(2026, 10, 8, 9, 2).toISOString(),
    });
    const s = await sync();
    expect(s).toMatchObject({ added: 0, duplicates: 1, matched: 0 });
    expect(rows()).toEqual([]);
  });

  it('home groups what is left by why', async () => {
    const { unreadLabels } = await import('@/lib/inbox');
    const entry = (id: string, over: Partial<InboxLogEntry>): InboxLogEntry => ({
      id,
      at: '2026-11-08T00:00:00.000Z',
      raw: '',
      status: 'unparsed',
      summary: '',
      ...over,
    });
    expect(
      unreadLabels([
        entry('a', { reason: 'no-amount' }),
        entry('b', { reason: 'no-charge' }),
        entry('c', { reason: 'no-amount' }),
        entry('d', { status: 'added', txId: 'ntf-d' }),
        entry('e', {}),
      ]),
    ).toEqual(['금액을 못 읽음 2건', '취소할 거래 없음 1건', '못 읽은 알림 1건']);
  });
});

// ── 12 · cancels typed by hand ───────────────────────────────────

describe('fx2 cancel categories — a 승인취소 is never 매출', () => {
  const blank: ImportContext = {
    accounts: [],
    history: [],
    rules: [],
    customCategories: [],
    fxRate: () => null,
  };

  it('my own is 환불; the business’s lowers a cost', async () => {
    const { cancelCategory } = await import('@/lib/inbox');
    const { CATEGORIES } = await import('@/lib/categories');
    expect(cancelCategory('스타벅스', 'personal', blank)).toBe('refund');
    for (const shop of ['스타벅스', '쿠팡', '알 수 없는 가게']) {
      const cat = cancelCategory(shop, 'business', blank);
      expect(cat).not.toBe('biz_other');
      expect(CATEGORIES[cat]).toMatchObject({ scope: 'business' });
      expect(CATEGORIES[cat].kind).not.toBe('income');
    }
  });

  it('기록 on a 승인취소 with nothing to take back says so, instead of asking for an amount', async () => {
    queueOf(KEY).push({
      id: 'm1void-0000aaaa',
      text: '[Web발신]\n신한카드(1234)승인취소 홍*동 9,000원(일시불)11/08 09:00 GS25 역삼점',
      at: new Date(2026, 10, 8, 9, 1).toISOString(),
    });
    await sync();
    const entry = log()[0];
    expect(entry).toMatchObject({ status: 'unparsed', reason: 'no-charge' });
    const { recordLogEntry } = await import('@/lib/inbox');
    expect(await recordLogEntry(entry)).toEqual({ ok: false, reason: 'no-charge' });
    expect(rows()).toEqual([]);
  });
});

// ── 10 · a notice written down in 빠른 입력 ────────────────────────

describe('fx2 quick-add — the entry it was opened from closes on the row saved', () => {
  it('closes, and the undo opens it again; an entry already recorded is left alone', async () => {
    const entry: InboxLogEntry = {
      id: 'm1hand-0000aaaa',
      at: '2026-11-29T05:24:00.000Z',
      raw: '[Web발신] 현대카드1234 승인 홍*동 11/29 14:23 스타벅스',
      status: 'unparsed',
      reason: 'no-amount',
      summary: '',
    };
    const done: InboxLogEntry = { ...entry, id: 'm1done-0000aaaa', status: 'added', txId: 'ntf-x' };
    put(KEYS.inboxLog, [entry, done]);
    const { closeLogEntryByHand } = await import('@/lib/inbox');
    const undo = closeLogEntryByHand(entry.id, { id: 'tn-abc', amount: -5_000 });
    expect(log()[0]).toMatchObject({ id: entry.id, status: 'added', txId: 'tn-abc' });
    expect(log()[0].reason).toBeUndefined();
    undo();
    expect(log()).toEqual([entry, done]);

    closeLogEntryByHand(done.id, { id: 'tn-def', amount: -5_000 })();
    expect(log()).toEqual([entry, done]);

    // A cancel written down by hand is money back.
    closeLogEntryByHand(entry.id, { id: 'tn-ghi', amount: 5_000 });
    expect(log()[0]).toMatchObject({ status: 'refund', txId: 'tn-ghi' });
  });
});
