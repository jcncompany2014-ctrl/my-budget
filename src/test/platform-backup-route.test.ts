import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE, GET, PUT } from '@/app/api/backup/route';
import { encodingOf, looksLikeBackup } from '@/lib/server/backup-store';

const KEY = 'RouteKey_0123456789abcdefghijklmn';
const BASE = 'http://localhost/api/backup';

async function gzip(text: string): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const put = (body: BodyInit, headers: Record<string, string> = {}, device = 'phone01') =>
  PUT(
    new NextRequest(`${BASE}?day=2026-12-09&device=${device}`, {
      method: 'PUT',
      headers: { 'x-inbox-key': KEY, ...headers },
      body,
    }),
  );
const get = (query = '') =>
  GET(new NextRequest(`${BASE}${query}`, { headers: { 'x-inbox-key': KEY } }));

const file = JSON.stringify({ version: 6, transactions: [{ id: 'a' }], accounts: [] });

describe('/api/backup keeps a file exactly as it was sent', () => {
  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    await DELETE(new NextRequest(BASE, { method: 'DELETE', headers: { 'x-inbox-key': KEY } }));
  });

  it('a gzip upload is stored as is and served back with its encoding', async () => {
    const gz = await gzip(file);
    const saved = await put(gz, { 'x-backup-encoding': 'gzip' });
    expect(saved.status).toBe(200);
    expect((await saved.json()).size).toBe(gz.byteLength);

    const r = await get();
    expect(r.headers.get('x-backup-encoding')).toBe('gzip');
    expect(r.headers.get('content-type')).toBe('application/gzip');
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(gz);
  });

  it('a plain JSON upload is served back as JSON', async () => {
    expect((await put(file, { 'Content-Type': 'application/json' })).status).toBe(200);
    const r = await get();
    expect(r.headers.get('x-backup-encoding')).toBeNull();
    expect(await r.text()).toBe(file);
  });

  it('refuses what is not a backup', async () => {
    expect(
      (await put(new TextEncoder().encode(file), { 'x-backup-encoding': 'gzip' })).status,
    ).toBe(400);
    expect((await put(await gzip('null'), { 'x-backup-encoding': 'gzip' })).status).toBe(400);
    expect((await put('[1,2]')).status).toBe(400);
    const listed = await (await get('?list=1')).json();
    expect(listed.backups).toEqual([]);
  });

  it('the app restores what it uploaded, gzip or not', async () => {
    vi.resetModules();
    window.localStorage.setItem('asset/inbox-key/v1', JSON.stringify(KEY));
    window.localStorage.setItem(
      'asset/transactions/v2',
      JSON.stringify([
        { id: 'r1', date: '2026-12-01', amount: -1, cat: 'food', merchant: 'x', acc: 'a' },
      ]),
    );
    // The app's fetch, answered by the route itself.
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const req = new NextRequest(new URL(url, 'http://localhost'), init as never);
      if (req.method === 'PUT') return PUT(req);
      return GET(req);
    });
    const { syncServerBackup, fetchServerBackup } = await import('@/lib/server-backup');
    expect(await syncServerBackup()).toBe('saved');
    const got = await fetchServerBackup(KEY);
    expect(got.ok && got.data?.transactions.map((t) => t.id)).toEqual(['r1']);
    const listed = await (await get('?list=1')).json();
    expect(listed.backups).toHaveLength(1);
  });
});

describe('backup-store helpers', () => {
  it('tells gzip from JSON by the recorded type or the first bytes', async () => {
    const gz = await gzip(file);
    expect(encodingOf('application/gzip', new Uint8Array([0x7b]))).toBe('gzip');
    expect(encodingOf('application/json', gz)).toBe('gzip');
    expect(encodingOf('application/json', new TextEncoder().encode(file))).toBe('json');
    expect(await looksLikeBackup(gz, 'gzip')).toBe(true);
    expect(await looksLikeBackup(new TextEncoder().encode(file), 'json')).toBe(true);
    expect(await looksLikeBackup(new Uint8Array([0x1f, 0x8b, 0, 0]), 'gzip')).toBe(false);
  });
});
