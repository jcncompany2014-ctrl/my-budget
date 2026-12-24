import { del, get, list, put } from '@vercel/blob';
import type { AlertDay } from '@/lib/alert-day';
import type { PushTarget } from '@/lib/server/web-push';

/**
 * What the morning run needs, one small file per address (`push/{box}.json`):
 * the phones to notify and what to say on which day. The app works the days
 * out and replaces them whenever something changes, so nothing here reads the
 * ledger.
 */

export type PushDevice = PushTarget & { device: string };

export type PushRecord = {
  v: 1;
  devices: PushDevice[];
  plan: AlertDay[];
  /** The day the app last sent it ('YYYY-MM-DD'): the ledger the plan was read from. */
  planDay?: string;
  /** The last day that was sent ('YYYY-MM-DD'): a run repeated that day sends nothing. */
  sentDay?: string;
};

/** 'YYYY-MM-DD' in Seoul, wherever the server is. */
export const seoulDay = (now: Date) =>
  new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);

export type PushStore = {
  read(box: string): Promise<PushRecord | null>;
  write(box: string, record: PushRecord): Promise<void>;
  remove(box: string): Promise<void>;
  boxes(): Promise<string[]>;
};

const PREFIX = 'push/';
const path = (box: string) => `${PREFIX}${box}.json`;
const boxOf = (pathname: string) => pathname.slice(PREFIX.length, -'.json'.length);

function recordOf(text: string): PushRecord | null {
  try {
    const r = JSON.parse(text) as Partial<PushRecord> | null;
    return r && r.v === 1 && Array.isArray(r.devices) && Array.isArray(r.plan)
      ? (r as PushRecord)
      : null;
  } catch {
    return null;
  }
}

const blobStore: PushStore = {
  async read(box) {
    // From storage, not a cached copy: the file is replaced all day.
    const r = await get(path(box), { access: 'private', useCache: false });
    if (!r || r.statusCode !== 200) return null;
    return recordOf(await new Response(r.stream).text());
  },
  async write(box, record) {
    await put(path(box), JSON.stringify(record), {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
    });
  },
  async remove(box) {
    await del(path(box));
  },
  async boxes() {
    const { blobs } = await list({ prefix: PREFIX, limit: 100 });
    return blobs.filter((b) => b.pathname.endsWith('.json')).map((b) => boxOf(b.pathname));
  },
};

// Dev-only fallback, like the backups'.
const mem = ((globalThis as { __pushFiles?: Map<string, string> }).__pushFiles ??= new Map());
const memoryStore: PushStore = {
  async read(box) {
    const text = mem.get(box);
    return text === undefined ? null : recordOf(text);
  },
  async write(box, record) {
    mem.set(box, JSON.stringify(record));
  },
  async remove(box) {
    mem.delete(box);
  },
  async boxes() {
    return [...mem.keys()];
  },
};

/** Where the plans live, or null when this deployment has no storage. */
export function pushStore(): PushStore | null {
  if (process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID) return blobStore;
  return process.env.NODE_ENV === 'production' ? null : memoryStore;
}
