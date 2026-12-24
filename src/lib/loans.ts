'use client';

import { localDayKey, parseLocalDay } from '@/lib/dates';
import { isOwnerLoanDebt } from '@/lib/owner-ledger';
import { KEYS } from '@/lib/storage-keys';
import { createListStore } from '@/lib/store-factory';
import type { Loan, Scope } from '@/lib/types';

/**
 * What a loan's (or a 마이너스 통장's) interest is filed under: the business
 * ledger's own 대출 이자 ('biz_interest', 이자비용), the personal one's
 * 'loan_payment'. Business rows filed before biz_interest existed stay
 * 'loan_payment'.
 */
export const interestCategory = (scope: Scope): string =>
  scope === 'business' ? 'biz_interest' : 'loan_payment';

/** What the principal part is filed under: spending in the personal ledger, never a business cost. */
export const principalCategory = (scope: Scope): string =>
  scope === 'business' ? 'biz_loan_principal' : 'loan_principal';

/** Standard amortized monthly payment given P, annual rate %, term months. */
export function computeMonthlyPayment(principal: number, annualRate: number, months: number) {
  if (months <= 0) return 0;
  if (annualRate <= 0) return Math.round(principal / months);
  const r = annualRate / 100 / 12;
  return Math.round((principal * r) / (1 - (1 + r) ** -months));
}

/**
 * Split a single monthly payment into interest and principal portions for an
 * amortized loan, given the remaining balance and annual rate. Caps principal
 * at remaining so the final installment doesn't underflow when monthlyPayment
 * is slightly larger than what's left to amortize.
 */
export function splitMonthlyPayment(remaining: number, annualRate: number, monthlyPayment: number) {
  const interest = Math.max(0, Math.round(remaining * (annualRate / 100 / 12)));
  const principal = Math.max(0, Math.min(remaining, monthlyPayment - interest));
  return { interest, principal };
}

type Schedule = Pick<
  Loan,
  | 'principal'
  | 'remaining'
  | 'rate'
  | 'termMonths'
  | 'monthlyPayment'
  | 'startDate'
  | 'paymentEveryMonths'
  | 'paymentAnchor'
  | 'graceUntil'
>;

const toDate = (s: string | undefined): Date | null => {
  if (!s) return null;
  const d = /^\d{4}-\d{1,2}-\d{1,2}$/.test(s) ? parseLocalDay(s) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Months between payments: 1 = monthly, 3 = quarterly (정책자금 등 분기 이자). */
export const paymentEvery = (loan: Pick<Loan, 'paymentEveryMonths'>) => {
  const n = Math.round(loan.paymentEveryMonths ?? 1);
  return n >= 1 ? n : 1;
};

/**
 * Whether the loan pays in the given month. A loan paid every N months is
 * counted from one known payment date (`paymentAnchor`, else the loan date).
 */
export function isPaymentMonth(loan: Schedule, year: number, month: number): boolean {
  const every = paymentEvery(loan);
  if (every === 1) return true;
  const anchor = toDate(loan.paymentAnchor) ?? toDate(loan.startDate);
  // No date to count from: quarter ends, the usual convention.
  if (!anchor) return (month + 1) % every === 0;
  const diff = (year - anchor.getFullYear()) * 12 + month - anchor.getMonth();
  return ((diff % every) + every) % every === 0;
}

/**
 * An interest rate entered: 0 or more, 0 being an interest-free loan. A field
 * left blank is NaN, stored as null — no rate, never 0%.
 */
const rateEntered = (rate: number) => Number.isFinite(rate) && rate >= 0;

/**
 * Interest and principal of the payment due on `due`; NaN for both without a
 * rate entered — there is no figure to give.
 *
 * - 거치 기간 (`graceUntil`): interest only.
 * - Monthly loan with no grace period: the fixed monthly payment (원리금균등).
 * - Otherwise — after a grace period, or paid every few months — what is left
 *   is spread evenly over the payments remaining until the loan ends.
 */
export function loanPayment(loan: Schedule, due: Date): { interest: number; principal: number } {
  if (!rateEntered(loan.rate)) return { interest: Number.NaN, principal: Number.NaN };
  const every = paymentEvery(loan);
  const periodRate = (loan.rate / 100 / 12) * every;
  const interest = Math.max(0, Math.round(loan.remaining * periodRate));
  if (loan.graceUntil && localDayKey(due) <= loan.graceUntil) return { interest, principal: 0 };

  if (every === 1 && !loan.graceUntil) {
    const monthly =
      loan.monthlyPayment ?? computeMonthlyPayment(loan.principal, loan.rate, loan.termMonths);
    return splitMonthlyPayment(loan.remaining, loan.rate, monthly);
  }

  const start = toDate(loan.startDate);
  let payments = 1;
  if (start) {
    const end = new Date(start.getFullYear(), start.getMonth() + loan.termMonths, 1);
    const monthsLeft =
      (end.getFullYear() - due.getFullYear()) * 12 + end.getMonth() - due.getMonth();
    payments = Math.max(1, Math.floor(monthsLeft / every) + 1);
  }
  const pay =
    periodRate > 0
      ? (loan.remaining * periodRate) / (1 - (1 + periodRate) ** -payments)
      : loan.remaining / payments;
  return {
    interest,
    principal: Math.max(0, Math.min(loan.remaining, Math.round(pay) - interest)),
  };
}

export type LoanDue = { date: Date; daysUntil: number; interest: number; principal: number };

/** The payment day of month `m`, clamped to the month's length, at 09:00 as auto payment posts. */
const dueDateIn = (y: number, m: number, paymentDay: number) =>
  new Date(y, m, Math.min(paymentDay, new Date(y, m + 1, 0).getDate()), 9, 0, 0);

/**
 * The next payment that has not been posted yet, or null without a payment day.
 * The 대표 차입금 never falls due on a day: it is repaid through 정산.
 */
export function nextLoanDue(loan: Loan, now: Date = new Date()): LoanDue | null {
  if (!loan.paymentDay || loan.remaining <= 0 || isOwnerLoanDebt(loan)) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const settled = loan.autoPayment && loan.postedThrough ? Date.parse(loan.postedThrough) : 0;
  for (let i = 0; i <= 24; i++) {
    const first = new Date(now.getFullYear(), now.getMonth() + i, 1);
    const y = first.getFullYear();
    const m = first.getMonth();
    if (!isPaymentMonth(loan, y, m)) continue;
    const date = dueDateIn(y, m, loan.paymentDay);
    const dueDay = new Date(y, m, date.getDate());
    if (dueDay.getTime() < today.getTime()) continue;
    // Today's payment has already been posted — the next one is a period away.
    if (date.getTime() <= settled) continue;
    return {
      date,
      daysUntil: Math.round((dueDay.getTime() - today.getTime()) / 86_400_000),
      ...loanPayment(loan, date),
    };
  }
  return null;
}

export type ScheduleRow = {
  date: Date;
  interest: number;
  principal: number;
  /** What is still owed after this payment. */
  balance: number;
};

/** 50 years of months: a payment that never covers the interest must still end. */
const MAX_MONTHS = 600;

/**
 * The payments ahead, from the next one not yet posted: each one's interest,
 * principal and the balance after it. It walks loanPayment from the current
 * `remaining`, so it agrees with what auto payment will post. Stops after `n`
 * payments, when the balance reaches zero, or after 50 years. Empty without a
 * payment day.
 */
export function schedule(
  loan: Loan,
  n = Number.POSITIVE_INFINITY,
  now: Date = new Date(),
): ScheduleRow[] {
  const first = nextLoanDue(loan, now);
  if (!first || !loan.paymentDay) return [];
  const rows: ScheduleRow[] = [];
  let balance = loan.remaining;
  const y0 = first.date.getFullYear();
  const m0 = first.date.getMonth();
  for (let i = 0; i < MAX_MONTHS && rows.length < n && balance > 0; i++) {
    const month = new Date(y0, m0 + i, 1);
    const y = month.getFullYear();
    const m = month.getMonth();
    if (!isPaymentMonth(loan, y, m)) continue;
    const date = dueDateIn(y, m, loan.paymentDay);
    const { interest, principal } = loanPayment({ ...loan, remaining: balance }, date);
    balance = Math.max(0, balance - principal);
    rows.push({ date, interest, principal, balance });
  }
  return rows;
}

/**
 * Terms the schedule can't be worked out without: an interest rate and a
 * payment day. A rate of 0 is entered — an interest-free loan.
 */
export const termsMissing = (loan: Pick<Loan, 'rate' | 'paymentDay'>) =>
  !rateEntered(loan.rate) || !loan.paymentDay;

export type LoanOutlook = {
  /** Rate or payment day not entered — nothing below is worked out. */
  missing: boolean;
  /** Months between payments. */
  every: number;
  /** The next payment not yet posted. */
  next: ScheduleRow | null;
  /** The last payment; null when the balance never reaches zero (a payment below the interest). */
  payoff: Date | null;
  /** Payments left; null with no payoff. */
  count: number | null;
  /** Interest still to pay; null with no payoff. */
  interestLeft: number | null;
  /** In a 거치 period: its last day ('YYYY-MM-DD') and the first payment after it. */
  grace: { until: string; after: ScheduleRow | null } | null;
};

/** What the wallet says about a loan: the next payment, when it ends, what interest is left. */
export function loanOutlook(loan: Loan, now: Date = new Date()): LoanOutlook {
  const every = paymentEvery(loan);
  const empty: LoanOutlook = {
    missing: termsMissing(loan),
    every,
    next: null,
    payoff: null,
    count: null,
    interestLeft: null,
    grace: null,
  };
  if (empty.missing || loan.remaining <= 0) return empty;
  const rows = schedule(loan, Number.POSITIVE_INFINITY, now);
  if (rows.length === 0) return empty;
  const next = rows[0];
  const ends = rows[rows.length - 1].balance <= 0;
  const inGrace = !!loan.graceUntil && localDayKey(next.date) <= loan.graceUntil;
  return {
    ...empty,
    next,
    payoff: ends ? rows[rows.length - 1].date : null,
    count: ends ? rows.length : null,
    interestLeft: ends ? rows.reduce((s, r) => s + r.interest, 0) : null,
    grace:
      inGrace && loan.graceUntil
        ? {
            until: loan.graceUntil,
            after: rows.find((r) => localDayKey(r.date) > (loan.graceUntil as string)) ?? null,
          }
        : null,
  };
}

export const useLoans = createListStore<Loan>(KEYS.loans);
