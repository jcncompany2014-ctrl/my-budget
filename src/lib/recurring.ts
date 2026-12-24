'use client';

import { useMemo } from 'react';
import { useMode } from '@/components/ModeProvider';
import { parseLocalDay } from '@/lib/dates';
import { KEYS } from '@/lib/storage-keys';
import { createListStore } from '@/lib/store-factory';
import type { Account, RecurringItem, Scope } from '@/lib/types';

export const useAllRecurring = createListStore<RecurringItem>(KEYS.recurring, [], {
  validate: (data) =>
    Array.isArray(data)
      ? (data as RecurringItem[]).map((r) => (r.scope ? r : { ...r, scope: 'personal' as Scope }))
      : null,
});

export function useRecurring() {
  const all = useAllRecurring();
  const { mode } = useMode();
  const items = useMemo(() => all.items.filter((r) => r.scope === mode), [all.items, mode]);
  return { ...all, items };
}

/** Rough rate for dollar-priced items when no live quote is cached (as the inbox uses). */
export const FALLBACK_USD_KRW = 1400;

const lastDayOf = (year: number, month: number) => new Date(year, month + 1, 0).getDate();

/**
 * The date an item falls on in a given month: its day, clamped to the month's
 * length (a 31st item is charged on Feb 28), at 09:00 as the generator posts.
 * `month` may run past 11 — it rolls into the next year.
 */
export function occurrenceIn(day: number, year: number, month: number): Date {
  const first = new Date(year, month, 1);
  const y = first.getFullYear();
  const m = first.getMonth();
  return new Date(y, m, Math.min(Math.max(1, day || 1), lastDayOf(y, m)), 9, 0, 0);
}

/** Whether the item is charged in this month at all (a yearly item only in its own month). */
export function runsInMonth(item: Pick<RecurringItem, 'everyMonths' | 'month'>, month: number) {
  if ((item.everyMonths ?? 1) !== 12) return true;
  return !item.month || item.month === month + 1;
}

/** Still running at `at`: not cancelled before it, not past its last day. */
export function isActiveAt(item: Pick<RecurringItem, 'cancelledAt' | 'until'>, at: Date): boolean {
  if (item.cancelledAt && Date.parse(item.cancelledAt) <= at.getTime()) return false;
  if (item.until) {
    const end = parseLocalDay(item.until);
    if (!Number.isNaN(end.getTime())) {
      end.setHours(23, 59, 59, 999);
      if (at.getTime() > end.getTime()) return false;
    }
  }
  return true;
}

/**
 * The next date the item is due and not yet settled — today counts until the
 * generator has posted it (`postedThrough` past its 09:00). Null when it no
 * longer runs (cancelled, ended) or nothing falls within the next 13 months.
 */
export function nextOccurrence(
  item: Pick<
    RecurringItem,
    'day' | 'postedThrough' | 'everyMonths' | 'month' | 'until' | 'cancelledAt'
  >,
  today = new Date(),
): Date | null {
  const posted = item.postedThrough ? Date.parse(item.postedThrough) : 0;
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  for (let k = 0; k < 14; k++) {
    const d = occurrenceIn(item.day, today.getFullYear(), today.getMonth() + k);
    if (!runsInMonth(item, d.getMonth())) continue;
    if (d < startOfToday) continue;
    if (d.getTime() <= posted) continue;
    if (!isActiveAt(item, d)) return null;
    return d;
  }
  return null;
}

/** Whole local days from today to `d` (0 = today). */
export function daysUntilDate(d: Date, today = new Date()): number {
  const a = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const b = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((b - a) / 86_400_000);
}

/** Days until the given recurring day-of-month (1..31), clamped to each month's length. */
export function daysUntilDay(dayOfMonth: number, today = new Date()): number {
  const next = nextOccurrence({ day: dayOfMonth }, today);
  return next ? daysUntilDate(next, today) : 0;
}

/**
 * Days until the next occurrence that has not been posted yet. On the day
 * itself, once the generator has posted it (`postedThrough` is past today's
 * 09:00), the next one is a month away — it must not show as "오늘" or be
 * counted again.
 */
export function daysUntilNext(dayOfMonth: number, postedThrough?: string, today = new Date()) {
  const next = nextOccurrence({ day: dayOfMonth, postedThrough }, today);
  return next ? daysUntilDate(next, today) : 0;
}

/** Days until an item's next due date, or null when it no longer runs. */
export function daysUntilItem(item: RecurringItem, today = new Date()): number | null {
  const next = nextOccurrence(item, today);
  return next ? daysUntilDate(next, today) : null;
}

/** What one charge costs in won: dollar items at `usdKrw` (live rate, else the fallback). */
export function chargeKRW(item: Pick<RecurringItem, 'amount' | 'usd'>, usdKrw?: number | null) {
  if (item.usd && item.usd > 0) return Math.round(item.usd * (usdKrw || FALLBACK_USD_KRW));
  return item.amount;
}

/** Monthly equivalent in won — a yearly item counts a twelfth. */
export function monthlyKRW(
  item: Pick<RecurringItem, 'amount' | 'usd' | 'everyMonths'>,
  usdKrw?: number | null,
) {
  return chargeKRW(item, usdKrw) / (item.everyMonths ?? 1);
}

/** The app posts this item itself (자동이체). Card-paid and bundled items are only expected. */
export const postsItself = (item: Pick<RecurringItem, 'mode'>) => (item.mode ?? 'post') === 'post';

/** The account an item is paid from: its own, else its ledger's main one, else any of its ledger. */
export function payingAccount<A extends Pick<Account, 'id' | 'scope' | 'main'>>(
  item: Pick<RecurringItem, 'acc' | 'scope'>,
  accounts: readonly A[],
): A | undefined {
  return (
    accounts.find((a) => a.id === item.acc) ??
    accounts.find((a) => a.scope === item.scope && a.main) ??
    accounts.find((a) => a.scope === item.scope) ??
    accounts[0]
  );
}

/**
 * A transfer with nowhere to land — its 입금 계좌 is gone, or is the account it
 * leaves — is not posted until the 입금 계좌 is set again.
 */
export function transferWaits(
  item: Pick<RecurringItem, 'acc' | 'scope' | 'toAcc'>,
  accounts: readonly Pick<Account, 'id' | 'scope' | 'main'>[],
): boolean {
  if (!item.toAcc) return false;
  return (
    !accounts.some((a) => a.id === item.toAcc) || item.toAcc === payingAccount(item, accounts)?.id
  );
}

/**
 * The 입금 계좌 the editor saves an item with, paid from `payer`. One the
 * transfer would wait on (transferWaits) is not kept, and `waits` holds the
 * save until another account — or 없음 — is picked: saved as it stands, the
 * transfer would quietly become money that lands nowhere.
 */
export function editedTransfer(
  draft: Pick<RecurringItem, 'scope' | 'toAcc'>,
  payer: string | undefined,
  accounts: readonly Pick<Account, 'id' | 'scope' | 'main'>[],
): { toAcc?: string; waits: boolean } {
  const waits = transferWaits({ acc: payer, scope: draft.scope, toAcc: draft.toAcc }, accounts);
  return { toAcc: waits ? undefined : draft.toAcc, waits };
}

export type RecurringMode = NonNullable<RecurringItem['mode']>;

/** 기록 방식, with the default for items saved before it existed. */
export const modeOf = (item: Pick<RecurringItem, 'mode'>): RecurringMode => item.mode ?? 'post';

/** A new item's 기록 방식: a card charge is recorded by the card notice, anything else by the app. */
export const defaultModeFor = (account?: Pick<Account, 'type'>): RecurringMode =>
  account?.type === 'card' ? 'card' : 'post';

/** Named like money put into savings: 적금 · 청약 · 청년도약 · 저축 · 공제. */
export const isSavingName = (name: string) => /적금|청약|도약|저축|공제/.test(name);

/** Savings by the account itself: flagged 묶인 돈, given a 만기, or named like savings. */
export const isSavingsAccount = (a: Pick<Account, 'type' | 'locked' | 'maturity' | 'name'>) =>
  a.locked ?? (a.type === 'bank' && (!!a.maturity || isSavingName(a.name)));

/**
 * The category a transfer into `to` is saved and posted under: a personal one
 * into savings left on 구독 — the editor's default, never picked by hand — is
 * 저축. Anything else keeps its own.
 */
export function savingCat(
  item: Pick<RecurringItem, 'cat' | 'scope' | 'name'>,
  to: Pick<Account, 'type' | 'locked' | 'maturity' | 'name'> | undefined,
): string {
  if (!to || item.scope !== 'personal' || item.cat !== 'subs') return item.cat;
  return isSavingName(item.name) || isSavingsAccount(to) ? 'saving' : item.cat;
}

/**
 * An edited item that starts being recorded again — out of 기록 안 함, or back
 * from 해지 — starts from now, like a new one: its stale cursor would post the
 * months in between. A card item's cursor is kept current, so card → 자동이체
 * keeps it.
 */
export function resumeCursor(
  before: RecurringItem,
  after: RecurringItem,
  now: Date = new Date(),
): RecurringItem {
  if (modeOf(after) === 'none') return after;
  const resumes = modeOf(before) === 'none' || (!!before.cancelledAt && !after.cancelledAt);
  return resumes ? { ...after, postedThrough: now.toISOString() } : after;
}

/** The hour every auto row falls due and is dated: 정기결제, 대출, 카드대금, 급여, 이자. */
export const POST_HOUR = 9;

/** Whether today's posting hour came after `lastRun` and by `now` — what was not due then is now. */
export function postingHourPassed(lastRun: number, now: Date = new Date()): boolean {
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), POST_HOUR).getTime();
  return lastRun < at && at <= now.getTime();
}

/**
 * 구독: what 구독 정리 reviews — filed under 구독, or paid by card or bundled
 * into another bill. Money moved into savings (적금 · 청약 · 공제) never is.
 */
export const isSubscription = (item: Pick<RecurringItem, 'cat' | 'mode' | 'toAcc'>) =>
  !item.toAcc && (item.cat === 'subs' || item.mode === 'card' || item.mode === 'none');

/** Yearly cost in won. */
export const yearlyKRW = (
  item: Pick<RecurringItem, 'amount' | 'usd' | 'everyMonths'>,
  usdKrw?: number | null,
) => monthlyKRW(item, usdKrw) * 12;

/** '$48', '$9.99'. */
export function usdLabel(usd: number): string {
  return `$${usd.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(usd) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/** '매월 14일' · '매년 3월 14일'. */
export function cycleLabel(item: Pick<RecurringItem, 'day' | 'everyMonths' | 'month'>): string {
  if ((item.everyMonths ?? 1) === 12) {
    return item.month ? `매년 ${item.month}월 ${item.day}일` : `매년 ${item.day}일`;
  }
  return `매월 ${item.day}일`;
}

/**
 * Occurrences the generator still has to settle: this month and the two
 * before it (a long absence is not backfilled further), at or before `now`,
 * after the item's cursor `settledMs`, while the item was running. Oldest first.
 * `aheadMs` also takes the ones coming within that long after `now` — a card
 * charge can land a few days before its day.
 */
export function dueOccurrences(
  item: Pick<RecurringItem, 'day' | 'everyMonths' | 'month' | 'until' | 'cancelledAt'>,
  now: Date,
  settledMs: number,
  monthsBack = 2,
  aheadMs = 0,
): Date[] {
  const out: Date[] = [];
  const until = now.getTime() + Math.max(0, aheadMs);
  // Next month's day only when looking ahead (e.g. the 1st, seen from the 30th).
  for (let k = monthsBack; k >= (aheadMs > 0 ? -1 : 0); k--) {
    const d = occurrenceIn(item.day, now.getFullYear(), now.getMonth() - k);
    if (!runsInMonth(item, d.getMonth())) continue;
    if (d.getTime() > until || d.getTime() <= settledMs) continue;
    if (!isActiveAt(item, d)) continue;
    out.push(d);
  }
  return out;
}

export type RecurringTotals = {
  /** 구독 (isSubscription), still running: per month and per year. */
  subsMonthly: number;
  subsYearly: number;
  /** Transfers into savings (toAcc), per month. */
  savingMonthly: number;
  /** Everything else still running (자동이체 bills), per month. */
  otherMonthly: number;
  /** A dollar item was priced at the fallback rate — the totals are estimates. */
  estimated: boolean;
};

/** What the items still running at `at` cost, split the way the recurring screen shows it. */
export function recurringTotals(
  items: readonly RecurringItem[],
  usdKrw: number | null,
  at = new Date(),
): RecurringTotals {
  const out: RecurringTotals = {
    subsMonthly: 0,
    subsYearly: 0,
    savingMonthly: 0,
    otherMonthly: 0,
    estimated: false,
  };
  for (const r of items) {
    if (!isActiveAt(r, at)) continue;
    const monthly = monthlyKRW(r, usdKrw);
    if (r.usd && !usdKrw) out.estimated = true;
    if (r.toAcc) out.savingMonthly += monthly;
    else if (isSubscription(r)) {
      out.subsMonthly += monthly;
      out.subsYearly += monthly * 12;
    } else out.otherMonthly += monthly;
  }
  return out;
}
