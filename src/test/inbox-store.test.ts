import { describe, expect, it } from 'vitest';
import {
  flagStateOf,
  type InboxItem,
  inboxStore,
  newItemId,
  READ_CAP,
  readPaged,
  replyText,
  staleDays,
} from '@/lib/server/inbox-store';

const T0 = Date.UTC(2026, 10, 20, 0, 0);
let seq = 0;
const item = (i: number): InboxItem => ({
  id: newItemId(T0 + i * 1000),
  text: `GS25에서 ${1000 + i}원 결제했어요`,
  at: new Date(T0 + i * 1000).toISOString(),
});
/** A queue name no other test uses (the dev store lives on globalThis). */
const box = () => `test-box-${seq++}-${Math.random().toString(36).slice(2, 8)}`;

function store() {
  const s = inboxStore();
  if (!s) throw new Error('no store');
  expect(s.kind).toBe('memory');
  return s;
}

describe('inbox queue — the waiting-since flag (dev memory store)', () => {
  it('the first unread push raises the flag; later ones are told since when', async () => {
    const s = store();
    const b = box();
    expect(await s.peek(b)).toBe('none');
    expect(await s.push(b, item(1))).toEqual({});
    const second = await s.push(b, item(2));
    expect(second.waitingSince).toEqual(expect.any(String));
    const third = await s.push(b, item(3));
    // The oldest unread push, not the latest.
    expect(third.waitingSince).toBe(second.waitingSince);
    expect(await s.peek(b)).toBe('waiting');
  });

  it('reading lowers the flag, so the next push starts a new wait', async () => {
    const s = store();
    const b = box();
    await s.push(b, item(1));
    await s.push(b, item(2));
    const read = await s.read(b);
    expect(read.map((i) => i.text)).toEqual([item(1).text, item(2).text]);
    expect(await s.peek(b)).toBe('none');
    // Unacknowledged items are still there for the next full read.
    expect(await s.read(b)).toHaveLength(2);
    expect(await s.push(b, item(3))).toEqual({});
  });

  it('acknowledged items leave the queue', async () => {
    const s = store();
    const b = box();
    const a = item(1);
    const kept = item(2);
    await s.push(b, a);
    await s.push(b, kept);
    await s.ack(b, [a.id]);
    expect((await s.read(b)).map((i) => i.id)).toEqual([kept.id]);
  });

  it('lists every queue that waits, and only those', async () => {
    const s = store();
    const waitingBox = box();
    const readBox = box();
    await s.push(waitingBox, item(1));
    await s.push(readBox, item(1));
    await s.read(readBox);
    const listed = await s.waiting();
    expect(listed.map((w) => w.box)).toContain(waitingBox);
    expect(listed.map((w) => w.box)).not.toContain(readBox);
    expect(listed.find((w) => w.box === waitingBox)?.since).toEqual(expect.any(String));
  });
});

describe('inbox queue — paging', () => {
  it('reads past one page of 200, oldest first', async () => {
    const s = store();
    const b = box();
    for (let i = 0; i < 450; i++) await s.push(b, item(i));
    const read = await s.read(b);
    expect(read).toHaveLength(450);
    expect(read[0].at < read[449].at).toBe(true);
    expect(await s.peek(b)).toBe('none');
  });

  it('stops at 1,000 and keeps the flag up for the rest', async () => {
    const s = store();
    const b = box();
    for (let i = 0; i < 1_150; i++) await s.push(b, item(i));
    const first = await s.read(b);
    expect(first).toHaveLength(READ_CAP);
    expect(await s.peek(b)).toBe('waiting');
    await s.ack(
      b,
      first.map((i) => i.id),
    );
    const rest = await s.read(b);
    expect(rest).toHaveLength(150);
    expect(await s.peek(b)).toBe('none');
  });

  it('readPaged follows the cursor up to the cap', async () => {
    const all = Array.from({ length: 530 }, (_, i) => i);
    const calls: number[] = [];
    const page = async (cursor: string | undefined, limit: number) => {
      calls.push(limit);
      const start = Number(cursor ?? 0);
      const end = Math.min(all.length, start + limit);
      return { items: all.slice(start, end), cursor: end < all.length ? String(end) : undefined };
    };
    expect(await readPaged(page)).toEqual({ items: all, more: false });
    expect(calls).toEqual([200, 200, 200]);
    const capped = await readPaged(page, 250);
    expect(capped.items).toHaveLength(250);
    expect(capped.more).toBe(true);
  });

  it('the flag body says what kind of flag it is', () => {
    expect(flagStateOf(undefined)).toBe('none');
    expect(flagStateOf(1)).toBe('waiting');
    expect(flagStateOf('retired'.length)).toBe('retired-idle');
    expect(flagStateOf('retired+1'.length)).toBe('retired-waiting');
  });
});

describe('inbox queue — a replaced address', () => {
  it('still queues, and says it was replaced', async () => {
    const s = store();
    const b = box();
    await s.retire(b, true);
    expect(await s.peek(b)).toBe('retired-idle');
    expect(await s.push(b, item(1))).toEqual({ retired: true });
    const again = await s.push(b, item(2));
    expect(again.retired).toBe(true);
    expect(again.waitingSince).toEqual(expect.any(String));
    expect((await s.waiting()).find((w) => w.box === b)?.retired).toBe(true);
    // GET still works.
    expect(await s.read(b)).toHaveLength(2);
    expect(await s.peek(b)).toBe('retired-idle');
  });

  it('taken back into use, it answers normally again', async () => {
    const s = store();
    const b = box();
    await s.retire(b, true);
    await s.retire(b, false);
    expect(await s.push(b, item(1))).toEqual({});
  });
});

describe('replyText — what the Shortcut shows', () => {
  const now = Date.UTC(2026, 11, 9, 12, 0);
  const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();

  it('a payment read and queued', () => {
    expect(replyText({ kind: 'queued', summary: '12,500원 · GS25' }, now)).toBe(
      '가계부 ✓ 12,500원 · GS25',
    );
    expect(
      replyText({ kind: 'queued', summary: '12,500원 · GS25', waitingSince: hoursAgo(5) }, now),
    ).toBe('가계부 ✓ 12,500원 · GS25');
    expect(replyText({ kind: 'queued' }, now)).toBe(
      '가계부에 받아뒀어요 — 기록하지 않고 앱에 남겨둘게요.',
    );
  });

  it('a queue the app has not read for more than a day', () => {
    expect(
      replyText(
        { kind: 'queued', summary: '12,500원 · GS25', waitingSince: hoursAgo(21 * 24) },
        now,
      ),
    ).toBe(
      '⚠ 가계부 앱이 21일째 알림을 안 가져갔어요 — 앱 › 설정 › 카드 알림 자동 기록 › 붙여넣기\n방금: 12,500원 · GS25',
    );
    expect(replyText({ kind: 'queued', waitingSince: hoursAgo(25) }, now)).toBe(
      '⚠ 가계부 앱이 1일째 알림을 안 가져갔어요 — 앱 › 설정 › 카드 알림 자동 기록 › 붙여넣기\n방금: 알림을 받아뒀어요',
    );
  });

  it('a replaced address — still queued', () => {
    expect(
      replyText(
        { kind: 'queued', summary: '12,500원 · GS25', retired: true, waitingSince: hoursAgo(48) },
        now,
      ),
    ).toBe(
      '⚠ 이 주소는 더 이상 쓰지 않아요 — 단축어 URL을 새 주소로 바꿔 주세요\n방금: 12,500원 · GS25',
    );
  });

  it('a store failure says what to type by hand', () => {
    expect(replyText({ kind: 'store-failed', summary: '12,500원 · GS25' })).toBe(
      '⚠ 저장하지 못했어요 — 직접 입력해 주세요: 12,500원 · GS25',
    );
    expect(replyText({ kind: 'store-failed' }).startsWith('⚠')).toBe(true);
  });

  it('every problem starts with ⚠, and nothing else does', () => {
    for (const kind of ['bad-key', 'no-store', 'too-long', 'empty'] as const) {
      expect(replyText({ kind }).startsWith('⚠')).toBe(true);
    }
    for (const kind of ['declined', 'skipped'] as const) {
      expect(replyText({ kind }).startsWith('⚠')).toBe(false);
    }
    expect(replyText({ kind: 'dry', summary: '12,500원 · GS25' })).toBe(
      '서버 ✓ 12,500원 · GS25 — 테스트라 기록하지 않아요',
    );
  });

  it('staleDays counts whole days once more than one has passed', () => {
    expect(staleDays(undefined, now)).toBeNull();
    expect(staleDays('nonsense', now)).toBeNull();
    expect(staleDays(hoursAgo(24), now)).toBeNull();
    expect(staleDays(new Date(now - 24 * 3_600_000 - 1).toISOString(), now)).toBe(1);
    expect(staleDays(hoursAgo(24 * 3 + 5), now)).toBe(3);
  });
});
