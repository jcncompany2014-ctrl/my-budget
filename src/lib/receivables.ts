import { localDayKey } from '@/lib/dates';
import { isFriendReceivable } from '@/lib/owner-ledger';
import type { Account, Transaction } from '@/lib/types';

/**
 * 빌려준 돈 — money lent to friends: receivable accounts other than the
 * owner's own loan to the business (that one is settled on /reimburse).
 * Lending more and being paid back are transfers into and out of the
 * receivable account, so the ledger itself says when money moved.
 */

export type ReceivableActivity = {
  /** Earliest transfer into the account (ISO). */
  firstIn: string | null;
  /** Latest transfer out of it — a repayment (ISO). */
  lastOut: string | null;
};

/** One pass over the ledger: when money first went into, and last came out of, each account in `ids`. */
export function receivableActivity(
  tx: readonly Transaction[],
  ids: ReadonlySet<string>,
): Map<string, ReceivableActivity> {
  const out = new Map<string, ReceivableActivity>();
  if (ids.size === 0) return out;
  for (const t of tx) {
    // Only transfers: a 잔액 보정 is neither lending nor a repayment.
    if (!t.transferPairId || !ids.has(t.acc)) continue;
    let a = out.get(t.acc);
    if (!a) {
      a = { firstIn: null, lastOut: null };
      out.set(t.acc, a);
    }
    if (t.amount > 0) {
      if (!a.firstIn || t.date < a.firstIn) a.firstIn = t.date;
    } else if (t.amount < 0) {
      if (!a.lastOut || t.date > a.lastOut) a.lastOut = t.date;
    }
  }
  return out;
}

export type Receivable = {
  account: Account;
  /** When the money was lent ('YYYY-MM-DD'): `lentAt`, else the first transfer in; null when neither is known. */
  since: string | null;
  /** The last repayment ('YYYY-MM-DD'), or null. */
  lastRepaid: string | null;
  /** Calendar months from `since` to today; null without a date. */
  months: number | null;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s: string | undefined) => (s && DAY.test(s) ? s : null);

/** Calendar months from a 'YYYY-MM-DD' day to `today` (June 2025 → December 2026 = 18). */
export function monthsSince(day: string, today: Date = new Date()): number {
  const [y, m] = day.split('-').map(Number);
  return Math.max(0, (today.getFullYear() - y) * 12 + today.getMonth() + 1 - m);
}

/** Oldest first; undated ones last; the larger amount first among equals. */
export function byAge(a: Receivable, b: Receivable): number {
  if (a.since && b.since && a.since !== b.since) return a.since.localeCompare(b.since);
  if (a.since && !b.since) return -1;
  if (!a.since && b.since) return 1;
  return b.account.balance - a.account.balance;
}

/** Money lent to friends among `accounts`, oldest first, with when it was lent and last repaid. */
export function friendReceivables(
  accounts: readonly Account[],
  tx: readonly Transaction[],
  today: Date = new Date(),
): Receivable[] {
  const list = accounts.filter(isFriendReceivable);
  const activity = receivableActivity(tx, new Set(list.map((a) => a.id)));
  return list
    .map((account) => {
      const act = activity.get(account.id);
      const since = validDay(account.lentAt) ?? (act?.firstIn ? localDayKey(act.firstIn) : null);
      return {
        account,
        since,
        lastRepaid: act?.lastOut ? localDayKey(act.lastOut) : null,
        months: since ? monthsSince(since, today) : null,
      };
    })
    .sort(byAge);
}

export type ReceivableSummary = {
  /** People who still owe something. */
  count: number;
  total: number;
  /** Months since the oldest open loan; null when none is dated. */
  oldestMonths: number | null;
};

export function receivableSummary(list: readonly Receivable[]): ReceivableSummary {
  let count = 0;
  let total = 0;
  let oldestMonths: number | null = null;
  for (const r of list) {
    if (r.account.balance <= 0) continue;
    count += 1;
    total += r.account.balance;
    if (r.months !== null && (oldestMonths === null || r.months > oldestMonths)) {
      oldestMonths = r.months;
    }
  }
  return { count, total, oldestMonths };
}

/** 'M.D' within the year of `today`, 'YYYY.M.D' otherwise. */
export function shortDay(day: string, today: Date = new Date()): string {
  const [y, m, d] = day.split('-').map(Number);
  return y === today.getFullYear() ? `${m}.${d}` : `${y}.${m}.${d}`;
}

/** '18개월째', or '이번 달' for money lent this month. */
export const monthsLabel = (months: number) => (months > 0 ? `${months}개월째` : '이번 달');

/** The row's facts: '2025.06부터 · 상환 없음' or '2025.06부터 · 마지막 상환 12.20'. */
export function receivableLine(r: Receivable, today: Date = new Date()): string {
  const since = r.since ? `${r.since.slice(0, 4)}.${r.since.slice(5, 7)}부터` : '날짜 없음';
  const repaid = r.lastRepaid ? `마지막 상환 ${shortDay(r.lastRepaid, today)}` : '상환 없음';
  return `${since} · ${repaid}`;
}

/** '확인 11.14' from the last time the balance was confirmed; null when never. */
export function checkedLine(
  checkedAt: string | undefined,
  today: Date = new Date(),
): string | null {
  if (!checkedAt) return null;
  const at = new Date(checkedAt);
  if (Number.isNaN(at.getTime())) return null;
  return `확인 ${shortDay(localDayKey(at), today)}`;
}

/** The promised repayment day: '약속 1.31', or '약속 1.31 지남' once it has passed with money still owed. */
export function promiseLine(a: Account, today: Date = new Date()): string | null {
  const day = validDay(a.promisedAt);
  if (!day) return null;
  const late = a.balance > 0 && day < localDayKey(today);
  return `약속 ${shortDay(day, today)}${late ? ' 지남' : ''}`;
}
