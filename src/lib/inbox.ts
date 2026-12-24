'use client';

import { ensureAutoRecurring } from '@/lib/auto-recurring';
import { BACKUP_STALLED, parseServerQueues, type ServerQueues } from '@/lib/capture-health';
import { issuerKind, type ParseResult, parseCardNotification } from '@/lib/card-notification';
import { CATEGORY_RULES_KEY, type CategoryRule, withRule } from '@/lib/category-rules';
import { refundedCategory } from '@/lib/flow';
import { fmtShort } from '@/lib/format';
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
  skipLabel,
} from '@/lib/inbox-import';
import { colorFor } from '@/lib/institutions';
import { adjustAccountBalance, isHistoryOnly } from '@/lib/integrity';
import { incomeCategory } from '@/lib/money-moves';
import { readProfile } from '@/lib/profile';
import { fxIdOf, fxRateToKRW, latestQuoteTs } from '@/lib/quotes';
import { canReimburse, toBusinessPatch } from '@/lib/reimburse';
import {
  type BackupResult,
  backupUnusable,
  forgetServerBackups,
  GIVE_UP_AFTER,
  serverBackupState,
  syncServerBackup,
} from '@/lib/server-backup';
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
import type {
  Account,
  CardRef,
  CustomCategory,
  Loan,
  RecurringItem,
  Scope,
  Transaction,
} from '@/lib/types';

/**
 * Client half of card-notification auto-record: owns the secret inbox key,
 * drains /api/inbox, and applies the import plan to the ledger.
 */

export type InboxStatus = {
  lastSyncAt?: string;
  lastDeepAt?: string;
  /**
   * 'not-configured' | 'network' | 'http-<code>' | 'import-failed' from the
   * last attempt — or 'backup' (BACKUP_STALLED): the pulls work, but the server
   * backup has stopped taking the ledger, so imported notices stay queued.
   */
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
  /** Of those, 대납 the business had already paid me for: owed back to it, in won. */
  owedBack?: number;
  refunds: number;
  duplicates: number;
  /**
   * Notices that found their charge already in the ledger from before this
   * batch — typed in, posted by the app, or recorded by an earlier notice.
   */
  matched?: number;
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
  matched: 0,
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
    // A backup that stopped is not a pull that failed: the pulls' clock starts now.
    errorSince: (cur.lastError !== BACKUP_STALLED && cur.errorSince) || new Date().toISOString(),
  });
}

/**
 * Whether the server backup has stopped taking this ledger, from its own
 * state for this address. Once marked it stays so until an upload goes
 * through; before that, only a backup that has given up counts — a retry
 * under way is not news. Switched off or waiting on the user's pick (home
 * says that one itself): no.
 */
function backupStalled(marked: boolean): boolean {
  const st = serverBackupState();
  if (st.off || st.held || !st.lastError) return false;
  return marked || (st.fails ?? 0) >= GIVE_UP_AFTER || backupUnusable(st);
}

/** What an upload said, for capture health: a refused one is shown, one that went through clears it. */
function noteBackup(result: BackupResult) {
  const cur = readStatus();
  if (result === 'refused') {
    // A pull's own failure says more, and is shown first.
    if (!cur.lastError) {
      patchStatus({ lastError: BACKUP_STALLED, errorSince: new Date().toISOString() });
    }
  } else if (result !== 'failed' && cur.lastError === BACKUP_STALLED) {
    patchStatus({ lastError: undefined, errorSince: undefined });
  }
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
    // A rate fetched for these notices is there only because the cached one was missing or stale.
    fxRate: (c) => fetchedFx[c] ?? fxRateToKRW(c) ?? null,
    // The whole log (at most LOG_MAX entries): late echoes, repeat cancels and
    // notices already dealt with are judged against everything it still holds.
    log,
    claimed: log.flatMap((e) => (e.status === 'duplicate' && e.txId ? [e.txId] : [])),
    ignore: readStorageValue<IgnoredCard[]>(KEYS.cardIgnore, []),
    recurring: readStorageValue<RecurringItem[]>(KEYS.recurring, []),
    loans: readStorageValue<Loan[]>(KEYS.loans, []),
    me: readProfile().name,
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

/** What the plan does to the accounts and the ledger (its log is the caller's). */
function applyRows(plan: ImportPlan): string[] {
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
  return linked;
}

/**
 * A card row can be the charge a 정기결제 item waits for: its cursor moves now,
 * not at the next launch. Run once the log is saved — a row the item takes is
 * renamed, and its entry follows it there (adoptRecorded).
 */
function settleRecurring(plan: ImportPlan) {
  if (plan.add.length > 0) ensureAutoRecurring();
}

/** Earlier entries the plan settled, changed in place: a 승인취소 whose approval came in after it. */
function relogEntries(relog: ImportPlan['relog']) {
  if (!relog?.length) return;
  const patches = new Map<string, Partial<InboxLogEntry>>();
  for (const { id, patch } of relog) patches.set(id, { ...patches.get(id), ...patch });
  const log = readStorageValue<InboxLogEntry[]>(KEYS.inboxLog, []);
  if (!log.some((e) => patches.has(e.id))) return;
  writeStorageValue(
    KEYS.inboxLog,
    log.map((e) => {
      const patch = patches.get(e.id);
      return patch ? { ...e, ...patch } : e;
    }),
  );
}

function applyPlan(plan: ImportPlan): string[] {
  const linked = applyRows(plan);
  prependLog([...plan.log].reverse()); // newest first
  relogEntries(plan.relog);
  settleRecurring(plan);
  return linked;
}

function summarize(plan: ImportPlan, linked: string[]): SyncSummary {
  const count = (s: InboxLogEntry['status']) => plan.log.filter((l) => l.status === s).length;
  const kept = new Map(plan.add.map((t) => [t.id, t]));
  const rows = plan.log.flatMap((l) => {
    const t = l.status === 'added' && l.txId ? kept.get(l.txId) : undefined;
    return t ? [t] : [];
  });
  // A second notice for a charge this batch recorded is only the same news twice;
  // one whose row is gone (deleted, cancelled) found nothing written down.
  const recorded = new Set(plan.log.flatMap((l) => (l.status === 'added' ? [l.txId] : [])));
  const echoes = plan.log.flatMap((l) =>
    l.status === 'duplicate' && l.txId && !recorded.has(l.txId) ? [l.txId] : [],
  );
  let matched = 0;
  if (echoes.length > 0) {
    const ids = new Set(allTransactions().map((t) => t.id));
    matched = echoes.filter((id) => ids.has(id)).length;
  }
  return {
    // A charge cancelled within the same batch never reached the ledger.
    added: rows.length,
    // …and a 승인취소 from an earlier pull that its approval settled now.
    cancelled:
      count('cancelled') + (plan.relog ?? []).filter((r) => r.patch.status === 'cancelled').length,
    owedBack: plan.log.reduce((sum, l) => sum + (l.owedBack ?? 0), 0),
    refunds: count('refund'),
    duplicates: count('duplicate'),
    matched,
    unparsed: count('unparsed'),
    skipped: count('skipped'),
    bills: plan.learn.filter((l) => l.patch.announcedBill).length,
    linked,
    asks: pendingCards(plan.log).length,
    rows,
  };
}

/**
 * The toast after a sync — what changed the ledger or needs the user, and
 * notices that found their charge already written down (so a payment that
 * seems missing can be looked for). Texts that were not payments, and the
 * same charge told twice within the batch, say nothing.
 */
export function describeSync(s: SyncSummary): string | null {
  const parts: string[] = [];
  if (s.added) parts.push(`${s.added}건 기록`);
  if (s.cancelled) parts.push(`${s.cancelled}건 취소 반영`);
  if (s.owedBack) parts.push(`정산받은 ${fmtShort(s.owedBack)}원은 사업에 돌려줄 돈`);
  if (s.refunds) parts.push(`${s.refunds}건 환불`);
  if (s.unparsed) parts.push(`${s.unparsed}건 확인 필요`);
  if (s.asks) parts.push(`새 카드 ${s.asks}장`);
  if (s.bills) parts.push(`결제예정 ${s.bills}건 반영`);
  const linked = s.linked.length > 0 ? `${s.linked[0]} 연결` : '';
  const matched = s.matched ? `${s.matched}건은 이미 적은 거래라 건너뛰었어요` : '';
  if (parts.length === 0) {
    if (matched) return `카드 알림 ${[matched, linked].filter(Boolean).join(' · ')}`;
    return linked || null;
  }
  return `카드 알림 ${[parts.join(' · '), linked, matched].filter(Boolean).join(' · ')}`;
}

/**
 * Notices left for the user, by why: '금액을 못 읽음 2건', '취소할 거래 없음 1건'
 * — in the order they first appear in the log (newest first).
 */
export function unreadLabels(log: readonly InboxLogEntry[]): string[] {
  const counts = new Map<string, number>();
  for (const e of log) {
    if (e.status !== 'unparsed') continue;
    const label = skipLabel(e.reason);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, n]) => `${label} ${n}건`);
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
 * account in `scope` — personal unless the user picked 사업.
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
  // Filed the way my business rules file the shop, like every other move to the business.
  updateTransaction(
    id,
    toBusinessPatch(t, all, readStorageValue<CategoryRule[]>(CATEGORY_RULES_KEY, [])),
  );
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
    // One rule per shop, ledger and side: a newer choice replaces only that one —
    // the shop's rule in the other ledger, or for its refunds, stays.
    writeStorageValue(
      CATEGORY_RULES_KEY,
      withRule(rules, {
        id: `rule-${Date.now().toString(36)}`,
        match,
        cat,
        scope: t.scope ?? 'personal',
        exact: true,
      }),
    );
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

/** One address's queue as a pull found it. */
type Box = { key: string; items: InboxItem[] };

type Pulled = { ok: true; items: InboxItem[] } | { ok: false; error: string };

async function pull(key: string, deep: boolean): Promise<Pulled> {
  try {
    // The address goes in a header: it also names the ledger's backup, and URLs end up in request logs.
    const r = await fetch(`/api/inbox${deep ? '?deep=1' : ''}`, {
      headers: { 'x-inbox-key': key },
      cache: 'no-store',
    });
    if (!r.ok)
      return { ok: false, error: r.status === 503 ? 'not-configured' : `http-${r.status}` };
    return { ok: true, items: ((await r.json()) as { items?: InboxItem[] }).items ?? [] };
  } catch {
    return { ok: false, error: 'network' };
  }
}

async function runSync(key: string, force: boolean, drain: boolean): Promise<SyncSummary | null> {
  const status = readStatus();
  const deep =
    force || !status.lastDeepAt || Date.now() - Date.parse(status.lastDeepAt) > DEEP_EVERY_MS;
  const own = await pull(key, deep);
  if (!own.ok) {
    failStatus(own.error);
    return null;
  }
  const boxes: Box[] = [{ key, items: own.items }];
  // What the Shortcut still sends to a replaced address comes in the same way.
  const retired = retiredToRead(key, deep);
  if (retired.length > 0) {
    const got = await Promise.all(retired.map((r) => pull(r.key, deep)));
    retired.forEach((r, i) => {
      const g = got[i];
      if (g.ok) boxes.push({ key: r.key, items: g.items });
    });
    noteRetired(boxes.slice(1), deep);
    // Read means its waiting flag is down: home's "예전 주소" line goes with it.
    if (boxes.some((b, i) => i > 0 && b.items.length > 0)) void checkServerQueues({ force: true });
  }
  const items = boxes.flatMap((b) => b.items);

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
    // At most SEEN_MAX ids — but never one the server still lists: forgotten,
    // it would be imported again (a row deleted since would come back).
    const listed = new Set(items.map((i) => i.id));
    writeStorageValue(
      KEYS.inboxSeen,
      [...fresh.map((i) => i.id), ...seen].filter((id, i) => i < SEEN_MAX || listed.has(id)),
    );
  }
  const now = new Date().toISOString();
  const newest = fresh.reduce<string>((m, i) => (i.at > m ? i.at : m), status.lastImportAt ?? '');
  // The pulls work; what is left to say is whether the server backup takes the ledger.
  const cur = readStatus();
  const stalled = backupStalled(cur.lastError === BACKUP_STALLED);
  patchStatus({
    lastSyncAt: now,
    lastDeepAt: deep ? now : status.lastDeepAt,
    lastError: stalled ? BACKUP_STALLED : undefined,
    errorSince: stalled ? (cur.lastError === BACKUP_STALLED && cur.errorSince) || now : undefined,
    lastImportAt: newest || undefined,
  });
  if (items.length > 0) {
    const done = settle(
      boxes.filter((b) => b.items.length > 0),
      new Set(fresh.map((i) => i.id)),
    );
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

async function settle(boxes: readonly Box[], fresh: ReadonlySet<string>) {
  const backup = await syncServerBackup({ force: true });
  noteBackup(backup);
  // Only once the server copy holds the rows. `failed`: not saved yet — tried
  // again next time. `refused`: it keeps failing, or cannot take this ledger
  // at all — the notices wait on the server, where a re-added app finds them.
  // `held`: another copy of the app owns the newest backup and should take these.
  if (backup !== 'saved' && backup !== 'current' && backup !== 'off') return;
  const known = new Set(fresh);
  for (const e of readStorageValue<InboxLogEntry[]>(KEYS.inboxLog, [])) known.add(e.id);
  const rows = new Set<string>();
  for (const t of allTransactions()) if (t.id.startsWith('ntf-')) rows.add(t.id);
  await Promise.all(
    boxes.map(async (box) => {
      const ids = accountedIds(box.items, (txId) => rows.has(txId), known);
      if (ids.length === 0) return;
      await fetch('/api/inbox', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', 'x-inbox-key': box.key },
        body: JSON.stringify({ ids }),
        keepalive: true,
      }).catch(() => {});
    }),
  );
}

// ── Replaced addresses ───────────────────────────────────────────

/**
 * An address 주소 재발급 replaced. Until the Shortcut has the new URL it still
 * posts there, so the old address is kept on this device (never in a backup)
 * and its queue read like this one's.
 */
type RetiredAddress = {
  key: string;
  /** When it was replaced. */
  at: string;
  /** Arrival of the newest notice read from it since. */
  hitAt?: string;
};

const RETIRED_MAX = 3;
/** A replaced address whose queue has stayed empty this long is let go. */
const RETIRED_IDLE_MS = 30 * 24 * 3_600_000;

function readRetired(): RetiredAddress[] {
  const list = readStorageValue<RetiredAddress[]>(KEYS.inboxRetired, []);
  return Array.isArray(list)
    ? list.filter((r) => !!r && typeof r.key === 'string' && typeof r.at === 'string')
    : [];
}

/** The server answer the replaced addresses were last read for. */
let retiredReadFor = 0;

/**
 * Replaced addresses to read with this pull: all of them on the full read,
 * otherwise once for each server answer saying a replaced queue is waiting —
 * a queue that is not waiting costs nothing to skip.
 */
function retiredToRead(key: string, deep: boolean): RetiredAddress[] {
  const all = readRetired();
  // An address taken back into use is this one again.
  const list = all.filter((r) => r.key !== key);
  if (list.length !== all.length) writeStorageValue(KEYS.inboxRetired, list);
  if (list.length === 0) return [];
  const q = getServerQueues(key);
  const waiting = !!q && q.at !== retiredReadFor && (q.others ?? []).some((o) => o.retired);
  if (!deep && !waiting) return [];
  if (q) retiredReadFor = q.at;
  return list;
}

/** Which replaced addresses still get notices; one whose queue stayed empty a month is let go. */
function noteRetired(read: readonly Box[], deep: boolean) {
  const byKey = new Map(read.map((b) => [b.key, b.items]));
  const now = Date.now();
  let changed = false;
  const next: RetiredAddress[] = [];
  for (const r of readRetired()) {
    const items = byKey.get(r.key);
    if (items && items.length > 0) {
      const hitAt = items.reduce((m, i) => (i.at > m ? i.at : m), r.hitAt ?? '');
      changed ||= hitAt !== r.hitAt;
      next.push({ ...r, hitAt });
      continue;
    }
    // Only a full read says the queue is empty.
    if (items && deep && now - Date.parse(r.hitAt ?? r.at) > RETIRED_IDLE_MS) {
      changed = true;
      continue;
    }
    next.push(r);
  }
  if (changed) writeStorageValue(KEYS.inboxRetired, next);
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
 * change its URL) and kept on this device, so what still arrives there is
 * imported too; only then is the new one used. The old address's backups are
 * forgotten once the new one holds one.
 */
export async function rotateAddress(): Promise<RotateResult> {
  const old = getInboxKey();
  if (!old) return { ok: false, reason: 'no-key' };
  if ((await syncInbox({ drain: true })) === null) return { ok: false, reason: 'drain' };
  if (!(await retireAddress(old, true))) return { ok: false, reason: 'retire' };
  // Kept before the new address replaces it, so it can never be lost in between.
  writeStorageValue(
    KEYS.inboxRetired,
    [
      { key: old, at: new Date().toISOString() },
      ...readRetired().filter((r) => r.key !== old),
    ].slice(0, RETIRED_MAX),
  );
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
  const [read] = plan.log;
  if (read?.status === 'cancelled' && read.txId) {
    applyRows(plan);
    const { status, txId, removed, owedBack } = read;
    updateLogEntry(entry.id, { status, txId, removed, owedBack });
    return txId;
  }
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

export type RecordResult =
  | { ok: true; entry: InboxLogEntry }
  | {
      ok: false;
      /**
       * `amount`: none it can read (or none in won) — ask for it. `account`: nowhere
       * to put it. `no-charge`: a 승인취소 with nothing in the ledger to take back.
       */
      reason: 'amount' | 'account' | 'not-payment' | 'no-charge';
    };

/** Room for the amount line inside the log's 500 characters of the notice. */
const RAW_MAX = 500;

/**
 * Numbers in a notice that are not the charge ("누적 1,234,567", "총누적…",
 * "잔여한도 …"), label and all: taken out before the amount asked for goes in,
 * so they are not read as the shop — and no label is left to claim that amount.
 */
const TOTALS =
  /(?:총\s?)?(?:누적|잔액|잔여|잔고|한도|가능|예정|합계|포인트|적립|할인|캐시백|청구|총)\s?(?:금액|한도|잔액)?\s?:?\s?(?:₩|KRW)?\s?\d[\d,]*(?:\.\d+)?\s?원?/g;

/** 기록 under way, by entry: a second tap waits for the first instead of recording again. */
const recording = new Map<string, Promise<RecordResult>>();

/**
 * 기록 on a notice the import could not record: it is read again exactly as a
 * sync reads it — with `amount` (won) added when it had none to read — so the
 * row gets the notice's own time and card, a twin already in the ledger is
 * found, and its entry closes in place. One at a time per entry; an entry
 * closed meanwhile (a sync, an earlier tap) is not recorded again.
 */
export function recordLogEntry(entry: InboxLogEntry, amount?: number): Promise<RecordResult> {
  const running = recording.get(entry.id);
  if (running) return running;
  const run = recordOnce(entry, amount).finally(() => recording.delete(entry.id));
  recording.set(entry.id, run);
  return run;
}

async function recordOnce(entry: InboxLogEntry, amount?: number): Promise<RecordResult> {
  const won = amount !== undefined && Number.isFinite(amount) ? Math.round(amount) : 0;
  const line = won > 0 ? `\n${won.toLocaleString('ko-KR')}원` : '';
  const body = line ? entry.raw.replace(TOTALS, '') : entry.raw;
  const item: InboxItem = {
    id: entry.id,
    at: entry.at,
    text: line ? `${body.slice(0, RAW_MAX - line.length)}${line}` : body,
  };
  await prefetchFx(currenciesNeeded([item]));
  const base = buildContext();
  // Closed meanwhile: what this tap carries is out of date.
  const current = (base.log ?? []).find((e) => e.id === entry.id);
  if (current && current.status !== 'unparsed' && current.status !== 'skipped') {
    return { ok: true, entry: current };
  }
  // This entry is in the log as left for review: it must not read as settled, or as holding a row.
  const log = (base.log ?? []).filter((e) => e.id !== entry.id);
  const ctx: ImportContext = {
    ...base,
    log,
    claimed: log.flatMap((e) => (e.status === 'duplicate' && e.txId ? [e.txId] : [])),
  };
  // Recorded meanwhile (a sync, an earlier tap): only the entry was behind.
  const row = ctx.history.find((t) => t.id === `ntf-${entry.id}`);
  if (row) {
    const closed: InboxLogEntry = {
      ...entry,
      status: row.amount > 0 ? 'refund' : 'added',
      reason: undefined,
      txId: row.id,
    };
    replaceLogEntry(closed);
    return { ok: true, entry: closed };
  }
  const plan = planImport([item], ctx);
  const next = plan.log[0];
  if (!next || next.status === 'unparsed' || next.status === 'skipped') {
    return {
      ok: false,
      reason:
        next?.reason === 'no-account'
          ? 'account'
          : next?.reason === 'no-charge'
            ? 'no-charge'
            : next?.status === 'unparsed'
              ? 'amount'
              : 'not-payment',
    };
  }
  applyRows(plan);
  // Its raw text keeps the amount it was recorded with: 그래도 추가 reads it again.
  replaceLogEntry(next);
  relogEntries(plan.relog);
  settleRecurring(plan);
  return { ok: true, entry: next };
}

/**
 * A notice written down by hand in 빠른 입력: its entry closes on the row
 * typed, and is no longer asked about. Returns the undo.
 */
export function closeLogEntryByHand(
  id: string,
  tx: Pick<Transaction, 'id' | 'amount'>,
): () => void {
  const before = readStorageValue<InboxLogEntry[]>(KEYS.inboxLog, []).find((e) => e.id === id);
  if (!before || (before.status !== 'unparsed' && before.status !== 'skipped')) return () => {};
  replaceLogEntry({
    ...before,
    status: tx.amount > 0 ? 'refund' : 'added',
    reason: undefined,
    txId: tx.id,
  });
  return () => replaceLogEntry(before);
}

/** Where a notice waits for 빠른 입력: this tab only, never in an address (those reach logs). */
const QUICK_ADD_NOTICE = 'asset/quick-add-notice';

/** Hand a notice's text to 빠른 입력, which opens next. */
export function handNoticeToQuickAdd(entry: Pick<InboxLogEntry, 'id' | 'raw'>) {
  try {
    window.sessionStorage.setItem(
      QUICK_ADD_NOTICE,
      JSON.stringify({ id: entry.id, text: entry.raw }),
    );
  } catch {
    // Storage off: 빠른 입력 opens empty.
  }
}

/** The notice handed to 빠른 입력, once: it is cleared as it is read. */
export function takeQuickAddNotice(): { id: string; text: string } | null {
  try {
    const raw = window.sessionStorage.getItem(QUICK_ADD_NOTICE);
    if (raw === null) return null;
    window.sessionStorage.removeItem(QUICK_ADD_NOTICE);
    const v = JSON.parse(raw) as { id?: unknown; text?: unknown } | null;
    return typeof v?.id === 'string' && typeof v.text === 'string'
      ? { id: v.id, text: v.text }
      : null;
  } catch {
    return null;
  }
}

/** An entry read again: it keeps its place in the log (and so its day). */
function replaceLogEntry(next: InboxLogEntry) {
  const log = readStorageValue<InboxLogEntry[]>(KEYS.inboxLog, []);
  if (!log.some((e) => e.id === next.id)) {
    prependLog([next]);
    return;
  }
  writeStorageValue(
    KEYS.inboxLog,
    log.map((e) => (e.id === next.id ? next : e)),
  );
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
  const account = resolveAccount(result.notice, ctx.accounts, ctx.recurring);
  let cat: string | undefined;
  if (result.notice.kind === 'cancel') {
    cat = cancelCategory(result.notice.merchant, account?.scope ?? 'personal', ctx, {
      amount: result.notice.currency === 'KRW' ? result.notice.amount : 0,
      date: (result.notice.date ?? new Date()).toISOString(),
    });
  } else if (account && result.notice.kind === 'deposit') {
    cat = incomeCategory(result.notice.merchant, '', account.scope, ctx);
  } else if (account) cat = resolveCategory(result.notice.merchant, account.scope, ctx);
  return { result, account, cat };
}

/**
 * A 승인취소 written down by hand goes under the spending it came back from,
 * which it lowers: the business's cost (never 매출), or the category of my own
 * charge at that shop — 환불 when there is none.
 */
export function cancelCategory(
  merchant: string,
  scope: Scope,
  ctx: ImportContext = buildContext(),
  back?: { amount: number; date: string },
): string {
  if (scope === 'business') return resolveCategory(merchant, 'business', ctx);
  const at = back ?? { amount: 0, date: new Date().toISOString() };
  return refundedCategory({ merchant, ...at }, ctx.history) ?? 'refund';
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
