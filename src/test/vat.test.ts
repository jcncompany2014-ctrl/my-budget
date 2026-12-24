import { describe, expect, it } from 'vitest';
import { vatPrepaidFor } from '@/lib/business-profile';
import { KEYS } from '@/lib/storage-keys';
import { estimateVAT, readTaxpayerType } from '@/lib/taxpayer';
import type { Transaction } from '@/lib/types';
import {
  dDay,
  estimateVat,
  nextBusinessDay,
  shiftVatPeriod,
  taxCalendar,
  upcomingVatPeriod,
  VAT_INPUT_CATS,
  VAT_OUTPUT_CATS,
  vatByMonth,
  vatFromRows,
  vatNoticeFor,
  vatPeriod,
  vatPeriodOf,
} from '@/lib/vat';

let n = 0;
const row = (cat: string, amount: number, over: Partial<Transaction> = {}): Transaction => ({
  id: `v${n++}`,
  date: new Date(2026, 9, 10, 12).toISOString(),
  amount,
  cat,
  merchant: 'x',
  acc: 'biz',
  scope: 'business',
  ...over,
});

const key = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

describe('과세기간', () => {
  it('1기 is January–June due 7/25, 2기 July–December due 1/25 the year after', () => {
    expect(vatPeriodOf(new Date(2026, 5, 30, 23, 59)).key).toBe('2026-1');
    expect(vatPeriodOf(new Date(2026, 6, 1, 0, 0)).key).toBe('2026-2');
    const second = vatPeriod(2026, 2);
    expect(second.months).toEqual([
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
    ]);
    // 2027-01-25 is a Monday.
    expect(key(second.due)).toBe('2027-01-25');
    expect(second.label).toBe('2026년 2기');
  });

  it('a due date on a weekend moves to the Monday after', () => {
    // 2026-07-25 is a Saturday, 2027-07-25 a Sunday.
    expect(key(vatPeriod(2026, 1).due)).toBe('2026-07-27');
    expect(key(vatPeriod(2027, 1).due)).toBe('2027-07-26');
    expect(key(nextBusinessDay(new Date(2026, 11, 9)))).toBe('2026-12-09');
  });

  it('the return due next is last period’s until its due date has passed', () => {
    expect(upcomingVatPeriod(new Date(2026, 11, 9)).key).toBe('2026-2');
    expect(upcomingVatPeriod(new Date(2027, 0, 10)).key).toBe('2026-2');
    expect(upcomingVatPeriod(new Date(2027, 0, 26)).key).toBe('2027-1');
    // Up to the rolled due date (Monday 7/27) 1기 is still the one due.
    expect(upcomingVatPeriod(new Date(2026, 6, 27)).key).toBe('2026-1');
    expect(shiftVatPeriod(vatPeriod(2026, 2), 1).key).toBe('2027-1');
    expect(shiftVatPeriod(vatPeriod(2026, 1), -1).key).toBe('2025-2');
  });

  it('간이과세자 have one period a year, due 1/25', () => {
    const p = vatPeriodOf(new Date(2026, 3, 1), 'simplified');
    expect(p.key).toBe('2026');
    expect(p.months).toHaveLength(12);
    expect(key(p.due)).toBe('2027-01-25');
  });
});

describe('부가세 estimate', () => {
  const period = vatPeriod(2026, 2);

  it('is signed: 설비 bought with little revenue is a refund', () => {
    const est = vatFromRows(
      [
        row('biz_sales_sub', 1_100_000),
        row('biz_capex', -7_700_000),
        row('biz_packaging', -1_100_000),
      ],
      period,
    );
    expect(est.output).toBe(100_000);
    expect(est.input).toBe(800_000);
    expect(est.net).toBe(-700_000);
    expect(est.payable).toBe(-700_000);
    expect(est.capexRows).toBe(1);
  });

  it('counts only deductible purchases, and refunds lower what they came from', () => {
    for (const c of ['biz_meal', 'biz_insurance', 'biz_payroll', 'biz_tax', 'loan_payment']) {
      expect(VAT_INPUT_CATS.has(c)).toBe(false);
    }
    for (const c of ['biz_deposit', 'biz_owner_draw', 'biz_transfer', 'biz_capital', 'biz_nonop']) {
      expect(VAT_INPUT_CATS.has(c) || VAT_OUTPUT_CATS.has(c)).toBe(false);
    }
    const est = vatFromRows(
      [
        row('biz_sales_card', 2_200_000),
        row('biz_sales_card', -220_000), // a refunded order
        row('biz_purchase', -1_100_000),
        row('biz_purchase', 110_000), // supplier refund
        row('biz_meal', -550_000),
        row('biz_payroll', -3_000_000),
        row('loan_payment', -390_000),
        row('biz_deposit', -10_000_000),
        row('biz_capital', 15_000_000),
        row('biz_nonop', 30_000),
        row('biz_owner_draw', -500_000, { transferPairId: 'p1' }),
        row('biz_fee', -33_000),
        row('biz_cloud', -22_000),
      ],
      period,
    );
    expect(est.sales).toBe(1_980_000);
    // 원재료 are 면세: 의제매입 on them, not 1/11 (the supplier refund lowers them).
    expect(est.purchases).toBe(33_000 + 22_000);
    expect(est.raw).toBe(1_100_000 - 110_000);
    expect(est.output).toBe(180_000);
    expect(est.input).toBe(Math.round(55_000 / 11));
  });

  it('counts 대납 rows on a personal card, and nothing outside the period or ledger', () => {
    const est = vatFromRows(
      [
        row('biz_purchase', -110_000, { acc: 'my-card', reimburse: 'due' }),
        row('biz_purchase', -110_000, { date: new Date(2026, 5, 30, 12).toISOString() }),
        row('food', -110_000, { scope: 'personal' }),
      ],
      period,
    );
    // 원재료: counted as 면세 원재료 for a 일반과세자.
    expect(est.raw).toBe(110_000);
  });

  it('subtracts 예정고지 already paid', () => {
    const est = vatFromRows([row('biz_sales_sub', 11_000_000)], period, { prepaid: 300_000 });
    expect(est.net).toBe(1_000_000);
    expect(est.payable).toBe(700_000);
  });

  it('간이과세자 never get a refund and pay nothing under the yearly threshold', () => {
    const year = vatPeriodOf(new Date(2026, 0, 1), 'simplified');
    const small = vatFromRows(
      [row('biz_sales_sub', 10_000_000), row('biz_capex', -7_700_000)],
      year,
      {
        taxpayer: 'simplified',
      },
    );
    expect(small.exempt).toBe(true);
    expect(small.payable).toBe(0);
    const big = estimateVat(vatByMonth([row('biz_sales_sub', 60_000_000)]), year, {
      taxpayer: 'simplified',
    });
    expect(big.exempt).toBe(false);
    expect(big.payable).toBe(1_200_000);
  });
});

describe('과세 유형 and 예정고지 stores', () => {
  it('the floored helper agrees with the signed estimate', () => {
    expect(estimateVAT(1_100_000, 8_800_000, 'general')).toBe(0);
    expect(estimateVAT(11_000_000, 1_100_000, 'general')).toBe(900_000);
    expect(estimateVAT(10_000_000, 2_000_000, 'simplified')).toBe(200_000 - 10_000);
  });

  it('reads the stored type, falling back to 일반 for anything unknown', () => {
    expect(readTaxpayerType()).toBe('general');
    window.localStorage.setItem(KEYS.taxpayerType, JSON.stringify('simplified'));
    expect(readTaxpayerType()).toBe('simplified');
    window.localStorage.setItem(KEYS.taxpayerType, JSON.stringify('taxFree'));
    expect(readTaxpayerType()).toBe('general');
  });

  it('예정고지 is kept per period and only positive numbers count', () => {
    const p = { vatPrepaid: { '2026-2': 300_000, '2026-1': -5, '2025-2': Number.NaN } };
    expect(vatPrepaidFor(p, '2026-2')).toBe(300_000);
    expect(vatPrepaidFor(p, '2026-1')).toBe(0);
    expect(vatPrepaidFor(p, '2025-2')).toBe(0);
    expect(vatPrepaidFor({}, '2026-2')).toBe(0);
    // A garbled stored value never turns the estimate into NaN.
    expect(
      vatFromRows([row('biz_sales_sub', 1_100_000)], vatPeriod(2026, 2), {
        prepaid: 'x' as unknown as number,
      }).payable,
    ).toBe(100_000);
  });
});

describe('세무 일정', () => {
  it('rolls weekends, shows today as D-day and payroll filings only with employees', () => {
    // 2026-05-31 is a Sunday: 종합소득세 is due Monday 6/1.
    const mayEnd = taxCalendar(new Date(2026, 4, 20));
    const income = mayEnd.find((d) => d.id === 'income');
    expect(income && key(income.date)).toBe('2026-06-01');
    expect(mayEnd.some((d) => d.kind === 'payroll')).toBe(false);

    const onTheDay = taxCalendar(new Date(2027, 0, 25), { employees: true });
    expect(onTheDay[0]).toMatchObject({ id: 'vat-2', daysUntil: 0 });
    expect(dDay(onTheDay[0].daysUntil)).toBe('D-day');
    expect(onTheDay.some((d) => d.id === 'withholding')).toBe(true);
    // 반기 — the next of 1/31 and 7/31.
    const statement = onTheDay.find((d) => d.id === 'simple-statement');
    expect(statement && key(statement.date)).toBe('2027-02-01'); // 1/31 is a Sunday
  });

  it('간이과세자 file once a year', () => {
    const list = taxCalendar(new Date(2026, 11, 9), { taxpayer: 'simplified' });
    expect(list.some((d) => d.id === 'vat-simple')).toBe(true);
    expect(list.some((d) => d.id === 'vat-1' || d.id === 'vat-2')).toBe(false);
  });
});

describe('카드매출 세액공제', () => {
  const first = vatPeriod(2026, 1);
  const second = vatPeriod(2026, 2);
  const inMonth = (m: number, y = 2026) => ({ date: new Date(y, m, 10, 12).toISOString() });
  const on = { cardCredit: true };

  it('takes 1.3% of card and market sales off the tax, only when switched on', () => {
    const rows = [
      row('biz_sales_sub', 11_000_000),
      row('biz_sales_card', -1_000_000), // a refunded order
      row('biz_sales_market', 1_000_000),
      row('biz_sales_xfer', 11_000_000), // by transfer: not a card sale
    ];
    expect(vatFromRows(rows, second)).toMatchObject({ cardCredit: 0, net: 2_000_000 });
    expect(vatFromRows(rows, second, on)).toMatchObject({
      card: 11_000_000,
      cardCredit: 143_000,
      net: 1_857_000,
      payable: 1_857_000,
    });
  });

  it('never turns the tax into a refund', () => {
    const small = [row('biz_sales_card', 11_000_000), row('biz_packaging', -10_450_000)];
    expect(vatFromRows(small, second, on)).toMatchObject({ cardCredit: 50_000, net: 0 });
    const refund = [row('biz_sales_card', 1_100_000), row('biz_capex', -7_700_000)];
    expect(vatFromRows(refund, second, on)).toMatchObject({ cardCredit: 0, net: -600_000 });
  });

  it('stops at 1,000만 a year: 2기 gets what 1기 left', () => {
    const rows = [
      row('biz_sales_card', 600_000_000, inMonth(2)),
      row('biz_sales_card', 400_000_000, inMonth(9)),
    ];
    expect(vatFromRows(rows, first, on).cardCredit).toBe(7_800_000);
    expect(vatFromRows(rows, second, on).cardCredit).toBe(2_200_000);
  });

  it('is gone after a year above 10억, and smaller from 2028', () => {
    const big = [
      row('biz_sales_xfer', 1_200_000_000, inMonth(3, 2025)),
      row('biz_sales_card', 11_000_000),
    ];
    expect(vatFromRows(big, second, on).cardCredit).toBe(0);
    const later = [row('biz_sales_card', 11_000_000, inMonth(9, 2028))];
    expect(vatFromRows(later, vatPeriod(2028, 2), on).cardCredit).toBe(110_000);
  });

  it('간이: off the year’s tax, and nothing to take off when exempt', () => {
    const year = vatPeriod(2026, null);
    const opts = { taxpayer: 'simplified' as const, cardCredit: true };
    expect(vatFromRows([row('biz_sales_card', 60_000_000)], year, opts)).toMatchObject({
      cardCredit: 780_000,
      net: 420_000,
    });
    expect(vatFromRows([row('biz_sales_card', 40_000_000)], year, opts)).toMatchObject({
      cardCredit: 0,
      net: 0,
    });
  });

  it('lowers the 예정고지 that follows', () => {
    const months = vatByMonth([row('biz_sales_card', 44_000_000, inMonth(2))]);
    expect(vatNoticeFor(months, second)).toBe(2_000_000);
    expect(vatNoticeFor(months, second, 'general', true)).toBe(1_714_000);
  });
});
