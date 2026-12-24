import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVER_BACKUP_KEY } from '@/lib/backup';
import { SERVER_WATCHED } from '@/lib/persisted-keys';
import { type BackupMeta, newerElsewhere } from '@/lib/server/backup-store';
import { KEYS } from '@/lib/storage-keys';
import type { Transaction } from '@/lib/types';

const meta = (device: string, at: string): BackupMeta => ({
  id: `2026-11-17.${device}`,
  day: '2026-11-17',
  device,
  size: 1,
  at,
});

describe('newerElsewhere — may this device save over what the server holds?', () => {
  it('nothing stored, or only its own files: yes', () => {
    expect(newerElsewhere([], 'phone01')).toBe(false);
    expect(newerElsewhere([meta('phone01', '2026-11-17T01:00:00.000Z')], 'phone01')).toBe(false);
  });

  it('another device stored something it has never saved after: no', () => {
    expect(newerElsewhere([meta('oldtab1', '2026-11-17T01:00:00.000Z')], 'phone01')).toBe(true);
    expect(
      newerElsewhere(
        [meta('phone01', '2026-11-16T01:00:00.000Z'), meta('oldtab1', '2026-11-17T01:00:00.000Z')],
        'phone01',
      ),
    ).toBe(true);
  });

  it('its own save is the newest: yes — the other copy is the stale one', () => {
    const files = [
      meta('oldtab1', '2026-11-16T01:00:00.000Z'),
      meta('phone01', '2026-11-17T01:00:00.000Z'),
    ];
    expect(newerElsewhere(files, 'phone01')).toBe(false);
    expect(newerElsewhere(files, 'oldtab1')).toBe(true);
  });
});

const KEY = 'TestKey_0123456789abcdefghijklmnop';
const row = (id: string): Transaction => ({
  id,
  date: new Date(2026, 10, 1, 12).toISOString(),
  amount: -1_000,
  cat: 'food',
  merchant: id,
  acc: 'a-default',
  scope: 'personal',
});
const put = (key: string, value: unknown) =>
  window.localStorage.setItem(key, JSON.stringify(value));
const state = () => JSON.parse(window.localStorage.getItem(SERVER_BACKUP_KEY) ?? '{}');

/** What the route would have received, as text — gzip bodies opened. */
async function textOf(body: unknown, headers: Record<string, string>): Promise<string> {
  if (typeof body === 'string') return body;
  const bytes = body as Uint8Array<ArrayBuffer>;
  if (headers['x-backup-encoding'] !== 'gzip') return new TextDecoder().decode(bytes);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

type Call = {
  url: string;
  headers: Record<string, string>;
  body: string;
  raw: unknown;
  keepalive?: boolean;
};
let calls: Call[];
let respond: (call: Call) => { status: number } | Promise<{ status: number }>;

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (
        url: string,
        init: { headers: Record<string, string>; body: unknown; keepalive?: boolean },
      ) => {
        const call = {
          url,
          headers: init.headers,
          body: await textOf(init.body, init.headers),
          raw: init.body,
          keepalive: init.keepalive,
        };
        calls.push(call);
        const { status } = await respond(call);
        return { ok: status < 300, status, json: async () => ({}) };
      },
    ),
  );
}

describe('syncServerBackup', () => {
  beforeEach(() => {
    vi.resetModules();
    calls = [];
    respond = () => ({ status: 200 });
    stubFetch();
    put(KEYS.inboxKey, KEY);
    put(KEYS.transactions, [row('a')]);
  });

  it('files the ledger under the address without putting the address inside it', async () => {
    const { syncServerBackup } = await import('@/lib/server-backup');
    expect(await syncServerBackup()).toBe('saved');
    expect(calls).toHaveLength(1);
    expect(calls[0].headers['x-inbox-key']).toBe(KEY);
    expect(calls[0].url).not.toContain(KEY);
    expect(calls[0].body).not.toContain(KEY);
    expect(JSON.parse(calls[0].body).transactions).toHaveLength(1);
    // Unchanged since: nothing is sent again.
    expect(await syncServerBackup({ force: true })).toBe('current');
    expect(calls).toHaveLength(1);
  });

  it('a newer backup from another copy holds this one until the user picks', async () => {
    respond = (c) => ({ status: c.headers['x-backup-force'] === '1' ? 200 : 409 });
    const { syncServerBackup, claimServerBackup } = await import('@/lib/server-backup');
    expect(await syncServerBackup({ force: true })).toBe('held');
    expect(state().held).toBe(true);
    // Held: not even attempted again.
    expect(await syncServerBackup({ force: true })).toBe('held');
    expect(calls).toHaveLength(1);

    expect(await claimServerBackup()).toBe('saved');
    expect(calls[1].headers['x-backup-force']).toBe('1');
    expect(state()).toMatchObject({ lastAt: expect.any(String) });
    expect(state().held).toBeUndefined();
    expect(state().claim).toBeUndefined();
  });

  it('a forced call made while an upload is under way looks again once it ends', async () => {
    let release: () => void = () => {};
    respond = () =>
      calls.length === 1
        ? new Promise((r) => {
            release = () => r({ status: 200 });
          })
        : { status: 200 };
    const { syncServerBackup } = await import('@/lib/server-backup');
    const { writeStorageValue } = await import('@/lib/store-factory');
    const first = syncServerBackup();
    // Rows imported while that upload — built without them — is still on its way.
    writeStorageValue(KEYS.transactions, [row('b'), row('a')]);
    const forced = syncServerBackup({ force: true });
    // (The body is compressed before it is sent.)
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    release();
    expect(await first).toBe('saved');
    expect(await forced).toBe('saved');
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[1].body).transactions).toHaveLength(2);
  });

  it('failures are spaced out, and a backup the server can never take stops blocking', async () => {
    respond = () => ({ status: 502 });
    const { syncServerBackup } = await import('@/lib/server-backup');
    expect(await syncServerBackup({ force: true })).toBe('failed');
    // Straight away again: no second request.
    expect(await syncServerBackup({ force: true })).toBe('failed');
    expect(calls).toHaveLength(1);
    expect(state()).toMatchObject({ fails: 1, lastError: 'http-502' });

    vi.resetModules();
    window.localStorage.removeItem(SERVER_BACKUP_KEY);
    respond = () => ({ status: 413 });
    const again = await import('@/lib/server-backup');
    expect(await again.syncServerBackup({ force: true })).toBe('refused');
  });

  it('what was saved under one address says nothing about another', async () => {
    const { syncServerBackup } = await import('@/lib/server-backup');
    expect(await syncServerBackup()).toBe('saved');
    const device = state().device;
    put(KEYS.inboxKey, 'OtherKey_0123456789abcdefghijklmno');
    // Same ledger, new address: it has no backup yet, so this is not "current".
    expect(await syncServerBackup()).toBe('saved');
    expect(calls).toHaveLength(2);
    expect(calls[1].headers['x-inbox-key']).toBe('OtherKey_0123456789abcdefghijklmno');
    expect(state().device).toBe(device);
  });

  it('after an upload, nothing written means nothing read: the ledger is not even looked at', async () => {
    const { syncServerBackup } = await import('@/lib/server-backup');
    expect(await syncServerBackup()).toBe('saved');
    const getItem = vi.spyOn(window.localStorage, 'getItem');
    expect(await syncServerBackup({ force: true })).toBe('current');
    const watchedReads = getItem.mock.calls.filter(
      ([k]) => SERVER_WATCHED.includes(k) && k !== KEYS.inboxKey,
    );
    expect(watchedReads).toEqual([]);

    // A write through the store is seen, read and sent.
    const { writeStorageValue } = await import('@/lib/store-factory');
    writeStorageValue(KEYS.transactions, [row('b'), row('a')]);
    expect(await syncServerBackup({ force: true })).toBe('saved');
    expect(JSON.parse(calls[1].body).transactions).toHaveLength(2);
  });

  it('after a relaunch the stored print is compared once: an unchanged ledger is not sent again', async () => {
    const first = await import('@/lib/server-backup');
    expect(await first.syncServerBackup()).toBe('saved');
    vi.resetModules();
    const relaunched = await import('@/lib/server-backup');
    expect(await relaunched.syncServerBackup({ force: true })).toBe('current');
    expect(calls).toHaveLength(1);
  });

  it('sends gzip with its header where the browser can, and plain JSON where it cannot', async () => {
    const { syncServerBackup } = await import('@/lib/server-backup');
    expect(await syncServerBackup()).toBe('saved');
    expect(calls[0].headers['x-backup-encoding']).toBe('gzip');
    expect(calls[0].raw).toBeInstanceOf(Uint8Array);
    expect((calls[0].raw as Uint8Array)[0]).toBe(0x1f);

    vi.resetModules();
    vi.stubGlobal('CompressionStream', undefined);
    window.localStorage.removeItem(SERVER_BACKUP_KEY);
    const plain = await import('@/lib/server-backup');
    expect(await plain.syncServerBackup()).toBe('saved');
    expect(calls[1].headers['x-backup-encoding']).toBeUndefined();
    expect(typeof calls[1].raw).toBe('string');
    const sameFile = (body: string) => ({ ...JSON.parse(body), exportedAt: '' });
    expect(sameFile(calls[1].body)).toEqual(sameFile(calls[0].body));
  });

  it('going to the background sends what changed, at most once every two minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 9, 12, 0, 0));
    const { syncServerBackup } = await import('@/lib/server-backup');
    const { writeStorageValue } = await import('@/lib/store-factory');
    expect(await syncServerBackup()).toBe('saved');

    // Changed a minute later, then the app is left: it goes despite the two-minute batching…
    vi.setSystemTime(new Date(2026, 11, 9, 12, 1, 0));
    writeStorageValue(KEYS.transactions, [row('b'), row('a')]);
    expect(await syncServerBackup()).toBe('current');
    expect(await syncServerBackup({ background: true })).toBe('saved');
    // …small enough to outlive the page.
    expect(calls[1].keepalive).toBe(true);

    // …but leaving again straight after does not upload again.
    vi.setSystemTime(new Date(2026, 11, 9, 12, 1, 30));
    writeStorageValue(KEYS.transactions, [row('c'), row('b'), row('a')]);
    expect(await syncServerBackup({ background: true })).toBe('current');
    expect(calls).toHaveLength(2);
    vi.setSystemTime(new Date(2026, 11, 9, 12, 3, 1));
    expect(await syncServerBackup({ background: true })).toBe('saved');
    expect(calls).toHaveLength(3);
  });

  it('a recent server backup stands in for the local copy, which is removed to free the quota', async () => {
    window.localStorage.setItem('asset/auto-backup/v1', '{"version":6}');
    window.localStorage.setItem('asset/auto-backup-meta/v1', new Date().toISOString());
    const { syncServerBackup, serverBackupActive } = await import('@/lib/server-backup');
    const { ensureAutoBackup, lastAutoBackupAt } = await import('@/lib/auto-backup');
    expect(serverBackupActive()).toBe(false);
    ensureAutoBackup();
    expect(window.localStorage.getItem('asset/auto-backup/v1')).not.toBeNull();

    expect(await syncServerBackup()).toBe('saved');
    expect(serverBackupActive()).toBe(true);
    // Under a week old it stays: it may be the copy from before an update.
    ensureAutoBackup();
    expect(window.localStorage.getItem('asset/auto-backup/v1')).not.toBeNull();
    window.localStorage.setItem(
      'asset/auto-backup-meta/v1',
      new Date(Date.now() - 8 * 86_400_000).toISOString(),
    );
    ensureAutoBackup();
    expect(window.localStorage.getItem('asset/auto-backup/v1')).toBeNull();
    expect(lastAutoBackupAt()).toBeNull();

    // Three days without a server save: the weekly local copy comes back.
    expect(serverBackupActive(Date.now() + 3 * 86_400_000 + 1)).toBe(false);
  });
});

describe('the backup file, spliced from the stored text', () => {
  beforeEach(() => vi.resetModules());

  it('is the same document exportAll() gives, without the address', async () => {
    put(KEYS.inboxKey, KEY);
    put(KEYS.transactions, [row('a'), row('b')]);
    put(KEYS.accounts, [{ id: 'x', name: '국민', balance: 1 }]);
    put(KEYS.budgets, { food: { limit: 500_000 } });
    put(KEYS.principles, { investTarget: 7_000_000 });
    window.localStorage.setItem(KEYS.mode, 'business'); // stored raw, not JSON
    window.localStorage.setItem(KEYS.events, '{broken'); // not JSON either
    const { backupDocument } = await import('@/lib/server-backup');
    const { exportAll } = await import('@/lib/backup');
    const at = '2026-12-09T00:00:00.000Z';
    const doc = JSON.parse(backupDocument({ exportedAt: at }).text);
    const expected = { ...exportAll(), exportedAt: at } as Record<string, unknown>;
    delete expected.inboxKey;
    expect(doc).toEqual(expected);
    // Kept as plain text, it travels as a string — a restore writes it back as one.
    expect(doc.mode).toBe('business');
    expect(doc.events).toEqual([]);
    // The local copy keeps the address, as a file backup does.
    expect(JSON.parse(backupDocument({ withInboxKey: true }).text).inboxKey).toBe(KEY);
  });

  it('a ledger nothing was entered into is blank, and is never uploaded', async () => {
    const { backupDocument } = await import('@/lib/server-backup');
    put(KEYS.accounts, [{ id: 'a-default' }, { id: 'b-default' }]);
    expect(backupDocument().blank).toBe(true);
    put(KEYS.transactions, [row('a')]);
    expect(backupDocument().blank).toBe(false);
  });

  it('gzip round trip, and the fallbacks where the streams are missing', async () => {
    const { gzipText, gunzipText, isGzip } = await import('@/lib/server-backup');
    const text = JSON.stringify({ transactions: [row('가맹점')] });
    const gz = await gzipText(text);
    expect(gz && isGzip(gz)).toBe(true);
    expect(await gunzipText(gz as Uint8Array<ArrayBuffer>)).toBe(text);

    vi.stubGlobal('CompressionStream', undefined);
    vi.stubGlobal('DecompressionStream', undefined);
    expect(await gzipText(text)).toBeNull();
    expect(await gunzipText(gz as Uint8Array<ArrayBuffer>)).toBeNull();
  });
});

describe('fetchServerBackup', () => {
  const file = { version: 6, transactions: [row('a')], accounts: [], recurring: [], goals: [] };

  beforeEach(() => vi.resetModules());

  const serve = (body: BodyInit | null, headers: Record<string, string> = {}) =>
    vi.stubGlobal('fetch', async () => new Response(body, { headers }));

  it('opens gzip — said by the header or seen in the first bytes — and plain JSON', async () => {
    const { fetchServerBackup, gzipText } = await import('@/lib/server-backup');
    const gz = (await gzipText(JSON.stringify(file))) as Uint8Array<ArrayBuffer>;

    serve(gz, { 'x-backup-encoding': 'gzip' });
    expect(await fetchServerBackup(KEY)).toEqual({ ok: true, data: file });
    serve(gz);
    expect(await fetchServerBackup(KEY)).toEqual({ ok: true, data: file });
    serve(JSON.stringify(file), { 'Content-Type': 'application/json' });
    expect(await fetchServerBackup(KEY)).toEqual({ ok: true, data: file });
    serve('null');
    expect(await fetchServerBackup(KEY)).toEqual({ ok: true, data: null });
  });

  it('a gzip file this browser cannot open is "could not read", not "no backup"', async () => {
    const { fetchServerBackup, gzipText } = await import('@/lib/server-backup');
    const gz = (await gzipText(JSON.stringify(file))) as Uint8Array<ArrayBuffer>;
    vi.stubGlobal('DecompressionStream', undefined);
    serve(gz, { 'x-backup-encoding': 'gzip' });
    expect(await fetchServerBackup(KEY)).toEqual({ ok: false });
  });
});
