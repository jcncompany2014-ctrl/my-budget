import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEYS } from '@/lib/storage-keys';
import type { Account } from '@/lib/types';

const KEY = 'TestKey_0123456789abcdefghijklmnop';
const card: Account = {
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
const notice = (amount: string, hhmm: string) =>
  `[Web발신]\n신한카드(1234)승인 홍*동 ${amount}원(일시불)11/08 ${hhmm} GS25 역삼점`;
const queued = (id: string, text: string, at: string) => ({ id, text, at });

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
let calls: Call[];
let queue: Array<{ id: string; text: string; at: string }>;
let inboxStatusCode: number;

const put = (key: string, value: unknown) =>
  window.localStorage.setItem(key, JSON.stringify(value));
const read = <T>(key: string): T => JSON.parse(window.localStorage.getItem(key) ?? 'null') as T;
const acked = () =>
  calls
    .filter((c) => c.method === 'DELETE' && c.url.startsWith('/api/inbox'))
    .flatMap((c) => (JSON.parse(c.body ?? '{}') as { ids: string[] }).ids);

beforeEach(() => {
  vi.resetModules();
  calls = [];
  queue = [];
  inboxStatusCode = 200;
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (
        url: string,
        init: { method?: string; headers?: Record<string, string>; body?: string } = {},
      ) => {
        const call = {
          url,
          method: init.method ?? 'GET',
          headers: init.headers ?? {},
          body: init.body,
        };
        calls.push(call);
        const json = (body: unknown, status = 200) => ({
          ok: status < 300,
          status,
          json: async () => body,
          text: async () => JSON.stringify(body),
        });
        if (url.startsWith('/api/inbox') && call.method === 'GET') {
          return json({ items: queue }, inboxStatusCode);
        }
        return json({ ok: true });
      },
    ),
  );
  put(KEYS.inboxKey, KEY);
  put(KEYS.accounts, [bank, card]);
  put(KEYS.transactions, []);
});

// A pull acknowledges in the background; let it finish inside its own test so
// its requests never land in the next test's log.
afterEach(async () => {
  const { settled } = await import('@/lib/inbox');
  await settled();
});

describe('syncInbox — paused', () => {
  it('does not even ask the server while paused', async () => {
    put(KEYS.inboxPaused, true);
    queue = [queued('m1aaaa-0000aaaa', notice('12,500', '14:23'), '2026-11-08T05:24:00.000Z')];
    const { syncInbox } = await import('@/lib/inbox');
    expect(await syncInbox({ force: true })).toBeNull();
    expect(calls).toEqual([]);
    expect(read<unknown[]>(KEYS.transactions)).toEqual([]);
  });

  it('an address being replaced is drained anyway', async () => {
    put(KEYS.inboxPaused, true);
    queue = [queued('m1aaaa-0000aaaa', notice('12,500', '14:23'), '2026-11-08T05:24:00.000Z')];
    const { syncInbox } = await import('@/lib/inbox');
    const s = await syncInbox({ drain: true });
    expect(s?.added).toBe(1);
    expect(s?.rows.map((t) => t.id)).toEqual(['ntf-m1aaaa-0000aaaa']);
    // Drained means taken off the server too, before the call returns.
    expect(acked()).toEqual(['m1aaaa-0000aaaa']);
  });
});

describe('syncInbox — what it takes off the server', () => {
  it('only notices this device accounts for, never ones merely skipped as seen', async () => {
    // Seen before — but its row is gone (an older ledger was restored) and the log has no entry.
    put(KEYS.inboxSeen, ['m0zzzz-0000zzzz']);
    queue = [
      queued('m0zzzz-0000zzzz', notice('9,000', '09:00'), '2026-11-08T00:01:00.000Z'),
      queued('m1aaaa-0000aaaa', notice('12,500', '14:23'), '2026-11-08T05:24:00.000Z'),
    ];
    const { syncInbox } = await import('@/lib/inbox');
    await syncInbox({ drain: true });
    expect(acked()).toEqual(['m1aaaa-0000aaaa']);
  });

  it('a notice whose row exists is taken off even when seen', async () => {
    put(KEYS.inboxSeen, ['m0zzzz-0000zzzz']);
    put(KEYS.transactions, [
      {
        id: 'ntf-m0zzzz-0000zzzz',
        date: '2026-11-08T00:00:00.000Z',
        amount: -9_000,
        cat: 'etc',
        merchant: 'GS25 역삼점',
        acc: 'card',
        scope: 'personal',
        source: 'notification',
      },
    ]);
    queue = [queued('m0zzzz-0000zzzz', notice('9,000', '09:00'), '2026-11-08T00:01:00.000Z')];
    const { syncInbox } = await import('@/lib/inbox');
    await syncInbox({ drain: true });
    expect(acked()).toEqual(['m0zzzz-0000zzzz']);
  });
});

describe('syncInbox — the status capture health reads', () => {
  it('remembers the newest notice, and clears an earlier failure', async () => {
    put(KEYS.inboxStatus, { lastError: 'network', errorSince: '2026-11-08T00:00:00.000Z' });
    queue = [
      queued('m1aaaa-0000aaaa', notice('12,500', '14:23'), '2026-11-08T05:24:00.000Z'),
      queued('m1bbbb-0000bbbb', notice('3,000', '14:40'), '2026-11-08T05:41:00.000Z'),
    ];
    const { syncInbox } = await import('@/lib/inbox');
    await syncInbox({ force: true });
    const status = read<Record<string, unknown>>(KEYS.inboxStatus);
    expect(status.lastImportAt).toBe('2026-11-08T05:41:00.000Z');
    expect(status.lastError).toBeUndefined();
    expect(status.errorSince).toBeUndefined();
    expect(status.lastSyncAt).toEqual(expect.any(String));
  });

  it('a failing pull records why and since when — and keeps that start time', async () => {
    inboxStatusCode = 401;
    const { syncInbox } = await import('@/lib/inbox');
    expect(await syncInbox({ force: true })).toBeNull();
    const first = read<Record<string, string>>(KEYS.inboxStatus);
    expect(first.lastError).toBe('http-401');
    expect(first.errorSince).toEqual(expect.any(String));
    inboxStatusCode = 502;
    await syncInbox({ force: true });
    const second = read<Record<string, string>>(KEYS.inboxStatus);
    expect(second.lastError).toBe('http-502');
    expect(second.errorSince).toBe(first.errorSince);
  });
});

describe('rotateAddress — 주소 재발급', () => {
  it('drains, retires the old address, then switches — and forgets old backups once saved', async () => {
    queue = [queued('m1aaaa-0000aaaa', notice('12,500', '14:23'), '2026-11-08T05:24:00.000Z')];
    const { rotateAddress } = await import('@/lib/inbox');
    const r = await rotateAddress();
    expect(r.ok).toBe(true);
    const next = read<string>(KEYS.inboxKey);
    expect(next).not.toBe(KEY);
    const steps = calls
      .filter((c) => !c.url.startsWith('/api/inbox?status'))
      .map(
        (c) =>
          `${c.method} ${c.url.split('?')[0]}${c.url.includes('retire=1') ? '?retire=1' : ''} ${c.headers['x-inbox-key'] === KEY ? 'old' : c.headers['x-inbox-key'] === next ? 'new' : '-'}`,
      );
    expect(steps).toEqual([
      'GET /api/inbox old',
      'PUT /api/backup old',
      'DELETE /api/inbox old',
      'POST /api/inbox?retire=1 old',
      'PUT /api/backup new',
      'DELETE /api/backup old',
    ]);
  });

  it('nothing changes when the old queue could not be drained', async () => {
    inboxStatusCode = 502;
    const { rotateAddress } = await import('@/lib/inbox');
    expect(await rotateAddress()).toEqual({ ok: false, reason: 'drain' });
    expect(read<string>(KEYS.inboxKey)).toBe(KEY);
    expect(calls.some((c) => c.url.includes('retire'))).toBe(false);
  });
});

describe('describeSync', () => {
  it('says nothing about notices that were only skipped or already recorded', async () => {
    const { describeSync } = await import('@/lib/inbox');
    const none = {
      added: 0,
      cancelled: 0,
      refunds: 0,
      duplicates: 0,
      unparsed: 0,
      skipped: 0,
      bills: 0,
      linked: [],
      asks: 0,
      rows: [],
    };
    expect(describeSync({ ...none, skipped: 3 })).toBeNull();
    expect(describeSync({ ...none, duplicates: 2 })).toBeNull();
    expect(describeSync({ ...none, added: 2, duplicates: 1 })).toBe('카드 알림 2건 기록');
    expect(describeSync({ ...none, bills: 1, skipped: 1 })).toBe('카드 알림 결제예정 1건 반영');
  });
});

describe('ignoreCard', () => {
  it('stops asking about the card, and undo asks again', async () => {
    const entry = (id: string, card?: { issuer: string; last4: string }) => ({
      id,
      at: '2026-11-08T05:24:00.000Z',
      raw: 'x',
      status: 'added',
      summary: 'x',
      txId: `ntf-${id}`,
      card,
    });
    const hyundai = { issuer: '현대카드', last4: '5678' };
    put(KEYS.inboxLog, [entry('a', hyundai), entry('b', hyundai), entry('c')]);
    const { ignoreCard, pendingCards } = await import('@/lib/inbox');
    const undo = ignoreCard(hyundai);
    expect(pendingCards(read(KEYS.inboxLog))).toEqual([]);
    expect(read<Array<{ id: string }>>(KEYS.cardIgnore)).toEqual([
      { id: '현대카드|5678', ...hyundai },
    ]);
    undo();
    expect(pendingCards(read(KEYS.inboxLog))[0].entries.map((e) => e.id)).toEqual(['a', 'b']);
    expect(read<unknown[]>(KEYS.cardIgnore)).toEqual([]);
  });
});

describe('syncInbox — 승인취소 and 정기결제', () => {
  const amex: Account = { ...card, id: 'amex', name: '아멕스', bank: '현대카드', last4: '5678' };
  const cost = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    date: '2026-11-08T03:00:00.000Z',
    amount: -4_500,
    cat: 'cafe',
    merchant: 'GS25 역삼점',
    acc: 'card',
    scope: 'personal',
    source: 'notification',
    ...over,
  });
  const cancel = (amount: string, hhmm: string) =>
    `[Web발신]\n신한카드(1234)승인취소 홍*동 ${amount}원(일시불)11/08 ${hhmm} GS25 역삼점`;

  it('a 승인취소 of a settled 대납 says what is owed back, and leaves it as an open row', async () => {
    const leg = { date: '2026-11-08T04:00:00.000Z', cat: 'transfer', merchant: '정산' };
    put(KEYS.transactions, [
      cost('settle-s1-a', {
        ...leg,
        acc: 'bank',
        amount: -4_500,
        scope: 'business',
        transferPairId: 'settle-s1',
        transferTo: 'bank',
        settles: ['c1'],
      }),
      cost('settle-s1-b', {
        ...leg,
        acc: 'bank',
        amount: 4_500,
        transferPairId: 'settle-s1',
        transferTo: 'bank',
      }),
      cost('c1', { cat: 'biz_supplies', scope: 'business', reimburse: 'done' }),
    ]);
    queue = [queued('m1aaaa-0000aaaa', cancel('4,500', '15:10'), '2026-11-08T06:11:00.000Z')];
    const { syncInbox } = await import('@/lib/inbox');
    const s = await syncInbox({ drain: true });
    expect(s?.owedBack).toBe(4_500);
    const { allTransactions } = await import('@/lib/storage');
    const { dueTotal } = await import('@/lib/reimburse');
    expect(allTransactions().some((t) => t.id === 'c1')).toBe(false);
    // Negative: the owner owes the business.
    expect(dueTotal(allTransactions())).toBe(-4_500);
  });

  it('two alike charges cancelled one by one: the second goes in by hand', async () => {
    put(KEYS.transactions, [cost('b', { date: '2026-11-08T03:01:00.000Z' }), cost('a')]);
    queue = [
      queued('m1aaaa-0000aaaa', cancel('4,500', '15:10'), '2026-11-08T06:10:20.000Z'),
      queued('m2bbbb-0000bbbb', cancel('4,500', '15:11'), '2026-11-08T06:11:20.000Z'),
    ];
    const { forceAddLogEntry, syncInbox } = await import('@/lib/inbox');
    await syncInbox({ drain: true });
    const { allTransactions } = await import('@/lib/storage');
    const log = () => read<Array<{ id: string; status: string; raw: string }>>(KEYS.inboxLog);
    const twin = log().find((e) => e.status === 'duplicate');
    if (twin) {
      expect(allTransactions()).toHaveLength(1);
      expect(forceAddLogEntry(twin as never)).toBeTruthy();
      expect(log().find((e) => e.id === twin.id)?.status).toBe('cancelled');
    }
    expect(twin).toBeDefined();
    expect(allTransactions()).toHaveLength(0);
  });

  it('a second card of the same company asks where it belongs instead of joining the business card', async () => {
    put(KEYS.accounts, [
      bank,
      { ...card, id: 'biz', name: '신한 사업자카드', scope: 'business', last4: '1234' },
      amex,
    ]);
    queue = [
      queued(
        'm1aaaa-0000aaaa',
        '[Web발신]\n신한카드(9999)승인 홍*동 12,000원(일시불)11/08 19:20 교촌치킨',
        '2026-11-08T10:21:00.000Z',
      ),
    ];
    const { syncInbox } = await import('@/lib/inbox');
    const s = await syncInbox({ drain: true });
    // On the personal side until it is answered, and asked about by its digits.
    expect(s?.rows.map((t) => t.scope)).toEqual(['personal']);
    expect(s?.rows[0].acc).not.toBe('biz');
    expect(read<Array<{ card?: unknown }>>(KEYS.inboxLog)[0].card).toEqual({
      issuer: '신한카드',
      last4: '9999',
    });
  });

  it('a notice a 정기결제 takes over keeps its entry on the row it became', async () => {
    put(KEYS.accounts, [{ ...bank, cards: [{ issuer: '신한카드', last4: '1234' }] }]);
    put(KEYS.recurring, [
      {
        id: 'gym',
        name: '헬스장',
        amount: 55_000,
        day: 8,
        cat: 'health',
        acc: 'bank',
        scope: 'personal',
        active: true,
        mode: 'post',
        postedThrough: '2026-10-09T00:00:00.000Z',
      },
    ]);
    queue = [
      queued(
        'm1aaaa-0000aaaa',
        '[Web발신]\n신한카드(1234)승인 홍*동 55,000원(일시불)11/08 10:00 헬스장',
        '2026-11-08T01:01:00.000Z',
      ),
    ];
    const { syncInbox } = await import('@/lib/inbox');
    await syncInbox({ drain: true });
    const { allTransactions } = await import('@/lib/storage');
    const ids = allTransactions().map((t) => t.id);
    const [entry] = read<Array<{ txId: string }>>(KEYS.inboxLog);
    expect(ids).toContain(entry.txId);
    expect(entry.txId.startsWith('recur-')).toBe(true);
    // One 헬스장 for November.
    expect(allTransactions().filter((t) => t.date.startsWith('2026-11'))).toHaveLength(1);
  });
});
