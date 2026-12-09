'use client';

import { useMemo } from 'react';
import { useMode } from '@/components/ModeProvider';
import { parseLocalDay } from '@/lib/dates';
import { KEYS } from '@/lib/storage-keys';
import { createListStore } from '@/lib/store-factory';
import type { RecurringItem, Scope } from '@/lib/types';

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
