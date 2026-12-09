import { BlobNotFoundError, del, get, head, list, put } from '@vercel/blob';

/**
 * Server-side queue between the iPhone Shortcut and the app.
 *
 * The app keeps everything in the browser's localStorage, and an iOS Home
 * Screen web app doesn't share that storage with Safari — so a Shortcut can't
 * "open a URL" to drop a transaction in. Instead it POSTs the notification
 * here, and the app drains the queue whenever it's opened.
 *
 * Backed by a private Vercel Blob store, sized for small quotas: each item is
 * its own blob, plus a flag blob per queue.
 *
 * The flag is raised by the first push nobody has read yet and lowered when
 * the app reads the queue, so
 *  - the app's frequent "anything new?" check is one cheap `head`, and
 *  - the flag's upload time is when the oldest unread notice arrived: a queue
 *    the app has not read for a day makes the Shortcut's reply say so, and the
 *    app can see a queue waiting under an address it does not have.
 * A push costs one `head` of the flag, plus a `put` only when it is missing.
 *
 * An address replaced by a new one is retired: its notices are still queued
 * (nothing is lost), but the Shortcut is told to change its URL. The flag's
 * body carries that too, so the push still costs one `head`.
 */

export type InboxItem = { id: string; text: string; at: string };

export type PushResult = {
  /** When the oldest unread notice arrived (ISO) — set when this was not the first. */
  waitingSince?: string;
  /** The address was replaced by a new one. */
  retired?: boolean;
};

/** A queue with unread notices. */
export type WaitingBox = { box: string; since: string; retired?: boolean };

/** What the flag says without reading the queue: nothing new, new notices, or a retired address. */
export type FlagState = 'none' | 'waiting' | 'retired-idle' | 'retired-waiting';

export type InboxStore = {
  kind: 'blob' | 'memory';
  push(box: string, item: InboxItem): Promise<PushResult>;
  /** Cheap check — may say waiting when the queue has since emptied. */
  peek(box: string): Promise<FlagState>;
  /**
   * Everything queued, oldest first (up to READ_CAP). Lowers the flag; raises
   * it again when more is left than one read returns. `flag` is what a peek
   * just said, saving a lookup.
   */
  read(box: string, flag?: FlagState): Promise<InboxItem[]>;
  ack(box: string, ids: string[]): Promise<void>;
  /** Every queue with unread notices — one listing. */
  waiting(): Promise<WaitingBox[]>;
  /** Mark an address replaced (or, on taking it back, in use again). */
  retire(box: string, on: boolean): Promise<void>;
};

/** Items per listing page, and in all per read. */
export const PAGE = 200;
export const READ_CAP = 1000;

const itemPath = (box: string, id: string) => `inbox/${box}/${id}.json`;
const FLAG_PREFIX = 'inbox-flag/';
const flagPath = (box: string) => `${FLAG_PREFIX}${box}`;
const RETIRED_PREFIX = 'inbox-retired/';
const retiredPath = (box: string) => `${RETIRED_PREFIX}${box}`;

/**
 * Flag bodies, told apart by their size (a `head` and a listing both give it):
 * unread notices; a retired address with none; a retired address with some.
 */
const FLAG_WAITING = '1';
const FLAG_RETIRED_IDLE = 'retired';
const FLAG_RETIRED_WAITING = 'retired+1';

export function flagStateOf(size: number | undefined): FlagState {
  if (size === undefined) return 'none';
  if (size === FLAG_RETIRED_IDLE.length) return 'retired-idle';
  if (size === FLAG_RETIRED_WAITING.length) return 'retired-waiting';
  return 'waiting';
}

const isRetired = (f: FlagState) => f === 'retired-idle' || f === 'retired-waiting';

/**
 * Page through a listing until it ends or `cap` items are in hand. `more`
 * says items were left behind — the flag must stay up for them.
 */
export async function readPaged<T>(
  page: (cursor: string | undefined, limit: number) => Promise<{ items: T[]; cursor?: string }>,
  cap = READ_CAP,
  size = PAGE,
): Promise<{ items: T[]; more: boolean }> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const r = await page(cursor, Math.min(size, cap - items.length));
    items.push(...r.items);
    cursor = r.cursor;
    if (r.items.length === 0) break; // a cursor that leads nowhere is not followed forever
  } while (cursor && items.length < cap);
  return { items, more: !!cursor };
}

async function headSize(path: string): Promise<{ size: number; uploadedAt: Date } | undefined> {
  try {
    const h = await head(path);
    return { size: h.size, uploadedAt: h.uploadedAt };
  } catch (e) {
    if (e instanceof BlobNotFoundError) return undefined;
    throw e;
  }
}

const putFlag = (box: string, body: string) =>
  put(flagPath(box), body, {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'text/plain',
  });

async function readItem(pathname: string): Promise<InboxItem | null> {
  const r = await get(pathname, { access: 'private' });
  if (!r || r.statusCode !== 200) return null;
  try {
    return JSON.parse(await new Response(r.stream).text()) as InboxItem;
  } catch {
    return null;
  }
}

const blobStore: InboxStore = {
  kind: 'blob',
  async push(box, item) {
    // The item first: a read that lowers the flag between the two steps either
    // lists it, or comes before it and this push raises the flag again below.
    await put(itemPath(box, item.id), JSON.stringify(item), {
      access: 'private',
      addRandomSuffix: false,
      contentType: 'application/json',
    });
    // The notice is stored from here on: a flag that fails to go up only delays
    // it to the app's daily full read, so it never turns into a "not saved" reply.
    try {
      const flag = await headSize(flagPath(box));
      const state = flagStateOf(flag?.size);
      if (state === 'none') {
        await putFlag(box, FLAG_WAITING);
        return {};
      }
      if (state === 'retired-idle') {
        // The first notice to a replaced address since it was replaced.
        await putFlag(box, FLAG_RETIRED_WAITING);
        return { retired: true };
      }
      return {
        waitingSince: flag?.uploadedAt.toISOString(),
        retired: state === 'retired-waiting' || undefined,
      };
    } catch {
      return {};
    }
  },
  async peek(box) {
    return flagStateOf((await headSize(flagPath(box)))?.size);
  },
  async read(box, known) {
    // A retired address stays retired after a read: the flag goes back to "retired, nothing new".
    const retired = known ? isRetired(known) : (await headSize(retiredPath(box))) !== undefined;
    // Lower the flag *before* listing: anything pushed after this re-raises it,
    // anything pushed before is in the listing.
    await del(flagPath(box));
    const { items: blobs, more } = await readPaged(async (cursor, limit) => {
      const r = await list({ prefix: `inbox/${box}/`, limit, cursor });
      return { items: r.blobs, cursor: r.hasMore ? r.cursor : undefined };
    });
    if (more) await putFlag(box, retired ? FLAG_RETIRED_WAITING : FLAG_WAITING);
    else if (retired) await putFlag(box, FLAG_RETIRED_IDLE);
    const items: InboxItem[] = [];
    // A few at a time: a long-unread queue can hold hundreds.
    for (let i = 0; i < blobs.length; i += 50) {
      const got = await Promise.all(blobs.slice(i, i + 50).map((b) => readItem(b.pathname)));
      for (const it of got) if (it) items.push(it);
    }
    return items.sort((a, b) => a.at.localeCompare(b.at));
  },
  async ack(box, ids) {
    // A read hands out up to READ_CAP items; they go back in modest batches.
    for (let i = 0; i < ids.length; i += 100) {
      await del(ids.slice(i, i + 100).map((id) => itemPath(box, id)));
    }
  },
  async waiting() {
    const { blobs } = await list({ prefix: FLAG_PREFIX, limit: 1000 });
    const out: WaitingBox[] = [];
    for (const b of blobs) {
      const state = flagStateOf(b.size);
      if (state === 'none' || state === 'retired-idle') continue;
      out.push({
        box: b.pathname.slice(FLAG_PREFIX.length),
        since: new Date(b.uploadedAt).toISOString(),
        retired: state === 'retired-waiting' || undefined,
      });
    }
    return out;
  },
  async retire(box, on) {
    const state = flagStateOf((await headSize(flagPath(box)))?.size);
    if (on) {
      await put(retiredPath(box), new Date().toISOString(), {
        access: 'private',
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: 'text/plain',
      });
      if (state === 'none') await putFlag(box, FLAG_RETIRED_IDLE);
      else if (state === 'waiting') await putFlag(box, FLAG_RETIRED_WAITING);
      return;
    }
    await del(retiredPath(box));
    if (state === 'retired-idle') await del(flagPath(box));
    else if (state === 'retired-waiting') await putFlag(box, FLAG_WAITING);
  },
};

// Dev-only fallback so the flow can be exercised with `next dev` and no store.
// Kept on globalThis so hot reloads don't drop queued items. It keeps a
// `since` per queue the way the blob flag does.
type MemBox = { items: InboxItem[]; since?: string; retired?: boolean };
const mem = ((globalThis as { __inboxQueues?: Map<string, MemBox> }).__inboxQueues ??= new Map<
  string,
  MemBox
>());
const memBox = (box: string): MemBox => {
  let b = mem.get(box);
  if (!b) {
    b = { items: [] };
    mem.set(box, b);
  }
  return b;
};

const memoryStore: InboxStore = {
  kind: 'memory',
  async push(box, item) {
    const b = memBox(box);
    b.items.push(item);
    if (b.since === undefined) {
      b.since = new Date().toISOString();
      return { retired: b.retired || undefined };
    }
    return { waitingSince: b.since, retired: b.retired || undefined };
  },
  async peek(box) {
    const b = mem.get(box);
    if (!b) return 'none';
    if (b.retired) return b.since ? 'retired-waiting' : 'retired-idle';
    return b.since ? 'waiting' : 'none';
  },
  async read(box) {
    const b = memBox(box);
    b.since = undefined;
    const sorted = [...b.items].sort((x, y) => x.id.localeCompare(y.id));
    const { items, more } = await readPaged(async (cursor, limit) => {
      const start = cursor ? Number(cursor) : 0;
      const end = start + limit;
      return {
        items: sorted.slice(start, end),
        cursor: end < sorted.length ? String(end) : undefined,
      };
    });
    if (more) b.since = new Date().toISOString();
    return items.sort((x, y) => x.at.localeCompare(y.at));
  },
  async ack(box, ids) {
    const b = mem.get(box);
    if (!b) return;
    const drop = new Set(ids);
    b.items = b.items.filter((i) => !drop.has(i.id));
  },
  async waiting() {
    const out: WaitingBox[] = [];
    for (const [box, b] of mem) {
      if (b.since) out.push({ box, since: b.since, retired: b.retired || undefined });
    }
    return out;
  },
  async retire(box, on) {
    memBox(box).retired = on || undefined;
  },
};

export function inboxStore(): InboxStore | null {
  if (process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID) return blobStore;
  if (process.env.NODE_ENV !== 'production') return memoryStore;
  return null;
}

// ── What the Shortcut is told ────────────────────────────────────

const DAY_MS = 86_400_000;

/**
 * A POST's outcome, for the reply. `queued`: kept for the app — `summary` is
 * what it was read as (none: kept to be looked at in the app). `dry`: the
 * app's own test, never queued.
 */
export type Reply =
  | { kind: 'queued'; summary?: string; waitingSince?: string; retired?: boolean }
  | { kind: 'dry'; summary?: string }
  | { kind: 'store-failed'; summary?: string }
  | { kind: 'declined' | 'skipped' | 'bad-key' | 'no-store' | 'too-long' | 'empty' };

/** Whole days a queue has gone unread — null until it has been more than a day. */
export function staleDays(waitingSince: string | undefined, now: number): number | null {
  const since = waitingSince ? Date.parse(waitingSince) : Number.NaN;
  if (!Number.isFinite(since) || now - since <= DAY_MS) return null;
  return Math.floor((now - since) / DAY_MS);
}

/**
 * The Shortcut shows this as-is. Every problem starts with ⚠, so a Shortcut
 * condition "contains ⚠" can show only those; a normal payment stays
 * "가계부 ✓ 12,500원 · GS25".
 */
export function replyText(r: Reply, now = Date.now()): string {
  switch (r.kind) {
    case 'queued': {
      const last = `방금: ${r.summary ?? '알림을 받아뒀어요'}`;
      if (r.retired) {
        return `⚠ 이 주소는 더 이상 쓰지 않아요 — 단축어 URL을 새 주소로 바꿔 주세요\n${last}`;
      }
      const days = staleDays(r.waitingSince, now);
      if (days !== null) {
        return `⚠ 가계부 앱이 ${days}일째 알림을 안 가져갔어요 — 앱 › 설정 › 카드 알림 자동 기록 › 붙여넣기\n${last}`;
      }
      return r.summary
        ? `가계부 ✓ ${r.summary}`
        : '가계부에 받아뒀어요 — 기록하지 않고 앱에 남겨둘게요.';
    }
    case 'dry':
      return r.summary
        ? `서버 ✓ ${r.summary} — 테스트라 기록하지 않아요`
        : '서버 ✓ 받았어요 — 결제로 읽지 못해 앱에 남겨둘 알림이에요';
    case 'store-failed':
      return r.summary
        ? `⚠ 저장하지 못했어요 — 직접 입력해 주세요: ${r.summary}`
        : '⚠ 저장하지 못했어요 — 앱에 직접 입력해 주세요';
    case 'declined':
      return '승인 거절 알림이라 기록하지 않았어요.';
    case 'skipped':
      return '결제 알림이 아니라 건너뛰었어요.';
    case 'bad-key':
      return '⚠ 가계부 주소가 올바르지 않아요 — 앱 › 설정 › 카드 알림 자동 기록에서 주소를 다시 복사해 주세요';
    case 'no-store':
      return '⚠ 가계부 서버 저장소가 연결되지 않았어요';
    case 'too-long':
      return '⚠ 알림 내용이 너무 길어요';
    case 'empty':
      return '⚠ 알림 내용이 비어 있어요 — 단축어의 요청 본문(text)을 확인해 주세요';
  }
}

export function isValidInboxKey(key: string): boolean {
  return /^[A-Za-z0-9_-]{24,64}$/.test(key);
}

/** The key never touches storage — only its hash names the queue. */
export async function boxIdForKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest).slice(0, 16), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

export function newItemId(now = Date.now()): string {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  return `${now.toString(36)}-${rand}`;
}
