'use client';

import { isTransferCategory } from '@/lib/categories';
import { applyBalanceDeltas, balanceDeltas } from '@/lib/integrity';
import { fxRateToKRW } from '@/lib/quotes';
import { chargeKRW, dueOccurrences, modeOf, usdLabel } from '@/lib/recurring';
import { sameCharge } from '@/lib/same-charge';
import { allTransactions, commitGenerated } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { Account, RecurringItem, Transaction } from '@/lib/types';

const LAST_RUN_KEY = 'asset/auto-recurring-last/v1';

const DAY_MS = 86_400_000;
/** A charge lands within a few days of its date, not always on it. */
const SAME_CHARGE_MS = 3 * DAY_MS;
/** A card charge that hasn't shown up this long after its day is no longer waited for. */
const CARD_WAIT_MS = 3 * DAY_MS;
/** A card charge may differ this much from the registered price (exchange rate, small price moves). */
const CARD_TOLERANCE = 0.1;

type Due = { item: RecurringItem; at: Date };
type Candidate = { t: Transaction; at: number };

/**
 * Generated rows go through the parsed ledger the screens share (lib/storage.ts):
 * no second parse to read it, and one write that keeps their copy current.
 * That copy is kept in step with storage by a bridge it registers when it
 * loads in a page. Loaded without one — unit tests stub `window` per test and
 * write storage directly — it can't be trusted, so the generator reads and
 * writes storage itself there.
 */
const SHARED_LEDGER = typeof window !== 'undefined';

function readLedger(): readonly Transaction[] {
  return SHARED_LEDGER ? allTransactions() : readStorageValue<Transaction[]>(KEYS.transactions, []);
}

/** New rows first, then every balance they move in one write. */
function writeRows(rows: Transaction[], ledger: readonly Transaction[]) {
  if (SHARED_LEDGER) {
    commitGenerated(rows);
    return;
  }
  writeStorageValue(KEYS.transactions, [...rows, ...ledger]);
  applyBalanceDeltas(balanceDeltas(rows));
}

/**
 * Settles every 정기결제 whose day has passed since its cursor (`postedThrough`),
 * within this month and the two before it.
 *
 * - '통장 자동이체' items (mode 'post', the default) are posted: one row, or a
 *   transfer pair when the money goes into another of my accounts — unless a
 *   card notice or a hand entry already recorded the charge.
 * - '카드 결제' items (mode 'card') are never posted — the card notice records
 *   them. Their cursor moves once the day has passed and the charge is in the
 *   ledger, or three days after the day without one, so nothing waits forever.
 * - '기록 안 함' items (mode 'none') are left alone.
 *
 * What is due is worked out from the items and cursors alone; the ledger is
 * read only when something is. Idempotent: each (item, year, month) posts at
 * most once, and a row already in the ledger under its id is never posted again.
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
  // Card items settled this run → the latest occurrence settled.
  const cardSettled = new Map<string, number>();
  for (const r of items) {
    const mode = modeOf(r);
    if (mode === 'none') continue;
    // Items saved before postedThrough existed share the global last-run stamp.
    const cursor = r.postedThrough ? Date.parse(r.postedThrough) : lastRun;
    for (const at of dueOccurrences(r, now, Number.isFinite(cursor) ? cursor : lastRun)) {
      if (mode === 'post') posts.push({ item: r, at });
      else if (now.getTime() - at.getTime() >= CARD_WAIT_MS) cardSettled.set(r.id, at.getTime());
      else checks.push({ item: r, at });
    }
  }
  if (posts.length === 0 && checks.length === 0 && cardSettled.size === 0) return;

  const postedItems = new Set<string>();
  const rows: Transaction[] = [];
  const accounts =
    posts.length > 0 || checks.length > 0 ? readStorageValue<Account[]>(KEYS.accounts, []) : [];
  let ledger: readonly Transaction[] = [];

  if (accounts.length > 0) {
    ledger = readLedger();
    const accById = new Map(accounts.map((a) => [a.id, a]));
    const rate = fxRateToKRW('USD');

    // One pass over the ledger: the ids already posted, and the spending rows
    // close enough to a due date to be one of these charges.
    const times = [...posts, ...checks].map((d) => d.at.getTime());
    const lo = Math.min(...times) - SAME_CHARGE_MS;
    const hi = Math.max(...times) + SAME_CHARGE_MS;
    const postedIds = new Set<string>();
    const candidates: Candidate[] = [];
    for (const t of ledger) {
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
    const charged = (r: RecurringItem, at: Date, fits: (t: Transaction) => boolean) =>
      candidates.some(
        (c) =>
          Math.abs(c.at - at.getTime()) <= SAME_CHARGE_MS &&
          fits(c.t) &&
          onAccount(c.t, r) &&
          // …and the row has to be this charge, not something else of the same size.
          sameCharge(c.t, { merchant: r.name, cat: r.cat }),
      );
    const near = (paid: number, expected: number) =>
      Math.abs(paid - expected) <= expected * CARD_TOLERANCE;

    for (const { item: r, at } of posts) {
      postedItems.add(r.id);
      const id = `recur-${at.getFullYear()}-${at.getMonth()}-${r.id}`;
      // Posted by an earlier run whose cursor never landed.
      if (postedIds.has(id)) continue;
      const amount = chargeKRW(r, rate);
      // Already in the ledger — recorded from the card notice or typed in — so
      // this occurrence is settled without being posted a second time.
      if (
        !r.toAcc &&
        charged(r, at, (t) =>
          r.usd ? near(-t.amount, amount) || fxMatches(t, r.usd) : t.amount === -amount,
        )
      ) {
        continue;
      }
      const from =
        accById.get(r.acc ?? '') ??
        accounts.find((a) => a.scope === r.scope && a.main) ??
        accounts.find((a) => a.scope === r.scope) ??
        accounts[0];
      const memo = r.usd ? `${usdLabel(r.usd)}${rate ? '' : ' (환율 추정)'}` : '정기결제 (자동)';
      const out: Transaction = {
        id,
        date: at.toISOString(),
        amount: -amount,
        cat: r.cat,
        merchant: r.name,
        memo,
        acc: from.id,
        scope: r.scope,
        recurring: true,
        ...(r.usd ? { fxAmount: r.usd, fxCurrency: 'USD' } : {}),
      };
      const to = r.toAcc ? accById.get(r.toAcc) : undefined;
      if (to && to.id !== from.id) {
        // 적금·공제 납입: the money lands in another of my accounts, so post both legs.
        out.transferPairId = id;
        out.transferTo = to.id;
        rows.push(out, {
          id: `${id}-in`,
          date: out.date,
          amount,
          // Not r.cat — a '저축' deposit leg would count the same saving twice.
          cat: to.scope === 'business' ? 'biz_transfer' : 'transfer',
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

    for (const { item: r, at } of checks) {
      const expected = chargeKRW(r, rate);
      if (charged(r, at, (t) => near(-t.amount, expected) || (!!r.usd && fxMatches(t, r.usd)))) {
        cardSettled.set(r.id, Math.max(cardSettled.get(r.id) ?? 0, at.getTime()));
      }
    }
  }

  if (postedItems.size === 0 && cardSettled.size === 0) return;

  // Rows first, balances in one write — then the cursors, so a run cut short
  // in between finds its rows by id and never posts them twice.
  if (rows.length > 0) writeRows(rows, ledger);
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

/** A notice that carried the dollar price itself. */
function fxMatches(t: Transaction, usd: number): boolean {
  return t.fxCurrency === 'USD' && !!t.fxAmount && Math.abs(t.fxAmount - usd) <= usd * 0.02;
}
