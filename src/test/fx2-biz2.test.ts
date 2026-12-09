import { describe, expect, it } from 'vitest';
import {
  businessCashNow,
  cashflowByMonth,
  forecastBusiness,
  walletTargetOf,
} from '@/lib/biz-forecast';
import { computePnl, FIXED_CATS, incomeTaxFor, pnlByMonth } from '@/lib/biz-pnl';
import { payrollCostOf, socialInsuranceRateOf } from '@/lib/business-profile';
import type { Account, Loan, Transaction } from '@/lib/types';
import {
  taxPaidKind,
  VAT_INPUT_CATS,
  vatByMonth,
  vatFromRows,
  vatNoticeMonths,
  vatPeriod,
  vatReturnMonths,
} from '@/lib/vat';

const acc = (over: Partial<Account> & { id: string }): Account => ({
  name: over.id,
  bank: '',
  type: 'bank',
  balance: 0,
  color: '#000',
  scope: 'business',
  ...over,
});

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).toISOString();

let n = 0;
const row = (cat: string, amount: number, over: Partial<Transaction> = {}): Transaction => ({
  id: `fx${n++}`,
  date: at(2026, 10, 10),
  amount,
  cat,
  merchant: 'x',
  acc: 'ibk',
  scope: 'business',
  ...over,
});

const today = new Date(2026, 11, 9, 14); // 12/9

const forecast = (over: Partial<Parameters<typeof forecastBusiness>[0]> = {}) =>
  forecastBusiness({
    accounts: [acc({ id: 'ibk', name: '기업은행', balance: 10_000_000, main: true })],
    recurring: [],
    loans: [],
    tx: [],
    today,
    buffer: 3_700_000,
    ...over,
  });

const kind = (f: ReturnType<typeof forecast>, k: string) =>
  f.events.filter((e) => e.kind === k).map((e) => [e.date, e.amount]);

// ─── R1: a recorded loan payment settles its own loan only ───

describe('a loan payment recorded by hand settles that loan’s instalment only', () => {
  // A quarter's interest: 4,000만 × 3.9% ÷ 4 = 390,000 on 12/20.
  const loan: Loan = {
    id: 'loan-x',
    name: '사업자대출',
    emoji: '',
    scope: 'business',
    lender: '은행',
    principal: 40_000_000,
    remaining: 40_000_000,
    rate: 3.9,
    termMonths: 60,
    startDate: '2026-10-20',
    dueDate: '2031-10-20',
    color: '#000',
    paymentDay: 20,
    paymentEveryMonths: 3,
    paymentAnchor: '2026-12-20',
    graceUntil: '2028-10-20',
  };
  const dueDay = new Date(2026, 11, 20, 14);
  const onDue = (over: Partial<Transaction> = {}) => ({ date: at(2026, 11, 20, 10), ...over });
  const loans = (tx: Transaction[], list = [loan], when = dueDay) =>
    kind(forecast({ today: when, loans: list, tx }), 'loan');

  it('a payment for another loan on the same account leaves this one in', () => {
    expect(loans([])).toEqual([['2026-12-20', -390_000]]);
    // The probe: a '다른 대출' row of 10만 used to drop the 39만 instalment.
    expect(loans([row('loan_principal', -100_000, onDue({ merchant: '다른 대출' }))])).toEqual([
      ['2026-12-20', -390_000],
    ]);
    // 대여금 돌려받기 pays the owner, never a bank loan.
    const repay = row(
      'biz_loan_principal',
      -390_000,
      onDue({ id: 'loan-repay-1-loan-owner', merchant: '대표 차입금 상환' }),
    );
    expect(loans([repay])).toEqual([['2026-12-20', -390_000]]);
  });

  it('its own payment takes it out — by name, lender, the generator’s id or the amount', () => {
    const own = [
      row('loan_payment', -390_000, onDue({ merchant: '사업자대출 이자' })),
      row('loan_payment', -380_000, onDue({ merchant: '은행' })),
      row('loan_payment', -390_000, onDue({ id: 'loan-2026-11-loan-x', merchant: 'CMS' })),
      row('loan_payment', -395_000, onDue({ merchant: 'CMS 출금' })),
      // F2: 대출 이자 under its own business category.
      row('biz_interest', -390_000, onDue({ merchant: 'CMS 출금' })),
      // Split into its interest and principal parts.
      row(
        'loan_payment',
        -390_000,
        onDue({
          merchant: 'CMS 출금',
          splits: [
            { cat: 'biz_interest', amount: 90_000 },
            { cat: 'biz_loan_principal', amount: 300_000 },
          ],
        }),
      ),
    ];
    for (const t of own) expect([t.merchant, loans([t])]).toEqual([t.merchant, []]);
    // An amount that is not this instalment's, under a name that is not this loan's.
    expect(loans([row('loan_payment', -250_000, onDue({ merchant: 'CMS 출금' }))])).toEqual([
      ['2026-12-20', -390_000],
    ]);
  });

  it('two loans due the same day from one account: only the one recorded is taken out', () => {
    const other: Loan = {
      ...loan,
      id: 'loan-y',
      name: '시설자금',
      lender: '보증재단',
      principal: 20_000_000,
      remaining: 20_000_000,
    };
    const paidOther = row('loan_payment', -195_000, onDue({ merchant: '시설자금 이자' }));
    expect(loans([paidOther], [loan, other])).toEqual([['2026-12-20', -390_000]]);
  });

  it('a payment recorded a day early, or dated ahead, is not taken out a second time', () => {
    const early = row('loan_payment', -390_000, {
      date: at(2026, 11, 19, 10),
      merchant: '사업자대출',
    });
    expect(loans([early])).toEqual([]);
    // Recorded on 12/18 with the due date: it goes out on its own day, once.
    const ahead = row('loan_payment', -390_000, onDue({ merchant: '사업자대출' }));
    const f = forecast({ today: new Date(2026, 11, 18, 14), loans: [loan], tx: [ahead] });
    expect(kind(f, 'loan')).toEqual([]);
    expect(kind(f, 'booked')).toEqual([['2026-12-20', -390_000]]);
  });

  it('a part payment leaves the rest; interest and principal as two rows add up', () => {
    expect(loans([row('loan_payment', -90_000, onDue({ merchant: '사업자대출' }))])).toEqual([
      ['2026-12-20', -300_000],
    ]);
    const two = [
      row('loan_payment', -90_000, onDue({ merchant: 'CMS 출금' })),
      row('loan_principal', -300_000, onDue({ merchant: 'CMS 출금' })),
    ];
    expect(loans(two)).toEqual([]);
  });
});

// ─── R2: a card balance entered below its 할부 parts ───

describe('business card bills when the balance is below the 할부 parts still to come', () => {
  const card = (over: Partial<Account> = {}) =>
    acc({
      id: 'bc',
      name: '사업카드',
      type: 'card',
      billingDay: 14,
      billingAccountId: 'ibk',
      ...over,
    });
  const oven = (date: string, total: number, months: number) =>
    row('biz_capex', -total, { acc: 'bc', date, installment: { months } });
  const bank = acc({ id: 'ibk', balance: 10_000_000, main: true });

  it('each bill still takes its own part, as far as the balance goes', () => {
    // 12 × 100만 bought 11/20; the balance was entered as −150만.
    const f = forecast({
      accounts: [bank, card({ balance: -1_500_000 })],
      tx: [oven(at(2026, 10, 20), 12_000_000, 12)],
    });
    expect(kind(f, 'card')).toEqual([
      ['2026-12-14', -1_000_000],
      ['2027-01-14', -500_000],
    ]);
  });

  it('a bill paid early by hand is not taken out again', () => {
    const f = forecast({
      accounts: [bank, card({ balance: -11_000_000 })],
      tx: [
        oven(at(2026, 10, 20), 12_000_000, 12),
        row('transfer', -1_000_000, {
          date: at(2026, 11, 5),
          transferPairId: 'p1',
          transferTo: 'bc',
        }),
        row('transfer', 1_000_000, { acc: 'bc', date: at(2026, 11, 5), transferPairId: 'p1' }),
      ],
    });
    expect(kind(f, 'card')).toEqual([['2027-01-14', -1_000_000]]);
  });

  it('a bill moved into the next month by a weekend is followed by the next month’s', () => {
    // Pays on the 30th: 1/30/2027 is a Saturday, so that bill leaves on Monday 2/1.
    const f = forecast({
      today: new Date(2027, 0, 20, 14),
      accounts: [bank, card({ billingDay: 30, balance: -1_300_000 })],
      tx: [
        row('biz_supplies', -1_000_000, { acc: 'bc', date: at(2027, 0, 5) }),
        // After the 1/17 close: on the February bill.
        row('biz_supplies', -300_000, { acc: 'bc', date: at(2027, 0, 18) }),
      ],
    });
    expect(kind(f, 'card')).toEqual([
      ['2027-02-01', -1_000_000],
      ['2027-02-28', -300_000],
    ]);
  });
});

// ─── R4: 'VAT' only as a word ───

describe('a 세금·공과 row is 부가세 by name — VAT only as a word', () => {
  it('English words that contain "vat" are not 부가세', () => {
    for (const merchant of ['Renovation 허가', 'private', 'elevator', 'Vatican']) {
      expect([merchant, taxPaidKind({ merchant })]).toEqual([merchant, null]);
    }
    for (const merchant of [
      'VAT',
      '홈택스 VAT 2기',
      'VAT2기 확정',
      '(vat)',
      '부가세',
      '부가가치세',
    ]) {
      expect([merchant, taxPaidKind({ merchant })]).toEqual([merchant, 'vat']);
    }
  });

  it('such a row is a cost, never 부가세 paid', () => {
    const permit = row('biz_tax', -500_000, { date: at(2027, 0, 12), merchant: 'Renovation 허가' });
    expect(vatByMonth([permit]).get('2027-01')?.paid ?? 0).toBe(0);
    expect(computePnl(pnlByMonth([permit]), ['2027-01']).vatPaid).toBe(0);
  });
});

// ─── R5: 부가세 paid outside its own month ───

describe('부가세 payments are credited over a window, not one month', () => {
  it('every month belongs to one payment: the notice to the period’s end, then the return', () => {
    expect(vatNoticeMonths(vatPeriod(2027, 1))).toEqual(['2027-04', '2027-05', '2027-06']);
    expect(vatReturnMonths(vatPeriod(2027, 1))).toEqual(['2027-07', '2027-08', '2027-09']);
    expect(vatNoticeMonths(vatPeriod(2026, 2))).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(vatReturnMonths(vatPeriod(2026, 2))).toEqual(['2027-01', '2027-02', '2027-03']);
    // 간이: 예정부과 7/25, the return 1/25.
    expect(vatNoticeMonths(vatPeriod(2027, null))).toEqual([
      '2027-07',
      '2027-08',
      '2027-09',
      '2027-10',
      '2027-11',
      '2027-12',
    ]);
    expect(vatReturnMonths(vatPeriod(2027, null))).toEqual([
      '2028-01',
      '2028-02',
      '2028-03',
      '2028-04',
      '2028-05',
      '2028-06',
    ]);
  });

  it('a 예정고지 paid late in May is credited on the 1기 return', () => {
    const rows = [
      row('biz_sales_card', 22_000_000, { date: at(2027, 1, 10) }),
      row('biz_tax', -1_000_000, { date: at(2027, 4, 10), merchant: '부가세 예정고지' }),
    ];
    const est = vatFromRows(rows, vatPeriod(2027, 1));
    expect(est).toMatchObject({ net: 2_000_000, prepaid: 1_000_000, payable: 1_000_000, paid: 0 });
  });

  it('a return paid late in February counts as paid — and never as the next 예정고지', () => {
    const rows = [
      row('biz_sales_card', 22_000_000, { date: at(2026, 9, 10) }),
      row('biz_tax', -2_000_000, { date: at(2027, 1, 5), merchant: '부가세 2기 확정' }),
    ];
    expect(vatFromRows(rows, vatPeriod(2026, 2)).paid).toBe(2_000_000);
    expect(vatFromRows(rows, vatPeriod(2027, 1)).prepaid).toBe(0);
  });

  it('the cash forecast takes out only what is left on the return', () => {
    const f = forecast({
      today: new Date(2027, 4, 15, 14),
      horizonDays: 75,
      tx: [
        row('biz_sales_card', 22_000_000, { date: at(2027, 1, 10) }),
        row('biz_tax', -1_000_000, { date: at(2027, 4, 10), merchant: '부가세 예정고지' }),
      ],
    });
    // 7/25/2027 is a Sunday.
    expect(kind(f, 'vat')).toEqual([['2027-07-26', -1_000_000]]);
  });
});

// ─── 대여 in the past months' cash flow ───

describe('cash flow: the owner’s loan to the business', () => {
  it('대여 in and 상환 out are the owner’s money, not a bank loan', () => {
    const m = cashflowByMonth(
      [
        row('biz_loan_principal', 2_000_000, { id: 'loan-lend-1-loan-owner' }),
        row('biz_loan_principal', -1_000_000, { id: 'loan-repay-2-loan-owner' }),
        row('biz_loan_principal', -400_000),
      ],
      [acc({ id: 'ibk', main: true })],
      [],
    ).get('2026-11');
    expect(m).toMatchObject({ owner: 1_000_000, loans: -400_000 });
  });
});

// ─── F2: 대출 이자 under its own business category ───

describe('대출 이자 (biz_interest)', () => {
  it('is 고정비 in the P&L and never a 매입세액', () => {
    expect(FIXED_CATS.has('biz_interest')).toBe(true);
    expect(FIXED_CATS.has('loan_payment')).toBe(true);
    expect(VAT_INPUT_CATS.has('biz_interest')).toBe(false);
    const rows = [row('biz_interest', -300_000)];
    expect(computePnl(pnlByMonth(rows), ['2026-11'])).toMatchObject({
      fixed: 300_000,
      variable: 0,
      taxedCost: 0,
    });
    expect(vatByMonth(rows).size).toBe(0);
  });

  it('counts in full as 필요경비 — unlike 임대료, whose 1/11 is 매입세액', () => {
    const sales = row('biz_sales_card', 110_000_000, { date: at(2026, 5, 10) });
    const cost = (cat: string) => row(cat, -11_000_000, { date: at(2026, 5, 10) });
    expect(incomeTaxFor(2026, pnlByMonth([sales, cost('biz_interest')])).costs).toBe(11_000_000);
    expect(incomeTaxFor(2026, pnlByMonth([sales, cost('biz_rent')])).costs).toBe(10_000_000);
    expect(incomeTaxFor(2026, pnlByMonth([sales, cost('biz_interest')]), 'simplified').costs).toBe(
      11_000_000,
    );
  });

  it('is money out of operations in the cash flow, like loan_payment', () => {
    const m = cashflowByMonth(
      [row('biz_interest', -300_000), row('loan_payment', -100_000)],
      [acc({ id: 'ibk', main: true })],
      [],
    ).get('2026-11');
    expect(m).toMatchObject({ operatingOut: 400_000, loans: 0 });
  });
});

// ─── 직원: 예상 월 지출 ───

describe('an employee’s monthly cost at the profile’s 4대보험 rate', () => {
  it('uses the rate the 인건비 auto-post uses — 10% only when none is set', () => {
    expect(payrollCostOf({ socialInsuranceRate: 9 }, 3_000_000)).toBe(3_270_000);
    expect(payrollCostOf({ socialInsuranceRate: 0 }, 3_000_000)).toBe(3_000_000);
    const unset = { socialInsuranceRate: undefined as unknown as number };
    expect(payrollCostOf(unset, 3_000_000)).toBe(3_300_000);
    expect(socialInsuranceRateOf({ socialInsuranceRate: 9.5 })).toBe(9.5);
    expect(socialInsuranceRateOf(unset)).toBe(10);
  });

  it('matches what the cash forecast takes out on payday', () => {
    const staff = {
      id: 'e1',
      name: '직원',
      baseSalary: 2_500_000,
      startDate: '2026-01-01',
      active: true,
      color: '#000',
    };
    const profile = {
      autoPayroll: true,
      payrollDay: 25,
      socialInsuranceRate: 9,
      payrollPostedThrough: new Date(2026, 10, 25, 9).toISOString(),
    };
    const f = forecast({ payroll: { profile, employees: [staff] } });
    expect(kind(f, 'recurring')[0]).toEqual([
      '2026-12-25',
      -payrollCostOf(profile, staff.baseSalary),
    ]);
  });
});

// ─── C81: the wallet's 목표 note ───

describe('the wallet’s 목표 note', () => {
  const bizCash = { start: 4_200_000, mainId: 'ibk' };

  it('business: the main cash account only, on all business cash against 사업 여유비', () => {
    const main = acc({ id: 'ibk', balance: 1_000_000, target: 9_000_000 });
    expect(walletTargetOf(main, bizCash, 3_700_000)).toEqual({
      value: 4_200_000,
      target: 3_700_000,
    });
    // Another business account, even with a 목표 금액 typed on it: none.
    const other = acc({ id: 'nh', balance: 3_200_000, target: 5_000_000 });
    expect(walletTargetOf(other, bizCash, 3_700_000)).toBeNull();
    expect(walletTargetOf(main, bizCash, 0)).toBeNull();
    expect(walletTargetOf(main, undefined, 3_700_000)).toBeNull();
  });

  it('personal: the account against its own 목표 금액', () => {
    const kb = acc({ id: 'kb', scope: 'personal', balance: 2_000_000, target: 5_000_000 });
    expect(walletTargetOf(kb, bizCash, 3_700_000)).toEqual({ value: 2_000_000, target: 5_000_000 });
    expect(walletTargetOf({ ...kb, target: undefined }, bizCash, 3_700_000)).toBeNull();
  });

  it('measures what the business home measures: business cash now, rows dated later left out', () => {
    const accounts = [
      acc({ id: 'ibk', balance: 1_000_000, main: true }),
      acc({ id: 'nh', name: '농협 사업자', balance: 3_200_000 }),
      acc({ id: 'yu', name: '노란우산 공제', balance: 600_000 }),
    ];
    const tx = [row('biz_rent', -500_000, { date: at(2026, 11, 20) })];
    const cash = businessCashNow(accounts, [], tx, today);
    expect(cash.start).toBe(4_700_000);
    expect(walletTargetOf(accounts[0], cash, 3_700_000)).toEqual({
      value: 4_700_000,
      target: 3_700_000,
    });
    expect(forecast({ accounts, tx }).start).toBe(cash.start);
  });
});
