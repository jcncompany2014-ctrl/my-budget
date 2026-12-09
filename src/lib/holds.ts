'use client';

import { fmt, isExpense } from '@/lib/format';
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

/** A card charge from this share of the held amount counts as buying it… */
const PAID_SHARE = 0.9;
/** …up to twice it when 살게요 asks (the held price was a guess)… */
const PAID_MAX = 2;
/** …and only 20% over it on its own, with no one asked: a 쿠팡 or 네이버 sells more than the held thing. */
const AUTO_MAX = 1.2;
/** A hold named for the thing ('에어팟'), not the shop: a lone charge this close to the amount, either way. */
const NEAR_SHARE = 0.1;
/** On its own, or by amount alone, a charge is linked to a hold only within this long of writing it down. */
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

/** Spending of the hold's ledger — for a 대납 hold, also once filed as 대납 in the business one. */
const inLedger = (h: Hold, t: Transaction) =>
  (t.scope ?? 'personal') === h.scope || (!!h.reimburse && !!t.reimburse);

/**
 * A card-notice purchase (made at `at`) that could have paid for the hold:
 * in its ledger, from the moment it was written down (`from`), and not one
 * the user said was something else.
 */
const couldPay = (h: Hold, t: Transaction, at: number, from: number) =>
  t.source === 'notification' &&
  isExpense(t) &&
  at >= from &&
  inLedger(h, t) &&
  !h.notTx?.includes(t.id);

/**
 * On its own, with no one asked, a 대납 hold takes only a charge already filed
 * as 대납: one still in my ledger waits for 살게요, which files it as 대납.
 */
const autoTakes = (h: Hold, t: Transaction) => !h.reimburse || !!t.reimburse;

/** At the shop (name or brand) the hold is named for, from 90% of the amount up to `max` times it. */
const atShop = (h: Hold, t: Transaction, max: number) =>
  -t.amount >= h.amount * PAID_SHARE && -t.amount <= h.amount * max && sameShop(t.merchant, h.name);

/** Within 10% of the held amount, either way. */
const nearAmount = (h: Hold, paid: number) => Math.abs(paid - h.amount) <= h.amount * NEAR_SHARE;

/**
 * Whether another hold still without its charge has a better claim to `t`
 * (made at `at`) than `h` has, in the month after that hold was written down.
 * Against `h`'s claim by amount alone: `t` is at that hold's shop, or nearer
 * its amount. Against `h`'s claim at its shop (`shop`): `t` is at that hold's
 * shop too, and nearer its amount — two holds for one shop ('애플 아이패드',
 * '애플 아이폰') each take the charge of their own price.
 */
function claimsBetter(o: Hold, h: Hold, t: Transaction, at: number, shop = false): boolean {
  if (o.id === h.id || o.txId || !(o.amount > 0)) return false;
  const from = Date.parse(o.createdAt);
  if (!(at <= from + LINK_MS) || !couldPay(o, t, at, from)) return false;
  const paid = -t.amount;
  const nearer = Math.abs(paid - o.amount) < Math.abs(paid - h.amount);
  if (shop) return nearer && atShop(o, t, PAID_MAX);
  return atShop(o, t, PAID_MAX) || (nearAmount(o, paid) && nearer);
}

/**
 * Holds that were paid for before their 24 hours were up: a card-notice
 * charge that could have paid for the hold (couldPay: its ledger, not one the
 * user turned down; for a 대납 hold, one already filed as 대납) at the same
 * shop (name or brand), 90% to 120% of the amount, between the moment it was
 * written down and 24 hours later — unless another hold for that shop is
 * nearer its amount. A hold already answered — paid early, or
 * `paidEarly: false` once the user said it wasn't — is left alone. Returns
 * `holds` itself when nothing changed.
 */
export function markPaidEarly(holds: Hold[], tx: readonly Transaction[]): Hold[] {
  const open = holds
    .filter((h) => h.paidEarly === undefined && h.amount > 0 && h.name.trim())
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
      if (paid.has(h.id) || at >= from + HOLD_MS) continue;
      if (
        couldPay(h, t, at, from) &&
        autoTakes(h, t) &&
        atShop(h, t, AUTO_MAX) &&
        !holds.some((o) => claimsBetter(o, h, t, at, true))
      ) {
        paid.add(h.id);
      }
    }
  }
  if (paid.size === 0) return holds;
  return holds.map((h) => (paid.has(h.id) ? { ...h, paidEarly: true } : h));
}

/**
 * The card charge that paid for a hold: a card-notice purchase that could
 * have (couldPay) at the shop it is named for, from 90% of the amount up to
 * twice it — with `auto`, when no one asked, 20% over and for a 대납 hold
 * only one already filed as 대납 — the first such that no other hold for the
 * shop (`rivals`) is nearer in amount. A hold
 * is often named for the thing ('에어팟', paid at 'APPLE STORE'): with
 * `byAmount`, a charge within 10% of the amount in the month after it was
 * written down counts too, when it is the only one no other hold (`rivals`)
 * has a better claim to. `taken` are rows already linked to other holds.
 */
export function holdCharge(
  h: Hold,
  tx: readonly Transaction[],
  opts: {
    byAmount?: boolean;
    taken?: ReadonlySet<string>;
    rivals?: readonly Hold[];
    auto?: boolean;
  } = {},
): Transaction | undefined {
  const from = Date.parse(h.createdAt);
  if (!Number.isFinite(from) || !(h.amount > 0)) return undefined;
  const max = opts.auto ? AUTO_MAX : PAID_MAX;
  let shop: Transaction | undefined;
  let shopAt = Number.POSITIVE_INFINITY;
  let near: Transaction | undefined;
  let nears = 0;
  for (const t of tx) {
    if (opts.taken?.has(t.id)) continue;
    const at = Date.parse(t.date);
    if (!couldPay(h, t, at, from) || (opts.auto && !autoTakes(h, t))) continue;
    if (atShop(h, t, max)) {
      if (at < shopAt && !opts.rivals?.some((o) => claimsBetter(o, h, t, at, true))) {
        shop = t;
        shopAt = at;
      }
    } else if (
      opts.byAmount &&
      at <= from + LINK_MS &&
      nearAmount(h, -t.amount) &&
      !opts.rivals?.some((o) => claimsBetter(o, h, t, at))
    ) {
      near = t;
      nears += 1;
    }
  }
  return shop ?? (nears === 1 ? near : undefined);
}

/**
 * What 살게요 finds already paid for a hold: the row that recorded it (its
 * link, else holdCharge — at its shop, or by amount alone when no other hold
 * has a better claim), 'paid' when the card paid it early but no row is found,
 * else nothing: the purchase is entered by hand on /add, which asks about
 * every charge it may have been. A 대납 hold's charge still in my own ledger
 * is never taken here — filing it as 대납 moves it to the business ledger, so
 * that waits for the user to say it was this purchase (/add asks).
 */
export function holdPaidBy(
  h: Hold,
  tx: readonly Transaction[],
  holds: readonly Hold[],
): Transaction | 'paid' | undefined {
  const row =
    (h.txId ? tx.find((t) => t.id === h.txId) : undefined) ??
    holdCharge(h, tx, { byAmount: true, taken: linkedRows(holds, h.id), rivals: holds });
  if (row && h.reimburse && !row.reimburse) return undefined;
  return row ?? (h.paidEarly ? 'paid' : undefined);
}

/** '하이마트 1,150,000원' — the row a hold was linked to, as the toast names it. */
export const chargeLabel = (t: Transaction): string => `${t.merchant} ${fmt(Math.abs(t.amount))}원`;

/**
 * Card-notice purchases that may have paid for the hold, to ask about one by
 * one ('이 결제였나요?') before its purchase is entered by hand: at its shop
 * for 90% to twice the amount, or within 10% of it, at any time since it was
 * written down, whatever other holds claim — at the shop first, then the
 * nearest the amount (the latest of equals). At most `max`.
 */
export function holdChargeCandidates(
  h: Hold,
  tx: readonly Transaction[],
  taken?: ReadonlySet<string>,
  max = 3,
): Transaction[] {
  const from = Date.parse(h.createdAt);
  if (!Number.isFinite(from) || !(h.amount > 0)) return [];
  const found: { t: Transaction; shop: boolean; gap: number; at: number }[] = [];
  for (const t of tx) {
    if (taken?.has(t.id)) continue;
    const at = Date.parse(t.date);
    if (!couldPay(h, t, at, from)) continue;
    const shop = atShop(h, t, PAID_MAX);
    if (!shop && !nearAmount(h, -t.amount)) continue;
    found.push({ t, shop, gap: Math.abs(-t.amount - h.amount), at });
  }
  return found
    .sort((a, b) => Number(b.shop) - Number(a.shop) || a.gap - b.gap || b.at - a.at)
    .slice(0, max)
    .map((c) => c.t);
}

/**
 * What /add asks about before a held purchase is entered by hand ('이 결제였나요?'):
 * the card notice that already recorded the payment (`same`, the generic
 * same-amount twin) — whatever hold it was linked to, unless the user turned
 * it down for this one — then each charge it may have been
 * (holdChargeCandidates, not one linked to another hold). Each once, at most 3.
 */
export function heldTwins(
  h: Hold,
  same: Transaction | undefined,
  tx: readonly Transaction[],
  holds: readonly Hold[],
): Transaction[] {
  const out: Transaction[] = [];
  const asked = new Set<string>();
  const first = same && !h.notTx?.includes(same.id) ? [same] : [];
  for (const t of [...first, ...holdChargeCandidates(h, tx, linkedRows(holds, h.id))]) {
    if (asked.has(t.id)) continue;
    asked.add(t.id);
    out.push(t);
  }
  return out.slice(0, 3);
}

/**
 * The change for a hold whose charge the user says was something else, or
 * whose decision is taken back: undecided and unlinked, the row (`row`, else
 * the linked one) remembered as not this purchase so nothing links it again,
 * and no longer taken as paid early.
 */
export function unlinkPatch(h: Hold, row?: string): Partial<Hold> {
  const not = row ?? h.txId;
  return {
    decision: undefined,
    decidedAt: undefined,
    txId: undefined,
    ...(not && !h.notTx?.includes(not) ? { notTx: [...(h.notTx ?? []), not] } : {}),
    ...(h.paidEarly ? { paidEarly: false } : {}),
  };
}

/**
 * The change for a hold whose linked charge the user said paid for another
 * hold: unlinked, as unlinkPatch — but one let go stays let go, and counts as
 * 참은 돈 again.
 */
export function releasePatch(h: Hold, row: string): Partial<Hold> {
  const patch = unlinkPatch(h, row);
  return h.decision === 'skip' ? { ...patch, decision: 'skip', decidedAt: h.decidedAt } : patch;
}

/** Rows already linked to a hold, other than the one with `id`. */
export const linkedRows = (holds: readonly Hold[], id?: string): Set<string> =>
  new Set(holds.flatMap((h) => (h.id !== id && h.txId ? [h.txId] : [])));

/**
 * Holds linked to the card charge that paid for them (holdCharge by shop, at
 * most 20% over the amount, within a month of writing them down, and not one
 * another hold for the shop is nearer): one still undecided is decided '살게요'
 * when the charge came, and one let go but bought after all no longer counts
 * as 참은 돈. Returns `holds` itself when nothing changed.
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
  // The holds still without a charge; one linked in this pass claims no other.
  const rivals = open.map((w) => w.h);
  let start = 0;
  for (let i = 0; i < open.length; i++) {
    const { h, from } = open[i];
    while (start < pool.length && pool[start].at < from) start++;
    let end = start;
    while (end < pool.length && pool[end].at <= from + LINK_MS) end++;
    if (end === start) continue;
    const window = pool.slice(start, end).map((c) => c.t);
    const t = holdCharge(h, window, { taken, auto: true, rivals });
    if (!t) continue;
    taken.add(t.id);
    found.set(h.id, t);
    rivals[i] = { ...h, txId: t.id };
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
