'use client';

import type { AlertDay } from '@/lib/alert-day';
import { dayKeyOffset, daysUntilKey, localDayKey, slashDay } from '@/lib/dates';
import { fmtShort } from '@/lib/format';
import { HOLD_MS } from '@/lib/holds';
import { type Scheduled, scheduledByDay } from '@/lib/insights';
import { monthKeyOffset } from '@/lib/ledger-index';
import { checkFor, isDone, type MoneyCheck } from '@/lib/money-check';
import { isFriendReceivable } from '@/lib/owner-ledger';
import type { Principles } from '@/lib/principles';
import { chargeKRW, nextOccurrence } from '@/lib/recurring';
import type { TaxpayerType } from '@/lib/taxpayer';
import type { Account, Hold, Loan, RecurringItem, Scope, Transaction } from '@/lib/types';
import { taxCalendar } from '@/lib/vat';

/**
 * What the phone says each morning, worked out here and only carried by the
 * server (api/push). At most one notice a day, and only for what needs a hand
 * that day: money short in an account, what leaves tomorrow, a tax day, a
 * purchase to decide, money promised back, the monthly check.
 */

/** Mornings covered: longer than the gap between two visits ever is. */
export const PLAN_DAYS = 35;
/** The hour the notice goes out (vercel.json). */
export const ALERT_HOUR = 9;
/** Told this long ahead, so there is time to act. */
const SHORT_AHEAD = 3;
/** A balance says little about later than this: money comes in meanwhile. */
const SHORT_WITHIN = 14;
const WEEK = 7;

export type AlertInput = {
  accounts: readonly Account[];
  tx: readonly Transaction[];
  recurring: readonly RecurringItem[];
  loans: readonly Loan[];
  /** As 보류함 reads them (holdsForActions): one a card charge paid is not waiting. */
  holds: readonly Hold[];
  checks: readonly MoneyCheck[];
  principles: Principles;
  taxpayer: TaxpayerType;
  hasEmployees: boolean;
  usdKrw?: number | null;
  now: Date;
};

type Line = Omit<AlertDay, 'day'> & { rank: number };

const SCOPES: readonly Scope[] = ['personal', 'business'];
/** Items named in one line before '외 n건'. */
const NAMED = 3;

export function alertPlan(input: AlertInput): AlertDay[] {
  const { accounts, now } = input;
  const today = localDayKey(now);
  // The first morning still ahead.
  const first = now.getHours() < ALERT_HOUR ? 0 : 1;
  const byDay = new Map<string, Line[]>();
  /** Put a line on the morning `offset` days from today, or on the first one left before `due`. */
  const say = (offset: number, due: number, line: Line) => {
    const at = Math.max(offset, first);
    if (at > due || at > PLAN_DAYS) return;
    const key = dayKeyOffset(at, now);
    const list = byDay.get(key);
    if (list) list.push(line);
    else byDay.set(key, [line]);
  };

  // Money leaving a bank or cash account. A subscription on a card is not
  // told: the card's own bill is.
  const kind = new Map(accounts.map((a) => [a.id, a.type]));
  const leaves = (s: Scheduled) => {
    const t = s.acc ? kind.get(s.acc) : undefined;
    return s.amount < 0 && (!t || t === 'bank' || t === 'cash');
  };
  const until = new Date(now.getFullYear(), now.getMonth(), now.getDate() + PLAN_DAYS + 1, 23, 59);
  const due = new Map<string, Scheduled[]>();
  for (const scope of SCOPES) {
    const days = scheduledByDay({ ...input, scope, until });
    for (const [day, list] of days) {
      const out = list.filter(leaves);
      if (out.length > 0) due.set(day, [...(due.get(day) ?? []), ...out]);
    }
  }
  // What each account holds after every day's payments, soonest first.
  const left = new Map(accounts.map((a) => [a.id, a.balance]));
  const short = new Set<string>();
  for (const [day, list] of [...due].sort(([a], [b]) => a.localeCompare(b))) {
    list.sort((a, b) => a.amount - b.amount);
    const d = daysUntilKey(day, now);
    const named = list.slice(0, NAMED).map((s) => `${s.name} ${fmtShort(-s.amount)}`);
    const more = list.length > NAMED ? ` 외 ${list.length - NAMED}건` : '';
    say(d - 1, d - 1, {
      rank: 1,
      title: `내일 ${fmtShort(list.reduce((n, s) => n - s.amount, 0))}원 나가요`,
      body: named.join(' · ') + more,
      href: '/',
    });

    for (const s of list) if (s.acc) left.set(s.acc, (left.get(s.acc) ?? 0) + s.amount);
    if (d > SHORT_WITHIN) continue;
    for (const id of new Set(list.map((s) => s.acc))) {
      const a = accounts.find((x) => x.id === id);
      const after = a ? (left.get(a.id) ?? 0) : 0;
      // Only the first day an account runs short: later ones follow from it.
      if (!a || after >= 0 || short.has(a.id)) continue;
      short.add(a.id);
      const bills = list.filter((s) => s.acc === a.id).map((s) => s.name);
      say(d - SHORT_AHEAD, d, {
        rank: 0,
        title: `${a.name}에 ${fmtShort(-after)}원 모자라요`,
        body: `${slashDay(day, now)} ${bills.join(' · ')}`,
        href: '/',
      });
    }
  }

  if (accounts.some((a) => a.scope === 'business')) {
    const taxes = taxCalendar(now, { taxpayer: input.taxpayer, employees: input.hasEmployees });
    for (const t of taxes) {
      if (t.daysUntil > PLAN_DAYS + WEEK) continue;
      // The monthly 원천세 needs one reminder, the others two.
      if (t.id !== 'withholding') {
        say(t.daysUntil - WEEK, t.daysUntil - 2, {
          rank: 3,
          title: `${t.title} ${slashDay(localDayKey(t.date), now)}까지`,
          body: t.detail,
          href: '/business/tax',
        });
      }
      say(t.daysUntil - 1, t.daysUntil, {
        rank: 2,
        title: `${t.title} ${t.daysUntil > first ? '내일' : '오늘'}까지`,
        body: t.detail,
        href: '/business/tax',
      });
    }
  }

  for (const h of input.holds) {
    if (h.decision || h.paidEarly || h.txId) continue;
    const at = Date.parse(h.createdAt) + HOLD_MS;
    // Already up when the app was last open: 할 일 on the home shows it.
    if (!Number.isFinite(at) || at <= now.getTime()) continue;
    const ready = new Date(at);
    const morning = ready.getHours() < ALERT_HOUR ? 0 : 1;
    const d = daysUntilKey(localDayKey(ready), now) + morning;
    say(d, d, {
      rank: 4,
      title: `${h.name}, 살지 정할 때예요`,
      body: `${fmtShort(h.amount)}원`,
      href: '/holds',
    });
  }

  for (const a of accounts) {
    if (!isFriendReceivable(a) || !(a.balance > 0) || !a.promisedAt) continue;
    const d = daysUntilKey(a.promisedAt.slice(0, 10), now);
    if (Number.isNaN(d)) continue;
    say(d, d, {
      rank: 5,
      title: `${a.name} 받기로 한 날이에요`,
      body: `남은 돈 ${fmtShort(a.balance)}원`,
      href: '/receivables',
    });
  }

  for (const r of input.recurring) {
    // Yearly ones: easy to forget, and there is a week left to cancel.
    if (r.everyMonths !== 12 || (r.mode ?? 'post') === 'none') continue;
    const next = nextOccurrence(r, now);
    if (!next) continue;
    const day = localDayKey(next);
    const d = daysUntilKey(day, now);
    say(d - WEEK, d - 2, {
      rank: 6,
      title: `${r.name} ${slashDay(day, now)}에 결제돼요`,
      body: `${fmtShort(chargeKRW(r, input.usdKrw))}원`,
      href: '/subscriptions',
    });
  }

  for (const l of input.loans) {
    if (!l.graceUntil || !(l.remaining > 0)) continue;
    const day = l.graceUntil.slice(0, 10);
    const d = daysUntilKey(day, now);
    if (Number.isNaN(d)) continue;
    say(d - WEEK, d, {
      rank: 7,
      title: `${l.name} 원금 상환이 ${slashDay(day, now)}부터예요`,
      href: '/settings/loans',
    });
  }

  // The check of the month that has just closed, on its first morning.
  const checkDay = Math.min(28, Math.max(1, Math.round(input.principles.checkDay) || 1));
  for (let k = 0; k < 3; k++) {
    const at = new Date(now.getFullYear(), now.getMonth() + k, checkDay);
    const d = daysUntilKey(localDayKey(at), now);
    const ym = monthKeyOffset(k - 1, now);
    if (d < first || d > PLAN_DAYS || isDone(checkFor(input.checks, ym))) continue;
    say(d, d, { rank: 8, title: `${Number(ym.slice(5))}월 돈 점검하는 날이에요`, href: '/check' });
  }

  return [...byDay]
    .filter(([day]) => day >= today)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, lines]) => {
      const [top, ...rest] = lines.sort((a, b) => a.rank - b.rank);
      const body = [top.body, ...rest.map((l) => (l.body ? `${l.title} · ${l.body}` : l.title))]
        .filter(Boolean)
        .join('\n');
      return { day, title: top.title, ...(body ? { body } : {}), href: top.href };
    });
}
