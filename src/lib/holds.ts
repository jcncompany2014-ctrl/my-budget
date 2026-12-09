'use client';

import { isExpense } from '@/lib/format';
import { KEYS } from '@/lib/storage-keys';
import { createListStore, readStorageValue, writeStorageValue } from '@/lib/store-factory';
import { sameShop } from '@/lib/subscriptions';
import type { Hold, Scope, Transaction } from '@/lib/types';

/**
 * 큰 지출 룰: a big purchase is written down first and decided after 24 hours,
 * with up to two alternatives considered.
 */
export const HOLD_MS = 24 * 3_600_000;

/** The store keeps this many holds; the oldest decided ones make room first. */
export const MAX_HOLDS = 200;

/** A card charge this close to the held amount counts as buying it. */
const PAID_SHARE = 0.9;
/** …and one more than twice the amount is something else. */
const PAID_MAX = 2;
/** A hold named for the thing ('에어팟'), not the shop: a lone charge this close to the amount, either way. */
const NEAR_SHARE = 0.1;
/** On its own, a charge is linked to a hold only within this long of writing it down. */
const LINK_MS = 30 * 86_400_000;

export const useHolds = createListStore<Hold>(KEYS.holds, []);

export function readHolds(): Hold[] {
  return readStorageValue<Hold[]>(KEYS.holds, []);
}

/**
 * Holds whose 24 hours are up and that are still undecided, oldest first. One
 * the card already paid for is not asked about.
 */
export function holdsReady(holds: readonly Hold[], now = Date.now()): Hold[] {
  return holds
    .filter(
      (h) => !h.decision && !h.paidEarly && !h.txId && now - Date.parse(h.createdAt) >= HOLD_MS,
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Milliseconds until the hold can be decided; 0 once it can. */
export function holdLeftMs(h: Pick<Hold, 'createdAt'>, now = Date.now()): number {
  const at = Date.parse(h.createdAt);
  return Number.isFinite(at) ? Math.max(0, at + HOLD_MS - now) : 0;
}

/** '13:20' — hours and minutes, rounded up so a hold is never shown as due early. */
export function leftLabel(ms: number): string {
  const mins = Math.max(0, Math.ceil(ms / 60_000));
  return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;
}

const hhmm = (d: Date) =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** When a hold made at `createdAt` can be decided: '내일 14:20', or '12월 3일 14:20'. */
export function decideAtLabel(createdAt: string, now = new Date()): string {
  const at = new Date(Date.parse(createdAt) + HOLD_MS);
  const day = new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.round((day - today) / 86_400_000);
  const when =
    days === 0 ? '오늘' : days === 1 ? '내일' : `${at.getMonth() + 1}월 ${at.getDate()}일`;
  return `${when} ${hhmm(at)}`;
}

/**
 * A new hold for `amount` at `name`, written down now. A 사업 대납 purchase is
 * held in the ledger of the card that pays for it, marked `reimburse`.
 */
export function makeHold(
  input: {
    name: string;
    amount: number;
    scope: Scope;
    cat?: string;
    acc?: string;
    reimburse?: boolean;
  },
  now = new Date(),
): Hold {
  return {
    id: `h-${now.getTime().toString(36)}`,
    name: input.name.trim(),
    amount: Math.round(input.amount),
    scope: input.scope,
    ...(input.cat ? { cat: input.cat } : {}),
    ...(input.acc ? { acc: input.acc } : {}),
    ...(input.reimburse ? { reimburse: true as const } : {}),
    createdAt: now.toISOString(),
  };
}

/** `holds` with `hold` added, at most `max` of them — the oldest decided ones go first. */
export function withHold(holds: readonly Hold[], hold: Hold, max = MAX_HOLDS): Hold[] {
  const next = [...holds, hold];
  if (next.length <= max) return next;
  const drop = new Set(
    [...next]
      .sort(
        (a, b) =>
          (a.decision ? 0 : 1) - (b.decision ? 0 : 1) || a.createdAt.localeCompare(b.createdAt),
      )
      .slice(0, next.length - max)
      .map((h) => h.id),
  );
  return next.filter((h) => !drop.has(h.id));
}

/** Write a new hold to the store. */
export function addHold(hold: Hold) {
  writeStorageValue(KEYS.holds, withHold(readHolds(), hold));
}

/**
 * Holds that were paid for before their 24 hours were up: a card-notice charge
 * of at least 90% of the amount at the same shop (name or brand), between the
 * moment it was written down and 24 hours later. Returns `holds` itself when
 * nothing changed.
 */
export function markPaidEarly(holds: Hold[], tx: readonly Transaction[]): Hold[] {
  const open = holds
    .filter((h) => !h.paidEarly && h.amount > 0 && h.name.trim())
    .map((h) => ({ h, from: Date.parse(h.createdAt) }))
    .filter((w) => Number.isFinite(w.from));
  if (open.length === 0) return holds;
  const lo = Math.min(...open.map((w) => w.from));
  const hi = Math.max(...open.map((w) => w.from)) + HOLD_MS;
  const paid = new Set<string>();
  for (const t of tx) {
    if (t.source !== 'notification' || t.amount >= 0) continue;
    const at = Date.parse(t.date);
    if (!(at >= lo && at < hi)) continue;
    for (const { h, from } of open) {
      if (paid.has(h.id) || at < from || at >= from + HOLD_MS) continue;
      if (-t.amount >= h.amount * PAID_SHARE && sameShop(t.merchant, h.name)) paid.add(h.id);
    }
  }
  if (paid.size === 0) return holds;
  return holds.map((h) => (paid.has(h.id) ? { ...h, paidEarly: true } : h));
}

/**
 * The card charge that paid for a hold: a card-notice purchase in its ledger
 * (a 대납 hold's may already sit in the business ledger as 대납), from the
 * moment it was written down, at the same shop (name or brand) for 90% to
 * twice the amount — the first such. A hold is often named for the thing
 * ('에어팟', paid at 'APPLE STORE'): with `byAmount`, a charge within 10% of
 * the amount counts too, when it is the only one. `taken` are rows already
 * linked to other holds.
 */
export function holdCharge(
  h: Hold,
  tx: readonly Transaction[],
  opts: { byAmount?: boolean; taken?: ReadonlySet<string> } = {},
): Transaction | undefined {
  const from = Date.parse(h.createdAt);
  if (!Number.isFinite(from) || !(h.amount > 0)) return undefined;
  let shop: Transaction | undefined;
  let shopAt = Number.POSITIVE_INFINITY;
  let near: Transaction | undefined;
  let nears = 0;
  for (const t of tx) {
    if (t.source !== 'notification' || !isExpense(t) || opts.taken?.has(t.id)) continue;
    if ((t.scope ?? 'personal') !== h.scope && !(h.reimburse && t.reimburse)) continue;
    const at = Date.parse(t.date);
    if (!(at >= from)) continue;
    const paid = -t.amount;
    if (
      paid >= h.amount * PAID_SHARE &&
      paid <= h.amount * PAID_MAX &&
      sameShop(t.merchant, h.name)
    ) {
      if (at < shopAt) {
        shop = t;
        shopAt = at;
      }
    } else if (opts.byAmount && Math.abs(paid - h.amount) <= h.amount * NEAR_SHARE) {
      near = t;
      nears += 1;
    }
  }
  return shop ?? (nears === 1 ? near : undefined);
}

/** Rows already linked to a hold, other than the one with `id`. */
export const linkedRows = (holds: readonly Hold[], id?: string): Set<string> =>
  new Set(holds.flatMap((h) => (h.id !== id && h.txId ? [h.txId] : [])));

/**
 * Holds linked to the card charge that paid for them (holdCharge by shop,
 * within a month of writing them down): one still undecided is decided
 * '살게요' when the charge came, and one let go but bought after all no longer
 * counts as 참은 돈. Returns `holds` itself when nothing changed.
 */
export function linkCharges(holds: Hold[], tx: readonly Transaction[]): Hold[] {
  const open = holds
    .filter((h) => !h.txId && h.amount > 0 && h.name.trim())
    .map((h) => ({ h, from: Date.parse(h.createdAt) }))
    .filter((w) => Number.isFinite(w.from))
    .sort((a, b) => a.from - b.from);
  if (open.length === 0) return holds;
  // Card notices since the oldest open hold, oldest first: each hold reads
  // only the month after it was written down.
  const pool = tx
    .filter((t) => t.source === 'notification' && t.amount < 0)
    .map((t) => ({ t, at: Date.parse(t.date) }))
    .filter((c) => c.at >= open[0].from)
    .sort((a, b) => a.at - b.at);
  if (pool.length === 0) return holds;
  const taken = linkedRows(holds);
  const found = new Map<string, Transaction>();
  let start = 0;
  for (const { h, from } of open) {
    while (start < pool.length && pool[start].at < from) start++;
    let end = start;
    while (end < pool.length && pool[end].at <= from + LINK_MS) end++;
    if (end === start) continue;
    const window = pool.slice(start, end).map((c) => c.t);
    const t = holdCharge(h, window, { taken });
    if (!t) continue;
    taken.add(t.id);
    found.set(h.id, t);
  }
  if (found.size === 0) return holds;
  return holds.map((h) => {
    const t = found.get(h.id);
    if (!t) return h;
    return h.decision
      ? { ...h, txId: t.id }
      : { ...h, txId: t.id, decision: 'buy' as const, decidedAt: t.date };
  });
}

/** 올해 참은 돈: holds decided '안 살래요' this year (not the ones paid for anyway). */
export function skippedThisYear(
  holds: readonly Hold[],
  now = new Date(),
): { total: number; count: number } {
  const year = String(now.getFullYear());
  let total = 0;
  let count = 0;
  for (const h of holds) {
    if (h.decision !== 'skip' || h.paidEarly || h.txId) continue;
    const when = new Date(h.decidedAt ?? h.createdAt);
    if (String(when.getFullYear()) !== year) continue;
    total += h.amount;
    count += 1;
  }
  return { total, count };
}
