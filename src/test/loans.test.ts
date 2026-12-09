import { describe, expect, it } from 'vitest';
import { localDayKey } from '@/lib/dates';
import {
  isPaymentMonth,
  loanOutlook,
  loanPayment,
  nextLoanDue,
  schedule,
  termsMissing,
} from '@/lib/loans';
import type { Loan } from '@/lib/types';

const loan = (extra: Partial<Loan> = {}): Loan => ({
  id: 'l',
  name: '농협 사업자대출',
  emoji: '',
  scope: 'business',
  lender: 'NH농협은행',
  principal: 40_000_000,
  remaining: 40_000_000,
  rate: 3.9,
  termMonths: 60,
  startDate: '2025-12-20',
  dueDate: '2030-12-20',
  color: '#000',
  paymentDay: 20,
  paymentEveryMonths: 3,
  paymentAnchor: '2026-12-20',
  graceUntil: '2027-12-20',
  ...extra,
});

describe('loan schedule', () => {
  it('a quarterly loan pays every third month counted from a known payment date', () => {
    const l = loan();
    const months = [8, 9, 10, 11].map((m) => isPaymentMonth(l, 2026, m));
    expect(months).toEqual([true, false, false, true]); // Sep, Dec
    expect(isPaymentMonth(l, 2027, 2)).toBe(true); // Mar
    expect(isPaymentMonth(loan({ paymentEveryMonths: undefined }), 2026, 9)).toBe(true);
  });

  it('interest only during the grace period: 4,000만 × 3.9% ÷ 4', () => {
    expect(loanPayment(loan(), new Date(2026, 11, 20, 9))).toEqual({
      interest: 390_000,
      principal: 0,
    });
    // The last interest-only payment falls on the grace date itself.
    expect(loanPayment(loan(), new Date(2027, 11, 20, 9)).principal).toBe(0);
  });

  it('after the grace period the balance is spread over the payments left', () => {
    // 2028-03 … 2030-12 → 12 quarterly payments.
    const first = loanPayment(loan(), new Date(2028, 2, 20, 9));
    expect(first.interest).toBe(390_000);
    expect(first.principal).toBeGreaterThan(3_100_000);
    expect(first.principal).toBeLessThan(3_300_000);

    // Walking the whole schedule pays the loan off exactly.
    let remaining = 40_000_000;
    for (let i = 0; i < 12; i++) {
      const due = new Date(2028, 2 + i * 3, 20, 9);
      remaining -= loanPayment(loan({ remaining }), due).principal;
    }
    expect(remaining).toBe(0);
  });

  it('a plain monthly loan keeps its fixed payment', () => {
    const car = loan({
      principal: 25_000_000,
      remaining: 22_713_278,
      termMonths: 60,
      monthlyPayment: 459_285,
      paymentEveryMonths: undefined,
      paymentAnchor: undefined,
      graceUntil: undefined,
      paymentDay: 14,
    });
    expect(loanPayment(car, new Date(2026, 10, 14, 9))).toEqual({
      interest: 73_818,
      principal: 385_467,
    });
  });

  it('nextLoanDue skips months without a payment and a payment already posted today', () => {
    const now = new Date(2026, 10, 14, 15);
    expect(nextLoanDue(loan(), now)).toMatchObject({ daysUntil: 36, interest: 390_000 });

    const car = loan({
      paymentEveryMonths: undefined,
      paymentAnchor: undefined,
      graceUntil: undefined,
      paymentDay: 14,
      autoPayment: true,
    });
    expect(nextLoanDue(car, now)?.daysUntil).toBe(0);
    expect(nextLoanDue({ ...car, postedThrough: now.toISOString() }, now)?.daysUntil).toBe(30);
  });
});

describe('repayment schedule', () => {
  const today = new Date(2026, 11, 9, 12);
  const car = loan({
    name: '자동차 할부',
    scope: 'personal',
    principal: 25_000_000,
    remaining: 22_713_278,
    termMonths: 60,
    monthlyPayment: 459_285,
    paymentEveryMonths: undefined,
    paymentAnchor: undefined,
    graceUntil: undefined,
    paymentDay: 14,
  });

  it('walks the fixed monthly payment from the balance owed today until it is paid off', () => {
    const rows = schedule(car, Number.POSITIVE_INFINITY, today);
    expect(localDayKey(rows[0].date)).toBe('2026-12-14');
    expect(rows[0]).toMatchObject({
      interest: 73_818,
      principal: 385_467,
      balance: 22_713_278 - 385_467,
    });
    // Monthly, on the 14th, every payment the same until the last.
    expect(localDayKey(rows[1].date)).toBe('2027-01-14');
    expect(rows.slice(0, -1).every((r) => r.interest + r.principal === 459_285)).toBe(true);
    const last = rows[rows.length - 1];
    expect(last.balance).toBe(0);
    expect(rows.reduce((s, r) => s + r.principal, 0)).toBe(22_713_278);
    // n rows when asked for fewer.
    expect(schedule(car, 12, today)).toHaveLength(12);
  });

  it('the wallet line: next payment, payoff, count and the interest left', () => {
    const o = loanOutlook(car, today);
    const rows = schedule(car, Number.POSITIVE_INFINITY, today);
    expect(o.missing).toBe(false);
    expect(o.next?.interest).toBe(73_818);
    expect(o.count).toBe(rows.length);
    expect(o.payoff && localDayKey(o.payoff)).toBe(localDayKey(rows[rows.length - 1].date));
    expect(o.interestLeft).toBe(rows.reduce((s, r) => s + r.interest, 0));
    expect(o.grace).toBeNull();
  });

  it('a quarterly loan: interest only through the grace period, then the balance spread out', () => {
    const nh = loan();
    const rows = schedule(nh, Number.POSITIVE_INFINITY, today);
    // 2026-12 … 2027-12 interest only (5), then 2028-03 … 2030-12 (12).
    expect(rows).toHaveLength(17);
    expect(rows.slice(0, 5).every((r) => r.principal === 0 && r.interest === 390_000)).toBe(true);
    expect(localDayKey(rows[5].date)).toBe('2028-03-20');
    expect(rows[rows.length - 1].balance).toBe(0);

    const o = loanOutlook(nh, today);
    expect(o.every).toBe(3);
    expect(o.next && localDayKey(o.next.date)).toBe('2026-12-20');
    expect(o.grace?.until).toBe('2027-12-20');
    expect(o.grace?.after && localDayKey(o.grace.after.date)).toBe('2028-03-20');
    expect(o.grace?.after?.principal).toBeGreaterThan(3_000_000);
  });

  it('says the terms are missing instead of guessing', () => {
    // A rate of 0 is entered: an interest-free loan (fx2-engine2).
    expect(termsMissing({ rate: 0, paymentDay: 14 })).toBe(false);
    expect(termsMissing({ rate: Number.NaN, paymentDay: 14 })).toBe(true);
    expect(termsMissing({ rate: 3.9, paymentDay: undefined })).toBe(true);
    expect(termsMissing({ rate: 3.9, paymentDay: 20 })).toBe(false);
    const o = loanOutlook(loan({ paymentDay: undefined }), today);
    expect(o).toMatchObject({ missing: true, next: null, count: null });
    expect(schedule(loan({ paymentDay: undefined }), 12, today)).toEqual([]);
  });

  it('a payment that never covers the interest has no payoff', () => {
    const stuck = loan({
      paymentEveryMonths: undefined,
      paymentAnchor: undefined,
      graceUntil: undefined,
      monthlyPayment: 50_000,
    });
    const o = loanOutlook(stuck, today);
    expect(o.next?.principal).toBe(0);
    expect(o).toMatchObject({ payoff: null, count: null, interestLeft: null });
  });
});
