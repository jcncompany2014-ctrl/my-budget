import { daysUntilKey, localDayKey } from '@/lib/dates';
import { fmt, fmtShort } from '@/lib/format';
import { isFriendReceivable, isOwnerLoanDebt, type OwnerOwed } from '@/lib/owner-ledger';
import type { Account, Loan, Transaction } from '@/lib/types';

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
  /** Whole months from `since` to today (see monthsSince); null without a date. */
  months: number | null;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s: string | undefined) => (s && DAY.test(s) ? s : null);

/**
 * When the money went out ('YYYY-MM-DD'): the day typed in (`lentAt`), else
 * the first transfer into the account (receivableActivity's `firstIn`, an
 * ISO time); null when neither is known. Home, /receivables and the 돈 점검
 * all date a loan this way.
 */
export function lentSince(
  account: Pick<Account, 'lentAt'>,
  firstIn: string | null | undefined,
): string | null {
  return validDay(account.lentAt) ?? (firstIn ? localDayKey(firstIn) : null);
}

/**
 * Whole months from a 'YYYY-MM-DD' day to `today`: a month counts once its day
 * of the month has come round (2025-06-20 → 2026-12-09 = 17, as home reads it).
 */
export function monthsSince(day: string, today: Date = new Date()): number {
  const [y, m, d] = day.split('-').map(Number);
  let months = (today.getFullYear() - y) * 12 + today.getMonth() + 1 - m;
  if (today.getDate() < d) months -= 1;
  return Math.max(0, months);
}

/**
 * How long money has been out, the way home's 빌려준 돈 row reads it: '2년째'
 * from 24 months, '17개월째' once a whole month has passed, '9일째' before
 * that. Null on the day it was lent (or for a day still ahead) — nothing to say.
 */
export function ageLabel(since: string, today: Date = new Date()): string | null {
  const months = monthsSince(since, today);
  if (months >= 24) return `${Math.floor(months / 12)}년째`;
  if (months >= 1) return `${months}개월째`;
  const days = -daysUntilKey(since, today);
  return days >= 1 ? `${days}일째` : null;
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
      const since = lentSince(account, act?.firstIn);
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
  /** The day the oldest open loan was lent ('YYYY-MM-DD'); null when none is dated. */
  oldest: string | null;
};

export function receivableSummary(list: readonly Receivable[]): ReceivableSummary {
  let count = 0;
  let total = 0;
  let oldest: string | null = null;
  for (const r of list) {
    if (r.account.balance <= 0) continue;
    count += 1;
    total += r.account.balance;
    if (r.since && (oldest === null || r.since < oldest)) oldest = r.since;
  }
  return { count, total, oldest };
}

/** 'M.D' within the year of `today`, 'YYYY.M.D' otherwise. */
export function shortDay(day: string, today: Date = new Date()): string {
  const [y, m, d] = day.split('-').map(Number);
  return y === today.getFullYear() ? `${m}.${d}` : `${y}.${m}.${d}`;
}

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

/**
 * Why '돌려받았어요' can't record `amount`, or null: more than is still owed
 * would leave the friend owing less than nothing. (A wrong balance is fixed in
 * the accounts editor; interest on top is income, not a repayment.)
 */
export function repayProblem(a: Pick<Account, 'balance'>, amount: number): string | null {
  if (!(amount > 0)) return null;
  const owed = Math.max(0, Math.round(a.balance));
  return amount > owed ? `남은 ${fmt(owed)}원보다 많아요` : null;
}

/* ─── The owner's loan to the business ──────────────────────────────────── */

/**
 * '대여금 315만 · 대납 12만' — what the business owes its owner, in the words
 * of /reimburse's header; a part that is zero is left out.
 */
export function ownerOwedLine(owed: OwnerOwed): string {
  const parts: string[] = [];
  if (owed.loans > 0) parts.push(`대여금 ${fmtShort(owed.loans)}`);
  if (owed.reimburse > 0) parts.push(`대납 ${fmtShort(owed.reimburse)}`);
  if (owed.reimburse < 0) parts.push(`더 받은 정산 −${fmtShort(-owed.reimburse)}`);
  return parts.join(' · ');
}

/**
 * A ledger's loans with the owner's loan to the business shown once. The
 * business 대표 차입금 is the personal 사업자 대여금 seen from the other
 * ledger: while that receivable is open the money is already inside
 * 대표에게 갚을 돈 (ownerOwed), so the loan is not listed a second time —
 * `inOwner` is its remaining balance, which moves from the loans total into
 * that one. Without the personal side the loan stays a row of its own.
 */
export function loansBesideOwner(
  loans: readonly Loan[],
  owed: Pick<OwnerOwed, 'loans'>,
): { listed: Loan[]; inOwner: number } {
  if (!(owed.loans > 0)) return { listed: [...loans], inOwner: 0 };
  const listed: Loan[] = [];
  let inOwner = 0;
  for (const l of loans) {
    if (l.scope === 'business' && isOwnerLoanDebt(l)) inOwner += l.remaining;
    else listed.push(l);
  }
  return { listed, inOwner };
}
