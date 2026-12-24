'use client';

import { ensureAutoCardPayment } from '@/lib/auto-card-payment';
import { ensureAutoLoanPayment } from '@/lib/auto-loan-payment';
import { ensureAutoRecurring } from '@/lib/auto-recurring';
import { generationOf, keyGeneration } from '@/lib/dirty';
import { MIRRORED, REMOTE_LISTS, REMOTE_VALUES } from '@/lib/persisted-keys';
import { normalizePrinciples } from '@/lib/principles';
import { normalizeProfile } from '@/lib/profile';
import { storedJson } from '@/lib/server-backup';
import {
  addTransactions,
  allTransactions,
  patchTransactions,
  removeTransactions,
  updateTransaction,
  updateTransactions,
} from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import {
  createValueStore,
  readStorageValue,
  removeStorageValue,
  writeStorageText,
  writeStorageValue,
} from '@/lib/store-factory';
import { TAXPAYER_LABEL } from '@/lib/taxpayer';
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

  // What each step changed, so 되돌리기 takes back exactly that — never a copy
  // of the whole ledger written over rows recorded since (a card notice
  // imported while the toast was up, a row typed in the meantime).
  const steps: Undo[] = [];
  const log: CloudLogEntry[] = [];
  for (const o of ops) {
    const { result, undo } = applyOp(o.op);
    steps.push(...undo);
    // Persist the ack before the next op so a crash can't replay this one.
    const acks = readStorageValue<Ack[]>(KEYS.syncAcks, []);
    window.localStorage.setItem(KEYS.syncAcks, JSON.stringify([...acks, { id: o.id, result }]));
    log.push({ at: new Date().toISOString(), note: o.note || '수정', result });
  }
  // An edit may add an item that is already due (e.g. today's loan payment).
  steps.push(...generate());
  writeStorageValue(
    KEYS.syncLog,
    [...log.reverse(), ...readStorageValue<CloudLogEntry[]>(KEYS.syncLog, [])].slice(0, 30),
  );

  // Confirm + upload the result right away so the chat side sees it.
  await exchange(true);

  let undone = false;
  return {
    notes: log.filter((l) => l.result === 'ok').map((l) => l.note),
    failed: log.filter((l) => l.result !== 'ok').length,
    undo: () => {
      if (undone) return;
      undone = true;
      undoSteps(steps);
      void syncCloud();
    },
  };
}

/* ─── Undo ───────────────────────────────────────────────────────────── */

/**
 * What one step of an applied batch changed, as it was right before and right
 * after the step. Undone newest first, against the data as it is by then.
 */
type Undo =
  /** Rows the step put in the ledger. */
  | { kind: 'added'; ids: string[] }
  /** Rows the step took out. `quiet`: taking them out moved no balance (keepBalances). */
  | { kind: 'removed'; rows: Transaction[]; quiet: boolean }
  /** Rows the step edited. */
  | { kind: 'edited'; rows: Array<[before: Transaction, after: Transaction]> }
  /**
   * A list's items. `byRows`: what moved its running totals (a balance, a
   * loan's remaining) were rows the step wrote — taking those rows out puts
   * the totals back, so they are left to that.
   */
  | { kind: 'list'; key: string; before: Item[]; after: Item[]; byRows: boolean }
  /** A whole value; `before` is its stored text, null when there was none. */
  | { kind: 'value'; key: string; before: string | null; after: unknown }
  /** A value kept as plain text (a generator's last run); `before` null when there was none. */
  | { kind: 'text'; key: string; before: string | null; after: string };

/**
 * Totals the ledger's rows keep moving. A hand edit to one is undone as the
 * amount it moved, so a card notice that moved the same balance since stays.
 */
const RUNNING: Record<string, readonly string[]> = {
  [KEYS.accounts]: ['balance'],
  [KEYS.loans]: ['remaining'],
};

/** The lists the generators below write besides the ledger. */
const GENERATED = [KEYS.accounts, KEYS.loans, KEYS.recurring] as const;
/**
 * Their last runs, plain text: what an item saved without its own cursor
 * counts from. Left moved after an undo, a payment the undo took out for such
 * an item would never be posted again.
 */
const LAST_RUNS = [KEYS.autoRecurringLast, KEYS.autoLoanLast] as const;

/** Run the generators — and keep what they wrote, so an undo takes that back too. */
function generate(): Undo[] {
  const ids = new Set(allTransactions().map((t) => t.id));
  const lists = GENERATED.map((key) => ({
    key,
    gen: keyGeneration(key),
    raw: window.localStorage.getItem(key),
  }));
  const runs = LAST_RUNS.map((key) => ({ key, before: window.localStorage.getItem(key) }));
  each([ensureAutoRecurring, ensureAutoLoanPayment, ensureAutoCardPayment]);
  const out: Undo[] = [];
  for (const r of runs) {
    const after = window.localStorage.getItem(r.key);
    if (after !== null && after !== r.before) {
      out.push({ kind: 'text', key: r.key, before: r.before, after });
    }
  }
  for (const l of lists) {
    if (keyGeneration(l.key) === l.gen) continue;
    out.push({
      kind: 'list',
      key: l.key,
      before: parseList(l.raw),
      after: readStorageValue<Item[]>(l.key, []),
      byRows: true,
    });
  }
  const added = allTransactions().filter((t) => !ids.has(t.id));
  if (added.length > 0) out.push({ kind: 'added', ids: added.map((t) => t.id) });
  return out;
}

function parseList(raw: string | null): Item[] {
  try {
    const v = raw === null ? [] : (JSON.parse(raw) as unknown);
    return Array.isArray(v) ? (v as Item[]) : [];
  } catch {
    return [];
  }
}

function undoSteps(steps: Undo[]) {
  for (const step of [...steps].reverse()) {
    try {
      undoStep(step);
    } catch {
      // the steps before it still go back
    }
  }
}

function undoStep(u: Undo) {
  if (u.kind === 'added') {
    const have = new Set(allTransactions().map((t) => t.id));
    // A card notice imported since may have found the row as its own charge
    // and recorded nothing else: that row stays, or the payment is gone.
    const log = readStorageValue<{ status?: unknown; txId?: unknown }[]>(KEYS.inboxLog, []);
    const claimed = new Set(
      (Array.isArray(log) ? log : []).flatMap((e) => (e?.status === 'duplicate' ? [e.txId] : [])),
    );
    removeTransactions(u.ids.filter((id) => have.has(id) && !claimed.has(id)));
    return;
  }
  if (u.kind === 'removed') {
    const have = new Set(allTransactions().map((t) => t.id));
    const back = u.rows.filter((t) => !have.has(t.id));
    if (back.length === 0) return;
    if (!u.quiet) {
      addTransactions(back);
      return;
    }
    // Taken out without moving a balance: back the same way.
    addTransactions(back.map((t) => ({ ...t, opening: true })));
    patchTransactions(
      back.filter((t) => t.opening !== true).map((t) => t.id),
      { opening: undefined },
    );
    return;
  }
  if (u.kind === 'edited') {
    const now = new Map(allTransactions().map((t) => [t.id, t]));
    const edits: Array<[string, Partial<Transaction>]> = [];
    for (const [before, after] of u.rows) {
      const cur = now.get(before.id);
      const patch = cur ? revertFields(before, after, cur) : null;
      if (patch) edits.push([before.id, patch as Partial<Transaction>]);
    }
    // Through the ledger, so balances and a transfer's other leg follow.
    updateTransactions(edits);
    return;
  }
  if (u.kind === 'list') {
    const cur = readStorageValue<Item[]>(u.key, []);
    if (!Array.isArray(cur)) return;
    const before = new Map(u.before.map((i, at) => [i.id, { item: i, at }]));
    const after = new Map(u.after.map((i) => [i.id, i]));
    const running = RUNNING[u.key] ?? [];
    let changed = false;
    const next = cur.flatMap((c) => {
      const a = after.get(c.id);
      if (!a) return [c];
      const b = before.get(c.id)?.item;
      if (!b) {
        // Added by the step: out again, unless it was changed since.
        if (!same(c, a)) return [c];
        changed = true;
        return [];
      }
      const patch = revertFields(b, a, c, running, u.byRows);
      if (!patch) return [c];
      changed = true;
      return [withoutUndefined({ ...c, ...patch })];
    });
    // Items the step removed come back where they were.
    for (const [id, { item, at }] of before) {
      if (after.has(id) || next.some((c) => c.id === id)) continue;
      next.splice(Math.min(at, next.length), 0, item);
      changed = true;
    }
    if (changed) writeStorageValue(u.key, next);
    return;
  }
  if (u.kind === 'text') {
    // A generator that has run again since moved it on: that run stands.
    if (window.localStorage.getItem(u.key) !== u.after) return;
    if (u.before === null) removeStorageValue(u.key);
    else writeStorageText(u.key, u.before);
    return;
  }
  // A value written over since keeps what was written.
  let cur: unknown;
  try {
    const raw = window.localStorage.getItem(u.key);
    cur = raw === null ? undefined : JSON.parse(raw);
  } catch {
    return;
  }
  if (!same(cur, u.after)) return;
  if (u.before === null) {
    removeStorageValue(u.key);
    return;
  }
  try {
    writeStorageValue(u.key, JSON.parse(u.before));
  } catch {
    // was not JSON before either
  }
}

/**
 * The fields a step changed, set back — those still as the step left them; a
 * field changed again since keeps that change. A running total is moved back
 * by what the step moved it (or left to the rows, `byRows`).
 */
function revertFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  cur: Record<string, unknown>,
  running: readonly string[] = [],
  byRows = false,
): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {};
  let any = false;
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (k === 'id' || same(before[k], after[k])) continue;
    if (running.includes(k)) {
      const b = before[k];
      const a = after[k];
      const c = cur[k];
      if (byRows || typeof b !== 'number' || typeof a !== 'number' || typeof c !== 'number') {
        continue;
      }
      patch[k] = Math.round((c - (a - b)) * 100) / 100;
      any = true;
      continue;
    }
    if (!same(cur[k], after[k])) continue;
    patch[k] = before[k];
    any = true;
  }
  return any ? patch : null;
}

/** Equal as stored: a field set to undefined is a field not there. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((x, i) => same(x, b[i]))
    );
  }
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const ka = Object.keys(ra).filter((k) => ra[k] !== undefined);
  const kb = Object.keys(rb).filter((k) => rb[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => same(ra[k], rb[k]));
}

function withoutUndefined<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/* ─── Remote edits ───────────────────────────────────────────────────── */

type Item = { id: string } & Record<string, unknown>;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** Every ledger the app has: a row or item filed under any other one breaks the screens that index by it. */
const isScope = (v: unknown) => v === undefined || v === 'personal' || v === 'business';
const isItem = (v: unknown): v is Item =>
  isObject(v) && typeof v.id === 'string' && v.id !== '' && isScope(v.scope);
const isIds = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');
const isTx = (v: unknown): v is Transaction =>
  isItem(v) &&
  typeof v.date === 'string' &&
  Number.isFinite(Date.parse(v.date)) &&
  typeof v.amount === 'number' &&
  Number.isFinite(v.amount) &&
  typeof v.acc === 'string' &&
  typeof v.cat === 'string' &&
  typeof v.merchant === 'string';

/**
 * Whole values a remote `set` may write, made whole the way their stores read
 * them — a partial 원칙 object would otherwise reach screens that expect every
 * field. Undefined: not a value this key can hold.
 */
const NORMALIZE: Record<string, (v: unknown) => unknown> = {
  principles: (v) => normalizePrinciples(v),
  profile: (v) => normalizeProfile(v),
  taxpayerType: (v) => (typeof v === 'string' && Object.hasOwn(TAXPAYER_LABEL, v) ? v : undefined),
};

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
  return applyOp(op).result;
}

type Applied = { result: string; undo: Undo[] };
const fail = (result: string): Applied => ({ result, undo: [] });
const ok = (...undo: Undo[]): Applied => ({ result: 'ok', undo });

function applyOp(op: unknown): Applied {
  try {
    if (!isObject(op) || typeof op.type !== 'string') return fail('error: not an op');

    if (op.type === 'tx.add') {
      if (!Array.isArray(op.items) || !op.items.every(isTx)) return fail('error: bad transactions');
      const have = new Set(allTransactions().map((t) => t.id));
      const fresh: Transaction[] = [];
      for (const t of op.items as Transaction[]) {
        if (have.has(t.id)) continue;
        have.add(t.id);
        fresh.push(op.keepBalances === true ? { ...t, opening: true } : t);
      }
      addTransactions(fresh);
      return ok({ kind: 'added', ids: fresh.map((t) => t.id) });
    }
    if (op.type === 'tx.remove') {
      if (!isIds(op.ids)) return fail('error: bad ids');
      const quiet = op.keepBalances === true;
      const all = allTransactions();
      const was = new Map(all.map((t) => [t.id, t]));
      if (quiet) {
        const ids = new Set(op.ids);
        const pairs = new Set(
          all.filter((t) => ids.has(t.id) && t.transferPairId).map((t) => t.transferPairId),
        );
        const legs = all
          .filter((t) => ids.has(t.id) || (!!t.transferPairId && pairs.has(t.transferPairId)))
          .map((t) => t.id);
        patchTransactions(legs, { opening: true });
      }
      const removed = removeTransactions(op.ids);
      return ok({ kind: 'removed', rows: removed.map((t) => was.get(t.id) ?? t), quiet });
    }
    if (op.type === 'tx.patch') {
      if (typeof op.id !== 'string' || !isObject(op.patch)) return fail('error: bad patch');
      const all = allTransactions();
      const old = all.find((t) => t.id === op.id);
      if (!old) return fail(`error: no transaction ${op.id}`);
      const patch = { ...op.patch } as Partial<Transaction>;
      delete patch.id;
      if (!isTx({ ...old, ...patch, id: old.id })) return fail('error: bad patch');
      // A transfer's other leg follows the edit.
      const legs = all.filter(
        (t) => t.id === old.id || (!!old.transferPairId && t.transferPairId === old.transferPairId),
      );
      updateTransaction(old.id, patch);
      const now = new Map(allTransactions().map((t) => [t.id, t]));
      const rows: Array<[Transaction, Transaction]> = [];
      for (const t of legs) {
        const after = now.get(t.id);
        if (after) rows.push([t, after]);
      }
      return ok({ kind: 'edited', rows });
    }

    if (typeof op.key !== 'string') return fail('error: no key');
    if (op.type === 'set') {
      const listKey = LISTS[op.key];
      const storageKey = listKey ?? VALUES[op.key];
      if (!storageKey) return fail(`error: unknown key ${op.key}`);
      if (listKey && !(Array.isArray(op.value) && op.value.every(isItem))) {
        return fail('error: bad list');
      }
      if (op.value === undefined || op.value === null) return fail('error: no value');
      if (listKey) {
        const before = readStorageValue<Item[]>(storageKey, []);
        const next = stampNew(op.key, op.value as Item[], new Set(before.map((i) => i.id)));
        writeStorageValue(storageKey, next);
        return ok({ kind: 'list', key: storageKey, before, after: next, byRows: false });
      }
      const value = NORMALIZE[op.key] ? NORMALIZE[op.key](op.value) : op.value;
      if (value === undefined) return fail('error: bad value');
      const before = window.localStorage.getItem(storageKey);
      writeStorageValue(storageKey, value);
      return ok({ kind: 'value', key: storageKey, before, after: value });
    }

    const storageKey = LISTS[op.key];
    if (!storageKey) return fail(`error: unknown key ${op.key}`);
    const list = readStorageValue<Item[]>(storageKey, []);
    const wrote = (next: Item[]) => {
      writeStorageValue(storageKey, next);
      return ok({ kind: 'list', key: storageKey, before: list, after: next, byRows: false });
    };
    if (op.type === 'upsert') {
      if (!Array.isArray(op.items) || !op.items.every(isItem)) return fail('error: bad items');
      const incoming = new Map((op.items as Item[]).map((i) => [i.id, i]));
      const next = list.map((i) => incoming.get(i.id) ?? i);
      const known = new Set(list.map((i) => i.id));
      for (const i of stampNew(op.key, [...incoming.values()], known)) {
        if (!known.has(i.id)) next.push(i);
      }
      return wrote(next);
    }
    if (op.type === 'patch') {
      if (typeof op.id !== 'string' || !isObject(op.patch)) return fail('error: bad patch');
      const target = list.find((i) => i.id === op.id);
      if (!target) return fail(`error: no ${op.key} item ${op.id}`);
      const merged = { ...target, ...op.patch, id: target.id };
      if (!isItem(merged)) return fail('error: bad patch');
      return wrote(list.map((i) => (i.id === op.id ? merged : i)));
    }
    if (op.type === 'remove') {
      if (!isIds(op.ids)) return fail('error: bad ids');
      const ids = new Set(op.ids);
      return wrote(list.filter((i) => !ids.has(i.id)));
    }
    return fail(`error: unknown op ${op.type}`);
  } catch (e) {
    return fail(`error: ${e instanceof Error ? e.message : 'failed'}`);
  }
}
