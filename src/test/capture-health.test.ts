import { describe, expect, it } from 'vitest';
import {
  type CaptureInput,
  captureHealth,
  parseServerQueues,
  type ServerQueues,
} from '@/lib/capture-health';

const NOW = Date.UTC(2026, 11, 9, 12, 0);
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const base = (over: Partial<CaptureInput> = {}): CaptureInput => ({
  now: NOW,
  hasKey: true,
  paused: false,
  held: false,
  server: null,
  lastImportAt: ago(2 * HOUR),
  ...over,
});
const queues = (over: Partial<ServerQueues> = {}): ServerQueues => ({
  at: NOW,
  configured: true,
  waiting: [],
  ...over,
});

describe('captureHealth — no address on this device', () => {
  it('nothing waiting: nothing to say', () => {
    expect(captureHealth(base({ hasKey: false, server: queues() })).state).toBe('off');
    expect(captureHealth(base({ hasKey: false, server: null })).state).toBe('off');
  });

  it('a queue waiting on the server: paste the address back', () => {
    const h = captureHealth(
      base({
        hasKey: false,
        server: queues({
          waiting: [
            { box6: 'aaaaaa', since: ago(3 * HOUR) },
            { box6: 'bbbbbb', since: ago(21 * DAY + HOUR) },
          ],
        }),
      }),
    );
    expect(h).toEqual({
      state: 'off-waiting',
      text: '결제 알림이 서버에서 21일째 기다려요 · 주소 붙여넣기',
      href: '/settings/auto-record?paste=1',
      tone: 'danger',
      dismissible: false,
    });
  });

  it('waiting less than a day: no day count', () => {
    const h = captureHealth(
      base({ hasKey: false, server: queues({ waiting: [{ box6: 'a', since: ago(HOUR) }] }) }),
    );
    expect(h.text).toBe('결제 알림이 서버에서 기다려요 · 주소 붙여넣기');
  });
});

describe('captureHealth — with an address', () => {
  it('all well: nothing shown', () => {
    expect(
      captureHealth(base({ server: queues({ mine: { waiting: false }, others: [] }) })),
    ).toEqual({ state: 'ok', text: '', href: '', tone: 'muted', dismissible: false });
  });

  it('paused', () => {
    expect(captureHealth(base({ paused: true }))).toMatchObject({
      state: 'paused',
      text: '자동 기록 일시정지 중 · 다시 켜기',
      href: '/settings/auto-record',
      tone: 'muted',
    });
  });

  it('pulls failing for ten minutes — not before', () => {
    expect(captureHealth(base({ lastError: 'http-401', errorSince: ago(9 * MIN) })).state).toBe(
      'ok',
    );
    expect(captureHealth(base({ lastError: 'http-401', errorSince: ago(10 * MIN) }))).toMatchObject(
      {
        state: 'error',
        text: '자동 기록 연결 오류 · 주소 확인 (401)',
        href: '/settings/auto-record',
        tone: 'danger',
      },
    );
    expect(captureHealth(base({ lastError: 'http-502', errorSince: ago(HOUR) })).text).toBe(
      '자동 기록 연결 오류 · 서버 확인 (502)',
    );
    expect(captureHealth(base({ lastError: 'network', errorSince: ago(HOUR) })).text).toBe(
      '자동 기록 연결 오류 · 연결 확인',
    );
    // An old error without a start time is not shown as if it began now.
    expect(captureHealth(base({ lastError: 'http-401' })).state).toBe('ok');
  });

  it('another address waiting for over an hour: the Shortcut posts there', () => {
    const others = [{ box6: 'cccccc', since: ago(2 * HOUR) }];
    const h = captureHealth(base({ server: queues({ mine: { waiting: false }, others }) }));
    expect(h).toEqual({
      state: 'other-box',
      text: '단축어가 다른 주소로 보내고 있어요 · 쓰던 주소 붙여넣기',
      href: '/settings/auto-record?paste=1',
      tone: 'danger',
      dismissible: true,
      occurrence: `other:cccccc:${others[0].since}`,
    });
    const fresh = [{ box6: 'cccccc', since: ago(30 * MIN) }];
    expect(
      captureHealth(base({ server: queues({ mine: { waiting: false }, others: fresh }) })).state,
    ).toBe('ok');
  });

  it('a replaced address still in the Shortcut: copy the new one there', () => {
    const others = [{ box6: 'dddddd', since: ago(3 * HOUR), retired: true }];
    expect(
      captureHealth(base({ server: queues({ mine: { waiting: false }, others }) })),
    ).toMatchObject({
      state: 'other-box',
      text: '단축어가 예전 주소로 보내고 있어요 · 새 주소 복사',
      href: '/settings/auto-record?copy=1',
    });
  });

  it('server backup held', () => {
    expect(captureHealth(base({ held: true }))).toMatchObject({
      state: 'held',
      text: '서버 백업 확인이 필요해요',
      href: '/settings',
      tone: 'danger',
      dismissible: false,
    });
  });

  it('no notice for three days: muted, closable once per occurrence', () => {
    const last = ago(3 * DAY + HOUR);
    const h = captureHealth(base({ lastImportAt: last }));
    expect(h).toEqual({
      state: 'quiet',
      text: '카드 알림 기록이 3일째 없어요',
      href: '/inbox',
      tone: 'muted',
      dismissible: true,
      occurrence: `quiet:${last}`,
    });
    expect(captureHealth(base({ lastImportAt: last, dismissed: [`quiet:${last}`] })).state).toBe(
      'ok',
    );
    // A newer notice and a new quiet stretch: shown again.
    const later = ago(4 * DAY);
    expect(captureHealth(base({ lastImportAt: later, dismissed: [`quiet:${last}`] })).state).toBe(
      'quiet',
    );
    expect(captureHealth(base({ lastImportAt: ago(71 * HOUR) })).state).toBe('ok');
    // Nothing ever imported: no claim about how long it has been.
    expect(captureHealth(base({ lastImportAt: undefined })).state).toBe('ok');
  });

  it('the first thing wrong wins: paused › error › other address › held › quiet', () => {
    const everything = base({
      paused: true,
      lastError: 'network',
      errorSince: ago(HOUR),
      held: true,
      lastImportAt: ago(5 * DAY),
      server: queues({
        mine: { waiting: false },
        others: [{ box6: 'eeeeee', since: ago(5 * HOUR) }],
      }),
    });
    expect(captureHealth(everything).state).toBe('paused');
    expect(captureHealth({ ...everything, paused: false }).state).toBe('error');
    expect(captureHealth({ ...everything, paused: false, lastError: undefined }).state).toBe(
      'other-box',
    );
    const occurrence = captureHealth({ ...everything, paused: false, lastError: undefined })
      .occurrence as string;
    expect(
      captureHealth({ ...everything, paused: false, lastError: undefined, dismissed: [occurrence] })
        .state,
    ).toBe('held');
    expect(
      captureHealth({
        ...everything,
        paused: false,
        lastError: undefined,
        held: false,
        dismissed: [occurrence],
      }).state,
    ).toBe('quiet');
  });
});

describe('parseServerQueues', () => {
  it('reads the status answer, with and without an address', () => {
    expect(
      parseServerQueues(
        { configured: true, backend: 'blob', waiting: [{ box6: 'abcdef', since: 's' }] },
        5,
      ),
    ).toEqual({ at: 5, configured: true, waiting: [{ box6: 'abcdef', since: 's' }] });
    expect(
      parseServerQueues(
        {
          configured: true,
          waiting: [{ box6: 'abcdef', since: 's', retired: true }, { junk: 1 }],
          mine: { waiting: true, since: 'm' },
          others: [{ box6: 'abcdef', since: 's', retired: true }],
        },
        6,
      ),
    ).toEqual({
      at: 6,
      configured: true,
      waiting: [{ box6: 'abcdef', since: 's', retired: true }],
      mine: { waiting: true, since: 'm' },
      others: [{ box6: 'abcdef', since: 's', retired: true }],
    });
  });

  it('a listing that failed keeps what was known', () => {
    const prev = parseServerQueues({ configured: true, waiting: [{ box6: 'a', since: 's' }] }, 1);
    expect(parseServerQueues({ configured: true, waiting: null }, 2, prev)).toEqual({
      at: 2,
      configured: true,
      waiting: [{ box6: 'a', since: 's' }],
    });
    expect(parseServerQueues({ configured: false, waiting: [] }, 3)?.configured).toBe(false);
    expect(parseServerQueues('nope', 4)).toBeNull();
  });
});
