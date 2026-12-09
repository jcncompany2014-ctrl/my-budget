'use client';

import { findBrand } from '@/lib/brands';
import { parseCardNotification } from '@/lib/card-notification';
import { isTransferCategory } from '@/lib/categories';
import { isHistoryOnly } from '@/lib/integrity';
import { fxRateToKRW } from '@/lib/quotes';
import {
  chargeKRW,
  dueOccurrences,
  isActiveAt,
  modeOf,
  occurrenceIn,
  payingAccount,
  runsInMonth,
  savingCat,
  transferWaits,
  usdLabel,
} from '@/lib/recurring';
import { sameCharge, sameMerchant } from '@/lib/same-charge';
import { allTransactions, commitGenerated, updateTransactions } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { Account, RecurringItem, Transaction } from '@/lib/types';

const LAST_RUN_KEY = KEYS.autoRecurringLast;

const DAY_MS = 86_400_000;
/** A charge lands within a few days of its date — after it, or before it. */
const SAME_CHARGE_MS = 3 * DAY_MS;
/** A card charge that hasn't shown up this long after its day is no longer waited for. */
const CARD_WAIT_MS = 3 * DAY_MS;
/** A card charge may differ this much from the registered price (exchange rate, small price moves). */
const CARD_TOLERANCE = 0.1;
/** A bank-debited bill that moves (통신비, 관리비, 전기·가스): this much, and at least 1,000원. */
const BILL_TOLERANCE = 0.1;
/** A dollar price charged in won without the dollar figure: the rate's drift. */
const USD_TOLERANCE = 0.07;

/** Filed under what an import falls back to (기타 · 기타 경비), or under nothing: no one picked it. */
const unfiled = (t: Transaction) => !t.cat || t.cat === 'etc' || t.cat === 'biz_etc';

/** A bill whose amount moves month to month: 통신비, 관리비, 전기·가스·수도, a business's 공과금. */
const movesEachMonth = (r: RecurringItem) =>
  r.cat === 'telecom' || r.cat === 'biz_utility' || /관리비|전기|가스|수도/.test(r.name);

/** Named like the item: the same shop, or the same brand under another spelling. */
function namedLike(t: Transaction, r: RecurringItem): boolean {
  if (sameMerchant(t.merchant, r.name)) return true;
  const brand = findBrand(r.name);
  return !!brand && brand.id === findBrand(t.merchant)?.id;
}

/**
 * Filed like a bill that moves, and the bank's own record of it (`bankRecord`)
 * — not a purchase typed in or made with a card — under no other shop's brand.
 */
function billLike(
  t: Transaction,
  r: RecurringItem,
  bankRecord: (t: Transaction) => boolean,
): boolean {
  if (!movesEachMonth(r) || t.cat !== r.cat || !bankRecord(t)) return false;
  const brand = findBrand(t.merchant);
  return !brand || brand.id === findBrand(r.name)?.id;
}

/**
 * The rows the bank's own notices recorded — a 출금 out of the account with no
 * card in it, not a purchase a card's notice recorded — as the import log has them.
 */
function bankNoticeRows(): Set<string> {
  const out = new Set<string>();
  const log = readStorageValue<unknown>(KEYS.inboxLog, []);
  if (!Array.isArray(log)) return out;
  for (const e of log as { raw?: unknown; txId?: unknown; status?: unknown }[]) {
    if (e?.status !== 'added' || typeof e.txId !== 'string' || typeof e.raw !== 'string') continue;
    const n = parseCardNotification(e.raw);
    if (n.ok && n.notice.sender === 'bank' && n.notice.kind === 'approval') out.add(e.txId);
  }
  return out;
}

/**
 * Recorded rows that are a payment the app would have posted — the bank's
 * notice, a statement row or a hand entry — become that payment: they take its
 * id (`recur-…`, `loan-…`) and count as posted by the app, so every screen that
 * looks for the payment (고정·저축, 구독, a loan's 원금) finds it, and a later
 * run never hands the row to another item. The amount and account stay (the
 * balance already moved), a history-only row stays history-only, and the inbox
 * entry that recorded the row follows it to its new id.
 */
export function adoptRecorded(
  edits: readonly [from: Transaction, patch: Partial<Transaction> & { id: string }][],
) {
  if (edits.length === 0) return;
  // An edit that names a new id renames the row; amount and account are kept, so no balance moves.
  updateTransactions(
    edits.map(([t, patch]): [string, Partial<Transaction>] => [
      t.id,
      { recurring: true, ...(isHistoryOnly(t) ? { opening: true } : {}), ...patch },
    ]),
  );
  const moved = new Map(edits.map(([t, patch]) => [t.id, patch.id] as const));
  const log = readStorageValue<{ txId?: string }[]>(KEYS.inboxLog, []);
  if (!log.some((e) => e.txId && moved.has(e.txId))) return;
  writeStorageValue(
    KEYS.inboxLog,
    log.map((e) => {
      const to = e.txId ? moved.get(e.txId) : undefined;
      return to ? { ...e, txId: to } : e;
    }),
  );
}

type Due = { item: RecurringItem; at: Date };
type Candidate = { t: Transaction; at: number };
/** A day of a posted item still to settle, with what it takes and between which accounts. */
type Post = {
  r: RecurringItem;
  at: Date;
  id: string;
  amount: number;
  from: Account;
  to?: Account;
};

/** Occurrences at or before this are settled. Items saved before postedThrough existed share the last-run stamp. */
function cursorOf(r: RecurringItem, lastRun: number): number {
  const at = r.postedThrough ? Date.parse(r.postedThrough) : lastRun;
  return Number.isFinite(at) ? at : lastRun;
}

/**
 * Settles every 정기결제 whose day has passed since its cursor (`postedThrough`),
 * within this month and the two before it.
 *
 * - '통장 자동이체' items (mode 'post', the default) are posted: one row, or a
 *   transfer pair when the money goes into another of my accounts — unless a
 *   notice or a hand entry already recorded the charge. That row becomes the
 *   payment (adoptRecorded): at its price, or about it under the item's name —
 *   or, for a bill that moves, the bank's own record filed alike (the recorded
 *   figure stands). A savings transfer already recorded as the 출금 becomes the
 *   pair's out-leg; only the deposit is posted. One whose 입금 계좌 is gone, or
 *   is the account it leaves, waits until that is set again.
 * - '카드 결제' items (mode 'card') are never posted — the card notice records
 *   them. Their cursor moves to a day once its charge is in the ledger (up to
 *   three days either side of it, so a charge that comes early settles its day
 *   early), or three days after the day without one, so nothing waits forever.
 *   It never passes a day whose charge is still awaited.
 * - '기록 안 함' items (mode 'none') are left alone.
 *
 * A ledger row is one charge: it settles at most one day, and a row that settled
 * a card item's day on an earlier run stays that item's.
 *
 * What is due is worked out from the items and cursors alone; the ledger (the
 * parsed copy the screens share) is read only when something is. Idempotent:
 * each (item, year, month) posts at most once, and a row already in the ledger
 * under its id is never posted again.
 */
export function ensureAutoRecurring() {
  if (typeof window === 'undefined') return;

  const items = readStorageValue<RecurringItem[]>(KEYS.recurring, []);
  if (items.length === 0) return;

  const lastRunStr = window.localStorage.getItem(LAST_RUN_KEY);
  const lastRun = (lastRunStr && Date.parse(lastRunStr)) || 0;
  const now = new Date();

  const posts: Due[] = [];
  const checks: Due[] = [];
  // Card items settled this run → the latest day settled.
  const cardSettled = new Map<string, number>();
  for (const r of items) {
    const mode = modeOf(r);
    if (mode === 'none') continue;
    const cursor = cursorOf(r, lastRun);
    if (mode === 'post') {
      for (const at of dueOccurrences(r, now, cursor)) posts.push({ item: r, at });
      continue;
    }
    for (const at of dueOccurrences(r, now, cursor, 2, SAME_CHARGE_MS)) {
      if (now.getTime() - at.getTime() >= CARD_WAIT_MS) cardSettled.set(r.id, at.getTime());
      else checks.push({ item: r, at });
    }
  }
  if (posts.length === 0 && checks.length === 0 && cardSettled.size === 0) return;

  const postedItems = new Set<string>();
  const rows: Transaction[] = [];
  // Recorded rows that become the payment (a savings transfer's out-leg among them).
  const adopted: [Transaction, Partial<Transaction> & { id: string }][] = [];
  const accounts =
    posts.length > 0 || checks.length > 0 ? readStorageValue<Account[]>(KEYS.accounts, []) : [];

  if (accounts.length > 0) {
    const accById = new Map(accounts.map((a) => [a.id, a]));
    const rate = fxRateToKRW('USD');

    // One pass over the ledger: the ids already posted, and the spending rows
    // close enough to a due date to be one of these charges.
    const times = [...posts, ...checks].map((d) => d.at.getTime());
    const lo = Math.min(...times) - SAME_CHARGE_MS;
    const hi = Math.max(...times) + SAME_CHARGE_MS;
    const postedIds = new Set<string>();
    const candidates: Candidate[] = [];
    for (const t of allTransactions()) {
      // A pair whose recorded 출금 was not renamed yet (a run cut short) has its deposit leg.
      if (t.transferPairId?.startsWith('recur-')) postedIds.add(t.transferPairId);
      if (t.recurring) {
        if (t.id.startsWith('recur-')) postedIds.add(t.id);
        continue;
      }
      if (t.amount >= 0 || t.transferPairId || isTransferCategory(t.cat)) continue;
      const at = Date.parse(t.date);
      if (at >= lo && at <= hi) candidates.push({ t, at });
    }

    // On the item's own account; with none set, on any account of its ledger.
    const onAccount = (t: Transaction, r: RecurringItem) =>
      r.acc && accById.has(r.acc)
        ? t.acc === r.acc
        : (accById.get(t.acc)?.scope ?? t.scope ?? 'personal') === r.scope;
    // The bank's own record of money leaving one of my bank accounts: a statement
    // row, or a row its 출금/자동이체 notice recorded. Never a card's purchase —
    // a 체크카드's lands on the bank account too, so the notice decides: as the
    // row says, else as the import log has it.
    let bankNotices: Set<string> | undefined;
    const bankRecord = (t: Transaction) => {
      if (accById.get(t.acc)?.type === 'card') return false;
      if (isHistoryOnly(t)) return true;
      if (t.source !== 'notification') return false;
      if (t.noticeSender === 'bank') return true;
      bankNotices ??= bankNoticeRows();
      return bankNotices.has(t.id);
    };
    const near = (paid: number, expected: number) =>
      Math.abs(paid - expected) <= expected * CARD_TOLERANCE;
    const cardCharge = (r: RecurringItem) => {
      const expected = chargeKRW(r, rate);
      return (t: Transaction) => near(-t.amount, expected) || (!!r.usd && fxMatches(t, r.usd));
    };

    const claimed = new Set<Candidate>();
    /** Claims the row nearest `at` that is this item's charge and not already another's. */
    const take = (
      r: RecurringItem,
      at: Date,
      fits: (t: Transaction) => boolean,
    ): Transaction | undefined => {
      let best: Candidate | undefined;
      for (const c of candidates) {
        const gap = Math.abs(c.at - at.getTime());
        if (gap > SAME_CHARGE_MS || claimed.has(c)) continue;
        if (best && gap >= Math.abs(best.at - at.getTime())) continue;
        // …and the row has to be this charge, not something else of the same size.
        if (fits(c.t) && onAccount(c.t, r) && sameCharge(c.t, { merchant: r.name, cat: r.cat })) {
          best = c;
        }
      }
      if (best) claimed.add(best);
      return best?.t;
    };
    /** At the item's price — in dollars when the row carries them; a transfer's out of another account. */
    const atPrice = (p: Post) => (t: Transaction) =>
      t.acc !== p.to?.id && (p.r.usd ? fxMatches(t, p.r.usd) : -t.amount === p.amount);
    /**
     * About it — a bill that moves, a dollar price charged in won without its
     * dollar figure: on the account it is paid from (with none of its own, the
     * one it falls back to, never a card), under its name or, for a bill that
     * moves, recorded by the bank and filed alike. A row merely filed alike is
     * a coincidence, and taking it would drop the payment without a trace.
     */
    const aboutPrice = (p: Post) => (t: Transaction) => {
      if (!accById.has(p.r.acc ?? '') && (t.acc !== p.from.id || p.from.type === 'card')) {
        return false;
      }
      if (!namedLike(t, p.r) && !billLike(t, p.r, bankRecord)) return false;
      const gap = Math.abs(-t.amount - p.amount);
      if (!p.r.usd) return gap <= Math.max(1_000, p.amount * BILL_TOLERANCE);
      return !(t.fxCurrency === 'USD' && t.fxAmount) && gap <= p.amount * USD_TOLERANCE;
    };

    // A row that settled a card item's day on an earlier run is still that charge.
    for (const { item: r, at } of settledCardDays(items, lo, hi, lastRun)) {
      take(r, at, cardCharge(r));
    }

    const open: Post[] = [];
    for (const { item: r, at } of posts) {
      const from = payingAccount(r, accounts) as Account;
      // Money that reaches no other account of mine is no transfer: wait until
      // the 입금 계좌 is set again (it was deleted, or is the paying account).
      if (transferWaits(r, accounts)) continue;
      const to = r.toAcc ? accById.get(r.toAcc) : undefined;
      postedItems.add(r.id);
      const id = `recur-${at.getFullYear()}-${at.getMonth()}-${r.id}`;
      // Posted by an earlier run whose cursor never landed.
      if (postedIds.has(id)) continue;
      open.push({ r, at, id, amount: chargeKRW(r, rate), from, to });
    }

    // Already in the ledger — recorded from a notice or typed in — so the day is
    // settled without being posted a second time. Rows at the price first, so a
    // row is never taken by another item it only comes near; then rows about the
    // price (the recorded figure stands). A savings transfer is matched at its
    // price only.
    const recorded = new Map<Post, Transaction>();
    for (const exact of [true, false]) {
      for (const p of open) {
        if (recorded.has(p) || (!exact && p.to)) continue;
        const t = take(p.r, p.at, exact ? atPrice(p) : aboutPrice(p));
        if (t) recorded.set(p, t);
      }
    }

    for (const p of open) {
      const { r, at, id, amount, from, to } = p;
      const twin = recorded.get(p);
      // The row recorded is this day's payment: it takes the id the app would have
      // posted — and the item's category, when it was only filed as 기타.
      if (twin && !to) {
        adopted.push([twin, unfiled(twin) ? { id, cat: r.cat } : { id }]);
        continue;
      }
      const memo = r.usd ? `${usdLabel(r.usd)}${rate ? '' : ' (환율 추정)'}` : '정기결제 (자동)';
      // Not r.cat — a '저축' deposit leg would count the same saving twice.
      const inCat = to?.scope === 'business' ? 'biz_transfer' : 'transfer';
      if (twin && to) {
        // The 출금 already recorded is the transfer's out-leg; only the deposit is new.
        adopted.push([twin, { id, cat: savingCat(r, to), transferPairId: id, transferTo: to.id }]);
        rows.push({
          id: `${id}-in`,
          date: twin.date,
          amount: -twin.amount,
          cat: inCat,
          merchant: r.name,
          memo,
          acc: to.id,
          scope: to.scope,
          recurring: true,
          transferPairId: id,
          transferTo: twin.acc,
          // Both legs of a transfer the balances already held are history.
          ...(isHistoryOnly(twin) ? { opening: true } : {}),
        });
        continue;
      }
      const out: Transaction = {
        id,
        date: at.toISOString(),
        amount: -amount,
        cat: savingCat(r, to),
        merchant: r.name,
        memo,
        acc: from.id,
        scope: r.scope,
        recurring: true,
        ...(r.usd ? { fxAmount: r.usd, fxCurrency: 'USD' } : {}),
      };
      if (to) {
        // 적금·공제 납입: the money lands in another of my accounts, so post both legs.
        out.transferPairId = id;
        out.transferTo = to.id;
        rows.push(out, {
          id: `${id}-in`,
          date: out.date,
          amount,
          cat: inCat,
          merchant: r.name,
          memo,
          acc: to.id,
          scope: to.scope,
          recurring: true,
          transferPairId: id,
          transferTo: from.id,
        });
      } else {
        rows.push(out);
      }
    }

    // Oldest day first; an item stops at its first day whose charge is still awaited.
    const awaited = new Set<string>();
    for (const { item: r, at } of checks.sort((a, b) => a.at.getTime() - b.at.getTime())) {
      if (awaited.has(r.id)) continue;
      if (take(r, at, cardCharge(r))) cardSettled.set(r.id, at.getTime());
      else awaited.add(r.id);
    }
  }

  if (postedItems.size === 0 && cardSettled.size === 0) return;

  // Rows first, balances in one write — then the cursors, so a run cut short
  // in between finds its rows by id and never posts them twice.
  commitGenerated(rows);
  // After the deposit legs: a run cut short here leaves the money right.
  adoptRecorded(adopted);
  const stamp = now.toISOString();
  writeStorageValue(
    KEYS.recurring,
    items.map((r) => {
      if (postedItems.has(r.id)) return { ...r, postedThrough: stamp };
      const card = cardSettled.get(r.id);
      return card === undefined ? r : { ...r, postedThrough: new Date(card).toISOString() };
    }),
  );
  window.localStorage.setItem(LAST_RUN_KEY, stamp);
}

/**
 * Card items' days near [lo, hi] that their cursor already covers — settled on
 * an earlier run — oldest first.
 */
function settledCardDays(
  items: readonly RecurringItem[],
  lo: number,
  hi: number,
  lastRun: number,
): Due[] {
  const from = lo - SAME_CHARGE_MS;
  const to = hi + SAME_CHARGE_MS;
  const start = new Date(from);
  const out: Due[] = [];
  for (const r of items) {
    if (modeOf(r) !== 'card') continue;
    const cursor = cursorOf(r, lastRun);
    for (let k = 0; ; k++) {
      const at = occurrenceIn(r.day, start.getFullYear(), start.getMonth() + k);
      const t = at.getTime();
      if (t > to || t > cursor) break;
      if (t >= from && runsInMonth(r, at.getMonth()) && isActiveAt(r, at))
        out.push({ item: r, at });
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** A notice that carried the dollar price itself. */
function fxMatches(t: Transaction, usd: number): boolean {
  return t.fxCurrency === 'USD' && !!t.fxAmount && Math.abs(t.fxAmount - usd) <= usd * 0.02;
}
