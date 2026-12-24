import { describe, expect, it } from 'vitest';
import { businessCashNow, forecastBusiness } from '@/lib/biz-forecast';
import { incomeTaxFor, outsideRows, pnlByMonth } from '@/lib/biz-pnl';
import { cardFeeOf } from '@/lib/business-profile';
import type { Account, Employee, Loan, Transaction } from '@/lib/types';
import { estimateVat, vatByMonth, vatFromRows, vatOf, vatPeriod } from '@/lib/vat';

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
  id: `fb${n++}`,
  date: at(2026, 10, 10),
  amount,
  cat,
  merchant: 'x',
  acc: 'ibk',
  scope: 'business',
  ...over,
});

const today = new Date(2026, 11, 9, 14); // 12/9
const BUFFER = 3_700_000;

const forecast = (over: Partial<Parameters<typeof forecastBusiness>[0]> = {}) =>
  forecastBusiness({
    accounts: [acc({ id: 'ibk', name: '기업은행', balance: 10_000_000, main: true })],
    recurring: [],
    loans: [],
    tx: [],
    today,
    buffer: BUFFER,
    ...over,
  });

const kind = (f: ReturnType<typeof forecast>, k: string) =>
  f.events.filter((e) => e.kind === k).map((e) => [e.date, e.amount]);

// ─── C07 · C42: 할부 on a business card ───

describe('business card 할부 in the cash forecast', () => {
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

  it('books one part on each bill, not every part left on the bill after next', () => {
    const bank = acc({ id: 'ibk', balance: 10_000_000, main: true });
    const f = forecast({
      accounts: [bank, card({ balance: -12_000_000 })],
      tx: [oven(at(2026, 10, 20), 12_000_000, 12)],
    });
    expect(kind(f, 'card')).toEqual([
      ['2026-12-14', -1_000_000],
      ['2027-01-14', -1_000_000],
    ]);
    expect(f.min.balance).toBe(8_000_000);
    expect(f.firstBelowBuffer).toBeUndefined();
  });

  it('puts what was charged after the close on the next bill, with that month’s part', () => {
    const f = forecast({
      accounts: [
        acc({ id: 'ibk', balance: 10_000_000, main: true }),
        card({ balance: -12_300_000 }),
      ],
      tx: [
        oven(at(2026, 10, 20), 12_000_000, 12),
        row('biz_supplies', -300_000, { acc: 'bc', date: at(2026, 11, 3) }),
      ],
    });
    expect(kind(f, 'card')).toEqual([
      ['2026-12-14', -1_000_000],
      ['2027-01-14', -1_300_000],
    ]);
  });

  it('a 할부 bought after the close starts on the bill after next', () => {
    const f = forecast({
      accounts: [acc({ id: 'ibk', balance: 8_000_000, main: true }), card({ balance: -6_000_000 })],
      tx: [oven(at(2026, 11, 3), 6_000_000, 6)],
    });
    expect(kind(f, 'card')).toEqual([['2027-01-14', -1_000_000]]);
    // C42: 1,200만 on 12개월 bought 12/1 with 800만 in the bank.
    const g = forecast({
      accounts: [
        acc({ id: 'ibk', balance: 8_000_000, main: true }),
        card({ balance: -12_000_000 }),
      ],
      tx: [oven(at(2026, 11, 1), 12_000_000, 12)],
    });
    expect(kind(g, 'card')).toEqual([['2027-01-14', -1_000_000]]);
    expect(g.firstBelowZero).toBeUndefined();
    expect(g.firstBelowBuffer).toBeUndefined();
  });

  it('after a bill is paid, the next two bills still take one part each', () => {
    const f = forecast({
      today: new Date(2026, 11, 20, 14),
      accounts: [
        acc({ id: 'ibk', balance: 9_000_000, main: true }),
        card({
          balance: -11_000_000,
          billingPostedThrough: new Date(2026, 11, 14, 9).toISOString(),
        }),
      ],
      tx: [oven(at(2026, 10, 20), 12_000_000, 12)],
    });
    expect(kind(f, 'card')).toEqual([
      ['2027-01-14', -1_000_000],
      ['2027-02-14', -1_000_000],
    ]);
  });
});

// ─── C37: a business loan without a rate ───

describe('business loans without terms', () => {
  const bankLoan: Loan = {
    id: 'loan-bank',
    name: '사업자대출',
    emoji: '',
    scope: 'business',
    lender: '은행',
    principal: 30_000_000,
    remaining: 30_000_000,
    rate: 0,
    termMonths: 60,
    startDate: '2026-10-20',
    dueDate: '2031-10-20',
    color: '#000',
    paymentDay: 20,
    paymentEveryMonths: 3,
    paymentAnchor: '2027-01-20',
    graceUntil: '2028-10-20',
  };
  const owner: Loan = {
    ...bankLoan,
    id: 'loan-owner',
    name: '대표 차입금',
    lender: '대표',
    rate: 0,
    ownerLoan: true,
  };

  // A rate of 0 is entered — an interest-free loan (fx2-engine2, loans.termsMissing).
  it('a rate not entered is listed as left out; a 0% loan in grace books no 0원 payment', () => {
    const f = forecast({ loans: [{ ...bankLoan, rate: Number.NaN }, owner] });
    expect(f.events).toEqual([]);
    expect(f.unknown.map((l) => l.id)).toEqual(['loan-bank']);
    const free = forecast({ loans: [bankLoan, owner] });
    expect(free.events).toEqual([]);
    expect(free.unknown).toEqual([]);
    // With the rate the same loan is booked: a quarter's interest.
    const g = forecast({ loans: [{ ...bankLoan, rate: 4 }, owner] });
    expect(g.unknown).toEqual([]);
    expect(kind(g, 'loan')).toEqual([['2027-01-20', -300_000]]);
  });

  it('a manual payment recorded on the due day is not taken out a second time', () => {
    const loan = { ...bankLoan, rate: 4, paymentAnchor: '2026-12-20' };
    const dueDay = new Date(2026, 11, 20, 14);
    expect(kind(forecast({ today: dueDay, loans: [loan] }), 'loan')).toEqual([
      ['2026-12-20', -300_000],
    ]);
    const paid = forecast({
      today: dueDay,
      loans: [loan],
      tx: [row('loan_payment', -300_000, { date: at(2026, 11, 20, 10), merchant: '은행' })],
    });
    expect(kind(paid, 'loan')).toEqual([]);
  });
});

// ─── CONT1: 자동 인건비 ───

describe('auto payroll in the cash forecast', () => {
  const staff: Employee = {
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
    socialInsuranceRate: 10,
    payrollPostedThrough: new Date(2026, 11, 1, 8).toISOString(),
  };
  const bank = acc({ id: 'ibk', name: '기업은행', balance: 6_000_000, main: true });

  it('takes out what the payroll generator will post on each payday', () => {
    const f = forecast({ accounts: [bank], payroll: { profile, employees: [staff] } });
    expect(f.events).toEqual([
      expect.objectContaining({
        date: '2026-12-25',
        amount: -2_750_000,
        name: '인건비',
        kind: 'recurring',
        cat: 'biz_payroll',
      }),
      expect.objectContaining({ date: '2027-01-25', amount: -2_750_000 }),
    ]);
    expect(f.firstBelowBuffer).toEqual({
      date: '2026-12-25',
      balance: 3_250_000,
      cause: '인건비',
    });
  });

  it('nothing when auto payroll is off, the payday is posted, or nobody is hired yet', () => {
    expect(
      forecast({
        accounts: [bank],
        payroll: { profile: { ...profile, autoPayroll: false }, employees: [staff] },
      }).events,
    ).toEqual([]);
    const posted = forecast({
      accounts: [bank],
      payroll: {
        profile: { ...profile, payrollPostedThrough: new Date(2026, 11, 25, 9, 5).toISOString() },
        employees: [staff],
      },
      today: new Date(2026, 11, 25, 14),
    });
    expect(posted.events.map((e) => e.date)).toEqual(['2027-01-25']);
    expect(
      forecast({
        accounts: [bank],
        payroll: { profile, employees: [{ ...staff, startDate: '2027-02-01' }] },
      }).events,
    ).toEqual([]);
    expect(
      forecast({
        accounts: [bank],
        payroll: { profile, employees: [{ ...staff, active: false }] },
      }).events,
    ).toEqual([]);
  });

  it('before the generator first runs, the coming paydays still count', () => {
    const fresh = { autoPayroll: true, payrollDay: 25, socialInsuranceRate: 10 };
    const f = forecast({ accounts: [bank], payroll: { profile: fresh, employees: [staff] } });
    expect(f.events.map((e) => e.date)).toEqual(['2026-12-25', '2027-01-25']);
  });
});

// ─── C77: 부가세 already paid ───

describe('부가세 paid before its due date', () => {
  const sales = row('biz_sales_card', 66_000_000, { date: at(2026, 10, 10) });
  const paid = (amount: number) =>
    row('biz_tax', -amount, { date: at(2027, 0, 12), merchant: '홈택스 부가세 2기' });
  const bank = acc({ id: 'ibk', balance: 4_000_000, main: true });
  const jan13 = new Date(2027, 0, 13, 14);

  it('is not taken out again on the due date', () => {
    const f = forecast({ accounts: [bank], tx: [sales, paid(6_000_000)], today: jan13 });
    expect(kind(f, 'tax')).toEqual([]);
    expect(f.min.balance).toBe(4_000_000);
    const est = estimateVat(vatByMonth([sales, paid(6_000_000)]), vatPeriod(2026, 2));
    expect(est.payable).toBe(6_000_000);
    expect(est.paid).toBe(6_000_000);
  });

  it('a part paid leaves the rest', () => {
    const f = forecast({ accounts: [bank], tx: [sales, paid(4_000_000)], today: jan13 });
    expect(kind(f, 'tax')).toEqual([['2027-01-25', -2_000_000]]);
  });

  it('a payment of another tax is not the 부가세', () => {
    const other = row('biz_tax', -6_000_000, { date: at(2027, 0, 12), merchant: '지방세' });
    const f = forecast({ accounts: [bank], tx: [sales, other], today: jan13 });
    expect(kind(f, 'tax')).toEqual([['2027-01-25', -6_000_000]]);
  });
});

// ─── B10: 의제매입세액 · 종소세 on supply value · 예정고지 ───

describe('부가세 with 면세 원재료 (일반과세자)', () => {
  const period = vatPeriod(2026, 2);

  it('원재료 give 의제매입세액 at 4/104 instead of 1/11; taxed purchases stay at 1/11', () => {
    const est = vatFromRows(
      [
        row('biz_sales_sub', 11_000_000),
        row('biz_purchase', -5_000_000),
        row('biz_packaging', -1_100_000),
      ],
      period,
    );
    expect(est.output).toBe(1_000_000);
    expect(est.purchases).toBe(1_100_000);
    expect(est.input).toBe(100_000);
    expect(est.raw).toBe(5_000_000);
    expect(est.deemedBase).toBe(5_000_000);
    expect(est.deemed).toBe(Math.round((5_000_000 * 4) / 104));
    expect(est.net).toBe(1_000_000 - 100_000 - est.deemed);
  });

  it('caps 원재료 at half the period’s 과세표준, 40% above 2억', () => {
    const small = vatFromRows(
      [row('biz_sales_sub', 1_100_000), row('biz_purchase', -3_000_000)],
      period,
    );
    expect(small.deemedBase).toBe(500_000);
    expect(small.deemed).toBe(Math.round((500_000 * 4) / 104));
    const big = vatFromRows(
      [row('biz_sales_sub', 330_000_000), row('biz_purchase', -200_000_000)],
      period,
    );
    expect(big.deemedBase).toBe(120_000_000);
    // No sales, no 의제매입.
    expect(vatFromRows([row('biz_purchase', -3_000_000)], period).deemed).toBe(0);
  });

  it('간이과세자 and periods without 원재료 keep their figures', () => {
    const rows = [
      row('biz_sales_sub', 11_000_000),
      row('biz_purchase', -5_000_000),
      row('biz_packaging', -1_100_000),
    ];
    const simple = vatFromRows(rows, vatPeriod(2026, null), { taxpayer: 'simplified' });
    // 0.5% of taxed purchases only: 면세 원재료 come with a 계산서, not a 세금계산서.
    expect(simple.purchases).toBe(1_100_000);
    expect(simple.input).toBe(Math.round(1_100_000 * 0.005));
    expect(simple.deemed).toBe(0);
    const plain = vatFromRows(
      [row('biz_sales_sub', 11_000_000), row('biz_capex', -2_200_000)],
      period,
    );
    expect(plain.net).toBe(1_000_000 - 200_000);
    expect(plain.deemed).toBe(0);
  });

  it('deposits, loans, the owner, taxes and wages are never 공제 매입', () => {
    const est = vatFromRows(
      [
        row('biz_sales_sub', 1_100_000),
        row('biz_deposit', -10_000_000),
        row('biz_loan_principal', -1_000_000),
        row('loan_payment', -300_000),
        row('biz_owner_draw', -500_000, { transferPairId: 'o1' }),
        row('biz_transfer', -300_000, { transferPairId: 'settle-1' }),
        row('biz_tax', -1_000_000, { merchant: '부가세' }),
        row('biz_tax', -200_000, { merchant: '종합소득세' }),
        row('biz_payroll', -2_750_000),
        row('biz_insurance', -250_000),
      ],
      period,
    );
    expect(est.purchases).toBe(0);
    expect(est.raw).toBe(0);
    expect(est.input).toBe(0);
  });
});

describe('종합소득세 for an 일반과세자', () => {
  const rows = [
    row('biz_sales_sub', 44_000_000),
    row('biz_purchase', -10_000_000),
    row('biz_packaging', -2_200_000),
    row('biz_payroll', -3_000_000),
    row('loan_payment', -300_000),
    row('biz_tax', -500_000, { merchant: '종합소득세' }),
    row('biz_tax', -50_000, { merchant: 'x', memo: '지방소득세' }),
    row('biz_tax', -1_000_000, { merchant: '홈택스 부가세' }),
    row('biz_tax', -30_000, { merchant: '면허세' }),
  ];

  it('counts sales and taxed costs without their VAT, 원재료 less 의제매입, never 소득세', () => {
    const t = incomeTaxFor(2026, pnlByMonth(rows), 'general');
    expect(t.revenue).toBe(44_000_000 - vatOf(44_000_000));
    // 원재료 10,000,000 + 포장재 2,000,000 + 인건비 3,000,000 + 이자 300,000 + 면허세 30,000.
    // less the 의제매입세액 on the 원재료 (4/104).
    expect(t.costs).toBe(15_330_000 - Math.round((10_000_000 * 4) / 104));
  });

  it('간이과세자 keep gross figures, still without 소득세', () => {
    const t = incomeTaxFor(2026, pnlByMonth(rows), 'simplified');
    expect(t.revenue).toBe(44_000_000);
    expect(t.costs).toBe(10_000_000 + 2_200_000 + 3_000_000 + 300_000 + 1_000_000 + 30_000);
  });

  it('설비 is depreciated on its supply value', () => {
    const months = pnlByMonth([row('biz_capex', -6_600_000, { date: at(2026, 0, 5) })]);
    expect(incomeTaxFor(2026, months, 'general').depreciation).toBe(1_200_000);
    expect(incomeTaxFor(2026, months, 'simplified').depreciation).toBe(1_320_000);
  });
});

describe('부가세 예정고지 in the forecast', () => {
  const march = new Date(2027, 2, 10, 14);
  const sales = (amount: number) => row('biz_sales_sub', amount, { date: at(2026, 10, 3) });

  it('half of the last period’s tax on 4/25 (rolled), when it is 50만 or more', () => {
    const f = forecast({ today: march, tx: [sales(22_000_000)] });
    expect(f.events).toEqual([
      expect.objectContaining({
        date: '2027-04-26',
        amount: -1_000_000,
        kind: 'tax',
        name: '부가세 예정고지',
      }),
    ]);
    expect(kind(forecast({ today: march, tx: [sales(5_500_000)] }), 'tax')).toEqual([]);
    expect(
      kind(forecast({ today: march, tx: [sales(22_000_000)], taxpayer: 'simplified' }), 'tax'),
    ).toEqual([]);
  });

  it('the amount typed from the notice goes out until it is paid; the 확정 takes off what was paid', () => {
    expect(
      kind(
        forecast({ today: march, tx: [sales(22_000_000)], vatPrepaid: { '2027-1': 1_100_000 } }),
        'tax',
      ),
    ).toEqual([['2027-04-26', -1_100_000]]);
    const notice = row('biz_tax', -1_000_000, {
      date: at(2027, 3, 2),
      merchant: '부가세 예정고지',
    });
    expect(
      forecast({ today: new Date(2027, 3, 5, 14), tx: [sales(22_000_000), notice] })
        .events.map((e) => e.name)
        .filter((name) => name.startsWith('부가세')),
    ).toEqual([]);
    const est = estimateVat(
      vatByMonth([row('biz_sales_sub', 33_000_000, { date: at(2027, 1, 3) }), notice]),
      vatPeriod(2027, 1),
    );
    expect(est.prepaid).toBe(1_000_000);
    expect(est.payable).toBe(2_000_000);
  });
});

// ─── C80: 영업이익 밖 rows say which way the money went ───

describe('rows outside 영업이익', () => {
  it('a returned deposit reads as 회수, not as one paid', () => {
    expect(outsideRows({ capex: 0, deposit: -10_000_000, capital: 0, nonop: 0 })).toEqual([
      { label: '보증금 회수', value: -10_000_000 },
    ]);
    expect(
      outsideRows({
        capex: 7_000_000,
        deposit: 10_000_000,
        capital: 15_000_000,
        nonop: 25_000,
      }).map((r) => r.label),
    ).toEqual(['설비 투자', '보증금 지급', '투자·출자금', '환급·이자']);
    expect(
      outsideRows({ capex: -700_000, deposit: 0, capital: -1, nonop: -5 }).map((r) => r.label),
    ).toEqual(['설비 환불·매각', '출자금 반환', '환급·이자 취소']);
  });
});

// ─── C81: one 사업 여유비, measured one way ───

describe('business cash now', () => {
  it('is all business cash less rows dated later — the same figure the forecast starts from', () => {
    const accounts = [
      acc({ id: 'ibk', balance: 2_600_000, main: true }),
      acc({ id: 'nh', balance: 2_000_000 }),
      acc({ id: 'yu', name: '노란우산 공제', balance: 600_000 }),
      acc({ id: 'kb', scope: 'personal', balance: 9_000_000 }),
    ];
    const tx = [row('biz_rent', -500_000, { date: at(2026, 11, 30) })];
    const now = businessCashNow(accounts, [], tx, today);
    expect(now.start).toBe(5_100_000);
    expect(now.mainId).toBe('ibk');
    expect(now.start).toBe(forecast({ accounts, tx }).start);
  });
});

// ─── wf3: 카드 수수료 on 정기구독 sales too ───

describe('card fee', () => {
  it('applies to 카드 and 정기구독 sales only', () => {
    expect(cardFeeOf({ cardFeeRate: 1.7 }, 'biz_sales_card', 100_000)).toBe(1_700);
    expect(cardFeeOf({ cardFeeRate: 1.7 }, 'biz_sales_sub', 100_000)).toBe(1_700);
    expect(cardFeeOf({ cardFeeRate: 1.7 }, 'biz_sales_market', 100_000)).toBe(0);
    expect(cardFeeOf({ cardFeeRate: 0 }, 'biz_sales_card', 100_000)).toBe(0);
  });
});
