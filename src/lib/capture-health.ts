/**
 * Is card-notification auto-record working? One line for the home screen,
 * worked out from stored status only (no ledger scan): the sync status this
 * device keeps, the server backup state, and what the server last said about
 * queues waiting to be read (asked at most every few minutes, off the render path).
 *
 * The capture broke silently before — the Shortcut kept posting for three
 * weeks to an address the app no longer had. Every way it can stop is named
 * here, with the one thing to do about it.
 */

/** A queue on the server with notices nobody has read, and since when (oldest unread). */
export type WaitingQueue = {
  /** First characters of the queue's hashed name. */
  box6: string;
  since: string;
  /** The address was replaced: the Shortcut posting to it still has the old one. */
  retired?: boolean;
};

/** What GET /api/inbox?status=1 answered. */
export type ServerQueues = {
  /** When it was asked (ms). */
  at: number;
  configured: boolean;
  /** Every queue with unread notices. */
  waiting: WaitingQueue[];
  /** Asked with this device's address: its own queue … */
  mine?: { waiting: boolean; since?: string };
  /** … and everyone else's. */
  others?: WaitingQueue[];
};

function queueList(v: unknown): WaitingQueue[] {
  if (!Array.isArray(v)) return [];
  const out: WaitingQueue[] = [];
  for (const x of v) {
    if (!x || typeof x !== 'object') continue;
    const q = x as Record<string, unknown>;
    if (typeof q.box6 !== 'string' || typeof q.since !== 'string') continue;
    out.push({ box6: q.box6, since: q.since, ...(q.retired === true ? { retired: true } : {}) });
  }
  return out;
}

/**
 * Read GET /api/inbox?status=1. `waiting: null` means the server could not
 * list its queues this time: what was known before (`prev`) stands.
 */
export function parseServerQueues(
  body: unknown,
  at: number,
  prev: ServerQueues | null = null,
): ServerQueues | null {
  if (!body || typeof body !== 'object') return null;
  const o = body as Record<string, unknown>;
  const configured = o.configured === true;
  if (o.waiting === null) {
    return prev ? { ...prev, at, configured } : { at, configured, waiting: [] };
  }
  const out: ServerQueues = { at, configured, waiting: queueList(o.waiting) };
  if (o.mine && typeof o.mine === 'object') {
    const m = o.mine as Record<string, unknown>;
    out.mine = {
      waiting: m.waiting === true,
      ...(typeof m.since === 'string' ? { since: m.since } : {}),
    };
    out.others = queueList(o.others);
  }
  return out;
}

/**
 * The sync status's lastError while the pulls work but the server backup has
 * stopped taking the ledger: imported notices stay queued on the server until
 * it does (lib/inbox.ts settle).
 */
export const BACKUP_STALLED = 'backup';

export type CaptureInput = {
  now: number;
  /** An auto-record address is set on this device. */
  hasKey: boolean;
  paused: boolean;
  /** 'not-configured' | 'network' | 'http-<code>' | 'import-failed' from the last pull, or BACKUP_STALLED. */
  lastError?: string;
  /** When pulls started failing (ISO). */
  errorSince?: string;
  /** Arrival time of the newest notice imported (ISO). */
  lastImportAt?: string;
  /** Another copy of the app holds the newest server backup. */
  held: boolean;
  /** null: the server has not been asked yet (or could not be reached). */
  server: ServerQueues | null;
  /** Occurrences the user closed. */
  dismissed?: readonly string[];
};

export type CaptureState =
  | 'off'
  | 'off-waiting'
  | 'paused'
  | 'backup'
  | 'error'
  | 'other-box'
  | 'held'
  | 'quiet'
  | 'ok';

export type CaptureHealth = {
  state: CaptureState;
  text: string;
  href: string;
  tone: 'danger' | 'muted';
  dismissible: boolean;
  /** Names this occurrence, for closing it once. */
  occurrence?: string;
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** A pull that keeps failing this long is shown — shorter blips are not. */
export const ERROR_AFTER_MS = 10 * MIN;
/** Another queue waiting this long means the Shortcut posts there, not here. */
export const OTHER_AFTER_MS = HOUR;
/** No notice for this long: something may have stopped. */
export const QUIET_AFTER_MS = 72 * HOUR;

const NOTHING = (state: 'ok' | 'off'): CaptureHealth => ({
  state,
  text: '',
  href: '',
  tone: 'muted',
  dismissible: false,
});

const ms = (iso: string | undefined): number => {
  const t = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(t) ? t : Number.NaN;
};

/** The queue that has waited longest. */
function oldest(queues: readonly WaitingQueue[]): WaitingQueue | undefined {
  let pick: WaitingQueue | undefined;
  for (const q of queues) {
    if (!Number.isFinite(ms(q.since))) continue;
    if (!pick || ms(q.since) < ms(pick.since)) pick = q;
  }
  return pick;
}

/** What to check, in a few words: "주소 확인 (401)", "서버 확인 (502)", "연결 확인". */
function errorWord(err: string): string {
  if (err === 'network') return '연결 확인';
  if (err === 'not-configured') return '서버 확인 (503)';
  if (err === 'import-failed') return '알림 확인';
  const code = /^http-(\d{3})$/.exec(err)?.[1];
  if (!code) return '주소 확인';
  return code === '401' || code === '403' || code === '404'
    ? `주소 확인 (${code})`
    : `서버 확인 (${code})`;
}

export function captureHealth(input: CaptureInput): CaptureHealth {
  const { now, server } = input;
  const closed = (occurrence: string) => input.dismissed?.includes(occurrence) ?? false;

  if (!input.hasKey) {
    // No address here, yet a Shortcut is posting somewhere: that is this app's queue.
    const q = server ? oldest(server.waiting) : undefined;
    if (!q) return NOTHING('off');
    const days = Math.floor((now - ms(q.since)) / DAY);
    return {
      state: 'off-waiting',
      text:
        days >= 1
          ? `결제 알림이 서버에서 ${days}일째 기다려요 · 주소 붙여넣기`
          : '결제 알림이 서버에서 기다려요 · 주소 붙여넣기',
      href: '/settings/auto-record?paste=1',
      tone: 'danger',
      dismissible: false,
    };
  }

  if (input.paused) {
    return {
      state: 'paused',
      text: '자동 기록 일시정지 중 · 다시 켜기',
      href: '/settings/auto-record',
      tone: 'muted',
      dismissible: false,
    };
  }

  // Already past the backup's own retries (or refused outright): shown at once.
  if (input.lastError === BACKUP_STALLED) {
    return {
      state: 'backup',
      text: '서버 백업을 올리지 못하고 있어요',
      href: '/settings',
      tone: 'danger',
      dismissible: false,
    };
  }

  const failingFor = now - ms(input.errorSince);
  if (input.lastError && failingFor >= ERROR_AFTER_MS) {
    return {
      state: 'error',
      text: `자동 기록 연결 오류 · ${errorWord(input.lastError)}`,
      href: '/settings/auto-record',
      tone: 'danger',
      dismissible: false,
    };
  }

  const other = oldest((server?.others ?? []).filter((q) => now - ms(q.since) > OTHER_AFTER_MS));
  if (other) {
    const occurrence = `other:${other.box6}:${other.since}`;
    if (!closed(occurrence)) {
      // A replaced address still in the Shortcut: the fix is the new address there,
      // not taking the old one back here.
      return other.retired
        ? {
            state: 'other-box',
            text: '단축어가 예전 주소로 보내고 있어요 · 새 주소 복사',
            href: '/settings/auto-record?copy=1',
            tone: 'danger',
            dismissible: true,
            occurrence,
          }
        : {
            state: 'other-box',
            text: '단축어가 다른 주소로 보내고 있어요 · 쓰던 주소 붙여넣기',
            href: '/settings/auto-record?paste=1',
            tone: 'danger',
            dismissible: true,
            occurrence,
          };
    }
  }

  if (input.held) {
    return {
      state: 'held',
      text: '서버 백업 확인이 필요해요',
      href: '/settings',
      tone: 'danger',
      dismissible: false,
    };
  }

  const quietFor = now - ms(input.lastImportAt);
  if (quietFor > QUIET_AFTER_MS) {
    const occurrence = `quiet:${input.lastImportAt}`;
    if (!closed(occurrence)) {
      return {
        state: 'quiet',
        text: `카드 알림 기록이 ${Math.floor(quietFor / DAY)}일째 없어요`,
        href: '/inbox',
        tone: 'muted',
        dismissible: true,
        occurrence,
      };
    }
  }

  return NOTHING('ok');
}
