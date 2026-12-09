'use client';

import { ensureAutoCardPayment } from '@/lib/auto-card-payment';
import { ensureAutoLoanPayment } from '@/lib/auto-loan-payment';
import { ensureAutoRecurring } from '@/lib/auto-recurring';
import { generationOf, keyGeneration } from '@/lib/dirty';
import { MIRRORED, REMOTE_LISTS, REMOTE_VALUES } from '@/lib/persisted-keys';
import { storedJson } from '@/lib/server-backup';
import {
  addTransactions,
  allTransactions,
  patchTransactions,
  removeTransactions,
  updateTransaction,
} from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { createValueStore, readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { Transaction } from '@/lib/types';

/**
 * Cloud mirror + remote edit queue (Supabase RPC `budget_sync`).
 *
 * The device stays the source of truth. Each round trip uploads the keys that
 * were written since they were last pushed and pulls the edits queued for this
 * device — written by Claude from a chat session — applies them through the
 * same storage primitives the UI uses, and acknowledges them. Until the
 * device's vault is approved on the server, nothing is uploaded and nothing is
 * served.
 *
 * Cheap in the background: which keys changed comes from the write
 * generations in lib/dirty.ts. After a launch each key is compared once with
 * the fingerprint stored when it was last pushed; from then on a key that was
 * not written is not even read. Changed values are spliced into the request as
 * stored — never parsed and serialised again.
 */

const BASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const API_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

/** Uploaded keys and remote-edit names — see lib/persisted-keys.ts. The inbox secret is never mirrored. */
const LISTS = REMOTE_LISTS;
const VALUES = REMOTE_VALUES;

export type CloudStatus = {
  status: 'pending' | 'approved';
  /** Short code that identifies this device's vault on the server. */
  code: string;
  at: string;
};
export type CloudLogEntry = { at: string; note: string; result: string };
export type AppliedBatch = { notes: string[]; failed: number; undo: () => void };

type Ack = { id: number; result: string };
type ServerOp = { id: number; op: unknown; note: string };
type ServerReply = { status: 'pending' | 'approved'; code: string; ops?: ServerOp[] };

export const cloudSyncConfigured = () => !!BASE_URL && !!API_KEY;

export const useCloudStatus = createValueStore<CloudStatus | null>(KEYS.syncStatus, null);
export const useCloudLog = createValueStore<CloudLogEntry[]>(KEYS.syncLog, []);
export const useCloudOff = createValueStore<number>(KEYS.syncOff, 0);

export const cloudSyncOff = () =>
  typeof window !== 'undefined' && window.localStorage.getItem(KEYS.syncOff) === '1';

export function setCloudSyncOff(off: boolean) {
  // Through the store so the settings page re-renders.
  writeStorageValue(KEYS.syncOff, off ? 1 : 0);
  if (!off) void syncCloud();
}

function deviceKey(): string {
  const saved = window.localStorage.getItem(KEYS.syncKey);
  if (saved) return saved;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  window.localStorage.setItem(KEYS.syncKey, key);
  return key;
}

function deviceLabel(): string {
  const ua = navigator.userAgent;
  const device = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Mac/.test(ua)
            ? 'Mac'
            : 'device';
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return `${device} · ${standalone ? 'home-screen app' : 'browser'} · ${window.location.host}`;
}

/** FNV-1a — cheap change detection for a raw localStorage string. */
function fingerprint(raw: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${raw.length}:${h >>> 0}`;
}

/**
 * Per mirrored key: the write generation the mirror is known to hold (pushed,
 * or found equal to the pushed fingerprint). Empty after a launch.
 */
const mirrored = new Map<string, number>();
/** generationOf(MIRRORED) at a moment every mirrored key was known to be held. */
let allHeldAt = -1;

function noteAllHeld() {
  if (MIRRORED.every((key) => mirrored.get(key) === keyGeneration(key))) {
    allHeldAt = generationOf(MIRRORED);
  }
}

type Upload = {
  /** The `p_state` object as JSON text. */
  state: string;
  marks: Record<string, string>;
  gens: Map<string, number>;
};
const NOTHING: Upload = { state: '{}', marks: {}, gens: new Map() };

function changedState(): Upload {
  // Nothing mirrored was written since everything was last known to be held.
  if (generationOf(MIRRORED) === allHeldAt) return NOTHING;
  const pushed = readStorageValue<Record<string, string>>(KEYS.syncPushed, {});
  const parts: string[] = [];
  const marks: Record<string, string> = {};
  const gens = new Map<string, number>();
  for (const key of MIRRORED) {
    const gen = keyGeneration(key);
    // Not written since it was pushed or checked: not even read.
    if (mirrored.get(key) === gen) continue;
    const raw = window.localStorage.getItem(key);
    const mark = raw === null ? null : fingerprint(raw);
    // Absent, unchanged since it was pushed, or not JSON — nothing to send.
    const json = mark === null || pushed[key] === mark ? null : storedJson(raw);
    if (json === null || mark === null) {
      mirrored.set(key, gen);
      continue;
    }
    parts.push(`${JSON.stringify(key)}:${json}`);
    marks[key] = mark;
    gens.set(key, gen);
  }
  if (parts.length === 0) noteAllHeld();
  return parts.length === 0 ? NOTHING : { state: `{${parts.join(',')}}`, marks, gens };
}

/** keepalive requests are capped at 64 KB. */
const KEEPALIVE_BYTES = 60_000;

async function call(state: string, acks: Ack[], keepalive: boolean): Promise<ServerReply | null> {
  // Spliced, not serialised: `state` is already JSON text.
  const body = `{"p_key":${JSON.stringify(deviceKey())},"p_label":${JSON.stringify(deviceLabel())},"p_state":${state},"p_acks":${JSON.stringify(acks)}}`;
  const small =
    keepalive &&
    body.length < KEEPALIVE_BYTES &&
    new TextEncoder().encode(body).length < KEEPALIVE_BYTES;
  try {
    const res = await fetch(`${BASE_URL}/rest/v1/rpc/budget_sync`, {
      method: 'POST',
      headers: {
        apikey: API_KEY as string,
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'application/json',
      },
      body,
      // keepalive bodies are capped at 64KB; only a small one is sent that way.
      keepalive: small,
    });
    if (!res.ok) return null;
    return (await res.json()) as ServerReply;
  } catch {
    return null;
  }
}

/* ─── Backoff ────────────────────────────────────────────────────────── */

/** Failed round trips in a row; scheduled syncs wait until `retryAt`. */
let failures = 0;
let retryAt = 0;
/** 20 s, 40 s, 80 s … capped at 10 minutes. */
export const cloudBackoffMs = (fails: number) => Math.min(10 * 60_000, 20_000 * 2 ** (fails - 1));

function noteResult(ok: boolean) {
  if (ok) {
    failures = 0;
    retryAt = 0;
    return;
  }
  failures++;
  retryAt = Date.now() + cloudBackoffMs(failures);
}

/** One round trip: upload what changed, send pending acks, return the server's reply. */
async function exchange(approved: boolean, keepalive = false): Promise<ServerReply | null> {
  const upload = approved ? changedState() : NOTHING;
  const acks = readStorageValue<Ack[]>(KEYS.syncAcks, []);
  const reply = await call(upload.state, acks, keepalive);
  noteResult(reply !== null);
  if (!reply) return null;
  if (reply.status === 'approved') {
    if (upload.gens.size > 0) {
      const pushed = readStorageValue<Record<string, string>>(KEYS.syncPushed, {});
      window.localStorage.setItem(KEYS.syncPushed, JSON.stringify({ ...pushed, ...upload.marks }));
      // A key written while the request was out has a newer generation: it goes next time.
      for (const [key, gen] of upload.gens) mirrored.set(key, gen);
      noteAllHeld();
    }
    if (acks.length > 0) {
      // Keep any ack recorded while the request was in flight.
      const sent = new Set(acks.map((a) => a.id));
      const rest = readStorageValue<Ack[]>(KEYS.syncAcks, []).filter((a) => !sent.has(a.id));
      window.localStorage.setItem(KEYS.syncAcks, JSON.stringify(rest));
    }
  }
  const status: CloudStatus = {
    status: reply.status,
    code: reply.code,
    at: new Date().toISOString(),
  };
  writeStorageValue(KEYS.syncStatus, status);
  return reply;
}

let inFlight: Promise<AppliedBatch | null> | null = null;

/**
 * Sync with the cloud. Resolves to the batch of remote edits it applied, if any.
 * Single-flight; a no-op when not configured or switched off.
 *
 * `scheduled` — a timer or the app changing visibility, not a person or the
 * network coming back: it waits out the backoff after failed round trips.
 * `keepalive` — the app is leaving the screen; a small upload may outlive it.
 */
export function syncCloud(
  opts: { keepalive?: boolean; scheduled?: boolean } = {},
): Promise<AppliedBatch | null> {
  if (typeof window === 'undefined' || !cloudSyncConfigured() || cloudSyncOff()) {
    return Promise.resolve(null);
  }
  // Vercel's deploy screenshot bots run the app too; they would each register a vault.
  if (navigator.webdriver || /HeadlessChrome/.test(navigator.userAgent)) {
    return Promise.resolve(null);
  }
  if (inFlight) return inFlight;
  if (opts.scheduled && Date.now() < retryAt) return Promise.resolve(null);
  inFlight = run(opts.keepalive ?? false).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** Steps that must not stop the ones after them when they throw. */
function each(steps: (() => void)[]) {
  for (const step of steps) {
    try {
      step();
    } catch {
      // the next launch tries again
    }
  }
}

async function run(keepalive: boolean): Promise<AppliedBatch | null> {
  const before = readStorageValue<CloudStatus | null>(KEYS.syncStatus, null);
  let reply = await exchange(before?.status === 'approved', keepalive);
  if (!reply || reply.status !== 'approved') return null;
  if (before?.status !== 'approved') {
    // Just approved: this reply came from an empty upload, so send the full mirror now.
    reply = await exchange(true);
    if (!reply || reply.status !== 'approved') return null;
  }

  // An op whose ack is still queued was applied already — never apply it twice.
  const acked = new Set(readStorageValue<Ack[]>(KEYS.syncAcks, []).map((a) => a.id));
  const ops = (reply.ops ?? []).filter((o) => !acked.has(o.id));
  if (ops.length === 0) return null;

  const snapshot = MIRRORED.map((key) => [key, window.localStorage.getItem(key)] as const);
  const log: CloudLogEntry[] = [];
  for (const o of ops) {
    const result = applyRemoteOp(o.op);
    // Persist the ack before the next op so a crash can't replay this one.
    const acks = readStorageValue<Ack[]>(KEYS.syncAcks, []);
    window.localStorage.setItem(KEYS.syncAcks, JSON.stringify([...acks, { id: o.id, result }]));
    log.push({ at: new Date().toISOString(), note: o.note || '수정', result });
  }
  // An edit may add an item that is already due (e.g. today's loan payment).
  each([ensureAutoRecurring, ensureAutoLoanPayment, ensureAutoCardPayment]);
  writeStorageValue(
    KEYS.syncLog,
    [...log.reverse(), ...readStorageValue<CloudLogEntry[]>(KEYS.syncLog, [])].slice(0, 30),
  );

  // Confirm + upload the result right away so the chat side sees it.
  await exchange(true);

  return {
    notes: log.filter((l) => l.result === 'ok').map((l) => l.note),
    failed: log.filter((l) => l.result !== 'ok').length,
    undo: () => {
      for (const [key, raw] of snapshot) {
        if (raw === null) continue;
        try {
          writeStorageValue(key, JSON.parse(raw));
        } catch {
          // was not JSON before either
        }
      }
      void syncCloud();
    },
  };
}

/* ─── Remote edits ───────────────────────────────────────────────────── */

type Item = { id: string } & Record<string, unknown>;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isItem = (v: unknown): v is Item => isObject(v) && typeof v.id === 'string' && v.id !== '';
const isIds = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');
const isTx = (v: unknown): v is Transaction =>
  isItem(v) &&
  typeof v.date === 'string' &&
  typeof v.amount === 'number' &&
  Number.isFinite(v.amount) &&
  typeof v.acc === 'string' &&
  typeof v.cat === 'string' &&
  typeof v.merchant === 'string';

/**
 * A loan or 정기결제 that arrives without a cursor would be back-filled for the
 * past three months by its generator; one added here starts counting from now.
 */
function stampNew<T extends { id: string }>(key: string, items: T[], known: Set<string>): T[] {
  if (key !== 'loans' && key !== 'recurring') return items;
  const now = new Date().toISOString();
  return items.map((i) =>
    known.has(i.id) || (i as { postedThrough?: unknown }).postedThrough
      ? i
      : { ...i, postedThrough: now },
  );
}

/**
 * Apply one remote edit. Returns 'ok' or 'error: …' — never throws, so one bad
 * edit can't block the queue behind it.
 *
 *   { type: 'upsert', key, items: [{ id, … }] }      insert or replace by id
 *   { type: 'patch',  key, id, patch: { … } }        merge fields into one item
 *   { type: 'remove', key, ids: [...] }
 *   { type: 'set',    key, value }                   replace a whole collection / value
 *   { type: 'tx.add',    items: [Transaction], keepBalances? }
 *   { type: 'tx.patch',  id, patch }
 *   { type: 'tx.remove', ids, keepBalances? }
 *
 * Transaction edits go through the same storage primitives as the screens, so
 * balances, 대납 settlements and loan principal follow them. `keepBalances`
 * rows are history only: added ones are marked `opening` (their amount is
 * already in the balance), removed ones are marked so first — a transfer's
 * other leg with them.
 *
 * `key` is a collection name (accounts, loans, recurring, investments, goals, …)
 * or, for `set`, also budgets / profile / businessProfile / yearlyGoals / taxpayerType.
 */
export function applyRemoteOp(op: unknown): string {
  try {
    if (!isObject(op) || typeof op.type !== 'string') return 'error: not an op';

    if (op.type === 'tx.add') {
      if (!Array.isArray(op.items) || !op.items.every(isTx)) return 'error: bad transactions';
      const have = new Set(allTransactions().map((t) => t.id));
      const fresh: Transaction[] = [];
      for (const t of op.items as Transaction[]) {
        if (have.has(t.id)) continue;
        have.add(t.id);
        fresh.push(op.keepBalances === true ? { ...t, opening: true } : t);
      }
      addTransactions(fresh);
      return 'ok';
    }
    if (op.type === 'tx.remove') {
      if (!isIds(op.ids)) return 'error: bad ids';
      if (op.keepBalances === true) {
        const ids = new Set(op.ids);
        const all = allTransactions();
        const pairs = new Set(
          all.filter((t) => ids.has(t.id) && t.transferPairId).map((t) => t.transferPairId),
        );
        const legs = all
          .filter((t) => ids.has(t.id) || (!!t.transferPairId && pairs.has(t.transferPairId)))
          .map((t) => t.id);
        patchTransactions(legs, { opening: true });
      }
      removeTransactions(op.ids);
      return 'ok';
    }
    if (op.type === 'tx.patch') {
      if (typeof op.id !== 'string' || !isObject(op.patch)) return 'error: bad patch';
      const old = allTransactions().find((t) => t.id === op.id);
      if (!old) return `error: no transaction ${op.id}`;
      const patch = { ...op.patch } as Partial<Transaction>;
      delete patch.id;
      if (!isTx({ ...old, ...patch, id: old.id })) return 'error: bad patch';
      updateTransaction(old.id, patch);
      return 'ok';
    }

    if (typeof op.key !== 'string') return 'error: no key';
    if (op.type === 'set') {
      const storageKey = LISTS[op.key] ?? VALUES[op.key];
      if (!storageKey) return `error: unknown key ${op.key}`;
      if (LISTS[op.key] && !(Array.isArray(op.value) && op.value.every(isItem))) {
        return 'error: bad list';
      }
      if (op.value === undefined || op.value === null) return 'error: no value';
      const known = LISTS[op.key]
        ? new Set(readStorageValue<Item[]>(storageKey, []).map((i) => i.id))
        : new Set<string>();
      writeStorageValue(
        storageKey,
        LISTS[op.key] ? stampNew(op.key, op.value as Item[], known) : op.value,
      );
      return 'ok';
    }

    const storageKey = LISTS[op.key];
    if (!storageKey) return `error: unknown key ${op.key}`;
    const list = readStorageValue<Item[]>(storageKey, []);
    if (op.type === 'upsert') {
      if (!Array.isArray(op.items) || !op.items.every(isItem)) return 'error: bad items';
      const incoming = new Map((op.items as Item[]).map((i) => [i.id, i]));
      const next = list.map((i) => incoming.get(i.id) ?? i);
      const known = new Set(list.map((i) => i.id));
      for (const i of stampNew(op.key, [...incoming.values()], known)) {
        if (!known.has(i.id)) next.push(i);
      }
      writeStorageValue(storageKey, next);
      return 'ok';
    }
    if (op.type === 'patch') {
      if (typeof op.id !== 'string' || !isObject(op.patch)) return 'error: bad patch';
      if (!list.some((i) => i.id === op.id)) return `error: no ${op.key} item ${op.id}`;
      const patch = op.patch;
      writeStorageValue(
        storageKey,
        list.map((i) => (i.id === op.id ? { ...i, ...patch, id: i.id } : i)),
      );
      return 'ok';
    }
    if (op.type === 'remove') {
      if (!isIds(op.ids)) return 'error: bad ids';
      const ids = new Set(op.ids);
      writeStorageValue(
        storageKey,
        list.filter((i) => !ids.has(i.id)),
      );
      return 'ok';
    }
    return `error: unknown op ${op.type}`;
  } catch (e) {
    return `error: ${e instanceof Error ? e.message : 'failed'}`;
  }
}
