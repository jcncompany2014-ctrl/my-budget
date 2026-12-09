import { isSpendable } from '@/lib/account-kinds';
import type { BusinessProfile } from '@/lib/business-profile';
import { billAmount, hasBilling, nextBill, payDateOf } from '@/lib/card-billing';
import { CATEGORIES } from '@/lib/categories';
import { localDayKey } from '@/lib/dates';
import { expandByCategory, fmtShort } from '@/lib/format';
import { isHistoryOnly } from '@/lib/integrity';
import { isPaymentMonth, loanPayment, termsMissing } from '@/lib/loans';
import { isOwnerLoanDebt, isOwnerLoanReceivable } from '@/lib/owner-ledger';
import { chargeKRW, isActiveAt, occurrenceIn, runsInMonth } from '@/lib/recurring';
import { isDue } from '@/lib/reimburse';
import type { TaxpayerType } from '@/lib/taxpayer';
import type { Account, Employee, Loan, RecurringItem, Transaction } from '@/lib/types';
import {
  estimateVat,
  shiftVatPeriod,
  upcomingVatPeriod,
  vatByMonth,
  vatNoticeFor,
  vatPaidInMonthOf,
  vatPeriodOf,
} from '@/lib/vat';

/**
 * Business cash, day by day, for the next weeks — from what is already
 * scheduled: 정기결제 (고정비), 자동 인건비, loan payments with known terms,
 * business card bills, the 부가세 (예정고지 and the return) still to pay and
 * rows recorded with a later date. Nothing that has not been promised is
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

/** Loan payments: a row of these on the paying account today means today's payment is made. */
const LOAN_PAYMENT_CATS = new Set(['loan_payment', 'loan_principal', 'biz_loan_principal']);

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
  kind: 'recurring' | 'loan' | 'card' | 'vat' | 'income' | 'booked';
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
 * `reimburse` (대납 not settled yet) plus the money lent: the 사업자 대여금
 * still outstanding, as ownerOwed counts it — or, with no such account, the
 * business's own 대표 차입금 loan. The two mirror each other; never both counted.
 */
function ownerDebt(
  reimburse: number,
  accounts: readonly Account[],
  loans: readonly Loan[],
): OwnerDebt {
  let loan = 0;
  let receivable = false;
  for (const a of accounts) {
    if (!isOwnerLoanReceivable(a)) continue;
    receivable = true;
    if (a.balance > 0) loan += a.balance;
  }
  if (!receivable) {
    for (const l of loans) if (isOwnerLoanDebt(l) && l.remaining > 0) loan += l.remaining;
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
  // later date, and loan payments recorded today ───
  let reimburse = 0;
  const later: Transaction[] = [];
  const loanPaidToday = new Set<string>();
  for (const t of tx) {
    if (isDue(t)) reimburse -= t.amount;
    cardRows.get(t.acc)?.push(t);
    if (isAhead(t, cashIds, tomorrow)) later.push(t);
    else if (
      LOAN_PAYMENT_CATS.has(t.cat) &&
      t.amount < 0 &&
      cashIds.has(t.acc) &&
      !isHistoryOnly(t) &&
      Date.parse(t.date) >= day0.getTime()
    ) {
      loanPaidToday.add(t.acc);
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
    for (let k = 0; k < 14; k++) {
      const d = occurrenceIn(r.day, day0.getFullYear(), day0.getMonth() + k);
      if (d.getTime() > end.getTime()) break;
      if (!runsInMonth(r, d.getMonth())) continue;
      if (d.getTime() < day0.getTime() || d.getTime() <= posted || !isActiveAt(r, d)) continue;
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
      // Today's payment recorded by hand: the balance has it already.
      if (due.getTime() < tomorrow && loanPaidToday.has(src)) continue;
      if (interest + principal <= 0) continue;
      const date = localDayKey(due);
      events.push({
        id: `l-${l.id}-${date}`,
        date,
        amount: -(interest + principal),
        name: l.name,
        kind: 'loan',
        cat: 'loan_payment',
      });
    }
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
    if (bill.amount > 0 && inWindow(bill.payDate)) book(bill.payDate, bill.amount);
    // What is owed beyond it — charges after the statement closed, 할부 parts
    // still to come — goes on the bills after it, one month at a time: each is
    // that bill as the ledger has it once the ones before are paid.
    let owed = Math.max(0, -card.balance) - Math.max(0, bill.amount);
    const first =
      (bill.payDate.getFullYear() - today.getFullYear()) * 12 +
      bill.payDate.getMonth() -
      today.getMonth() +
      1;
    for (let k = first; owed > 0 && k < first + 24; k++) {
      const pay = payDateOf(card.billingDay as number, today, k);
      if (!inWindow(pay)) break;
      const paid: Account = { ...card, balance: -owed, announcedBill: undefined };
      const amount = Math.min(owed, billAmount(paid, rows, pay, pay));
      if (amount > 0) book(pay, amount);
      owed -= amount;
    }
  }

  // ─── 부가세: what is still to pay — a refund is not counted on ───
  const vatMonths = vatByMonth(tx);
  const prepaidOf = (key: string) => {
    const v = Number(vatPrepaid[key] ?? 0);
    return Number.isFinite(v) && v > 0 ? v : 0;
  };
  // 예정고지 (일반: 4/25 · 10/25): half the last period's tax, when one is sent
  // and it is not typed in or paid yet.
  const noticed = new Map<string, number>();
  for (
    let p = vatPeriodOf(today, taxpayer), n = 0;
    p.notice.getTime() <= end.getTime() && n < 4;
    p = shiftVatPeriod(p, 1), n++
  ) {
    if (!inWindow(p.notice) || prepaidOf(p.key) > 0) continue;
    const left = vatNoticeFor(vatMonths, p, taxpayer) - vatPaidInMonthOf(vatMonths, p.notice);
    if (left <= 0) continue;
    noticed.set(p.key, left);
    const date = localDayKey(p.notice);
    events.push({ id: `vn-${p.key}`, date, amount: -left, name: '부가세 예정고지', kind: 'vat' });
  }
  // The return, less what was already paid on it (and a 예정고지 booked above).
  for (
    let p = upcomingVatPeriod(today, taxpayer), n = 0;
    p.due.getTime() <= end.getTime() && n < 4;
    p = shiftVatPeriod(p, 1), n++
  ) {
    if (!inWindow(p.due)) continue;
    const est = estimateVat(vatMonths, p, { taxpayer, prepaid: vatPrepaid[p.key] });
    const left = est.payable - est.paid - (noticed.get(p.key) ?? 0);
    if (left <= 0) continue;
    const date = localDayKey(p.due);
    events.push({
      id: `v-${p.key}`,
      date,
      amount: -left,
      name: `부가세 ${p.short}`,
      kind: 'vat',
    });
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
    const what = dip.cause ? `${dip.cause} 뒤` : '';
    const sign = dip.balance < 0 ? '−' : '';
    return {
      text: `${mmdd(dip.date)} ${what} ${sign}${fmtShort(Math.abs(dip.balance))}`.replace(
        /\s+/g,
        ' ',
      ),
      danger: true,
    };
  }
  const days = f.points.length - 1;
  return {
    text: `${days}일 최저 ${f.min.balance < 0 ? '−' : ''}${fmtShort(Math.abs(f.min.balance))} · ${mmdd(f.min.date)}`,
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
  /** 대표 인출·보수, 대납 정산 and 대표 차입금 상환. */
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
/** Id prefix of the row that pays back the owner's loan (ownerRepaymentId in owner-ledger.ts). */
const OWNER_REPAYMENT = 'loan-repay-';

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
    if (t.id.startsWith(OWNER_REPAYMENT)) {
      // 대표 차입금 상환: money back to the owner, like a 대납 정산 — not a bank loan.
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
