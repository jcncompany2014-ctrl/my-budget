import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxLogEntry } from '@/lib/inbox-import';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Transaction } from '@/lib/types';

/**
 * Card-notification sync (capsync): replaced addresses, the server backup that
 * stopped, 기록 on a notice it could not read, and the ledger a new card goes to.
 */

const KEY = 'TestKey_0123456789abcdefghijklmnop';
const SERVER_BACKUP_KEY = 'asset/server-backup/v1';

const shinhan: Account = {
  id: 'card',
  name: '신한카드',
  bank: '신한카드',
  type: 'card',
  balance: 0,
  color: '#000',
  scope: 'personal',
  last4: '1234',
};
const bank: Account = {
  id: 'bank',
  name: '주거래',
  bank: '토스뱅크',
  type: 'bank',
  balance: 0,
  color: '#000',
  scope: 'personal',
  main: true,
};
const notice = (amount: string, hhmm: string, shop = 'GS25 역삼점') =>
  `[Web발신]\n신한카드(1234)승인 홍*동 ${amount}원(일시불)11/08 ${hhmm} ${shop}`;

type Item = { id: string; text: string; at: string };
type Call = { url: string; method: string; key?: string; body?: string };

let calls: Call[];
/** Each address's queue on the server. */
let boxes: Map<string, Item[]>;
/** What GET ?status=1 says about other addresses' queues. */
let others: Array<{ box6: string; since: string; retired?: boolean }>;
/** The answer to GET /api/inbox. */
let inboxStatusCode: number;
/** The answer to PUT /api/backup. */
let backupAnswer: number;
/** USD rate /api/quotes answers with. */
let usdQuote: number;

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
const acked = (key?: string) =>
  calls
    .filter(
      (c) => c.method === 'DELETE' && c.url.startsWith('/api/inbox') && (!key || c.key === key),
    )
    .flatMap((c) => (JSON.parse(c.body ?? '{}') as { ids: string[] }).ids);
/** Reads of an address's queue (not the ?status=1 question). */
const pulls = (key: string) =>
  calls.filter(
    (c) =>
      c.method === 'GET' &&
      c.url.startsWith('/api/inbox') &&
      !c.url.includes('status=') &&
      c.key === key,
  );
const rows = () => read<Transaction[]>(KEYS.transactions) ?? [];
const log = () => read<InboxLogEntry[]>(KEYS.inboxLog) ?? [];

beforeEach(() => {
  vi.resetModules();
  calls = [];
  boxes = new Map();
  others = [];
  inboxStatusCode = 200;
  backupAnswer = 200;
  usdQuote = 1450;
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
            waiting: others,
            mine: { waiting: false },
            others,
          });
        }
        if (url.startsWith('/api/inbox') && method === 'GET') {
          if (inboxStatusCode !== 200) return json({ error: 'x' }, inboxStatusCode);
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
        if (url.startsWith('/api/quotes')) {
          return json({
            quotes: {
              'yahoo:USDKRW=X': {
                price: usdQuote,
                change: 0,
                currency: 'KRW',
                name: 'USD/KRW',
                ts: Date.now(),
              },
            },
          });
        }
        return json({ ok: true });
      },
    ),
  );
  put(KEYS.inboxKey, KEY);
  put(KEYS.accounts, [bank, shinhan]);
  put(KEYS.transactions, []);
});

// A pull acknowledges in the background; let it finish inside its own test.
afterEach(async () => {
  const { settled } = await import('@/lib/inbox');
  await settled();
  vi.useRealTimers();
});

/** Pull, and wait for the acknowledgement that follows it. */
async function sync(opts: { force?: boolean } = { force: true }) {
  const { settled, syncInbox } = await import('@/lib/inbox');
  const s = await syncInbox(opts);
  await settled();
  return s;
}

// ── C14 / C46: after 주소 재발급 ─────────────────────────────────

describe('a replaced address — what the Shortcut still sends there', () => {
  it('is imported and taken off the old address, never put in a backup', async () => {
    queueOf(KEY).push({
      id: 'm1aaaa-0000aaaa',
      text: notice('9,000', '09:00'),
      at: '2026-11-08T00:01:00.000Z',
    });
    const { rotateAddress } = await import('@/lib/inbox');
    const r = await rotateAddress();
    expect(r.ok).toBe(true);
    const next = read<string>(KEYS.inboxKey);
    expect(next).not.toBe(KEY);
    expect(queueOf(KEY)).toEqual([]);

    // The Shortcut has not been given the new URL yet.
    queueOf(KEY).push({
      id: 'm1bbbb-0000bbbb',
      text: notice('12,500', '14:23'),
      at: '2026-11-08T05:24:00.000Z',
    });
    const s = await sync();
    expect(s?.added).toBe(1);
    expect(rows().map((t) => t.id)).toContain('ntf-m1bbbb-0000bbbb');
    expect(acked(KEY)).toContain('m1bbbb-0000bbbb');
    expect(queueOf(KEY)).toEqual([]);

    // Kept on this device only: neither the server backup nor a backup file carries it.
    const { backupDocument } = await import('@/lib/server-backup');
    expect(backupDocument().text).not.toContain(KEY);
    const { PERSISTED } = await import('@/lib/persisted-keys');
    expect(PERSISTED.some((p) => p.key === KEYS.inboxRetired)).toBe(false);
  });

  it('between full reads, is read when the server says a replaced queue waits', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = new Date('2026-12-02T00:00:00.000Z').getTime();
    vi.setSystemTime(t0);
    const { checkServerQueues, getServerQueues, rotateAddress } = await import('@/lib/inbox');
    const { captureHealth } = await import('@/lib/capture-health');
    expect((await rotateAddress()).ok).toBe(true);
    const next = read<string>(KEYS.inboxKey);
    await checkServerQueues();
    const before = pulls(KEY).length;
    const health = (now: number) =>
      captureHealth({
        now,
        hasKey: true,
        paused: false,
        held: false,
        lastImportAt: new Date(now).toISOString(),
        server: getServerQueues(next),
      }).state;

    queueOf(KEY).push({
      id: 'm1cccc-0000cccc',
      text: notice('3,000', '08:00'),
      at: new Date(t0 - 2 * 3_600_000).toISOString(),
    });

    // Nothing said to be waiting: the cheap pull leaves the old queue alone.
    vi.setSystemTime(t0 + 20_000);
    await sync({});
    expect(pulls(next).map((c) => c.url)).toContain('/api/inbox');
    expect(pulls(KEY).length).toBe(before);

    // The server says a replaced queue has been waiting two hours: home says so…
    others = [{ box6: 'abcdef', since: new Date(t0 - 2 * 3_600_000).toISOString(), retired: true }];
    vi.setSystemTime(t0 + 40_000);
    await checkServerQueues({ force: true });
    expect(health(t0 + 40_000)).toBe('other-box');

    // …and the next pull reads it — the cheap way — and imports what waited.
    others = [];
    vi.setSystemTime(t0 + 60_000);
    const s = await sync({});
    expect(
      pulls(KEY)
        .slice(before)
        .map((c) => c.url),
    ).toEqual(['/api/inbox']);
    expect(s?.added).toBe(1);
    expect(rows().map((t) => t.id)).toContain('ntf-m1cccc-0000cccc');
    expect(acked(KEY)).toContain('m1cccc-0000cccc');
    // Read means its flag is down: the server is asked again, and the line goes.
    await checkServerQueues();
    expect(health(t0 + 60_000)).toBe('ok');
  });

  it('a waiting replaced queue it cannot account for is looked at once per server answer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = new Date('2026-12-02T00:00:00.000Z').getTime();
    vi.setSystemTime(t0);
    const old = 'OldKey_0123456789abcdefghijklmnopq';
    put(KEYS.inboxRetired, [{ key: old, at: '2026-11-20T00:00:00.000Z' }]);
    // The day's full read is done: these pulls are the cheap kind.
    put(KEYS.inboxStatus, { lastDeepAt: new Date(t0).toISOString() });
    // An address replaced before this device kept them: nothing here can read it.
    others = [{ box6: 'zzzzzz', since: '2026-11-01T00:00:00.000Z', retired: true }];
    const { checkServerQueues } = await import('@/lib/inbox');
    await checkServerQueues({ force: true });

    await sync({});
    vi.setSystemTime(t0 + 20_000);
    await sync({});
    expect(pulls(KEY)).toHaveLength(2);
    expect(pulls(old)).toHaveLength(1);

    // A newer answer still saying so: once more.
    vi.setSystemTime(t0 + 40_000);
    await checkServerQueues({ force: true });
    vi.setSystemTime(t0 + 60_000);
    await sync({});
    expect(pulls(old)).toHaveLength(2);
    expect(pulls(old).map((c) => c.url)).toEqual(['/api/inbox', '/api/inbox']);
  });

  it('keeps an old address that still gets notices, and lets one empty for a month go', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T00:00:00.000Z'));
    const quiet = 'QuietKey_0123456789abcdefghijklmn';
    const busy = 'BusyKey_0123456789abcdefghijklmno';
    put(KEYS.inboxRetired, [
      { key: quiet, at: '2026-10-01T00:00:00.000Z' },
      { key: busy, at: '2026-10-01T00:00:00.000Z' },
    ]);
    queueOf(busy).push({
      id: 'm1dddd-0000dddd',
      text: notice('4,500', '10:00'),
      at: '2026-12-01T01:00:00.000Z',
    });
    await sync();
    expect(rows().map((t) => t.id)).toContain('ntf-m1dddd-0000dddd');
    expect(read(KEYS.inboxRetired)).toEqual([
      { key: busy, at: '2026-10-01T00:00:00.000Z', hitAt: '2026-12-01T01:00:00.000Z' },
    ]);

    // Taken back into use (쓰던 주소 넣기): it is this device's address again, not a replaced one.
    put(KEYS.inboxKey, busy);
    await sync();
    expect(read(KEYS.inboxRetired)).toEqual([]);
  });
});

// ── C49: a server backup that stopped ───────────────────────────

describe('a server backup that keeps failing', () => {
  it('keeps the notices on the server and says so on home, until an upload goes through', async () => {
    const { captureHealth } = await import('@/lib/capture-health');
    const homeLine = () => {
      const st = read<{ lastError?: string; errorSince?: string }>(KEYS.inboxStatus);
      return captureHealth({
        now: Date.now(),
        hasKey: true,
        paused: false,
        lastError: st.lastError,
        errorSince: st.errorSince,
        lastImportAt: new Date().toISOString(),
        held: false,
        server: null,
      });
    };

    backupAnswer = 502;
    queueOf(KEY).push({
      id: 'm1aaaa-0000aaaa',
      text: notice('9,000', '09:00'),
      at: '2026-11-08T00:01:00.000Z',
    });
    await sync();
    expect(acked()).toEqual([]);
    // One failure is a retry under way, not news.
    expect(homeLine().state).toBe('ok');

    // Four more in a row: the backup gives up ('refused').
    const st = read<Record<string, unknown>>(SERVER_BACKUP_KEY);
    put(SERVER_BACKUP_KEY, { ...st, fails: 4, lastTryAt: '2000-01-01T00:00:00.000Z' });
    queueOf(KEY).push({
      id: 'm1bbbb-0000bbbb',
      text: notice('12,500', '14:23'),
      at: '2026-11-08T05:24:00.000Z',
    });
    const s = await sync();
    expect(s?.added).toBe(1);
    expect(rows()).toHaveLength(2);
    expect(acked()).toEqual([]);
    expect(queueOf(KEY).map((i) => i.id)).toEqual(['m1aaaa-0000aaaa', 'm1bbbb-0000bbbb']);
    expect(homeLine()).toMatchObject({
      state: 'backup',
      href: '/settings',
      tone: 'danger',
      dismissible: false,
    });

    // Pulls that work do not clear it while the backup still fails.
    await sync();
    expect(homeLine().state).toBe('backup');
    expect(acked()).toEqual([]);

    // The next upload goes through: the full read finds them again and takes them off.
    backupAnswer = 200;
    const failed = read<Record<string, unknown>>(SERVER_BACKUP_KEY);
    put(SERVER_BACKUP_KEY, { ...failed, lastTryAt: '2000-01-01T00:00:00.000Z' });
    await sync();
    expect(acked().sort()).toEqual(['m1aaaa-0000aaaa', 'm1bbbb-0000bbbb']);
    expect(homeLine().state).toBe('ok');
  });

  it('a backup the server cannot take at all (413) holds them back at once', async () => {
    backupAnswer = 413;
    queueOf(KEY).push({
      id: 'm1aaaa-0000aaaa',
      text: notice('9,000', '09:00'),
      at: '2026-11-08T00:01:00.000Z',
    });
    await sync();
    expect(acked()).toEqual([]);
    expect(read<{ lastError?: string }>(KEYS.inboxStatus).lastError).toBe('backup');
    // Still so after a pull with nothing new.
    await sync();
    expect(read<{ lastError?: string }>(KEYS.inboxStatus).lastError).toBe('backup');
  });

  it('a failing pull after that starts its own clock — one blip is not shown', async () => {
    put(KEYS.inboxStatus, { lastError: 'backup', errorSince: '2026-01-01T00:00:00.000Z' });
    inboxStatusCode = 502;
    const { syncInbox } = await import('@/lib/inbox');
    expect(await syncInbox({ force: true })).toBeNull();
    const st = read<{ lastError: string; errorSince: string }>(KEYS.inboxStatus);
    expect(st.lastError).toBe('http-502');
    expect(Date.now() - Date.parse(st.errorSince)).toBeLessThan(60_000);
  });
});

describe('captureHealth — the stopped backup', () => {
  const base = {
    now: Date.parse('2026-12-02T00:00:00.000Z'),
    hasKey: true,
    paused: false,
    held: false,
    lastImportAt: '2026-12-01T23:00:00.000Z',
    server: null,
  };

  it('is shown at once (its retries already ran), and a pause still comes first', async () => {
    const { captureHealth } = await import('@/lib/capture-health');
    const h = captureHealth({
      ...base,
      lastError: 'backup',
      errorSince: '2026-12-01T23:59:00.000Z',
    });
    expect(h).toEqual({
      state: 'backup',
      text: '서버 백업을 올리지 못하고 있어요',
      href: '/settings',
      tone: 'danger',
      dismissible: false,
    });
    expect(captureHealth({ ...base, paused: true, lastError: 'backup' }).state).toBe('paused');
  });
});

// ── C15: 기록 on a notice it could not read ─────────────────────

describe('recordLogEntry — 기록 on an unread notice', () => {
  const hyundai: Account = {
    id: 'hd',
    name: '현대카드',
    bank: '현대카드',
    type: 'card',
    balance: 0,
    color: '#000',
    scope: 'personal',
    last4: '1234',
  };
  // No amount it can read — and card digits glued to the issuer.
  const noAmount = '[Web발신] 현대카드1234 승인 홍*동 11/29 14:23 스타벅스';
  const arrived = new Date(2026, 10, 29, 14, 24).toISOString();

  const unread = async () => {
    put(KEYS.accounts, [bank, hyundai]);
    queueOf(KEY).push({ id: 'm1eeee-0000eeee', text: noAmount, at: arrived });
    await sync();
    const entry = log()[0];
    expect(entry).toMatchObject({ status: 'unparsed', reason: 'no-amount' });
    return entry;
  };

  it('asks for the amount instead of reading card digits as one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 2, 9, 0));
    const entry = await unread();
    const { recordLogEntry } = await import('@/lib/inbox');
    expect(await recordLogEntry(entry)).toEqual({ ok: false, reason: 'amount' });
    expect(rows()).toEqual([]);
    expect(log()).toEqual([entry]);
  });

  it('records it on the notice’s own day and card, and closes the entry in place', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 2, 9, 0));
    const entry = await unread();
    const { recordLogEntry } = await import('@/lib/inbox');
    const r = await recordLogEntry(entry, 5_000);
    expect(r.ok).toBe(true);
    expect(rows()).toHaveLength(1);
    const row = rows()[0];
    expect(row).toMatchObject({
      id: 'ntf-m1eeee-0000eeee',
      amount: -5_000,
      merchant: '스타벅스',
      acc: 'hd',
      source: 'notification',
    });
    // November's charge stays in November, not the day it was typed in.
    expect(Date.parse(row.date)).toBe(new Date(2026, 10, 29, 14, 23).getTime());
    // The same entry, closed: nothing left for home's "못 읽은 알림".
    expect(log()).toHaveLength(1);
    expect(log()[0]).toMatchObject({
      id: entry.id,
      at: entry.at,
      status: 'added',
      txId: 'ntf-m1eeee-0000eeee',
    });
    expect(log().filter((e) => e.status === 'unparsed')).toEqual([]);

    // A second tap on the stale entry does not record it twice.
    expect((await recordLogEntry(entry, 5_000)).ok).toBe(true);
    expect(rows()).toHaveLength(1);
  });

  it('finds the charge already entered by hand instead of adding it again', async () => {
    put(KEYS.transactions, [
      {
        id: 'hand-1',
        date: new Date(2026, 10, 29, 14, 30).toISOString(),
        amount: -5_000,
        cat: 'cafe',
        merchant: '스타벅스',
        acc: 'hd',
        scope: 'personal',
      },
    ]);
    const entry = await unread();
    const { recordLogEntry } = await import('@/lib/inbox');
    const r = await recordLogEntry(entry, 5_000);
    expect(r).toMatchObject({ ok: true, entry: { status: 'duplicate', txId: 'hand-1' } });
    expect(rows().map((t) => t.id)).toEqual(['hand-1']);
  });

  it('a notice that is no payment at all is left for a row by hand', async () => {
    const { recordLogEntry } = await import('@/lib/inbox');
    const entry: InboxLogEntry = {
      id: 'm1ffff-0000ffff',
      at: arrived,
      raw: '[Web발신] (광고) 현대카드 이벤트',
      status: 'skipped',
      reason: 'ad',
      summary: '(광고) 현대카드 이벤트',
    };
    put(KEYS.inboxLog, [entry]);
    const r = await recordLogEntry(entry, 5_000);
    expect(r).toEqual({ ok: false, reason: 'not-payment' });
    expect(rows()).toEqual([]);
    expect(log()).toEqual([entry]);
  });
});

// ── C16: the ledger a new card goes to ──────────────────────────

describe('linkCard — a card added from a notice', () => {
  const hyundai = { issuer: '현대카드', last4: '5678' };
  const pendingRow = (id: string): Transaction => ({
    id: `ntf-${id}`,
    date: '2026-11-08T05:23:00.000Z',
    amount: -32_000,
    cat: 'food',
    merchant: '원할머니보쌈',
    acc: 'card',
    scope: 'personal',
    source: 'notification',
  });
  const entry = (id: string): InboxLogEntry => ({
    id,
    at: '2026-11-08T05:24:00.000Z',
    raw: 'x',
    status: 'added',
    summary: 'x',
    txId: `ntf-${id}`,
    card: hyundai,
  });

  it('is personal unless 사업 is picked', async () => {
    put(KEYS.transactions, [pendingRow('a')]);
    put(KEYS.inboxLog, [entry('a')]);
    const { linkCard } = await import('@/lib/inbox');
    const r = linkCard(hyundai, 'new');
    expect(r.created).toBe(true);
    expect(read<Account[]>(KEYS.accounts).find((a) => a.id === r.id)?.scope).toBe('personal');
    expect(rows()[0]).toMatchObject({ acc: r.id, scope: 'personal', cat: 'food' });
  });

  it('picked 사업: the account and its waiting rows go to the business ledger', async () => {
    put(KEYS.transactions, [pendingRow('a')]);
    put(KEYS.inboxLog, [entry('a')]);
    const { linkCard } = await import('@/lib/inbox');
    const r = linkCard(hyundai, 'new', { scope: 'business' });
    expect(read<Account[]>(KEYS.accounts).find((a) => a.id === r.id)?.scope).toBe('business');
    const moved = rows()[0];
    expect(moved).toMatchObject({ acc: r.id, scope: 'business' });
    expect(moved.cat.startsWith('biz_')).toBe(true);
  });
});

// ── Notes carried over from the earlier integration ─────────────

describe('inbox — integration notes', () => {
  it('a foreign charge is priced at the rate fetched for it, not the stale cached one', async () => {
    put('asset/quotes-cache/v1', {
      'yahoo:USDKRW=X': {
        price: 1300,
        change: 0,
        currency: 'KRW',
        name: 'USD/KRW',
        ts: Date.now() - 25 * 3_600_000,
      },
    });
    queueOf(KEY).push({
      id: 'm1aaaa-0000aaaa',
      text: '[Web발신]\n신한카드(1234)해외승인 홍*동 USD 12.50 11/08 14:23 AMAZON.COM',
      at: '2026-11-08T05:24:00.000Z',
    });
    const s = await sync();
    expect(s?.rows[0]).toMatchObject({ amount: -18_125, fxAmount: 12.5, fxCurrency: 'USD' });
  });

  it('the card notice of a 정기결제 settles its day as it comes in, not at the next launch', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 1, 12, 0));
    const since = new Date(2026, 10, 14).toISOString();
    put(KEYS.recurring, [
      {
        id: 'r1',
        name: '넷플릭스',
        emoji: '',
        amount: 17_000,
        day: 1,
        cat: 'subs',
        scope: 'personal',
        acc: 'card',
        mode: 'card',
        postedThrough: since,
      },
    ]);
    queueOf(KEY).push({
      id: 'm1aaaa-0000aaaa',
      text: notice('17,000', '11:00', '넷플릭스').replace('11/08', '12/01'),
      at: new Date(2026, 11, 1, 11, 1).toISOString(),
    });
    const s = await sync();
    expect(s?.added).toBe(1);
    const item = read<Array<{ id: string; postedThrough?: string }>>(KEYS.recurring)[0];
    expect(item.postedThrough).toBe(new Date(2026, 11, 1, 9, 0).toISOString());
    // Nothing posted for it: the notice is the charge.
    expect(rows().map((t) => t.id)).toEqual(['ntf-m1aaaa-0000aaaa']);
  });

  it('항상 이렇게 replaces only this ledger’s rule for the shop', async () => {
    const row: Transaction = {
      id: 'ntf-a',
      date: '2026-11-08T05:23:00.000Z',
      amount: -6_500,
      cat: 'food',
      merchant: '스타벅스',
      acc: 'card',
      scope: 'personal',
      source: 'notification',
    };
    put(KEYS.transactions, [row]);
    put(KEYS.categoryRules, [
      { id: 'r-old', match: '스타벅스', cat: 'food', scope: 'personal' },
      { id: 'r-biz', match: '스타벅스', cat: 'biz_meal', scope: 'business' },
    ]);
    const { recategorize } = await import('@/lib/inbox');
    const undo = recategorize('ntf-a', 'cafe', true);
    const rules = read<Array<{ id: string; match: string; cat: string; scope?: string }>>(
      KEYS.categoryRules,
    );
    expect(rules.map((r) => [r.cat, r.scope])).toEqual([
      ['cafe', 'personal'],
      ['biz_meal', 'business'],
    ]);
    expect(rules[0]).toMatchObject({ match: '스타벅스', exact: true });
    undo?.();
    expect(read<unknown[]>(KEYS.categoryRules)).toHaveLength(2);
    expect(rows()[0].cat).toBe('food');
  });

  it('사업 대납 files the row the way my business rules file the shop', async () => {
    put(KEYS.transactions, [
      {
        id: 'ntf-a',
        date: '2026-11-08T05:23:00.000Z',
        amount: -23_000,
        cat: 'shopping',
        merchant: '쿠팡',
        acc: 'card',
        scope: 'personal',
        source: 'notification',
      },
    ]);
    put(KEYS.categoryRules, [{ id: 'r1', match: '쿠팡', cat: 'biz_packaging', scope: 'business' }]);
    const { fileAsBusiness } = await import('@/lib/inbox');
    expect(fileAsBusiness('ntf-a')).not.toBeNull();
    expect(rows()[0]).toMatchObject({ scope: 'business', cat: 'biz_packaging', reimburse: 'due' });
  });

  it('the preview files a business card’s 승인취소 against its cost, not as 매출', async () => {
    put(KEYS.accounts, [
      bank,
      { ...shinhan, id: 'biz', name: '사업 카드', last4: '9999', scope: 'business' },
    ]);
    put(KEYS.categoryRules, [{ id: 'r1', match: '쿠팡', cat: 'biz_packaging', scope: 'business' }]);
    const { previewNotification } = await import('@/lib/inbox');
    const p = previewNotification(
      '[Web발신]\n신한카드(9999)승인취소 홍*동 23,000원 11/08 14:23 쿠팡',
    );
    expect(p.account?.id).toBe('biz');
    expect(p.cat).toBe('biz_packaging');
  });
});
