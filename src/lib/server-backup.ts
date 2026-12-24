'use client';

import { applyBackup, type BackupFile, SERVER_BACKUP_KEY } from '@/lib/backup';
import { localDayKey } from '@/lib/dates';
import { generationOf } from '@/lib/dirty';
import { PERSISTED, type PersistedKey, SERVER_WATCHED } from '@/lib/persisted-keys';
import { KEYS } from '@/lib/storage-keys';
import { createValueStore, readStorageValue, writeStorageValue } from '@/lib/store-factory';

/**
 * Server backup, named by the auto-record address.
 *
 * Everything else about this app lives in the browser, and an iOS Home Screen
 * web app starts empty when it is re-added (or on a new phone). The address the
 * Shortcut posts to is the one thing kept outside it, so while auto-record is
 * on the ledger is also saved under that address — pasting the address back in
 * brings the whole ledger with it.
 *
 * Each copy of the app saves under its own device id. The server refuses a save
 * from a copy that has not seen a newer backup written by another one (an old
 * browser tab that still has the address must not put its stale ledger on top);
 * that copy is then `held` until the user says which ledger to keep.
 *
 * Cheap in the background: whether anything changed is answered by the write
 * generations in lib/dirty.ts (the stored strings are hashed once after launch,
 * and again only when a watched key was written); the file is spliced from the
 * stored strings without parsing them, and gzipped where the browser can.
 */

export type ServerBackupState = {
  off?: boolean;
  /** This copy of the app, as the server knows it. Random; a re-added app is a new one. */
  device?: string;
  /** Which address the fields below are about — a fingerprint, never the address itself. */
  tag?: string;
  /** Last successful upload. */
  lastAt?: string;
  /** Fingerprint of what that upload held. */
  print?: string;
  /** The user chose this copy's ledger over the server's: the next upload goes through regardless. */
  claim?: boolean;
  /** Another copy stored a newer backup; nothing is uploaded until the user picks one. */
  held?: boolean;
  /** 'network' | 'http-<code>' from the last attempt. */
  lastError?: string;
  /** Failed attempts in a row, and when the last one was — retries are spaced out by them. */
  fails?: number;
  lastTryAt?: string;
  /** Attempts in a row that failed with this same `lastError`. */
  streak?: number;
};

export type ServerBackupMeta = {
  id: string;
  day: string;
  device: string;
  size: number;
  at: string;
};

export const useServerBackup = createValueStore<ServerBackupState>(SERVER_BACKUP_KEY, {});

/** Uploading is whole-file, so changes are batched rather than sent one by one. */
const MIN_GAP_MS = 2 * 60_000;
/** After this many failures in a row the backup is treated as unavailable rather than late. */
export const GIVE_UP_AFTER = 5;
/** A server copy this recent stands in for the weekly local one (lib/auto-backup.ts). */
const ACTIVE_MS = 3 * 86_400_000;
/** keepalive requests are capped at 64 KB. */
const KEEPALIVE_BYTES = 60_000;

/**
 * `saved`: a backup was written. `current`: the server already has this ledger
 * (or it is not time yet). `off`: nothing to back up to or from. `failed`: an
 * upload was due and did not get through — it will be retried. `held`: the
 * server has a newer backup from another copy of the app. `refused`: the server
 * cannot take this backup at all (too large, no store) or keeps failing.
 */
export type BackupResult = 'saved' | 'current' | 'off' | 'failed' | 'held' | 'refused';

/** Keys whose change is worth a new upload (see lib/persisted-keys.ts). */
const WATCHED = SERVER_WATCHED;

type Raw = (key: string) => string | null;
const stored: Raw = (key) => window.localStorage.getItem(key);

function fnv(h: number, raw: string): number {
  let x = h;
  for (let i = 0; i < raw.length; i++) {
    x ^= raw.charCodeAt(i);
    x = Math.imul(x, 0x01000193);
  }
  return x;
}

/** FNV-1a over the raw stored strings — no parsing, a few ms for a year of rows. */
function fingerprint(raw: Raw = stored): string {
  let h = 0x811c9dc5;
  let len = 0;
  for (const key of WATCHED) {
    const value = raw(key) ?? '';
    // Live quotes used to rewrite each holding's value all day; that is not a change worth a backup.
    const s = key === KEYS.investments ? value.replace(/"currentValue":[-\d.eE+]+,?/g, '') : value;
    len += s.length;
    h = fnv(h, s);
  }
  return `${len}:${h >>> 0}`;
}

const tagOf = (key: string) => (fnv(0x811c9dc5, key) >>> 0).toString(36);

/**
 * A stored value as JSON text that can be spliced into a document unparsed, or
 * null when it is not JSON. Small values are checked by parsing; large ones
 * (written by JSON.stringify, and localStorage writes are all-or-nothing) by
 * their brackets — parsing a year of rows to prove it is an array is the cost
 * this avoids.
 */
export function storedJson(raw: string | null): string | null {
  if (!raw) return null;
  if (raw.length <= 4096) {
    try {
      JSON.parse(raw);
      return raw;
    } catch {
      return null;
    }
  }
  const a = raw[0];
  const z = raw[raw.length - 1];
  return (a === '[' && z === ']') || (a === '{' && z === '}') || (a === '"' && z === '"')
    ? raw
    : null;
}

/** What an absent or unreadable key is written as — the same as exportAll() gives. */
function emptyJson(p: PersistedKey): string {
  if (p.shape === 'array') return '[]';
  if (p.field === 'budgets') return '{}';
  if (p.field === 'profile') return '{"name":""}';
  return 'null';
}

/** A key kept as plain text (the mode, a generator's last run) travels as a JSON string. */
function textJson(raw: string | null, valid: (v: string) => boolean): string {
  return raw !== null && valid(raw) ? JSON.stringify(raw) : 'null';
}

type BackupDocument = { text: string; blank: boolean };

/**
 * The backup file as text — the document exportAll() describes, spliced from
 * the stored strings instead of parsed and serialised again. The auto-record
 * address is left out unless asked for (the server files the backup under it,
 * so it never travels inside one).
 */
export function backupDocument(
  opts: { withInboxKey?: boolean; exportedAt?: string; raw?: Raw } = {},
): BackupDocument {
  const raw = opts.raw ?? stored;
  const fields = new Map<string, string>();
  for (const p of PERSISTED) {
    if (p.key === KEYS.inboxKey && !opts.withInboxKey) continue;
    fields.set(
      p.field,
      p.text ? textJson(raw(p.key), p.text) : (storedJson(raw(p.key)) ?? emptyJson(p)),
    );
  }
  const parts = [
    '"version":6',
    `"exportedAt":${JSON.stringify(opts.exportedAt ?? new Date().toISOString())}`,
  ];
  for (const [field, json] of fields) parts.push(`${JSON.stringify(field)}:${json}`);
  return { text: `{${parts.join(',')}}`, blank: isBlankText(fields) };
}

/** isBlankLedger() on the spliced fields: only the (small) accounts list is parsed, and only when there are no rows. */
function isBlankText(fields: Map<string, string>): boolean {
  for (const f of ['transactions', 'loans', 'investments', 'recurring']) {
    const json = fields.get(f);
    if (json !== undefined && json !== '[]' && json !== 'null') return false;
  }
  try {
    const accounts = JSON.parse(fields.get('accounts') ?? '[]') as { id?: unknown }[] | null;
    return (accounts ?? []).every((a) => a?.id === 'a-default' || a?.id === 'b-default');
  } catch {
    return false;
  }
}

/** A ledger nothing has been entered into — never worth replacing a real backup with. */
export function isBlankLedger(b: BackupFile): boolean {
  return (
    b.transactions.length === 0 &&
    b.accounts.every((a) => a.id === 'a-default' || a.id === 'b-default') &&
    (b.loans?.length ?? 0) === 0 &&
    (b.investments?.length ?? 0) === 0 &&
    b.recurring.length === 0
  );
}

/* ─── gzip ───────────────────────────────────────────────────────────── */

export const isGzip = (b: Uint8Array) => b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b;

/** gzip the text, or null where the browser has no CompressionStream (it is then sent as it is). */
export async function gzipText(text: string): Promise<Uint8Array<ArrayBuffer> | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

/** The text inside a gzip file, or null when it cannot be opened here. */
export async function gunzipText(bytes: Uint8Array<ArrayBuffer>): Promise<string | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).text();
  } catch {
    return null;
  }
}

/* ─── State ──────────────────────────────────────────────────────────── */

function inboxKey(): string | null {
  return readStorageValue<string | null>(KEYS.inboxKey, null);
}

/**
 * The saved state, as far as it is about the address in use now. After the
 * address changes (pasted, re-issued, restored from a file) only the switch
 * and the device id carry over — the rest described another address's backups.
 */
function stateFor(key: string | null): ServerBackupState {
  const st = readStorageValue<ServerBackupState>(SERVER_BACKUP_KEY, {});
  if (!key) return { off: st.off, device: st.device };
  const tag = tagOf(key);
  return st.tag === tag ? st : { off: st.off, device: st.device, tag };
}

function setState(key: string | null, patch: Partial<ServerBackupState>) {
  writeStorageValue<ServerBackupState>(SERVER_BACKUP_KEY, { ...stateFor(key), ...patch });
}

/** The backup's state for the address in use now — another address's failures are not this one's. */
export function serverBackupState(): ServerBackupState {
  return stateFor(inboxKey());
}

/**
 * The server's answer is one trying again does not change: too large (413), a
 * bad request (400) — or no store behind the route (503), said twice in a row
 * (a single one can be a deploy under way).
 */
export function backupUnusable(st: Pick<ServerBackupState, 'lastError' | 'streak'>): boolean {
  if (st.lastError === 'http-413' || st.lastError === 'http-400') return true;
  return st.lastError === 'http-503' && (st.streak ?? 1) >= 2;
}

/** This installation's id: its backups and its notifications are filed under it. */
export function deviceId(key: string): string {
  const st = stateFor(key);
  if (st.device) return st.device;
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const device = Array.from(bytes, (b) => (b % 36).toString(36)).join('');
  setState(key, { device });
  return device;
}

/**
 * Whether `st` records a backup of this ledger saved under `key` within the
 * last three days, with the backup switched on.
 */
export function serverBackupFresh(
  st: ServerBackupState,
  key: string | null,
  now: number = Date.now(),
): boolean {
  if (!key || st.off || !st.lastAt || st.tag !== tagOf(key)) return false;
  const at = Date.parse(st.lastAt);
  return Number.isFinite(at) && now - at < ACTIVE_MS;
}

/** A server backup of this ledger was saved within the last three days. */
export function serverBackupActive(now: number = Date.now()): boolean {
  if (typeof window === 'undefined') return false;
  return serverBackupFresh(
    readStorageValue<ServerBackupState>(SERVER_BACKUP_KEY, {}),
    inboxKey(),
    now,
  );
}

/** 30 s, 1 min, 2 min … capped at half an hour. */
const retryGap = (fails: number) => Math.min(30 * 60_000, 30_000 * 2 ** (fails - 1));

/**
 * The watched-keys generation the server copy is known to match, for one
 * address. Null after a launch: the first look hashes the stored strings once
 * and compares them with the print of the last upload.
 */
let handled: { tag: string; gen: number } | null = null;
/** When the last upload started because the app went to the background. */
let lastBackgroundAt = 0;

let inFlight: Promise<BackupResult> | null = null;

/**
 * Upload the ledger when it changed since the last upload. Single-flight and
 * a no-op without an auto-record address or while switched off.
 *
 * `force` skips the wait between uploads (rows were just imported and the
 * queue is acked on the result). `fresh` also uploads an unchanged ledger and
 * ignores the retry spacing — for when the user asks. `background` is the app
 * leaving the screen: what changed since the last upload goes now (at most
 * once every two minutes), small enough to survive the page being suspended.
 */
export function syncServerBackup(
  opts: { force?: boolean; fresh?: boolean; background?: boolean } = {},
): Promise<BackupResult> {
  if (typeof window === 'undefined') return Promise.resolve('off');
  const key = inboxKey();
  if (!key) return Promise.resolve('off');
  const st = stateFor(key);
  if (st.off) return Promise.resolve('off');
  if (inFlight) {
    // The upload under way was built before this call; a forced call is about
    // rows that may have been added since, so it looks again once that ends.
    return opts.force ? inFlight.then(() => syncServerBackup(opts)) : inFlight;
  }
  if (st.held) return Promise.resolve('held');
  const now = Date.now();
  if (opts.background) {
    if (now - lastBackgroundAt < MIN_GAP_MS) return Promise.resolve('current');
  } else if (!opts.force && st.lastAt && now - Date.parse(st.lastAt) < MIN_GAP_MS) {
    return Promise.resolve('current');
  }
  const givenUp = (st.fails ?? 0) >= GIVE_UP_AFTER;
  if (
    !opts.fresh &&
    st.fails &&
    st.lastTryAt &&
    now - Date.parse(st.lastTryAt) < retryGap(st.fails)
  ) {
    return Promise.resolve(givenUp || backupUnusable(st) ? 'refused' : 'failed');
  }
  const tag = tagOf(key);
  const gen = generationOf(WATCHED);
  // Nothing written since the server copy was known to match: nothing is even read.
  if (!opts.fresh && st.print && handled?.tag === tag && handled.gen === gen) {
    return Promise.resolve('current');
  }
  // One read of each stored string, shared by the fingerprint and the file.
  const cache = new Map<string, string | null>();
  const raw: Raw = (k) => {
    if (!cache.has(k)) cache.set(k, window.localStorage.getItem(k));
    return cache.get(k) ?? null;
  };
  const print = fingerprint(raw);
  if (print === st.print && !opts.fresh) {
    handled = { tag, gen };
    return Promise.resolve('current');
  }
  if (navigator.onLine === false) return Promise.resolve(givenUp ? 'refused' : 'failed');
  const doc = backupDocument({ raw });
  if (doc.blank) return Promise.resolve('off');
  if (opts.background) lastBackgroundAt = now;
  inFlight = upload(key, doc.text, print, gen, !!st.claim, !!opts.background).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function upload(
  key: string,
  text: string,
  print: string,
  gen: number,
  claim: boolean,
  background: boolean,
): Promise<BackupResult> {
  const fail = (lastError: string): BackupResult => {
    if (inboxKey() !== key) return 'failed';
    const prev = stateFor(key);
    const fails = (prev.fails ?? 0) + 1;
    const streak = prev.lastError === lastError ? (prev.streak ?? 1) + 1 : 1;
    setState(key, { lastError, fails, streak, lastTryAt: new Date().toISOString() });
    return backupUnusable({ lastError, streak }) || fails >= GIVE_UP_AFTER ? 'refused' : 'failed';
  };
  const gz = await gzipText(text);
  let r: Response;
  try {
    const headers: Record<string, string> = {
      'Content-Type': gz ? 'application/gzip' : 'application/json',
      'x-inbox-key': key,
    };
    if (gz) headers['x-backup-encoding'] = 'gzip';
    if (claim) headers['x-backup-force'] = '1';
    // Only a small body may outlive the page (keepalive is capped at 64 KB).
    const small = background && (gz ? gz.byteLength : text.length * 3) < KEEPALIVE_BYTES;
    r = await fetch(`/api/backup?day=${localDayKey(new Date())}&device=${deviceId(key)}`, {
      method: 'PUT',
      headers,
      body: gz ?? text,
      keepalive: small,
    });
  } catch {
    return fail('network');
  }
  // The address was changed while this was on its way: its result is about the old one.
  if (inboxKey() !== key) return 'failed';
  if (r.status === 409) {
    setState(key, {
      held: true,
      lastError: undefined,
      fails: undefined,
      streak: undefined,
      lastTryAt: undefined,
    });
    return 'held';
  }
  // Too large, a bad request or no store behind the route: trying again changes nothing (backupUnusable).
  if (!r.ok) return fail(`http-${r.status}`);
  setState(key, {
    lastAt: new Date().toISOString(),
    print,
    claim: undefined,
    held: undefined,
    lastError: undefined,
    fails: undefined,
    streak: undefined,
    lastTryAt: undefined,
  });
  handled = { tag: tagOf(key), gen };
  return 'saved';
}

export function setServerBackupOff(off: boolean) {
  const key = inboxKey();
  setState(key, {
    off,
    lastError: undefined,
    fails: undefined,
    streak: undefined,
    lastTryAt: undefined,
  });
  if (!off) void syncServerBackup({ force: true, fresh: true });
}

/**
 * This copy's ledger is the one to keep: its next upload goes through even
 * though the server holds a backup it did not write (the other files stay
 * restorable until newer ones push them out).
 */
export function claimServerBackup(): Promise<BackupResult> {
  const key = inboxKey();
  if (!key) return Promise.resolve('off');
  setState(key, {
    claim: true,
    held: undefined,
    lastError: undefined,
    fails: undefined,
    streak: undefined,
    lastTryAt: undefined,
  });
  return syncServerBackup({ force: true, fresh: true });
}

/** Backups kept under an address, newest first; null when the server could not be asked. */
export async function listServerBackups(key: string): Promise<ServerBackupMeta[] | null> {
  try {
    const r = await fetch('/api/backup?list=1', {
      headers: { 'x-inbox-key': key },
      cache: 'no-store',
    });
    if (!r.ok) return null;
    return ((await r.json()) as { backups?: ServerBackupMeta[] }).backups ?? [];
  } catch {
    return null;
  }
}

/** `data: null` — the server answered and holds no (readable) backup. `ok: false` — it could not be asked. */
export type FetchedBackup = { ok: true; data: BackupFile | null } | { ok: false };

/**
 * A backup response as text: gzip (said by the header, or recognised by its
 * first bytes) or plain JSON. Null when it is gzip and this browser cannot
 * open it — not the same as "no backup".
 */
async function responseText(r: Response): Promise<string | null> {
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (r.headers.get('x-backup-encoding') === 'gzip' || isGzip(bytes)) return gunzipText(bytes);
  return new TextDecoder().decode(bytes);
}

/** Download one backup (the newest when no id is given). */
export async function fetchServerBackup(key: string, id?: string): Promise<FetchedBackup> {
  try {
    const r = await fetch(`/api/backup${id ? `?id=${encodeURIComponent(id)}` : ''}`, {
      headers: { 'x-inbox-key': key },
      cache: 'no-store',
    });
    if (!r.ok) return { ok: false };
    const text = await responseText(r);
    if (text === null) return { ok: false };
    const data = JSON.parse(text) as BackupFile | null;
    const usable = Array.isArray(data?.transactions) && Array.isArray(data?.accounts);
    return { ok: true, data: usable ? data : null };
  } catch {
    return { ok: false };
  }
}

/**
 * Replace this device's data with a server backup. `key` stays the address in
 * use whatever the backup recorded. The restored ledger is not re-sent as if
 * it had changed, and what this copy saves next builds on that backup — so it
 * goes through even though another copy wrote it.
 */
export function restoreServerBackup(data: BackupFile, key: string) {
  applyBackup(data);
  writeStorageValue(KEYS.inboxKey, key);
  const st = stateFor(key);
  writeStorageValue<ServerBackupState>(SERVER_BACKUP_KEY, {
    off: st.off,
    device: st.device,
    tag: tagOf(key),
    lastAt: new Date().toISOString(),
    print: fingerprint(),
    claim: true,
  });
  handled = { tag: tagOf(key), gen: generationOf(WATCHED) };
}

/** Forget the backups kept under an address that is being replaced. */
export function forgetServerBackups(key: string) {
  fetch('/api/backup', {
    method: 'DELETE',
    headers: { 'x-inbox-key': key },
    keepalive: true,
  }).catch(() => {});
}

/** "거래 312건 · 계좌 14개" */
export function describeBackup(b: BackupFile): string {
  const accounts = b.accounts.filter((a) => a.id !== 'a-default' && a.id !== 'b-default').length;
  return `거래 ${b.transactions.length.toLocaleString('ko-KR')}건 · 계좌 ${accounts}개`;
}
