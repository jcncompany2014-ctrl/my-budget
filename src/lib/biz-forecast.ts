import { isSpendable } from '@/lib/account-kinds';
import { incomeTaxFor, pnlByMonth } from '@/lib/biz-pnl';
import type { BusinessProfile } from '@/lib/business-profile';
import { billAmount, hasBilling, nextBill, payDateOf, payDayOf } from '@/lib/card-billing';
import { CATEGORIES } from '@/lib/categories';
import { localDayKey } from '@/lib/dates';
import { expandByCategory, fmtShort } from '@/lib/format';
import { isHistoryOnly } from '@/lib/integrity';
import { isPaymentMonth, loanPayment, termsMissing } from '@/lib/loans';
import { isOwnerLoanDebt, isOwnerLoanReceivable } from '@/lib/owner-ledger';
import { chargeKRW, isActiveAt, occurrenceIn, runsInMonth } from '@/lib/recurring';
import { isDue } from '@/lib/reimburse';
import { sameMerchant } from '@/lib/same-charge';
import type { TaxpayerType } from '@/lib/taxpayer';
import { isOwnerMoveRow } from '@/lib/tx-effects';
import type { Account, Employee, Loan, RecurringItem, Transaction } from '@/lib/types';
import {
  estimateVat,
  nextBusinessDay,
  shiftVatPeriod,
  taxPaidKind,
  upcomingVatPeriod,
  VAT_NOTICE_MIN,
  vatByMonth,
  vatNoticeFor,
  vatNoticeMonths,
  vatPaidIn,
  vatPeriodOf,
} from '@/lib/vat';

/**
 * Business cash, day by day, for the next weeks — from what is already
 * scheduled: 정기결제 (고정비), 자동 인건비, loan payments with known terms,
 * business card bills, the 부가세 (예정고지 and the return) and 종합소득세
 * (5/31 and the 11/30 중간예납) still to pay, and rows recorded with a later date. Nothing that has not been promised is
 * assumed to come in (no sales forecast) unless the caller asks for assumed
 * inflows — and 투자·출자금 never is: an investment counts once it has
 * arrived. What the business owes its owner (대납 · 대표 차입금) is reported
 * beside the cash as a debt.
 */

/** Never assumed to arrive — only recorded on the day it lands. */
const CAPITAL = 'biz_capital';

/** Savings that sit in a business account but are not cash to run on (노란우산 공제 …). */
const NOT_CASH = /노란우산|공제|적금|청약/;

/** Business money the company can spend: business bank/cash accounts that are not locked savings. */
export function isBusinessCash(a: Account, recurring: readonly RecurringItem[]): boolean {
  if (a.scope !== 'business' || !isSpendable(a, recurring)) return false;
  if (a.locked === undefined && NOT_CASH.test(`${a.name ?? ''} ${a.bank ?? ''}`)) return false;
  return true;
}

const startOfTomorrow = (today: Date) =>
  new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime();

/**
 * A row recorded with a later date on business cash: its account's balance
 * moved when it was saved, but the bank has not seen it yet.
 */
const isAhead = (t: Transaction, cashIds: ReadonlySet<string>, tomorrow: number) =>
  cashIds.has(t.acc) && !isHistoryOnly(t) && Date.parse(t.date) >= tomorrow;

const cashStart = (cash: readonly Account[], ahead: number) =>
  Math.round(cash.reduce((s, a) => s + a.balance, 0) - ahead);

const mainOf = (cash: readonly Account[]) => cash.find((a) => a.main) ?? cash[0];

/**
 * Business cash now — the figure the 사업 여유비 is measured on, here and on
 * every other screen: the business cash accounts, less rows recorded with a
 * later date. One pass over the ledger.
 */
export function businessCashNow(
  accounts: readonly Account[],
  recurring: readonly RecurringItem[],
  tx: readonly Transaction[],
  today: Date,
): { start: number; accounts: Account[]; mainId?: string } {
  const cash = accounts.filter((a) => isBusinessCash(a, recurring));
  const cashIds = new Set(cash.map((a) => a.id));
  const tomorrow = startOfTomorrow(today);
  let ahead = 0;
  if (cashIds.size > 0) for (const t of tx) if (isAhead(t, cashIds, tomorrow)) ahead += t.amount;
  return { start: cashStart(cash, ahead), accounts: cash, mainId: mainOf(cash)?.id };
}

/**
 * Business cash now, as the wallet's 목표 note on `a` measures it — or null
 * for none. A personal account: its balance against its own 목표 금액. On the
 * business side only the main business cash account has one: all business
 * cash now (businessCashNow) against 원칙's 사업 여유비, the home's figure. A
 * 목표 금액 typed on a business account is not read.
 */
export function walletTargetOf(
  a: Pick<Account, 'id' | 'scope' | 'balance' | 'target'>,
  bizCash: { start: number; mainId?: string } | null | undefined,
  bizBuffer: number,
): { value: number; target: number } | null {
  if (a.scope === 'business') {
    return bizCash?.mainId === a.id && bizBuffer > 0
      ? { value: bizCash.start, target: bizBuffer }
      : null;
  }
  return a.target ? { value: a.balance, target: a.target } : null;
}

/** Loan payments: such a row near a due date may be that instalment, recorded already. */
const LOAN_PAYMENT_CATS = new Set([
  'loan_payment',
  'biz_interest',
  'loan_principal',
  'biz_loan_principal',
]);

/** How far from its due day a recorded payment can be that instalment's (as the loan generator reads it). */
const SAME_PAYMENT_MS = 3 * 86_400_000;

/** A recorded payment and an instalment agree on the amount within this (as the loan generator reads them). */
const paymentSlack = (amount: number) => Math.max(1_000, amount * 0.1);

/** A loan payment recorded on business cash: `paid` is its loan part, positive. */
type LoanRow = {
  id: string;
  merchant: string;
  acc: string;
  at: number;
  paid: number;
  used?: boolean;
};

/** One instalment of a business loan in the window; `paid` is what was recorded for it. */
type Instalment = {
  loan: Loan;
  /** The account it is paid from. */
  src: string;
  at: number;
  amount: number;
  /** The id the loan generator gives its rows (`…-p` for the principal). */
  id: string;
  paid: number;
};

/**
 * What was recorded for each instalment, within 3 days of its due day: rows
 * the loan generator posted or adopted for it (by id), else rows naming the
 * loan or its lender, else — on the account it is paid from — one row of about
 * its amount, or its interest and principal as two rows that add up to it.
 * Each row counts once; a row for another loan leaves this one alone.
 */
function settleRecorded(dues: Instalment[], rows: LoanRow[]): void {
  const near = (r: LoanRow, d: Instalment) => !r.used && Math.abs(r.at - d.at) <= SAME_PAYMENT_MS;
  const take = (r: LoanRow, d: Instalment) => {
    r.used = true;
    d.paid += r.paid;
  };
  for (const d of dues) {
    for (const r of rows) if (near(r, d) && (r.id === d.id || r.id === `${d.id}-p`)) take(r, d);
  }
  for (const d of dues) {
    for (const r of rows) {
      if (
        near(r, d) &&
        (sameMerchant(r.merchant, d.loan.name) || sameMerchant(r.merchant, d.loan.lender ?? ''))
      ) {
        take(r, d);
      }
    }
  }
  for (const d of dues) {
    if (d.paid > 0) continue;
    const mine = rows.filter((r) => near(r, d) && r.acc === d.src);
    const off = (r: LoanRow) => Math.abs(r.paid - d.amount);
    const one = mine
      .filter((r) => off(r) <= paymentSlack(d.amount))
      .sort((a, b) => off(a) - off(b))[0];
    if (one) take(one, d);
    else if (mine.length > 1) {
      const sum = mine.reduce((s, r) => s + r.paid, 0);
      if (Math.abs(sum - d.amount) <= paymentSlack(d.amount)) for (const r of mine) take(r, d);
    }
  }
}

/** What ensureAutoPayroll reads to post wages. */
export type PayrollInput = {
  profile: Pick<
    BusinessProfile,
    'autoPayroll' | 'payrollDay' | 'socialInsuranceRate' | 'payrollPostedThrough'
  >;
  employees: readonly Employee[];
};

export type ForecastEvent = {
  id: string;
  /** 'YYYY-MM-DD' */
  date: string;
  /** Signed: an outflow is negative. */
  amount: number;
  name: string;
  /** 'booked': a row already recorded with a later date. */
  kind: 'recurring' | 'loan' | 'card' | 'tax' | 'income' | 'booked';
  cat?: string;
};

/** What the business owes its owner — a debt to pay back, not spare cash. */
export type OwnerDebt = {
  /** 사업 대납 not settled yet (business costs paid with personal money). */
  reimburse: number;
  /** 사업자 대여금 still outstanding — or, with no such account, the 대표 차입금 loan. */
  loan: number;
  total: number;
};

export type ForecastPoint = { date: string; balance: number };

export type ForecastDip = { date: string; balance: number; cause: string };

export type BusinessForecast = {
  /** Business cash now — rows recorded with a later date are not in it yet. */
  start: number;
  /** One closing balance per day, today first. */
  points: ForecastPoint[];
  /** Scheduled money in and out, by date. */
  events: ForecastEvent[];
  /** Lowest closing balance (the first day it is reached). */
  min: ForecastPoint;
  /** First day the balance is under the buffer (today when it already is). */
  firstBelowBuffer?: ForecastDip;
  /** First day the balance is under zero. */
  firstBelowZero?: ForecastDip;
  /** Business loans whose rate or payment day is not entered — not in the forecast. */
  unknown: Loan[];
  /** The accounts counted as business cash. */
  accounts: Account[];
  /** Owed to the owner: shown as a liability beside `start`, never counted as spare cash. */
  owed: OwnerDebt;
  /** Money in recorded with a later date and left out until it arrives (투자·출자금 always). */
  pendingIn: number;
};

/**
 * `reimburse` (대납 not settled yet) plus the money lent, from the business's
 * own books: its 대표 차입금 — or, with none registered, the personal 사업자
 * 대여금 that mirrors it. Never both counted. 자산 counts it the same way
 * (net-worth's businessOwed).
 */
function ownerDebt(
  reimburse: number,
  accounts: readonly Account[],
  loans: readonly Loan[],
): OwnerDebt {
  let loan = 0;
  for (const l of loans) if (isOwnerLoanDebt(l) && l.remaining > 0) loan += l.remaining;
  if (loan === 0) {
    for (const a of accounts) if (isOwnerLoanReceivable(a) && a.balance > 0) loan += a.balance;
  }
  const r = Math.round(reimburse);
  const l = Math.round(loan);
  return { reimburse: r, loan: l, total: r + l };
}

export function forecastBusiness(args: {
  accounts: readonly Account[];
  recurring: readonly RecurringItem[];
  loans: readonly Loan[];
  tx: readonly Transaction[];
  today: Date;
  horizonDays?: number;
  buffer: number;
  /** Count promised money in (recurring income, transfers into business cash). Off by default. */
  includeAssumed?: boolean;
  taxpayer?: TaxpayerType;
  /** 예정고지 already paid, per 과세기간 key. */
  vatPrepaid?: Record<string, number>;
  /** 카드매출 세액공제 applies. */
  vatCardCredit?: boolean;
  usdKrw?: number | null;
  /** 자동 인건비: the business profile and the employees, as the generator reads them. */
  payroll?: PayrollInput;
}): BusinessForecast {
  const {
    accounts,
    recurring,
    loans,
    tx,
    today,
    horizonDays = 60,
    buffer,
    includeAssumed = false,
    taxpayer = 'general',
    vatPrepaid = {},
    vatCardCredit = false,
    usdKrw = null,
    payroll,
  } = args;

  const cash = accounts.filter((a) => isBusinessCash(a, recurring));
  const cashIds = new Set(cash.map((a) => a.id));
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const main = mainOf(cash);
  const isBizCard = (id: string | undefined) => {
    const a = id ? byId.get(id) : undefined;
    return !!a && a.scope === 'business' && a.type === 'card';
  };

  const day0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const end = new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() + horizonDays);
  end.setHours(23, 59, 59, 999);
  const inWindow = (d: Date) => d.getTime() >= day0.getTime() && d.getTime() <= end.getTime();
  const tomorrow = startOfTomorrow(today);

  const events: ForecastEvent[] = [];
  const unknown: Loan[] = [];

  // Business cards paid from business cash: their bills read their own rows only.
  const cardRows = new Map<string, Transaction[]>();
  for (const card of accounts) {
    if (card.scope !== 'business' || !hasBilling(card)) continue;
    const payFrom = card.billingAccountId ?? main?.id;
    if (payFrom && cashIds.has(payFrom)) cardRows.set(card.id, []);
  }

  // ─── One pass over the ledger: 대납 owed, card rows, rows recorded with a
  // later date, and loan payments recorded near the window ───
  let reimburse = 0;
  const later: Transaction[] = [];
  const loanRows: LoanRow[] = [];
  const loanFrom = day0.getTime() - SAME_PAYMENT_MS;
  const loanTo = end.getTime() + SAME_PAYMENT_MS;
  for (const t of tx) {
    if (isDue(t)) reimburse -= t.amount;
    cardRows.get(t.acc)?.push(t);
    if (isAhead(t, cashIds, tomorrow)) later.push(t);
    // A loan payment near the window may be an instalment's (settleRecorded) —
    // never a 대여금 돌려받기, which pays the owner, not a bank.
    if (
      t.amount < 0 &&
      (LOAN_PAYMENT_CATS.has(t.cat) || !!t.splits?.length) &&
      cashIds.has(t.acc) &&
      !isHistoryOnly(t) &&
      !isOwnerMoveRow(t)
    ) {
      const at = Date.parse(t.date);
      if (at >= loanFrom && at <= loanTo) {
        let paid = 0;
        for (const part of expandByCategory(t))
          if (LOAN_PAYMENT_CATS.has(part.cat)) paid -= part.amount;
        if (paid > 0) loanRows.push({ id: t.id, merchant: t.merchant ?? '', acc: t.acc, at, paid });
      }
    }
  }
  // Such a row moved its account's balance when it was saved, but the bank has
  // not seen it yet: it leaves today's cash and goes on its own day — a payment
  // always, money in only when assumed, 투자·출자금 never.
  const legs = new Map<string, number>();
  for (const t of later) {
    if (t.transferPairId) legs.set(t.transferPairId, (legs.get(t.transferPairId) ?? 0) + 1);
  }
  let ahead = 0;
  let pendingIn = 0;
  for (const t of later) {
    ahead += t.amount;
    const internal =
      (!!t.transferPairId && (legs.get(t.transferPairId) ?? 0) > 1) ||
      (!!t.transferTo && cashIds.has(t.transferTo));
    if (internal) continue; // between two business accounts: nothing leaves
    if (t.amount > 0 && (!includeAssumed || t.cat === CAPITAL)) {
      pendingIn += t.amount;
      continue;
    }
    const when = new Date(t.date);
    if (!inWindow(when)) continue;
    const date = localDayKey(when);
    events.push({
      id: `b-${t.id}`,
      date,
      amount: t.amount,
      name: t.merchant || CATEGORIES[t.cat]?.name || '예정 거래',
      kind: t.amount > 0 ? 'income' : 'booked',
      cat: t.cat,
    });
  }
  const start = cashStart(cash, ahead);
  const owed = ownerDebt(reimburse, accounts, loans);

  // ─── 정기결제 (an investment is never assumed, even when inflows are) ───
  const taken = new Set<string>();
  for (const r of recurring) {
    if (r.scope !== 'business' || (r.mode ?? 'post') === 'none' || r.cat === CAPITAL) continue;
    const amount = chargeKRW(r, usdKrw);
    if (!(amount > 0)) continue;
    const src = r.acc ?? main?.id;
    const income = CATEGORIES[r.cat]?.kind === 'income';
    let sign = 0;
    if (income) {
      if (includeAssumed && src && cashIds.has(src)) sign = 1;
    } else {
      // A card-paid item is counted on its charge day — before the bill, never after it.
      const fromCash = !!src && (cashIds.has(src) || isBizCard(src));
      const toCash = !!r.toAcc && cashIds.has(r.toAcc);
      if (fromCash && !toCash) sign = -1;
      else if (!fromCash && toCash && includeAssumed) sign = 1;
    }
    if (sign === 0) continue;
    const posted = r.postedThrough ? Date.parse(r.postedThrough) : 0;
    // Recorded ahead already (an 예약이체): that row goes out on its own day.
    const booked = (d: Date) => {
      const row = later.find(
        (t) =>
          !taken.has(t.id) &&
          Math.sign(t.amount) === sign &&
          Math.abs(Date.parse(t.date) - d.getTime()) <= SAME_PAYMENT_MS &&
          (r.toAcc && sign < 0 ? t.transferTo === r.toAcc : t.cat === r.cat) &&
          (sameMerchant(t.merchant ?? '', r.name) ||
            (t.acc === src && Math.abs(Math.abs(t.amount) - amount) <= paymentSlack(amount))),
      );
      if (row) taken.add(row.id);
      return !!row;
    };
    for (let k = 0; k < 14; k++) {
      const d = occurrenceIn(r.day, day0.getFullYear(), day0.getMonth() + k);
      if (d.getTime() > end.getTime()) break;
      if (!runsInMonth(r, d.getMonth())) continue;
      if (d.getTime() < day0.getTime() || d.getTime() <= posted || !isActiveAt(r, d)) continue;
      if (booked(d)) continue;
      const date = localDayKey(d);
      events.push({
        id: `r-${r.id}-${date}`,
        date,
        amount: sign * amount,
        name: r.name,
        kind: sign > 0 ? 'income' : 'recurring',
        cat: r.cat,
      });
    }
  }

  // ─── 인건비 (자동): what ensureAutoPayroll will post — same days, amounts and account ───
  if (payroll?.profile.autoPayroll) {
    const { profile } = payroll;
    const staff = payroll.employees.filter((e) => e?.active);
    const biz = accounts.filter((a) => a.scope === 'business');
    const from =
      biz.find((a) => a.main) ??
      biz.find((a) => a.type !== 'card' && a.type !== 'receivable') ??
      biz[0];
    // No cursor yet: the generator's first run only stamps the moment it runs.
    const settled = profile.payrollPostedThrough
      ? new Date(profile.payrollPostedThrough).getTime()
      : today.getTime();
    const rate = profile.socialInsuranceRate ?? 10;
    if (from && cashIds.has(from.id) && staff.length > 0) {
      for (let k = 0; k < 24; k++) {
        const first = new Date(day0.getFullYear(), day0.getMonth() + k, 1);
        if (first.getTime() > end.getTime()) break;
        const y = first.getFullYear();
        const m = first.getMonth();
        const day = Math.min(
          Math.max(1, profile.payrollDay || 25),
          new Date(y, m + 1, 0).getDate(),
        );
        const payday = new Date(y, m, day, 9);
        if (!inWindow(new Date(y, m, day)) || !(payday.getTime() > settled)) continue;
        const endOfPayday = new Date(y, m, day, 23, 59, 59, 999).getTime();
        let total = 0;
        for (const e of staff) {
          // Not hired yet on that payday (an unreadable date does not block pay).
          if (new Date(e.startDate).getTime() > endOfPayday) continue;
          const wage = Math.round(e.baseSalary * (1 + rate / 100));
          if (Number.isFinite(wage) && wage > 0) total += wage;
        }
        if (total <= 0) continue;
        const date = localDayKey(payday);
        events.push({
          id: `p-${date}`,
          date,
          amount: -total,
          name: '인건비',
          kind: 'recurring',
          cat: 'biz_payroll',
        });
      }
    }
  }

  // ─── 대출 (never the owner's own loan to the business) ───
  const dues: Instalment[] = [];
  for (const l of loans) {
    if (l.scope !== 'business' || isOwnerLoanDebt(l) || l.remaining <= 0) continue;
    // Rate or payment day not entered: nothing to work out — listed as left out.
    if (termsMissing(l) || !l.paymentDay || l.paymentDay < 1 || l.paymentDay > 31) {
      unknown.push(l);
      continue;
    }
    const src = l.linkedAccountId ?? main?.id;
    if (!src || !cashIds.has(src)) continue;
    const settled = l.autoPayment && l.postedThrough ? Date.parse(l.postedThrough) : 0;
    const sim: Loan = { ...l };
    for (let k = 0; k < 24; k++) {
      const first = new Date(day0.getFullYear(), day0.getMonth() + k, 1);
      if (first.getTime() > end.getTime()) break;
      const y = first.getFullYear();
      const m = first.getMonth();
      if (!isPaymentMonth(sim, y, m)) continue;
      const day = Math.min(l.paymentDay, new Date(y, m + 1, 0).getDate());
      const due = new Date(y, m, day, 9);
      if (!inWindow(new Date(y, m, day)) || due.getTime() <= settled) continue;
      const { interest, principal } = loanPayment(sim, due);
      sim.remaining = Math.max(0, sim.remaining - principal);
      if (interest + principal <= 0) continue;
      dues.push({
        loan: l,
        src,
        at: due.getTime(),
        amount: interest + principal,
        id: `loan-${y}-${m}-${l.id}`,
        paid: 0,
      });
    }
  }
  // A payment recorded for an instalment — on the day, a day early or dated
  // ahead — is in the balance or goes out on its own day: only what it left
  // unpaid is taken out again. One for another loan changes nothing here.
  settleRecorded(dues, loanRows);
  for (const d of dues) {
    const left = d.amount - d.paid;
    if (d.paid > 0 && left <= paymentSlack(d.amount)) continue;
    const date = localDayKey(new Date(d.at));
    events.push({
      id: `l-${d.loan.id}-${date}`,
      date,
      amount: -left,
      name: d.loan.name,
      kind: 'loan',
      cat: 'loan_payment',
    });
  }

  // ─── 사업 카드값: each bill takes what it will — a 할부 only its part of that month ───
  for (const card of accounts) {
    const rows = cardRows.get(card.id);
    if (!rows) continue;
    const bill = nextBill(card, rows, today);
    if (!bill) continue;
    const book = (pay: Date, amount: number) => {
      const date = localDayKey(pay);
      events.push({
        id: `c-${card.id}-${date}`,
        date,
        amount: -amount,
        name: `${card.name} 카드값`,
        kind: 'card',
      });
    };
    const billingDay = card.billingDay as number;
    // The month of that bill: its day may have moved past a weekend or to the
    // day the card company named — into the next month, even.
    const gap = (k: number) =>
      Math.abs(payDateOf(billingDay, today, k).getTime() - bill.payDate.getTime());
    const k0 =
      (bill.payDate.getFullYear() - today.getFullYear()) * 12 +
      bill.payDate.getMonth() -
      today.getMonth();
    let first = k0;
    for (const k of [k0 - 1, k0 + 1]) if (gap(k) < gap(first)) first = k;
    // 할부 still to be billed once the payment of month k is made: a bill's own
    // parts are what that drops by. A bill takes them even when the balance was
    // entered below the parts still to come — never more than is owed.
    const plans = rows.some((t) => !!t.installment);
    const plain: Account = { ...card, billingPostedThrough: undefined };
    const leftAfter = (k: number) =>
      plans
        ? (nextBill(plain, rows, new Date(today.getFullYear(), today.getMonth() + k, 1))
            ?.installmentLeft ?? 0)
        : 0;
    // Paid to the card since the bill before: an early payment has paid this
    // bill's parts already. An announced bill says itself what is left.
    let paidIn = 0;
    if (plans && !bill.announced) {
      const since = payDayOf(card, payDateOf(billingDay, today, first - 1)).getTime();
      for (const t of rows) {
        if (t.transferPairId && t.amount > 0 && Date.parse(t.date) > since) paidIn += t.amount;
      }
    }
    // What is owed beyond it — charges after the statement closed, 할부 parts
    // still to come — goes on the bills after it, one month at a time: each is
    // that bill as the ledger has it once the ones before are paid.
    let owed = Math.max(0, -card.balance);
    let left = leftAfter(first - 1);
    for (let k = first; k < first + 24; k++) {
      const pay = k === first ? bill.payDate : payDateOf(billingDay, today, k);
      if (k > first && (owed <= 0 || !inWindow(pay))) break;
      const next = leftAfter(k);
      const parts = Math.max(0, left - next);
      left = next;
      let amount: number;
      if (k === first) {
        const own = bill.announced ? 0 : Math.max(0, parts - paidIn);
        amount = Math.max(bill.amount, Math.min(owed, own));
      } else {
        const paid: Account = { ...card, balance: -owed, announcedBill: undefined };
        amount = Math.min(owed, Math.max(billAmount(paid, rows, pay, pay), parts));
      }
      if (amount > 0 && inWindow(pay)) book(pay, amount);
      owed -= amount;
    }
  }

  // ─── 부가세: what is still to pay — a refund is not counted on ───
  const vatMonths = vatByMonth(tx);
  const prepaidOf = (key: string) => {
    const v = Number(vatPrepaid[key] ?? 0);
    return Number.isFinite(v) && v > 0 ? v : 0;
  };
  // 예정고지 (일반: 4/25 · 10/25): the amount typed in from the notice, else half
  // the last period's tax when one is sent — less what is recorded as paid.
  const noticed = new Map<string, number>();
  for (
    let p = vatPeriodOf(today, taxpayer), n = 0;
    p.notice.getTime() <= end.getTime() && n < 4;
    p = shiftVatPeriod(p, 1), n++
  ) {
    if (!inWindow(p.notice)) continue;
    const typed = prepaidOf(p.key);
    const left =
      (typed || vatNoticeFor(vatMonths, p, taxpayer, vatCardCredit)) -
      vatPaidIn(vatMonths, vatNoticeMonths(p));
    if (left <= 0) continue;
    // A typed amount is off the return already (estimateVat's prepaid).
    if (!typed) noticed.set(p.key, left);
    const date = localDayKey(p.notice);
    events.push({ id: `vn-${p.key}`, date, amount: -left, name: '부가세 예정고지', kind: 'tax' });
  }
  // The return, less what was already paid on it (and a 예정고지 booked above).
  for (
    let p = upcomingVatPeriod(today, taxpayer), n = 0;
    p.due.getTime() <= end.getTime() && n < 4;
    p = shiftVatPeriod(p, 1), n++
  ) {
    if (!inWindow(p.due)) continue;
    const est = estimateVat(vatMonths, p, {
      taxpayer,
      prepaid: vatPrepaid[p.key],
      cardCredit: vatCardCredit,
    });
    const left = est.payable - est.paid - (noticed.get(p.key) ?? 0);
    if (left <= 0) continue;
    const date = localDayKey(p.due);
    events.push({
      id: `v-${p.key}`,
      date,
      amount: -left,
      name: `부가세 ${p.short}`,
      kind: 'tax',
    });
  }

  // ─── 종합소득세 on last year's business income (추정): the rest of it on 5/31,
  // and on 11/30 half of it when that is 50만 or more ───
  for (let y = day0.getFullYear(); y <= end.getFullYear(); y++) {
    for (const [month, day, name] of [
      [4, 31, '종합소득세'],
      [10, 30, '종소세 중간예납'],
    ] as const) {
      const due = nextBusinessDay(new Date(y, month, day, 9));
      if (!inWindow(due)) continue;
      const est = incomeTaxFor(y - 1, pnlByMonth(tx), taxpayer);
      const half = Math.floor(est.tax / 2);
      const whole = month === 4 ? est.total : half >= VAT_NOTICE_MIN ? half : 0;
      if (whole <= 0) continue;
      // Paid from either ledger; what went out last November was a part of 5/31.
      const from = new Date(y, month, 1).getTime();
      const midFrom = new Date(y - 1, 10, 1).getTime();
      const midTo = new Date(y, 0, 1).getTime();
      let paid = 0;
      for (const t of tx) {
        if (t.amount >= 0 || t.transferPairId) continue;
        const at = Date.parse(t.date);
        const counts = at >= from || (month === 4 && at >= midFrom && at < midTo);
        if (counts && taxPaidKind(t) === 'income') paid -= t.amount;
      }
      const left = whole - Math.round(paid);
      if (left <= 0) continue;
      const date = localDayKey(due);
      events.push({ id: `i-${date}`, date, amount: -left, name, kind: 'tax' });
    }
  }

  events.sort((a, b) => (a.date === b.date ? a.amount - b.amount : a.date < b.date ? -1 : 1));

  const byDay = new Map<string, number>();
  for (const e of events) byDay.set(e.date, (byDay.get(e.date) ?? 0) + e.amount);
  const points: ForecastPoint[] = [];
  let bal = start;
  for (let i = 0; i <= horizonDays; i++) {
    const date = localDayKey(new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() + i));
    bal += byDay.get(date) ?? 0;
    points.push({ date, balance: Math.round(bal) });
  }

  let min = points[0];
  for (const p of points) if (p.balance < min.balance) min = p;

  const causeOf = (date: string) => {
    const outs = events.filter((e) => e.date === date && e.amount < 0);
    if (outs.length === 0) return '';
    // `events` is sorted largest outflow first within a day.
    return outs.length > 1 ? `${outs[0].name} 외 ${outs.length - 1}건` : outs[0].name;
  };
  const firstBelow = (line: number): ForecastDip | undefined => {
    const p = points.find((x) => x.balance < line);
    return p ? { ...p, cause: causeOf(p.date) } : undefined;
  };

  return {
    start,
    points,
    events,
    min,
    firstBelowBuffer: firstBelow(buffer),
    firstBelowZero: firstBelow(0),
    unknown,
    accounts: cash,
    owed,
    pendingIn: Math.round(pendingIn),
  };
}

/** '12/23' */
export const mmdd = (key: string) => `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`;

/**
 * The one line about where business cash is heading: the first day it falls
 * under the buffer — or, when it already is, under zero — with what causes it.
 */
export function dipLine(f: BusinessForecast, buffer: number): { text: string; danger: boolean } {
  const below = f.start < buffer;
  const dip = below ? f.firstBelowZero : f.firstBelowBuffer;
  if (dip) {
    const what = dip.cause ? `${dip.cause} 나가면` : '잔액';
    const left =
      dip.balance < 0 ? `${fmtShort(-dip.balance)} 모자라요` : `${fmtShort(dip.balance)} 남아요`;
    return {
      text: `${mmdd(dip.date)} ${what} ${left}`,
      danger: true,
    };
  }
  const days = f.points.length - 1;
  return {
    text: `앞으로 ${days}일 가장 적을 때 ${f.min.balance < 0 ? '−' : ''}${fmtShort(Math.abs(f.min.balance))} (${mmdd(f.min.date)})`,
    danger: false,
  };
}

// ─── 현금흐름 (지난 달들) ───

export type CashMonth = {
  /** 영업: sales and other money in. */
  operatingIn: number;
  /** 영업: costs paid, card bills — positive. */
  operatingOut: number;
  /** 투자: 설비 and 보증금, signed. */
  investing: number;
  /** 재무, signed. */
  capital: number;
  loans: number;
  /** 대표 인출·보수, 대납 정산, and 대표 차입금 — 대여 in, 상환 out. */
  owner: number;
  /** Everything else that moved cash (between accounts, 잔액 보정) — net. */
  transfers: number;
};

const emptyCash = (): CashMonth => ({
  operatingIn: 0,
  operatingOut: 0,
  investing: 0,
  capital: 0,
  loans: 0,
  owner: 0,
  transfers: 0,
});

const FINANCING_LOAN = new Set(['biz_loan_principal', 'loan_principal']);
const OWNER_CATS = new Set(['biz_owner_draw', 'owner_pay']);
const INVESTING = new Set(['biz_capex', 'biz_deposit']);
const MOVES = new Set(['adjust', 'biz_transfer', 'transfer', 'saving']);

/**
 * Cash in and out of the business cash accounts by month ('YYYY-MM'), in one
 * pass: 영업 (by spending categories — and card bills, which pay for spending),
 * 투자 (설비 · 보증금), 재무 (출자 · 대출 원금 · 대표), and transfers net.
 * Rows on other accounts — a 대납 on a personal card — are not business cash.
 */
export function cashflowByMonth(
  tx: readonly Transaction[],
  accounts: readonly Account[],
  recurring: readonly RecurringItem[],
): Map<string, CashMonth> {
  const cashIds = new Set(accounts.filter((a) => isBusinessCash(a, recurring)).map((a) => a.id));
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const out = new Map<string, CashMonth>();
  for (const t of tx) {
    if (!cashIds.has(t.acc)) continue;
    const key = localDayKey(t.date).slice(0, 7);
    let m = out.get(key);
    if (!m) {
      m = emptyCash();
      out.set(key, m);
    }
    if (t.transferPairId) {
      const other = t.transferTo ? byId.get(t.transferTo) : undefined;
      if (t.transferPairId.startsWith('settle-') || OWNER_CATS.has(t.cat)) m.owner += t.amount;
      else if (t.cat === 'biz_capital') m.capital += t.amount;
      else if (INVESTING.has(t.cat)) m.investing += t.amount;
      else if (other && other.scope !== 'business') {
        if (t.amount > 0) m.capital += t.amount;
        else m.owner += t.amount;
      } else if (other?.type === 'card') {
        if (t.amount < 0) m.operatingOut -= t.amount;
        else m.operatingIn += t.amount;
      } else m.transfers += t.amount;
      continue;
    }
    if (isOwnerMoveRow(t)) {
      // 대표 차입금 — 대여 in, 상환 out: the owner's money, like a 대납 정산 — not a bank loan.
      m.owner += t.amount;
      continue;
    }
    for (const part of expandByCategory(t)) {
      if (FINANCING_LOAN.has(part.cat)) m.loans += part.amount;
      else if (part.cat === 'biz_capital') m.capital += part.amount;
      else if (OWNER_CATS.has(part.cat)) m.owner += part.amount;
      else if (INVESTING.has(part.cat)) m.investing += part.amount;
      else if (MOVES.has(part.cat)) m.transfers += part.amount;
      else if (part.amount > 0) m.operatingIn += part.amount;
      else m.operatingOut -= part.amount;
    }
  }
  return out;
}

/** Net change of a month's business cash. */
export const cashNet = (m: CashMonth) =>
  m.operatingIn - m.operatingOut + m.investing + m.capital + m.loans + m.owner + m.transfers;
