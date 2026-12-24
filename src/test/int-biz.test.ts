import { describe, expect, it } from 'vitest';
import { hasCategoryIcon } from '@/components/icons/CategoryIcon';
import { cashflowByMonth, forecastBusiness } from '@/lib/biz-forecast';
import { computePnl, FIXED_CATS, incomeTaxFor, incomeTaxOn, pnlByMonth } from '@/lib/biz-pnl';
import { CATEGORIES, isRevenueCategory, REVENUE_CATS } from '@/lib/categories';
import { spendByCategory } from '@/lib/flow';
import { isExpense, isIncome, isPersonalInflow, isSpendingCategory } from '@/lib/format';
import { ledgerIndex, monthAgg } from '@/lib/ledger-index';
import type { Account, Loan, RecurringItem, Transaction } from '@/lib/types';
import {
  taxCalendar,
  VAT_INPUT_CATS,
  VAT_OUTPUT_CATS,
  vatFromRows,
  vatOf,
  vatPeriod,
} from '@/lib/vat';

const key = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

let n = 0;
const row = (cat: string, amount: number, over: Partial<Transaction> = {}): Transaction => ({
  id: `ib${n++}`,
  date: new Date(2026, 10, 10, 12).toISOString(),
  amount,
  cat,
  merchant: 'x',
  acc: 'ibk',
  scope: 'business',
  ...over,
});

const ALL_SALES = [
  'biz_sales_sub',
  'biz_sales_card',
  'biz_sales_cash',
  'biz_sales_market',
  'biz_sales_xfer',
  'biz_sales_app',
  'biz_other',
];

describe('categories', () => {
  it('every category has its own icon', () => {
    const missing = Object.keys(CATEGORIES).filter((id) => !hasCategoryIcon(id));
    expect(missing).toEqual([]);
  });

  it('매출 is every revenue category, hidden ones included — never 투자금 or 환급·이자', () => {
    expect([...REVENUE_CATS].sort()).toEqual([...ALL_SALES].sort());
    expect(CATEGORIES.biz_sales_cash.hidden).toBe(true);
    expect(isRevenueCategory('biz_capital')).toBe(false);
    expect(isRevenueCategory('biz_nonop')).toBe(false);
    expect(isRevenueCategory('owner_pay')).toBe(false);
    expect(isRevenueCategory('salary')).toBe(false);
    // 부가세 매출세액 uses the same list.
    expect([...VAT_OUTPUT_CATS].sort()).toEqual([...REVENUE_CATS].sort());
    // Any business income category is 매출, 투자금 or 환급·이자 — nothing in between.
    for (const c of Object.values(CATEGORIES)) {
      if (c.scope !== 'business' || c.kind !== 'income') continue;
      expect(REVENUE_CATS.has(c.id) || c.id === 'biz_capital' || c.id === 'biz_nonop').toBe(true);
    }
  });

  it('names are unique within a ledger, so a CSV export reads back to the same category', () => {
    const seen = new Set<string>();
    for (const c of Object.values(CATEGORIES)) {
      const k = `${c.scope}:${c.name}`;
      expect(seen.has(k)).toBe(false);
      seen.add(k);
    }
  });

  it('a business category is exactly one whose id starts with biz_ (isPersonalInflow relies on it)', () => {
    for (const c of Object.values(CATEGORIES)) {
      expect([c.id, c.scope === 'business']).toEqual([c.id, c.id.startsWith('biz_')]);
    }
  });

  // A new business category has to be placed on purpose: in the P&L and for 부가세.
  const COSTS = Object.values(CATEGORIES)
    .filter((c) => c.scope === 'business' && c.kind !== 'income')
    .map((c) => c.id);

  it('every business cost category has one place in the P&L', () => {
    expect(COSTS).toHaveLength(22);
    const p = computePnl(pnlByMonth(COSTS.map((c) => row(c, -100_000))), ['2026-11']);
    // 대출 이자 (biz_interest) is 고정비 once the P&L lists it with the others.
    const interest = FIXED_CATS.has('biz_interest') ? 100_000 : 0;
    expect(p).toMatchObject({
      revenue: 0,
      cogs: 200_000, // 원재료 · 포장재
      fixed: 500_000 + interest, // 임대료 · 인건비 · 관리비 · 통신·클라우드 · 보험
      variable: 1_000_000 - interest,
      capex: 100_000,
      deposit: 100_000,
      ownerDraw: 100_000,
      // 이체 and 대출 원금 are in none of them.
    });
  });

  it('every business cost category is either a 매입세액 공제 or plainly not', () => {
    const NO_CREDIT = [
      'biz_payroll',
      'biz_meal',
      'biz_travel',
      'biz_insurance',
      'biz_tax',
      'biz_deposit',
      'biz_transfer',
      'biz_owner_draw',
      'biz_loan_principal',
      // Interest carries no VAT.
      'biz_interest',
    ];
    for (const id of COSTS)
      expect([id, VAT_INPUT_CATS.has(id)]).toEqual([id, !NO_CREDIT.includes(id)]);
    for (const id of VAT_INPUT_CATS) expect(COSTS).toContain(id);
    expect(VAT_INPUT_CATS.has('loan_payment')).toBe(false);
  });
});

describe('format: what counts as spending and income', () => {
  it('투자금, 환급·이자, 설비, 보증금 and transfers are neither spending nor income', () => {
    for (const cat of [
      'biz_capital',
      'biz_nonop',
      'biz_capex',
      'biz_deposit',
      'owner_pay',
      'biz_owner_draw',
    ]) {
      expect(isSpendingCategory(cat)).toBe(false);
      expect(isIncome({ amount: 1_000, cat })).toBe(false);
      expect(isExpense({ amount: -1_000, cat })).toBe(false);
    }
    expect(isIncome({ amount: 1_000, cat: 'biz_sales_market' })).toBe(true);
    expect(isExpense({ amount: -1_000, cat: 'biz_purchase' })).toBe(true);
    expect(spendByCategory([row('biz_capex', -7_000_000), row('biz_rent', -1_000_000)])).toEqual(
      new Map([['biz_rent', 1_000_000]]),
    );
  });

  it('대표 보수 is personal money in; a 대납 정산 and business categories never are', () => {
    expect(isPersonalInflow({ amount: 500_000, cat: 'owner_pay', transferPairId: 'xfer-1' })).toBe(
      true,
    );
    expect(
      isPersonalInflow({ amount: 500_000, cat: 'owner_pay', transferPairId: 'settle-1-b' }),
    ).toBe(false);
    expect(isPersonalInflow({ amount: 3_000_000, cat: 'salary' })).toBe(true);
    for (const cat of ['biz_sales_sub', 'biz_other', 'biz_capital', 'biz_nonop', 'biz_etc']) {
      expect(isPersonalInflow({ amount: 100_000, cat })).toBe(false);
    }
  });

  it('personal figures leave the business ledger out, 대납 on a personal card included', () => {
    const rows = [
      row('salary', 3_000_000, { scope: 'personal', acc: 'kb' }),
      row('owner_pay', 1_000_000, { scope: 'personal', acc: 'kb', transferPairId: 'xfer-9' }),
      row('owner_pay', 120_000, { scope: 'personal', acc: 'kb', transferPairId: 'settle-9' }),
      row('food', -9_000, { scope: 'personal', acc: 'kb' }),
      row('biz_etc', -120_000, { acc: 'kb-card', reimburse: 'due' }),
      row('biz_sales_sub', 900_000),
      row('biz_capital', 15_000_000),
      row('biz_nonop', 30_000),
      row('biz_capex', -7_000_000),
    ];
    const idx = ledgerIndex(rows);
    const mine = monthAgg(idx, 'personal', '2026-11');
    expect(mine).toMatchObject({ inflow: 4_000_000, expense: 9_000 });
    const biz = monthAgg(idx, 'business', '2026-11');
    expect(biz).toMatchObject({ inflow: 900_000, expense: 120_000 });
  });
});

describe('손익 and 종합소득세', () => {
  it('counts every revenue category as 매출 and keeps 설비 · 보증금 out of costs', () => {
    const p = computePnl(
      pnlByMonth([
        ...ALL_SALES.map((c) => row(c, 100_000)),
        row('biz_capital', 15_000_000),
        row('biz_nonop', 20_000),
        // A personal income category on a business row is money in, not a sale.
        row('interest', 5_000),
        row('biz_capex', -7_000_000),
        row('biz_deposit', -10_000_000),
        row('biz_rent', -300_000),
      ]),
      ['2026-11'],
    );
    expect(p.revenue).toBe(700_000);
    expect(p.sales).toEqual({ sub: 100_000, card: 100_000, market: 100_000, other: 400_000 });
    expect(p).toMatchObject({
      capital: 15_000_000,
      nonop: 25_000,
      capex: 7_000_000,
      deposit: 10_000_000,
      fixed: 300_000,
      variable: 0,
      operating: 400_000,
    });
  });

  it('종합소득세 takes 정기구독 and 스마트스토어 매출 into 총수입금액', () => {
    const at = (m: number) => new Date(2026, m, 15, 12).toISOString();
    const t = incomeTaxFor(
      2026,
      pnlByMonth([
        row('biz_sales_sub', 24_000_000, { date: at(3) }),
        row('biz_sales_market', 12_000_000, { date: at(8) }),
        row('biz_sales_card', 4_000_000, { date: at(10) }),
        row('biz_capital', 30_000_000, { date: at(0) }),
        row('biz_nonop', 100_000, { date: at(5) }),
        row('biz_purchase', -10_000_000, { date: at(4) }),
        // Next year's sales are not this year's income.
        row('biz_sales_sub', 9_000_000, { date: new Date(2027, 0, 5, 12).toISOString() }),
      ]),
    );
    // 일반과세자: 총수입 without the 1/11 in the sales; 면세 원재료 less 의제매입세액.
    const costs = 10_000_000 - Math.round((10_000_000 * 4) / 104);
    const revenue = 40_000_000 - vatOf(40_000_000);
    expect(t.revenue).toBe(revenue);
    expect(t.costs).toBe(costs);
    expect(t.income).toBe(revenue - costs);
    expect(t.taxable).toBe(revenue - costs - 1_500_000);
    expect(t.tax).toBe(incomeTaxOn(revenue - costs - 1_500_000));
  });

  it('부가세: hidden legacy sales are 매출, 투자금 · 환급 never; a refund is negative', () => {
    const est = vatFromRows(
      [
        row('biz_sales_cash', 550_000),
        row('biz_sales_app', 550_000),
        row('biz_capital', 15_000_000),
        row('biz_nonop', 110_000),
        row('biz_capex', -5_500_000),
      ],
      vatPeriod(2026, 2),
    );
    expect(est.sales).toBe(1_100_000);
    expect(est.output).toBe(100_000);
    expect(est.input).toBe(500_000);
    expect(est.payable).toBe(-400_000);
  });
});

describe('세무 일정 (일반과세자)', () => {
  const today = new Date(2026, 11, 9, 10);

  it('확정 1/25 · 7/25 and 예정고지 4/25 · 10/25, weekends rolled to Monday', () => {
    const list = taxCalendar(today, { taxpayer: 'general' });
    const at = (id: string) => {
      const d = list.find((x) => x.id === id);
      return d ? key(d.date) : null;
    };
    expect(at('vat-2')).toBe('2027-01-25');
    expect(at('vat-1')).toBe('2027-07-26'); // 7/25 is a Sunday
    expect(at('vat-pre')).toBe('2027-04-26'); // 4/25 is a Sunday
    expect(at('income')).toBe('2027-05-31');
    expect(at('vat-simple')).toBeNull();
    // Each period knows its 예정고지 date.
    expect(key(vatPeriod(2026, 1).notice)).toBe('2026-04-27'); // Saturday → Monday
    expect(key(vatPeriod(2026, 2).notice)).toBe('2026-10-26'); // Sunday → Monday
    expect(key(vatPeriod(2026, null).notice)).toBe('2026-07-27'); // 간이 예정부과
  });

  it('원천세 only with an employee: tomorrow, 12/10', () => {
    expect(taxCalendar(today).some((d) => d.kind === 'payroll')).toBe(false);
    const withStaff = taxCalendar(today, { employees: true });
    expect(withStaff[0]).toMatchObject({ id: 'withholding', daysUntil: 1 });
  });
});

// ─── 사업 현금 예측 ───

const acc = (over: Partial<Account> & { id: string }): Account => ({
  name: over.id,
  bank: '',
  type: 'bank',
  balance: 0,
  color: '#000',
  scope: 'business',
  ...over,
});
const today = new Date(2026, 11, 9, 14);
const on = (m: number, d: number) =>
  new Date(2026 + Math.floor(m / 12), m % 12, d, 12).toISOString();
const ownerLoan: Loan = {
  id: 'loan-owner',
  name: '대표 차입금',
  emoji: '',
  scope: 'business',
  lender: '대표',
  principal: 3_150_000,
  remaining: 3_150_000,
  rate: 0,
  termMonths: 0,
  startDate: '2026-10-01',
  dueDate: '2027-10-01',
  color: '#000',
};
const lent = acc({ id: 'lend', name: '사업자 대여금', type: 'receivable', scope: 'personal' });

const forecast = (over: Partial<Parameters<typeof forecastBusiness>[0]> = {}) =>
  forecastBusiness({
    accounts: [acc({ id: 'ibk', balance: 5_000_000, main: true })],
    recurring: [],
    loans: [],
    tx: [],
    today,
    buffer: 3_700_000,
    ...over,
  });

describe('사업 현금 예측: 투자금 and rows recorded ahead', () => {
  it('never assumes an investment — not as a 정기결제, not when assumed inflows are on', () => {
    const angel = {
      id: 'angel',
      name: '엔젤 투자',
      emoji: '',
      day: 15,
      amount: 30_000_000,
      cat: 'biz_capital',
      scope: 'business',
      everyMonths: 12,
      month: 1,
    } as RecurringItem;
    const f = forecast({ recurring: [angel], includeAssumed: true });
    expect(f.events).toEqual([]);
    expect(f.min.balance).toBe(5_000_000);
  });

  it('an investment recorded with a later date is not cash until that day — and not counted on it', () => {
    // Saving the row already moved the balance: 5,000,000 + 30,000,000.
    const rows = [
      row('biz_capital', 30_000_000, {
        date: on(12, 15),
        transferPairId: 'inv',
        transferTo: 'kb',
      }),
      row('transfer', -30_000_000, {
        date: on(12, 15),
        acc: 'kb',
        scope: 'personal',
        transferPairId: 'inv',
        transferTo: 'ibk',
      }),
    ];
    const accounts = [acc({ id: 'ibk', balance: 35_000_000, main: true })];
    for (const includeAssumed of [false, true]) {
      const f = forecast({ accounts, tx: rows, includeAssumed });
      expect(f.start).toBe(5_000_000);
      expect(f.pendingIn).toBe(30_000_000);
      expect(f.events).toEqual([]);
      expect(f.points.at(-1)?.balance).toBe(5_000_000);
    }
  });

  it('a payment recorded ahead leaves on its own day; a move between business accounts is nothing', () => {
    const accounts = [
      acc({ id: 'ibk', balance: 4_000_000 - 300_000, main: true }),
      acc({ id: 'nh', balance: 1_000_000 + 300_000 }),
    ];
    const rows = [
      row('biz_rent', -1_000_000, { date: on(11, 20), merchant: '임대료' }),
      row('biz_transfer', -300_000, { date: on(11, 22), transferPairId: 'mv' }),
      row('biz_transfer', 300_000, { date: on(11, 22), acc: 'nh', transferPairId: 'mv' }),
      // Paid today: already in the bank.
      row('biz_cloud', -50_000, { date: new Date(2026, 11, 9, 8).toISOString() }),
    ];
    const f = forecast({ accounts, tx: rows });
    expect(f.start).toBe(6_000_000);
    expect(f.events).toEqual([
      expect.objectContaining({ date: '2026-12-20', amount: -1_000_000, kind: 'booked' }),
    ]);
    expect(f.points.find((p) => p.date === '2026-12-20')?.balance).toBe(5_000_000);
    expect(f.pendingIn).toBe(0);
  });

  it('a sale recorded ahead counts only when assumed inflows are on', () => {
    const accounts = [acc({ id: 'ibk', balance: 5_500_000, main: true })];
    const sale = [row('biz_sales_market', 500_000, { date: on(11, 28) })];
    expect(forecast({ accounts, tx: sale })).toMatchObject({
      start: 5_000_000,
      pendingIn: 500_000,
    });
    const assumed = forecast({ accounts, tx: sale, includeAssumed: true });
    expect(assumed.events.filter((e) => e.amount > 0)).toEqual([
      expect.objectContaining({ date: '2026-12-28', amount: 500_000, kind: 'income' }),
    ]);
    // Its 부가세 is owed either way.
    expect(forecast({ accounts, tx: sale }).events).toEqual([
      expect.objectContaining({ date: '2027-01-25', amount: -45_455, kind: 'tax' }),
    ]);
  });
});

describe('사업 현금 예측: what the business owes its owner', () => {
  const rows = [
    row('biz_etc', -120_000, { acc: 'kb-card', reimburse: 'due' }),
    row('biz_transfer', -80_000, { acc: 'kb-card', reimburse: 'due' }), // 빚으로만 남긴 대납
    row('biz_etc', -50_000, { acc: 'kb-card', reimburse: 'done' }),
  ];

  it('대납 and 대표 차입금 are a debt beside the cash, never part of it', () => {
    const f = forecast({
      tx: rows,
      loans: [ownerLoan],
      accounts: [
        acc({ id: 'ibk', balance: 5_000_000, main: true }),
        { ...lent, balance: 3_150_000 },
      ],
    });
    expect(f.owed).toEqual({ reimburse: 200_000, loan: 3_150_000, total: 3_350_000 });
    expect(f.start).toBe(5_000_000);
    expect(f.events).toEqual([]);
  });

  it('counts its own 대표 차입금, as 자산 does; with none registered, the 대여금', () => {
    const cash = acc({ id: 'ibk', balance: 1, main: true });
    // Never both: the loan mirrors the 대여금.
    const both = forecast({
      loans: [{ ...ownerLoan, remaining: 2_000_000 }],
      accounts: [cash, { ...lent, balance: 3_150_000 }],
    });
    expect(both.owed.loan).toBe(2_000_000);
    const mirror = forecast({ loans: [], accounts: [cash, { ...lent, balance: 3_150_000 }] });
    expect(mirror.owed.loan).toBe(3_150_000);
    const loanOnly = forecast({ tx: rows, loans: [ownerLoan], accounts: [cash] });
    expect(loanOnly.owed).toEqual({ reimburse: 200_000, loan: 3_150_000, total: 3_350_000 });
    expect(forecast({ accounts: [cash] }).owed).toEqual({ reimburse: 0, loan: 0, total: 0 });
  });

  it('paying back the owner’s loan is money to the owner in the cash flow, not a bank loan', () => {
    const m = cashflowByMonth(
      [
        row('biz_loan_principal', -1_000_000, { id: 'loan-repay-1-loan-owner' }),
        row('biz_loan_principal', -400_000),
      ],
      [acc({ id: 'ibk', main: true })],
      [],
    ).get('2026-11');
    expect(m).toMatchObject({ owner: -1_000_000, loans: -400_000 });
  });
});
