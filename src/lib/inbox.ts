'use client';

import { parseServerQueues, type ServerQueues } from '@/lib/capture-health';
import { issuerKind, type ParseResult, parseCardNotification } from '@/lib/card-notification';
import { CATEGORY_RULES_KEY, type CategoryRule } from '@/lib/category-rules';
import {
  accountedIds,
  cardLabel,
  cardPatch,
  currenciesNeeded,
  type ImportContext,
  type ImportPlan,
  type InboxItem,
  type InboxLogEntry,
  planImport,
  resolveAccount,
  resolveCategory,
  sameCard,
} from '@/lib/inbox-import';
import { colorFor } from '@/lib/institutions';
import { adjustAccountBalance, isHistoryOnly } from '@/lib/integrity';
import { fxRateToKRW } from '@/lib/quotes';
import { canReimburse, toBusinessPatch } from '@/lib/reimburse';
import { type BackupResult, forgetServerBackups, syncServerBackup } from '@/lib/server-backup';
import {
  addTransactions,
  allTransactions,
  patchTransactions,
  removeTransaction,
  updateTransaction,
  updateTransactions,
} from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import {
  createListStore,
  createValueStore,
  readStorageValue,
  writeStorageValue,
} from '@/lib/store-factory';
import type { Account, CardRef, CustomCategory, Scope, Transaction } from '@/lib/types';

/**
 * Client half of card-notification auto-record: owns the secret inbox key,
 * drains /api/inbox, and applies the import plan to the ledger.
 */

export type InboxStatus = {
  lastSyncAt?: string;
  lastDeepAt?: string;
  /** 'not-configured' | 'network' | 'http-<code>' | 'import-failed' from the last attempt. */
  lastError?: string;
  /** When pulls started failing — cleared by the next one that works. */
  errorSince?: string;
  /** Arrival time of the newest notice imported: "no notice for 3 days" reads it. */
  lastImportAt?: string;
  /** Capture-health rows the user closed (occurrences, lib/capture-health.ts). */
  dismissed?: string[];
};

export type SyncSummary = {
  added: number;
  cancelled: number;
  refunds: number;
  duplicates: number;
  unparsed: number;
  /** Texts that were not payments (bill notices, transfers). */
  skipped: number;
  /** Card bills announced, saved on their card. */
  bills: number;
  /** Cards an account took as its own in this batch, e.g. "신용카드 ← 현대카드 5678". */
  linked: string[];
  /** Cards still waiting to be told which account they are. */
  asks: number;
  /** The rows this batch recorded (still in the ledger). */
  rows: Transaction[];
};

const NOTHING: SyncSummary = {
  added: 0,
  cancelled: 0,
  refunds: 0,
  duplicates: 0,
  unparsed: 0,
  skipped: 0,
  bills: 0,
  linked: [],
  asks: 0,
  rows: [],
};

export const useInboxKey = createValueStore<string | null>(KEYS.inboxKey, null);
export const useInboxLog = createListStore<InboxLogEntry>(KEYS.inboxLog, []);
export const useInboxStatus = createValueStore<InboxStatus>(KEYS.inboxStatus, {});
/** Paused: the address (and the server backup under it) stays, the queue is not pulled. */
export const useInboxPaused = createValueStore<boolean>(KEYS.inboxPaused, false);

/** A card the user said not to ask about (CardAsk → 무시). */
export type IgnoredCard = CardRef & { id: string };
export const useCardIgnore = createListStore<IgnoredCard>(KEYS.cardIgnore, []);

const MIN_GAP_MS = 15_000;
/** The cheap flag check can miss items if an earlier sync died mid-way; list fully once a day. */
const DEEP_EVERY_MS = 24 * 3_600_000;
const SEEN_MAX = 300;
const LOG_MAX = 100;

export function getInboxKey(): string | null {
  return readStorageValue<string | null>(KEYS.inboxKey, null);
}

export function isInboxPaused(): boolean {
  return readStorageValue<boolean>(KEYS.inboxPaused, false) === true;
}

export function generateInboxKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function inboxUrl(key: string): string {
  return `${window.location.origin}/api/inbox?k=${key}`;
}

function readStatus(): InboxStatus {
  return readStorageValue<InboxStatus>(KEYS.inboxStatus, {});
}

function patchStatus(patch: Partial<InboxStatus>) {
  writeStorageValue<InboxStatus>(KEYS.inboxStatus, { ...readStatus(), ...patch });
}

/** A pull failed: remember why, and since when it has been failing. */
function failStatus(error: string) {
  const cur = readStatus();
  writeStorageValue<InboxStatus>(KEYS.inboxStatus, {
    ...cur,
    lastError: error,
    errorSince: cur.errorSince ?? new Date().toISOString(),
  });
}

/** Close a capture-health row for this occurrence (it comes back with the next one). */
export function dismissCaptureRow(occurrence: string) {
  const cur = readStatus();
  const kept = (cur.dismissed ?? []).filter((d) => d !== occurrence).slice(-4);
  writeStorageValue<InboxStatus>(KEYS.inboxStatus, { ...cur, dismissed: [...kept, occurrence] });
}

// ── What the server says is waiting ──────────────────────────────

/** At most this often on its own: on opening the app and on coming back to it. */
const QUEUES_EVERY_MS = 10 * 60_000;
let queues: ServerQueues | null = null;
/** The address the answer was asked with — another address's answer is no answer. */
let queuesKey: string | null = null;
let queuesTriedAt = 0;
let queuesFlight: Promise<ServerQueues | null> | null = null;
const queueListeners = new Set<() => void>();

/** The last answer about waiting queues, for the address in use (null: not asked yet). */
export function getServerQueues(key: string | null): ServerQueues | null {
  return queues && queuesKey === key ? queues : null;
}

export function subscribeServerQueues(fn: () => void): () => void {
  queueListeners.add(fn);
  return () => {
    queueListeners.delete(fn);
  };
}

/**
 * Ask the server which notice queues are waiting. Throttled (10 minutes, or
 * `maxAgeMs`) and single-flight; the answer is kept in memory only.
 */
export function checkServerQueues(
  opts: { force?: boolean; maxAgeMs?: number } = {},
): Promise<ServerQueues | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  const key = getInboxKey();
  if (queuesFlight) return queuesFlight;
  const age = Date.now() - queuesTriedAt;
  if (!opts.force && queuesKey === key && age < (opts.maxAgeMs ?? QUEUES_EVERY_MS)) {
    return Promise.resolve(getServerQueues(key));
  }
  if (navigator.onLine === false) return Promise.resolve(getServerQueues(key));
  queuesTriedAt = Date.now();
  queuesFlight = fetchQueues(key).finally(() => {
    queuesFlight = null;
  });
  return queuesFlight;
}

async function fetchQueues(key: string | null): Promise<ServerQueues | null> {
  try {
    const r = await fetch('/api/inbox?status=1', {
      headers: key ? { 'x-inbox-key': key } : {},
      cache: 'no-store',
    });
    if (!r.ok) return getServerQueues(key);
    const next = parseServerQueues(await r.json(), Date.now(), getServerQueues(key));
    // The address changed while this was on its way.
    if (!next || getInboxKey() !== key) return getServerQueues(getInboxKey());
    queues = next;
    queuesKey = key;
    for (const fn of queueListeners) fn();
    return next;
  } catch {
    return getServerQueues(key);
  }
}

/** Ask the server whether a store is connected (null = couldn't reach it). */
export async function fetchInboxBackend(): Promise<{ configured: boolean } | null> {
  const q = await checkServerQueues({ maxAgeMs: 60_000 });
  return q ? { configured: q.configured } : null;
}

// Rates fetched on demand for foreign charges when the quote cache has none.
const fetchedFx: Record<string, number> = {};

async function prefetchFx(currencies: string[]) {
  if (currencies.length === 0) return;
  const { fxIdOf, latestQuoteTs } = await import('@/lib/quotes');
  // A cached rate serves while it is under a day old; missing or older, the
  // day's rate is fetched for these notices.
  const maxAgeMs = 24 * 3_600_000;
  const now = Date.now();
  const need: [currency: string, id: string][] = [];
  for (const c of currencies) {
    const id = fxIdOf(c);
    if (!id) continue;
    if (fxRateToKRW(c) !== null && now - latestQuoteTs([id]) < maxAgeMs) {
      // Fresh in the cache: a rate fetched here earlier must not stand in for it.
      delete fetchedFx[c];
      continue;
    }
    need.push([c, id]);
  }
  if (need.length === 0) return;
  try {
    const ids = [...new Set(need.map(([, id]) => id))].join(',');
    const r = await fetch(`/api/quotes?ids=${encodeURIComponent(ids)}`, { cache: 'no-store' });
    if (!r.ok) return;
    const j = (await r.json()) as { quotes?: Record<string, { price?: number }> };
    for (const [c, id] of need) {
      const price = j.quotes?.[id]?.price;
      if (price) fetchedFx[c] = price;
    }
  } catch {
    /* falls back to the cached rate, then the estimate table */
  }
}

function readAccounts(): Account[] {
  // An account written by a remote edit can lack fields the app itself always sets.
  return readStorageValue<Account[]>(KEYS.accounts, []).map((a) =>
    a.scope && typeof a.bank === 'string' && typeof a.name === 'string'
      ? a
      : { ...a, scope: a.scope ?? ('personal' as const), bank: a.bank ?? '', name: a.name ?? '' },
  );
}

function buildContext(): ImportContext {
  const log = readStorageValue<InboxLogEntry[]>(KEYS.inboxLog, []);
  return {
    accounts: readAccounts(),
    history: allTransactions(),
    rules: readStorageValue<CategoryRule[]>(CATEGORY_RULES_KEY, []),
    customCategories: readStorageValue<CustomCategory[]>(KEYS.customCategories, []),
    fxRate: (c) => fxRateToKRW(c) ?? fetchedFx[c] ?? null,
    // Recent entries only: a repeat cancellation notice arrives within minutes.
    log: log.slice(0, 30),
    claimed: log.flatMap((e) => (e.status === 'duplicate' && e.txId ? [e.txId] : [])),
    ignore: readStorageValue<IgnoredCard[]>(KEYS.cardIgnore, []),
  };
}

function prependLog(entries: InboxLogEntry[]) {
  if (entries.length === 0) return;
  const log = readStorageValue<InboxLogEntry[]>(KEYS.inboxLog, []);
  const fresh = new Set(entries.map((e) => e.id));
  writeStorageValue(
    KEYS.inboxLog,
    // A card still waiting for its answer keeps its entries however old: they
    // are the only record of which rows move once it is answered.
    [...entries, ...log.filter((e) => !fresh.has(e.id))].filter((e, i) => i < LOG_MAX || e.card),
  );
}

/** Save what the notices taught before their rows move any balance. */
function applyLearned(learn: ImportPlan['learn']): string[] {
  if (learn.length === 0) return [];
  const linked: string[] = [];
  let accounts = readStorageValue<Account[]>(KEYS.accounts, []);
  for (const { id, patch } of learn) {
    const before = accounts.find((a) => a.id === id);
    if (!before) continue;
    accounts = accounts.map((a) => (a.id === id ? { ...a, ...patch } : a));
    // A bill's amount and day are not a card taken as an account's own.
    if (!patch.cards && !patch.last4 && !patch.bank) continue;
    const card: CardRef = {
      issuer: patch.cards?.at(-1)?.issuer ?? patch.bank,
      last4: patch.last4 ?? patch.cards?.at(-1)?.last4,
    };
    linked.push(`${before.name} ← ${cardLabel(card)}`);
  }
  writeStorageValue(KEYS.accounts, accounts);
  return linked;
}

function applyPlan(plan: ImportPlan): string[] {
  const linked = applyLearned(plan.learn);
  for (const id of plan.remove) {
    for (const t of removeTransaction(id)) {
      // A row from a statement import never moved the balance (the balance
      // typed in already included it), so deleting it does not either — but
      // when it goes because the charge was cancelled, the refund is real.
      if (isHistoryOnly(t)) adjustAccountBalance(t.acc, -t.amount);
    }
  }
  addTransactions(plan.add);
  prependLog([...plan.log].reverse()); // newest first
  return linked;
}

function summarize(plan: ImportPlan, linked: string[]): SyncSummary {
  const count = (s: InboxLogEntry['status']) => plan.log.filter((l) => l.status === s).length;
  const kept = new Map(plan.add.map((t) => [t.id, t]));
  const rows = plan.log.flatMap((l) => {
    const t = l.status === 'added' && l.txId ? kept.get(l.txId) : undefined;
    return t ? [t] : [];
  });
  return {
    // A charge cancelled within the same batch never reached the ledger.
    added: rows.length,
    cancelled: count('cancelled'),
    refunds: count('refund'),
    duplicates: count('duplicate'),
    unparsed: count('unparsed'),
    skipped: count('skipped'),
    bills: plan.learn.filter((l) => l.patch.announcedBill).length,
    linked,
    asks: pendingCards(plan.log).length,
    rows,
  };
}

/**
 * The toast after a sync — only what changed the ledger or needs the user.
 * Notices that were only skipped or already recorded say nothing.
 */
export function describeSync(s: SyncSummary): string | null {
  const parts: string[] = [];
  if (s.added) parts.push(`${s.added}건 기록`);
  if (s.cancelled) parts.push(`${s.cancelled}건 취소 반영`);
  if (s.refunds) parts.push(`${s.refunds}건 환불`);
  if (s.unparsed) parts.push(`${s.unparsed}건 확인 필요`);
  if (s.asks) parts.push(`새 카드 ${s.asks}장`);
  if (s.bills) parts.push(`결제예정 ${s.bills}건 반영`);
  if (parts.length === 0) return s.linked.length > 0 ? `${s.linked[0]} 연결` : null;
  return `카드 알림 ${parts.join(' · ')}${s.linked.length > 0 ? ` · ${s.linked[0]} 연결` : ''}`;
}

// ── Cards no account is known to own ─────────────────────────────

export type PendingCard = {
  card: CardRef;
  /** Log entries (newest first) whose rows wait on the answer. */
  entries: InboxLogEntry[];
};

/** Cards the notices named that still need to be told which account they are. */
export function pendingCards(log: InboxLogEntry[]): PendingCard[] {
  const out: PendingCard[] = [];
  for (const e of log) {
    if (!e.card) continue;
    const hit = out.find((p) => sameCard(p.card, e.card as CardRef));
    if (hit) hit.entries.push(e);
    else out.push({ card: e.card, entries: [e] });
  }
  return out;
}

/** Where a pending card's rows sit for now. */
export function pendingAccountId(p: PendingCard): string | undefined {
  const ids = p.entries.flatMap((e) => (e.txId ? [e.txId] : []));
  if (ids.length === 0) return undefined;
  const want = new Set(ids);
  const found = new Map<string, string>();
  for (const t of allTransactions()) if (want.has(t.id)) found.set(t.id, t.acc);
  for (const id of ids) {
    const acc = found.get(id);
    if (acc) return acc;
  }
  return undefined;
}

/**
 * Settle which account a card is: the account remembers the card, and the rows
 * recorded while it was unknown move there. `'new'` adds the card as an
 * account — in `scope` (the ledger on screen), personal by default.
 */
export function linkCard(
  card: CardRef,
  target: string | 'new',
  opts: { scope?: Scope } = {},
): { id: string; name: string; moved: number; created: boolean } {
  let accounts = readAccounts();
  let account = target === 'new' ? undefined : accounts.find((a) => a.id === target);
  const created = !account;
  if (!account) {
    const bank = !!card.issuer && issuerKind(card.issuer) === 'bank';
    account = {
      id: `acc-${Date.now().toString(36)}`,
      name: cardLabel(card),
      bank: card.issuer ?? '',
      type: bank ? 'bank' : 'card',
      balance: 0,
      color: colorFor(card.issuer ?? ''),
      scope: opts.scope ?? 'personal',
      last4: card.last4,
      cards: [card],
    };
    accounts = [...accounts, account];
  } else {
    const patched = { ...account, ...cardPatch(account, card) };
    accounts = accounts.map((a) => (a.id === patched.id ? patched : a));
    account = patched;
  }
  writeStorageValue(KEYS.accounts, accounts);

  const ctx = buildContext();
  const byId = new Map(ctx.history.map((t) => [t.id, t]));
  const log = readStorageValue<InboxLogEntry[]>(KEYS.inboxLog, []);
  const moves: Array<[string, Partial<Transaction>]> = [];
  for (const e of log) {
    if (!e.card || !sameCard(e.card, card)) continue;
    const t = e.txId ? byId.get(e.txId) : undefined;
    if (!t || t.acc === account.id) continue;
    // A row filed as 사업 대납 stays a business cost when it moves between my own cards.
    const paidByMe = t.reimburse !== undefined && account.scope === 'personal';
    const sameLedger = (t.scope ?? 'personal') === account.scope;
    const patch: Partial<Transaction> = {
      acc: account.id,
      scope: paidByMe ? t.scope : account.scope,
      cat:
        paidByMe || sameLedger || t.amount > 0
          ? t.cat
          : resolveCategory(t.merchant, account.scope, ctx),
      reimburse: paidByMe ? t.reimburse : undefined,
    };
    moves.push([t.id, patch]);
  }
  updateTransactions(moves);
  const moved = moves.length;
  writeStorageValue(
    KEYS.inboxLog,
    log.map((e) => (e.card && sameCard(e.card, card) ? { ...e, card: undefined } : e)),
  );
  return { id: account.id, name: account.name, moved, created };
}

const ignoreId = (c: CardRef) => `${c.issuer ?? ''}|${c.last4 ?? ''}`;

/**
 * 무시: stop asking which account this card is. Its rows stay where they are,
 * and its later notices land on the best guess without asking. Returns undo.
 */
export function ignoreCard(card: CardRef): () => void {
  const log = readStorageValue<InboxLogEntry[]>(KEYS.inboxLog, []);
  const cleared = new Map<string, CardRef>();
  for (const e of log) if (e.card && sameCard(e.card, card)) cleared.set(e.id, e.card);
  writeStorageValue(
    KEYS.inboxLog,
    log.map((e) => (cleared.has(e.id) ? { ...e, card: undefined } : e)),
  );
  const id = ignoreId(card);
  const list = readStorageValue<IgnoredCard[]>(KEYS.cardIgnore, []);
  const had = list.some((c) => c.id === id);
  if (!had) {
    const entry: IgnoredCard = { id };
    if (card.issuer) entry.issuer = card.issuer;
    if (card.last4) entry.last4 = card.last4;
    writeStorageValue(KEYS.cardIgnore, [...list, entry]);
  }
  return () => {
    const now = readStorageValue<InboxLogEntry[]>(KEYS.inboxLog, []);
    writeStorageValue(
      KEYS.inboxLog,
      now.map((e) => (cleared.has(e.id) && !e.card ? { ...e, card: cleared.get(e.id) } : e)),
    );
    if (!had) {
      writeStorageValue(
        KEYS.cardIgnore,
        readStorageValue<IgnoredCard[]>(KEYS.cardIgnore, []).filter((c) => c.id !== id),
      );
    }
  };
}

// ── Fixing a recorded row in place ───────────────────────────────

/**
 * 사업 대납: a row paid with my own card was a business cost. Null when the
 * row cannot be one (business card, income, a transfer). Returns undo.
 */
export function fileAsBusiness(id: string): (() => void) | null {
  const all = allTransactions();
  const t = all.find((x) => x.id === id);
  if (!t || !canReimburse(t, readAccounts())) return null;
  const before: Partial<Transaction> = { scope: t.scope, cat: t.cat, reimburse: t.reimburse };
  updateTransaction(id, toBusinessPatch(t, all));
  return () => updateTransaction(id, before);
}

/**
 * Change a row's category. `always` also adds a rule, so the shop's next
 * notices are filed the same way. Returns undo (rule included).
 */
export function recategorize(id: string, cat: string, always = false): (() => void) | null {
  const t = allTransactions().find((x) => x.id === id);
  if (!t) return null;
  const prev = t.cat;
  if (prev !== cat) patchTransactions([id], { cat });
  const rules = readStorageValue<CategoryRule[]>(CATEGORY_RULES_KEY, []);
  const match = t.merchant.trim();
  if (always && match) {
    // One rule per shop: a newer choice replaces the older one (the first match wins).
    const others = rules.filter((r) => r.match.toLowerCase() !== match.toLowerCase());
    writeStorageValue(CATEGORY_RULES_KEY, [
      { id: `rule-${Date.now().toString(36)}`, match, cat },
      ...others,
    ]);
  }
  return () => {
    if (prev !== cat) patchTransactions([id], { cat: prev });
    if (always && match) writeStorageValue(CATEGORY_RULES_KEY, rules);
  };
}

// ── Pulling the queue ────────────────────────────────────────────

let inFlight: Promise<SyncSummary | null> | null = null;
let lastAttempt = 0;

/**
 * Drain the server queue into the ledger. Throttled and single-flight, so
 * callers (app open, tab focus, a 1-minute tick) can fire it freely. Does
 * nothing while paused — `drain` (an address being replaced) pulls anyway and
 * waits until what it pulled is taken off the server.
 */
export function syncInbox(
  opts: { force?: boolean; drain?: boolean } = {},
): Promise<SyncSummary | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  const key = getInboxKey();
  if (!key) return Promise.resolve(null);
  if (!opts.drain && isInboxPaused()) return Promise.resolve(null);
  const eager = !!(opts.force || opts.drain);
  // The pull under way may have started before what this caller is waiting for.
  if (inFlight) return eager ? inFlight.then(() => syncInbox(opts)) : inFlight;
  if (!eager && Date.now() - lastAttempt < MIN_GAP_MS) return Promise.resolve(null);
  if (navigator.onLine === false) return Promise.resolve(null);
  lastAttempt = Date.now();
  inFlight = runSync(key, eager, !!opts.drain).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function runSync(key: string, force: boolean, drain: boolean): Promise<SyncSummary | null> {
  const status = readStatus();
  const deep =
    force || !status.lastDeepAt || Date.now() - Date.parse(status.lastDeepAt) > DEEP_EVERY_MS;
  let items: InboxItem[];
  try {
    // The address goes in a header: it also names the ledger's backup, and URLs end up in request logs.
    const r = await fetch(`/api/inbox${deep ? '?deep=1' : ''}`, {
      headers: { 'x-inbox-key': key },
      cache: 'no-store',
    });
    if (!r.ok) {
      failStatus(r.status === 503 ? 'not-configured' : `http-${r.status}`);
      return null;
    }
    items = ((await r.json()) as { items?: InboxItem[] }).items ?? [];
  } catch {
    failStatus('network');
    return null;
  }

  const seen = readStorageValue<string[]>(KEYS.inboxSeen, []);
  const seenSet = new Set(seen);
  const fresh = items.filter((i) => !seenSet.has(i.id));
  let summary: SyncSummary = NOTHING;
  if (fresh.length > 0) {
    await prefetchFx(currenciesNeeded(fresh));
    let plan: ImportPlan;
    try {
      plan = planImport(fresh, buildContext());
    } catch {
      // Nothing was written: the notices stay queued and are tried again.
      failStatus('import-failed');
      return null;
    }
    summary = summarize(plan, applyPlan(plan));
    writeStorageValue(KEYS.inboxSeen, [...fresh.map((i) => i.id), ...seen].slice(0, SEEN_MAX));
  }
  const now = new Date().toISOString();
  const newest = fresh.reduce<string>((m, i) => (i.at > m ? i.at : m), status.lastImportAt ?? '');
  patchStatus({
    lastSyncAt: now,
    lastDeepAt: deep ? now : status.lastDeepAt,
    lastError: undefined,
    errorSince: undefined,
    lastImportAt: newest || undefined,
  });
  if (items.length > 0) {
    const done = settle(key, items, new Set(fresh.map((i) => i.id)));
    settling = done.catch(() => {});
    if (drain) await done;
  }
  return summary;
}

/**
 * Take imported notices off the server queue — once the server backup holds
 * their rows, and only the ones this device can account for (`accountedIds`).
 * Until then they stay queued (this device skips them as seen), so a device
 * restored from an older backup still finds them waiting.
 */
let settling: Promise<void> = Promise.resolve();

/** Resolves once the last pull's acknowledgement (backup, then ack) has finished. */
export function settled(): Promise<void> {
  return settling;
}

async function settle(key: string, items: InboxItem[], fresh: ReadonlySet<string>) {
  const backup = await syncServerBackup({ force: true });
  // `failed`: not saved yet — try again next time. `held`: another copy of the
  // app owns the newest backup, and it is the one that should take these.
  if (backup === 'failed' || backup === 'held') return;
  const known = new Set(fresh);
  for (const e of readStorageValue<InboxLogEntry[]>(KEYS.inboxLog, [])) known.add(e.id);
  const rows = new Set<string>();
  for (const t of allTransactions()) if (t.id.startsWith('ntf-')) rows.add(t.id);
  const ids = accountedIds(items, (txId) => rows.has(txId), known);
  if (ids.length === 0) return;
  await fetch('/api/inbox', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', 'x-inbox-key': key },
    body: JSON.stringify({ ids }),
    keepalive: true,
  }).catch(() => {});
}

// ── The address's lifecycle ──────────────────────────────────────

/** Tell the server an address was replaced (`on`) or is in use again. */
export async function retireAddress(key: string, on: boolean): Promise<boolean> {
  try {
    const r = await fetch(`/api/inbox?retire=${on ? 1 : 0}`, {
      method: 'POST',
      headers: { 'x-inbox-key': key },
    });
    return r.ok;
  } catch {
    return false;
  }
}

export type RotateResult =
  | { ok: true; key: string; backup: BackupResult }
  | { ok: false; reason: 'no-key' | 'drain' | 'retire' };

/**
 * 주소 재발급. Nothing is left behind under the old address: its queue is
 * drained first, then it is retired (a Shortcut still posting there is told to
 * change its URL — and its notices are kept), and only then is the new one
 * used. The old address's backups are forgotten once the new one holds one.
 */
export async function rotateAddress(): Promise<RotateResult> {
  const old = getInboxKey();
  if (!old) return { ok: false, reason: 'no-key' };
  if ((await syncInbox({ drain: true })) === null) return { ok: false, reason: 'drain' };
  if (!(await retireAddress(old, true))) return { ok: false, reason: 'retire' };
  const key = generateInboxKey();
  writeStorageValue(KEYS.inboxKey, key);
  const backup = await syncServerBackup({ force: true, fresh: true });
  if (backup === 'saved') forgetServerBackups(old);
  void checkServerQueues({ force: true });
  return { ok: true, key, backup };
}

/** "그래도 추가" for an entry that was skipped as a duplicate. */
export function forceAddLogEntry(entry: InboxLogEntry): string | null {
  const plan = planImport([{ id: entry.id, text: entry.raw, at: entry.at }], buildContext(), {
    allowDuplicate: true,
  });
  const tx = plan.add[0];
  if (!tx) return null;
  addTransactions([tx]);
  updateLogEntry(entry.id, { status: 'added', txId: tx.id });
  return tx.id;
}

/** Undo a 승인취소 that deleted an earlier row. */
export function restoreCancelled(entry: InboxLogEntry): boolean {
  if (!entry.removed?.length) return false;
  const existing = new Set(allTransactions().map((t) => t.id));
  const back = entry.removed.filter((t) => !existing.has(t.id));
  addTransactions(back);
  // The refund applied for a statement-import row when it was cancelled (see applyPlan).
  for (const t of back) if (isHistoryOnly(t)) adjustAccountBalance(t.acc, t.amount);
  // Stays a cancellation entry (now reversed) — the restored row already has its own entry.
  updateLogEntry(entry.id, { undone: true, removed: undefined });
  return true;
}

function updateLogEntry(id: string, patch: Partial<InboxLogEntry>) {
  const log = readStorageValue<InboxLogEntry[]>(KEYS.inboxLog, []);
  writeStorageValue(
    KEYS.inboxLog,
    log.map((e) => (e.id === id ? { ...e, ...patch } : e)),
  );
}

/** What a pasted notification would become — for the setup page's live preview. */
export function previewNotification(text: string): {
  result: ParseResult;
  account?: Account;
  cat?: string;
} {
  const result = parseCardNotification(text);
  if (!result.ok) return { result };
  const ctx = buildContext();
  const account = resolveAccount(result.notice, ctx.accounts);
  let cat: string | undefined;
  if (result.notice.kind === 'cancel') cat = account?.scope === 'business' ? 'biz_other' : 'refund';
  else if (account) cat = resolveCategory(result.notice.merchant, account.scope, ctx);
  return { result, account, cat };
}

/**
 * The app's test: the server reads the text and answers as it would answer the
 * Shortcut, but queues nothing — no test row ever reaches the ledger.
 */
export async function dryRunNotification(key: string, text: string): Promise<string> {
  const r = await fetch('/api/inbox?dry=1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-inbox-key': key },
    body: JSON.stringify({ text }),
  });
  return r.text();
}
