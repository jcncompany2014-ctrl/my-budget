import { describe, expect, it } from 'vitest';
import {
  computePnl,
  depreciationIn,
  drawShare,
  incomeTaxFor,
  incomeTaxOn,
  monthKeys,
  pnlByMonth,
  quarterKeys,
  umbrellaPaidIn,
} from '@/lib/biz-pnl';
import type { Transaction } from '@/lib/types';
import { vatOf } from '@/lib/vat';

let n = 0;
const tx = (cat: string, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
  id: `t${n++}`,
  date: new Date(2026, 10, 10, 12).toISOString(),
  amount,
  cat,
  merchant: 'x',
  acc: 'biz',
  scope: 'business',
  ...extra,
});

const NOV = ['2026-11'];
const pnl = (rows: Transaction[], keys = NOV) => computePnl(pnlByMonth(rows), keys);

describe('computePnl', () => {
  it('builds the statement from recorded rows only', () => {
    const p = pnl([
      tx('biz_sales_card', 10_000_000),
      tx('biz_purchase', -4_000_000),
      tx('biz_rent', -1_000_000),
      tx('biz_payroll', -2_200_000),
      tx('loan_payment', -130_000),
      tx('biz_marketing', -500_000),
      tx('biz_etc', -170_000),
    ]);
    expect(p).toMatchObject({
      revenue: 10_000_000,
      cogs: 4_000_000,
      gross: 6_000_000,
      fixed: 3_330_000,
      variable: 670_000,
      operating: 2_000_000,
    });
    // (고정비) ÷ (1 − 변동비율): 3,330,000 ÷ (5,330,000 / 10,000,000)
    expect(p.breakEven).toBe(Math.round(3_330_000 / 0.533));
    expect(p.byCategory[0]).toEqual(['biz_payroll', 2_200_000]);
  });

  it('leaves out transfers, owner draws, capital and loan principal', () => {
    const p = pnl([
      tx('biz_sales_cash', 1_000_000),
      tx('biz_transfer', -300_000, { transferPairId: 'a' }),
      tx('biz_owner_draw', -500_000, { transferPairId: 'b' }),
      tx('biz_capital', 3_150_000, { transferPairId: 'c' }),
      tx('biz_loan_principal', -400_000),
    ]);
    expect(p).toMatchObject({ revenue: 1_000_000, fixed: 0, variable: 0, operating: 1_000_000 });
    expect(p.capital).toBe(3_150_000);
    expect(p.ownerDraw).toBe(500_000);
  });

  it('keeps 설비, 보증금, 투자금 and 환급·이자 out of 영업이익 and shows them beside it', () => {
    const p = pnl([
      tx('biz_sales_sub', 300_000),
      tx('biz_capex', -7_000_000),
      tx('biz_deposit', -10_000_000, { transferPairId: 'd' }),
      tx('biz_transfer', 10_000_000, { transferPairId: 'd', acc: 'deposit' }),
      tx('biz_capital', 15_000_000),
      tx('biz_nonop', 25_000),
    ]);
    expect(p).toMatchObject({
      revenue: 300_000,
      operating: 300_000,
      capex: 7_000_000,
      deposit: 10_000_000,
      capital: 15_000_000,
      nonop: 25_000,
    });
  });

  it('splits revenue into 정기구독 · 단건 · 스마트스토어 · 계좌/기타', () => {
    const p = pnl([
      tx('biz_sales_sub', 200_000),
      tx('biz_sales_card', 100_000),
      tx('biz_sales_market', 50_000),
      tx('biz_sales_xfer', 30_000),
      tx('biz_other', 20_000),
      tx('biz_sales_app', 10_000),
      tx('biz_sales_sub', -20_000), // a cancelled subscription refunded
    ]);
    expect(p.sales).toEqual({ sub: 180_000, card: 100_000, market: 50_000, other: 60_000 });
    expect(p.revenue).toBe(390_000);
  });

  it('counts packaging as 매출원가 and anything a 정기결제 posted as 고정비', () => {
    const p = pnl([
      tx('biz_packaging', -600_000),
      tx('biz_cloud', -50_000),
      tx('biz_utility', -120_000),
      tx('biz_marketing', -90_000, { recurring: true }),
      tx('biz_marketing', -10_000),
    ]);
    expect(p.cogs).toBe(600_000);
    expect(p.fixed).toBe(260_000);
    expect(p.variable).toBe(10_000);
    expect(p.fixedItems).toEqual([
      ['biz_utility', 120_000],
      ['biz_marketing', 90_000],
      ['biz_cloud', 50_000],
    ]);
  });

  it('a refund lowers the cost it came from; other months are ignored', () => {
    const p = pnl([
      tx('biz_supplies', -200_000),
      tx('biz_supplies', 50_000),
      tx('biz_supplies', -999_999, { date: new Date(2026, 9, 31, 23).toISOString() }),
    ]);
    expect(p.variable).toBe(150_000);
    expect(p.breakEven).toBeNull();
  });

  it('counts 사업 대납 paid with a personal card as a business cost; settlements are not draws', () => {
    const p = pnl([
      tx('biz_etc', -120_000, { acc: 'my-card', reimburse: 'due' }),
      tx('biz_owner_draw', -120_000, { transferPairId: 'settle-x1' }),
      tx('food', -9_000, { scope: 'personal' }),
    ]);
    expect(p.variable).toBe(120_000);
    expect(p.ownerDraw).toBe(0);
  });

  it('sums whole months for a quarter, and is computed once per ledger array', () => {
    const rows = [
      tx('biz_sales_card', 100_000, { date: new Date(2026, 9, 2, 12).toISOString() }),
      tx('biz_sales_card', 200_000),
      tx('biz_sales_card', 400_000, { date: new Date(2026, 11, 31, 22).toISOString() }),
    ];
    expect(pnlByMonth(rows)).toBe(pnlByMonth(rows));
    expect(quarterKeys(new Date(2026, 10, 15))).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(computePnl(pnlByMonth(rows), quarterKeys(new Date(2026, 10, 15))).revenue).toBe(700_000);
    expect(monthKeys(new Date(2027, 1, 3), 3)).toEqual(['2026-12', '2027-01', '2027-02']);
  });

  it('대표 인출 as a share of 영업이익, or nothing when there is no profit', () => {
    expect(drawShare(500_000, 2_000_000)).toBe(25);
    expect(drawShare(500_000, -100_000)).toBeNull();
  });
});

describe('종합소득세 estimate', () => {
  it('spreads 설비 over five years from the month it was bought', () => {
    const months = pnlByMonth([
      tx('biz_capex', -6_000_000, { date: new Date(2026, 9, 15, 12).toISOString() }),
    ]);
    // October–December 2026: 3 of 60 months.
    expect(depreciationIn(2026, months)).toBe(300_000);
    expect(depreciationIn(2027, months)).toBe(1_200_000);
    // The last 9 months fall in 2031.
    expect(depreciationIn(2031, months)).toBe(900_000);
    expect(depreciationIn(2032, months)).toBe(0);
  });

  it('taxes revenue less costs, depreciation and the basic deduction', () => {
    const months = pnlByMonth([
      tx('biz_sales_sub', 40_000_000, { date: new Date(2026, 2, 1, 12).toISOString() }),
      tx('biz_purchase', -10_000_000, { date: new Date(2026, 2, 1, 12).toISOString() }),
      tx('biz_capex', -6_000_000, { date: new Date(2026, 0, 5, 12).toISOString() }),
      tx('biz_deposit', -10_000_000, { date: new Date(2026, 0, 5, 12).toISOString() }),
      tx('biz_capital', 30_000_000, { date: new Date(2026, 0, 5, 12).toISOString() }),
    ]);
    // 간이과세자 count what was paid.
    const simple = incomeTaxFor(2026, months, 'simplified');
    expect(simple).toMatchObject({
      revenue: 40_000_000,
      costs: 10_000_000,
      depreciation: 1_200_000,
      income: 28_800_000,
      loss: 0,
      taxable: 27_300_000,
    });
    expect(simple.tax).toBe(incomeTaxOn(27_300_000));
    expect(simple.tax).toBe(Math.round(27_300_000 * 0.15 - 1_260_000));
    expect(simple.local).toBe(Math.round(simple.tax * 0.1));
    // 일반과세자 (the default): 매출 and 설비 without their 1/11, 면세 원재료 less
    // the 의제매입세액 the 부가세 return credits on them.
    const t = incomeTaxFor(2026, months);
    const revenue = 40_000_000 - vatOf(40_000_000);
    const depreciation = 1_200_000 - vatOf(1_200_000);
    const costs = 10_000_000 - Math.round((10_000_000 * 4) / 104);
    const income = revenue - costs - depreciation;
    expect(t).toMatchObject({
      revenue,
      costs,
      depreciation,
      income,
      loss: 0,
      taxable: income - 1_500_000,
    });
    expect(t.tax).toBe(incomeTaxOn(income - 1_500_000));
  });

  it('노란우산: what landed in its account this year, else payments that name it', () => {
    const accounts = [
      { id: 'yu', name: '노란우산 공제', bank: '중소기업중앙회' },
      { id: 'ibk', name: '기업은행' },
    ];
    const rows = [
      tx('biz_transfer', 50_000, { acc: 'yu', transferPairId: 'a' }),
      tx('biz_transfer', 50_000, { acc: 'yu', transferPairId: 'b' }),
      tx('biz_transfer', 50_000, {
        acc: 'yu',
        transferPairId: 'c',
        date: new Date(2025, 11, 1, 12).toISOString(),
      }),
      tx('biz_transfer', -50_000, { acc: 'ibk', transferPairId: 'a' }),
    ];
    expect(umbrellaPaidIn(rows, accounts, 2026)).toBe(100_000);
    expect(
      umbrellaPaidIn([tx('biz_etc', -50_000, { merchant: '노란우산공제' })], [accounts[1]], 2026),
    ).toBe(50_000);
    expect(umbrellaPaidIn([tx('biz_etc', -50_000)], [accounts[1]], 2026)).toBeNull();
  });

  it('a year that lost money is a 결손금 with nothing to pay', () => {
    const months = pnlByMonth([tx('biz_sales_sub', 1_000_000), tx('biz_rent', -12_000_000)]);
    expect(incomeTaxFor(2026, months, 'simplified').income).toBe(-11_000_000);
    // 일반과세자: both without their 1/11.
    const t = incomeTaxFor(2026, months);
    expect(t.income).toBe(-10_000_000);
    expect(t.loss).toBe(10_000_000);
    expect(t.taxable).toBe(0);
    expect(t.total).toBe(0);
  });
});
