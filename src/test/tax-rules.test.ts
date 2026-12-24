import { describe, expect, it } from 'vitest';
import { forecastBusiness } from '@/lib/biz-forecast';
import { incomeTaxFor, pnlByMonth } from '@/lib/biz-pnl';
import { equipmentValue } from '@/lib/net-worth';
import type { Account, RecurringItem, Transaction } from '@/lib/types';
import { deemedInput, earlyRefund, vatByMonth, vatFromRows, vatPeriod } from '@/lib/vat';

const at = (y: number, m: number, d: number) => new Date(y, m, d, 12).toISOString();

let n = 0;
const row = (cat: string, amount: number, over: Partial<Transaction> = {}): Transaction => ({
  id: `tr${n++}`,
  date: at(2026, 9, 10),
  amount,
  cat,
  merchant: 'x',
  acc: 'ibk',
  scope: 'business',
  ...over,
});

const ibk: Account = {
  id: 'ibk',
  name: '기업은행',
  bank: '',
  type: 'bank',
  balance: 10_000_000,
  color: '#000',
  scope: 'business',
  main: true,
};

const forecast = (over: Partial<Parameters<typeof forecastBusiness>[0]> = {}) =>
  forecastBusiness({
    accounts: [ibk],
    recurring: [],
    loans: [],
    tx: [],
    today: new Date(2026, 11, 9, 14),
    buffer: 0,
    ...over,
  });

describe('종소세 and 의제매입세액', () => {
  it('takes the 의제매입세액 each half credits off the 원재료 cost', () => {
    const rows = [row('biz_sales_sub', 33_000_000), row('biz_purchase', -11_000_000)];
    expect(deemedInput(33_000_000, 11_000_000)).toEqual({ base: 11_000_000, tax: 423_077 });
    expect(incomeTaxFor(2026, pnlByMonth(rows)).costs).toBe(10_576_923);
    // Within the 한도, as on the return: half of 1,000만 supply value.
    const few = [row('biz_sales_sub', 11_000_000), row('biz_purchase', -8_000_000)];
    const est = vatFromRows(few, vatPeriod(2026, 2));
    expect(est.deemedBase).toBe(5_000_000);
    expect(incomeTaxFor(2026, pnlByMonth(few)).costs).toBe(8_000_000 - est.deemed);
  });

  it('charges 설비 of the running year up to this month', () => {
    const months = pnlByMonth([row('biz_capex', -6_600_000, { date: at(2026, 0, 5) })]);
    const june = new Date(2026, 5, 10);
    expect(incomeTaxFor(2026, months, 'general', june).depreciation).toBe(600_000);
    expect(incomeTaxFor(2026, months, 'general').depreciation).toBe(1_200_000);
    expect(incomeTaxFor(2026, months, 'general', new Date(2027, 1, 1)).depreciation).toBe(
      1_200_000,
    );
  });
});

describe('charges in a foreign currency', () => {
  it('carry no Korean VAT: no 매입세액, and the whole amount is a cost', () => {
    const usd = row('biz_cloud', -110_000, { fxAmount: 80, fxCurrency: 'USD' });
    const won = row('biz_cloud', -110_000);
    expect(vatFromRows([usd], vatPeriod(2026, 2)).input).toBe(0);
    expect(vatFromRows([won], vatPeriod(2026, 2)).input).toBe(10_000);
    expect(incomeTaxFor(2026, pnlByMonth([usd])).costs).toBe(110_000);
    expect(incomeTaxFor(2026, pnlByMonth([won])).costs).toBe(100_000);
  });
});

describe('설비 book value', () => {
  it('leaves out the 부가세 a 일반과세자 gets back', () => {
    const months = pnlByMonth([row('biz_capex', -6_600_000, { date: at(2026, 0, 5) })]);
    const dec = new Date(2026, 11, 9);
    expect(equipmentValue(months, dec, 'general')).toBe(4_800_000);
    expect(equipmentValue(months, dec, 'simplified')).toBe(5_280_000);
  });
});

describe('조기환급', () => {
  const oven = row('biz_capex', -5_500_000, { date: at(2026, 9, 21) });
  const second = vatPeriod(2026, 2);

  it('only while the claim can still be made, for a month that ends in a refund', () => {
    const months = vatByMonth([oven, row('biz_sales_sub', 1_100_000)]);
    expect(earlyRefund(months, second, new Date(2026, 9, 28))).toMatchObject({
      months: ['2026-10'],
      amount: 400_000,
    });
    // 10월's window closed on 11/25; 10–11월 can be claimed until 12/25.
    const later = earlyRefund(months, second, new Date(2026, 11, 9));
    expect(later?.months).toEqual(['2026-10', '2026-11']);
    expect(later?.due.getMonth()).toBe(11);
    // After that it is the return's.
    expect(earlyRefund(months, second, new Date(2026, 11, 28))).toBeNull();
  });

  it('not for a month that owes tax', () => {
    const months = vatByMonth([oven, row('biz_sales_sub', 11_000_000)]);
    expect(earlyRefund(months, second, new Date(2026, 9, 28))).toBeNull();
  });
});

describe('the business cash forecast', () => {
  const rent: RecurringItem = {
    id: 'rent',
    name: '작업장 월세',
    amount: 500_000,
    day: 10,
    cat: 'biz_rent',
    acc: 'ibk',
    scope: 'business',
    active: true,
  } as unknown as RecurringItem;

  it('a 정기결제 recorded ahead goes out once', () => {
    const plain = forecast({ recurring: [rent] });
    expect(plain.events.map((e) => [e.date, e.amount])).toEqual([
      ['2026-12-10', -500_000],
      ['2027-01-10', -500_000],
    ]);
    const ahead = row('biz_rent', -500_000, { date: at(2027, 0, 11), merchant: '예약이체' });
    const f = forecast({
      recurring: [rent],
      tx: [ahead],
      accounts: [{ ...ibk, balance: 9_500_000 }],
    });
    expect(f.start).toBe(10_000_000);
    expect(f.events.filter((e) => e.cat === 'biz_rent').map((e) => [e.date, e.kind])).toEqual([
      ['2026-12-10', 'recurring'],
      ['2027-01-11', 'booked'],
    ]);
    // Another cost of the same kind and size elsewhere in the month is its own.
    const other = row('biz_rent', -500_000, { date: at(2026, 11, 28), merchant: '창고' });
    expect(
      forecast({ recurring: [rent], tx: [other] }).events.filter((e) => e.cat === 'biz_rent'),
    ).toHaveLength(3);
  });

  it('takes 종합소득세 out on 5/31, less what was paid of it', () => {
    const april = new Date(2027, 3, 15, 14);
    const sales = row('biz_sales_sub', 33_000_000);
    const due = incomeTaxFor(2026, pnlByMonth([sales])).total;
    const tax = (tx: Transaction[]) =>
      forecast({ today: april, tx })
        .events.filter((e) => e.name === '종합소득세')
        .map((e) => [e.date, e.amount]);
    expect(due).toBeGreaterThan(0);
    expect(tax([sales])).toEqual([['2027-05-31', -due]]);
    const mid = row('biz_tax', -600_000, { date: at(2026, 10, 27), merchant: '종소세 중간예납' });
    expect(tax([sales, mid])).toEqual([['2027-05-31', -(due - 600_000)]]);
  });

  it('and the 중간예납 on 11/30 when half is 50만 or more', () => {
    const nov = new Date(2027, 10, 2, 14);
    const named = (amount: number) =>
      forecast({ today: nov, tx: [row('biz_sales_sub', amount)] }).events.filter(
        (e) => e.name === '종소세 중간예납',
      );
    const big = named(55_000_000);
    expect(big.map((e) => e.date)).toEqual(['2027-11-30']);
    expect(big[0].amount).toBe(
      -Math.floor(incomeTaxFor(2026, pnlByMonth([row('biz_sales_sub', 55_000_000)])).tax / 2),
    );
    expect(named(16_500_000)).toEqual([]);
  });
});
