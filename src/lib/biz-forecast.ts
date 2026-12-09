import { isSpendable } from '@/lib/account-kinds';
import { hasBilling, nextBill, payDateOf } from '@/lib/card-billing';
import { CATEGORIES } from '@/lib/categories';
import { localDayKey } from '@/lib/dates';
import { expandByCategory, fmtShort } from '@/lib/format';
import { isPaymentMonth, loanPayment } from '@/lib/loans';
import { isOwnerLoanDebt } from '@/lib/owner-ledger';
import { chargeKRW, isActiveAt, occurrenceIn, runsInMonth } from '@/lib/recurring';
import type { TaxpayerType } from '@/lib/taxpayer';
import type { Account, Loan, RecurringItem, Transaction } from '@/lib/types';
import { estimateVat, shiftVatPeriod, upcomingVatPeriod, vatByMonth } from '@/lib/vat';

/**
 * Business cash, day by day, for the next weeks — from what is already
 * scheduled: 정기결제 (고정비), loan payments with known terms, business card
 * bills and the 부가세 return when it is payable. Nothing that has not been
 * promised is assumed to come in (no sales forecast, no investment) unless
 * the caller asks for assumed inflows.
 */

/** Savings that sit in a business account but are not cash to run on (노란우산 공제 …). */
const NOT_CASH = /노란우산|공제|적금|청약/;

/** Business money the company can spend: business bank/cash accounts that are not locked savings. */
export function isBusinessCash(a: Account, recurring: readonly RecurringItem[]): boolean {
  if (a.scope !== 'business' || !isSpendable(a, recurring)) return false;
  if (a.locked === undefined && NOT_CASH.test(`${a.name ?? ''} ${a.bank ?? ''}`)) return false;
  return true;
}

export type ForecastEvent = {
  id: string;
  /** 'YYYY-MM-DD' */
  date: string;
  /** Signed: an outflow is negative. */
  amount: number;
  name: string;
  kind: 'recurring' | 'loan' | 'card' | 'vat' | 'income';
  cat?: string;
};

export type ForecastPoint = { date: string; balance: number };

export type ForecastDip = { date: string; balance: number; cause: string };

export type BusinessForecast = {
  /** Business cash now. */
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
  /** Business loans whose payment day is not known — not in the forecast. */
  unknown: Loan[];
  /** The accounts counted as business cash. */
  accounts: Account[];
};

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
  } = args;

  const cash = accounts.filter((a) => isBusinessCash(a, recurring));
  const cashIds = new Set(cash.map((a) => a.id));
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const main = cash.find((a) => a.main) ?? cash[0];
  const isBizCard = (id: string | undefined) => {
    const a = id ? byId.get(id) : undefined;
    return !!a && a.scope === 'business' && a.type === 'card';
  };
  const start = Math.round(cash.reduce((s, a) => s + a.balance, 0));

  const day0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const end = new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() + horizonDays);
  end.setHours(23, 59, 59, 999);
  const inWindow = (d: Date) => d.getTime() >= day0.getTime() && d.getTime() <= end.getTime();

  const events: ForecastEvent[] = [];
  const unknown: Loan[] = [];

  // ─── 정기결제 ───
  for (const r of recurring) {
    if (r.scope !== 'business' || (r.mode ?? 'post') === 'none') continue;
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

  // ─── 대출 (never the owner's own loan to the business) ───
  for (const l of loans) {
    if (l.scope !== 'business' || isOwnerLoanDebt(l) || l.remaining <= 0) continue;
    if (!l.paymentDay || l.paymentDay < 1 || l.paymentDay > 31) {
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

  // ─── 사업 카드값 ───
  for (const card of accounts) {
    if (card.scope !== 'business' || !hasBilling(card)) continue;
    const payFrom = card.billingAccountId ?? main?.id;
    if (!payFrom || !cashIds.has(payFrom)) continue;
    const bill = nextBill(card, tx as Transaction[], today);
    if (!bill) continue;
    if (bill.amount > 0 && inWindow(bill.payDate)) {
      const date = localDayKey(bill.payDate);
      events.push({
        id: `c-${card.id}-${date}`,
        date,
        amount: -bill.amount,
        name: `${card.name} 카드값`,
        kind: 'card',
      });
    }
    // Charges after the statement closed go on the bill after it.
    const rest = Math.max(0, -card.balance) - bill.amount;
    if (rest > 0) {
      const ahead =
        (bill.payDate.getFullYear() - today.getFullYear()) * 12 +
        bill.payDate.getMonth() -
        today.getMonth() +
        1;
      const after = payDateOf(card.billingDay as number, today, ahead);
      if (inWindow(after)) {
        const date = localDayKey(after);
        events.push({
          id: `c-${card.id}-${date}`,
          date,
          amount: -rest,
          name: `${card.name} 카드값`,
          kind: 'card',
        });
      }
    }
  }

  // ─── 부가세 (only when the return is payable — a refund is not counted on) ───
  const vatMonths = vatByMonth(tx);
  for (
    let p = upcomingVatPeriod(today, taxpayer), n = 0;
    p.due.getTime() <= end.getTime() && n < 4;
    p = shiftVatPeriod(p, 1), n++
  ) {
    if (!inWindow(p.due)) continue;
    const est = estimateVat(vatMonths, p, { taxpayer, prepaid: vatPrepaid[p.key] });
    if (est.payable <= 0) continue;
    const date = localDayKey(p.due);
    events.push({
      id: `v-${p.key}`,
      date,
      amount: -est.payable,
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
  /** 대표 인출·보수 and 대납 정산. */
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
