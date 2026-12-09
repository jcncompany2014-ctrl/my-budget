import { parseLocalDay } from '@/lib/dates';
import type { Account, Transaction } from '@/lib/types';

/**
 * Credit-card billing.
 *
 * A card has a payment day (결제일) and a usage period (이용기간) that closes
 * about two weeks before it: paying on the 14th covers the whole previous
 * month, paying on the 25th covers the 12th of last month to the 11th of this
 * one. `cycleStartDay` is the day a new usage period begins; each payment
 * covers the period that closed most recently before it.
 *
 * 할부: a row with `installment` is billed in equal parts, one per payment.
 * The row's date decides the payment its first part falls on; `paidBefore`
 * parts had been billed before the row was recorded, so the first part still
 * owed falls on that payment instead — or on `firstDue`, the payment month
 * fixed when the count was set. The card's balance carries everything still
 * owed, but a bill only takes the parts due on its day.
 *
 * A bill the card company announced itself (결제예정금액) wins over the
 * computed one when its date is within 3 days of the payment day, less what
 * was paid to the card since it was announced.
 *
 * The money leaves on the announced day, else on the payment day — the Monday
 * after when that is a Saturday or Sunday (no holiday calendar).
 */

/** The issuers' usual table: the period closes 13 days before the payment day. */
export function defaultCycleStart(billingDay: number): number {
  return ((((billingDay - 14) % 30) + 30) % 30) + 1;
}

const clamp = (year: number, month: number, day: number) =>
  Math.min(day, new Date(year, month + 1, 0).getDate());

/** `day` of the given month at local midnight, clamped to the month's length. */
const dayOf = (year: number, month: number, day: number) =>
  new Date(year, month, clamp(year, month, day), 0, 0, 0, 0);

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** Months since year 0 — one number per payment month. */
const monthIndex = (d: Date) => d.getFullYear() * 12 + d.getMonth();

const cycleStartOf = (card: Account) =>
  card.cycleStartDay ?? defaultCycleStart(card.billingDay ?? 14);

/** The billing date of the month `monthsFromNow` away, at 09:00 like the other auto rows. */
export function payDateOf(billingDay: number, now: Date, monthsFromNow: number): Date {
  const first = new Date(now.getFullYear(), now.getMonth() + monthsFromNow, 1);
  const d = dayOf(first.getFullYear(), first.getMonth(), billingDay);
  d.setHours(9, 0, 0, 0);
  return d;
}

/**
 * First instant of the usage period that is still open on `payDate` — every
 * charge before it is covered by that payment, every charge from it on belongs
 * to the next one.
 */
export function cycleBoundary(payDate: Date, cycleStartDay: number): Date {
  const y = payDate.getFullYear();
  const m = payDate.getMonth();
  const thisMonth = dayOf(y, m, cycleStartDay);
  const payDay = new Date(y, m, payDate.getDate());
  return thisMonth.getTime() <= payDay.getTime() ? thisMonth : dayOf(y, m - 1, cycleStartDay);
}

/**
 * The payment month (year × 12 + month) whose bill covers a charge made at
 * `at`: the first payment whose usage period closes after it.
 */
export function billMonthOf(card: Account, at: Date): number {
  const billingDay = card.billingDay ?? 14;
  const start = cycleStartOf(card);
  for (let k = 0; k < 3; k++) {
    const pay = dayOf(at.getFullYear(), at.getMonth() + k, billingDay);
    if (at.getTime() < cycleBoundary(pay, start).getTime()) return monthIndex(pay);
  }
  // A usage period never closes more than two months after a charge.
  return monthIndex(at) + 3;
}

type Plan = {
  months: number;
  /** Parts billed before the row was recorded. */
  paid: number;
  /** The whole purchase, positive. */
  total: number;
  /** Payment month of the first part still owed. */
  first: number;
};

/** 'YYYY-MM' → payment month index, or null. */
function monthOfKey(key: string | undefined): number | null {
  const m = key ? /^(\d{4})-(\d{2})$/.exec(key) : null;
  return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null;
}

/** A 할부 row's billing plan, or null for a charge billed at once. */
function planOf(card: Account, t: Transaction): Plan | null {
  const inst = t.installment;
  if (!inst || t.amount >= 0 || t.transferPairId) return null;
  const months = Math.floor(inst.months);
  if (!(months > 1)) return null;
  const at = new Date(t.date);
  if (Number.isNaN(at.getTime())) return null;
  const paid = Math.min(months, Math.max(0, Math.floor(inst.paidBefore ?? 0)));
  // Parts paid as of when the count was set: the next one falls on the payment it named.
  const fixed = paid > 0 ? monthOfKey(inst.firstDue) : null;
  return { months, paid, total: -t.amount, first: fixed ?? billMonthOf(card, at) };
}

/**
 * The 할부 plan to save for a card row: `paidBefore` parts paid as of `now`, so
 * the next part falls on the card's next payment — whatever the row's date (a
 * statement import keeps the purchase date, an opening row the day it was loaded).
 */
export function installmentPlan(
  card: Account,
  months: number,
  paidBefore: number,
  now: Date = new Date(),
): NonNullable<Transaction['installment']> {
  const paid = Math.min(months, Math.max(0, Math.floor(paidBefore)));
  if (!(paid > 0)) return { months };
  const next = nextPayDate(card, now);
  const firstDue = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
  return { months, paidBefore: paid, firstDue };
}

/** Parts 0…k−1 in won, rounded so all the parts add up to the purchase exactly. */
const upTo = (p: Plan, k: number) =>
  Math.round((p.total * Math.min(p.months, Math.max(0, k))) / p.months);

/** How many parts have been billed once the payment of month `m` is made. */
const billedThrough = (p: Plan, m: number) =>
  Math.min(p.months, Math.max(p.paid, p.paid + m - p.first + 1));

export type InstallmentProgress = {
  months: number;
  /** Parts not yet paid, counting the one on the next payment. */
  left: number;
  /** One part, in won (the last may differ by a won). */
  part: number;
  /** Won still to be billed from the next payment on. */
  leftAmount: number;
};

/** Where a 할부 row stands against the card's next payment; null for other rows. */
export function installmentProgress(
  card: Account,
  t: Transaction,
  now: Date = new Date(),
): InstallmentProgress | null {
  if (!hasBilling(card)) return null;
  const plan = planOf(card, t);
  if (!plan) return null;
  const bill = nextPayDate(card, now);
  const before = billedThrough(plan, monthIndex(bill) - 1);
  return {
    months: plan.months,
    left: plan.months - before,
    part: Math.round(plan.total / plan.months),
    leftAmount: plan.total - upTo(plan, before),
  };
}

export type CardBill = {
  /** When the money leaves the paying account. */
  payDate: Date;
  /** Whole days until then (0 = today, or an auto payment still to be made). */
  daysUntil: number;
  /** What that payment will take. */
  amount: number;
  /** The usage period has closed — the amount is final. */
  closed: boolean;
  /** 할부 parts still to be billed after this payment. */
  installmentLeft: number;
  /** The amount (and date) are the ones the card company announced. */
  announced: boolean;
};

export const hasBilling = (a: Account) =>
  a.type === 'card' && !!a.billingDay && a.billingDay >= 1 && a.billingDay <= 31;

/** The announced due day when it is within 3 days of `payDate`, else null. */
function announcedDue(card: Account, payDate: Date): Date | null {
  const a = card.announcedBill;
  if (!a || typeof a.due !== 'string' || !Number.isFinite(a.amount)) return null;
  const due = /^\d{4}-\d{1,2}-\d{1,2}$/.test(a.due) ? parseLocalDay(a.due) : new Date(a.due);
  if (Number.isNaN(due.getTime())) return null;
  const gap = Math.round((startOfDay(due).getTime() - startOfDay(payDate).getTime()) / 86_400_000);
  return Math.abs(gap) <= 3 ? startOfDay(due) : null;
}

/** What the card company said the payment on (about) `payDate` will take, else null. */
export function announcedAmount(card: Account, payDate: Date): number | null {
  if (!announcedDue(card, payDate)) return null;
  return Math.max(0, Math.round(card.announcedBill?.amount ?? 0));
}

/** Saturday and Sunday move to the Monday after. */
function weekday(d: Date): Date {
  const out = new Date(d.getTime());
  const dow = out.getDay();
  if (dow === 6) out.setDate(out.getDate() + 2);
  else if (dow === 0) out.setDate(out.getDate() + 1);
  return out;
}

/**
 * When the payment for `payDate` leaves the account, at 09:00: on the day the
 * card company announced, else on the payment day — the Monday after when it
 * falls on a weekend. The generator and the screens use the same day.
 */
export function payDayOf(card: Account, payDate: Date): Date {
  const moved = announcedDue(card, payDate);
  const day = moved ?? weekday(payDate);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 0, 0, 0);
}

/**
 * The bill as the ledger has it: what is outstanding, less what was charged
 * after the usage period closed, less the 할부 parts due on later payments.
 * An announced bill wins, less what was paid to the card since the notice
 * (an early payment by hand) — one pass over the ledger either way.
 */
function computeBill(
  card: Account,
  txs: readonly Transaction[],
  payDate: Date,
  now: Date,
): { amount: number; installmentLeft: number; announced: boolean } {
  const outstanding = Math.max(0, -card.balance);
  const boundary = cycleBoundary(payDate, cycleStartOf(card));
  // Until the period closes everything outstanding is in it; after that, what
  // was charged since belongs to the next bill.
  const closed = now.getTime() >= boundary.getTime();
  const iso = boundary.toISOString();
  const month = monthIndex(payDate);
  const told = announcedAmount(card, payDate);
  const toldAt = told === null ? Number.NaN : Date.parse(card.announcedBill?.at ?? '');
  const sinceNotice = Number.isFinite(toldAt);
  let since = 0;
  let later = 0;
  let paid = 0;
  for (const t of txs) {
    if (t.acc !== card.id) continue;
    // Payments to the card are not charges; one made since the notice comes off it.
    if (t.transferPairId) {
      if (sinceNotice && t.amount > 0 && Date.parse(t.date) > toldAt) paid += t.amount;
      continue;
    }
    const plan = planOf(card, t);
    if (plan) {
      later += plan.total - upTo(plan, billedThrough(plan, month));
      continue;
    }
    // A 잔액 보정 restates what was already owed: it belongs to the bill being paid.
    if (t.cat === 'adjust') continue;
    // Refunds reduce what was charged since; they never raise the bill.
    if (closed && t.date >= iso) since -= t.amount;
  }
  const computed = Math.max(0, outstanding - Math.max(0, since) - later);
  return {
    amount: told === null ? computed : Math.max(0, told - paid),
    installmentLeft: later,
    announced: told !== null,
  };
}

/** What the payment on `payDate` takes, given the card's balance and ledger as they stand. */
export function billAmount(
  card: Account,
  txs: readonly Transaction[],
  payDate: Date,
  now: Date,
): number {
  return computeBill(card, txs, payDate, now).amount;
}

/**
 * Whether the payment for `payDate` has been made: the cursor passed the day it
 * fell due — the payment day, or the day it moved to, whichever came first.
 */
export function paySettled(card: Account, payDate: Date): boolean {
  if (!card.billingPostedThrough) return false;
  const settled = new Date(card.billingPostedThrough).getTime();
  return Math.min(payDate.getTime(), payDayOf(card, payDate).getTime()) <= settled;
}

/**
 * The payment day of the next bill not yet settled (this month's, else next
 * month's). An auto payment the app could not make — its paying account is
 * gone — keeps its bill the next one, overdue, until it is paid.
 */
function nextPayDate(card: Account, now: Date): Date {
  const billingDay = card.billingDay ?? 14;
  const today = startOfDay(now);
  const payDate = payDateOf(billingDay, now, 0);
  // Its payment has already been posted.
  if (paySettled(card, payDate)) return payDateOf(billingDay, now, 1);
  // A due day moved to a weekday or by the card company keeps this month's bill open until then.
  const at = startOfDay(payDayOf(card, payDate));
  const lastDay = at > startOfDay(payDate) ? at : startOfDay(payDate);
  const awaited = !!card.autoBilling && !!card.billingAccountId && !!card.billingPostedThrough;
  // This month's day has gone by.
  if (lastDay.getTime() < today.getTime() && !awaited) return payDateOf(billingDay, now, 1);
  return payDate;
}

/** The card's next payment, or null when the card has no payment day. */
export function nextBill(
  card: Account,
  txs: readonly Transaction[],
  now: Date = new Date(),
): CardBill | null {
  if (!hasBilling(card)) return null;
  const today = startOfDay(now);
  let payDate = nextPayDate(card, now);
  const boundary = cycleBoundary(payDate, cycleStartOf(card));
  const bill = computeBill(card, txs, payDate, now);
  const at = payDayOf(card, payDate);
  if (at.getTime() >= today.getTime()) payDate = at;
  return {
    payDate,
    // An overdue auto payment is due now.
    daysUntil: Math.max(
      0,
      Math.round((startOfDay(payDate).getTime() - today.getTime()) / 86_400_000),
    ),
    amount: bill.amount,
    closed: bill.announced || now.getTime() >= boundary.getTime(),
    installmentLeft: bill.installmentLeft,
    announced: bill.announced,
  };
}

export type Outflow = { accountId: string; amount: number; daysUntil: number };

/**
 * Accounts that will not cover what is about to leave them: for each paying
 * account, the running total of upcoming debits (soonest first) against its
 * balance. Returns how much each account falls short, and on which debit.
 */
export function shortfalls(
  outflows: Outflow[],
  accounts: Account[],
): Map<string, { short: number; daysUntil: number }> {
  const out = new Map<string, { short: number; daysUntil: number }>();
  const left = new Map(accounts.map((a) => [a.id, a.balance]));
  for (const o of [...outflows].sort((a, b) => a.daysUntil - b.daysUntil)) {
    const before = left.get(o.accountId);
    if (before === undefined) continue;
    const after = before - o.amount;
    left.set(o.accountId, after);
    if (after < 0 && !out.has(o.accountId)) {
      out.set(o.accountId, { short: -after, daysUntil: o.daysUntil });
    } else if (after < 0) {
      const cur = out.get(o.accountId) as { short: number; daysUntil: number };
      out.set(o.accountId, { short: -after, daysUntil: cur.daysUntil });
    }
  }
  return out;
}
