import { CATEGORIES, isRevenueCategory } from '@/lib/categories';
import { localDayKey } from '@/lib/dates';
import { expandByCategory, isSpendingCategory } from '@/lib/format';
import type { TaxpayerType } from '@/lib/taxpayer';
import type { Transaction } from '@/lib/types';
import { deemedInput, RAW_MATERIAL_CATS, taxPaidKind, VAT_INPUT_CATS, vatOf } from '@/lib/vat';

/**
 * Profit and loss of the business ledger, from recorded rows only.
 *
 * One pass over the ledger builds a bucket per month (cached per transactions
 * array, like the ledger index); a statement for a month, a quarter or a year
 * is the sum of its buckets.
 *
 * - Revenue is sales: every category in REVENUE_CATS, hidden legacy ones
 *   included. 투자·출자금, 환급·이자 and 보증금 are money in, not sales — and
 *   so is a personal income category on a business row (환급, 이자 …).
 * - 설비 (biz_capex) is an asset bought: outside 영업이익 (shown on its own),
 *   inside 부가세 매입. 보증금 comes back when the lease ends: never a cost.
 * - Transfers, 대표 인출, 대출 원금 are neither income nor cost.
 * - Wages count when they are posted (the 인건비 auto-post does that), never
 *   from an estimate on top.
 * - A refund lowers the cost (or the sale) it came from.
 * - 사업 대납 rows (a business cost paid with a personal card) are business rows.
 */

/** 매출원가 — what goes into the product. */
export const COGS_CATS: ReadonlySet<string> = new Set(['biz_purchase', 'biz_packaging']);

/**
 * 고정비 — owed whatever the month's sales; a row posted by a 정기결제 is fixed
 * too. 대출 이자: 'biz_interest', and 'loan_payment' on rows from before it.
 */
export const FIXED_CATS: ReadonlySet<string> = new Set([
  'biz_rent',
  'biz_utility',
  'biz_cloud',
  'biz_payroll',
  'biz_insurance',
  'loan_payment',
  'biz_interest',
]);

export type SalesGroup = 'sub' | 'card' | 'market' | 'other';

export const SALES_GROUPS: SalesGroup[] = ['sub', 'card', 'market', 'other'];

export const SALES_GROUP_LABEL: Record<SalesGroup, string> = {
  sub: '정기구독',
  card: '단건',
  market: '스마트스토어',
  other: '계좌/기타',
};

const GROUP_OF: Record<string, SalesGroup> = {
  biz_sales_sub: 'sub',
  biz_sales_card: 'card',
  biz_sales_market: 'market',
};

export type PnlMonth = {
  revenue: number;
  sales: Record<SalesGroup, number>;
  cogs: number;
  fixed: number;
  variable: number;
  /** Costs by category (매출원가 excluded). */
  byCat: Map<string, number>;
  /** The fixed part of each category. */
  fixedByCat: Map<string, number>;
  /** 설비 투자 (outside 영업이익). */
  capex: number;
  /** 보증금 paid out, net of what came back. */
  deposit: number;
  /** 투자·출자금 in. */
  capital: number;
  /** 환급·이자 in. */
  nonop: number;
  /** 대표 인출·보수 — not counting 대납 정산, which pays back a debt. */
  ownerDraw: number;
  /** 원재료 (면세) inside `cogs`. */
  raw: number;
  /**
   * Costs with 1/11 VAT in them (포장재 · 택배 · 임대료 …): a 일반과세자 counts
   * them without it. Not a charge in a foreign currency — there is none in it.
   */
  taxedCost: number;
  /** 종합소득세 · 지방소득세 paid, inside `variable` — never 필요경비. */
  incomeTaxPaid: number;
  /** 부가세 paid, inside `variable`. */
  vatPaid: number;
};

const emptyMonth = (): PnlMonth => ({
  revenue: 0,
  sales: { sub: 0, card: 0, market: 0, other: 0 },
  cogs: 0,
  fixed: 0,
  variable: 0,
  byCat: new Map(),
  fixedByCat: new Map(),
  capex: 0,
  deposit: 0,
  capital: 0,
  nonop: 0,
  ownerDraw: 0,
  raw: 0,
  taxedCost: 0,
  incomeTaxPaid: 0,
  vatPaid: 0,
});

const add = (map: Map<string, number>, key: string, v: number) =>
  map.set(key, (map.get(key) ?? 0) + v);

const cache = new WeakMap<readonly Transaction[], Map<string, PnlMonth>>();

/** Month buckets ('YYYY-MM') of the business ledger. Pass the store's full array. */
export function pnlByMonth(tx: readonly Transaction[]): Map<string, PnlMonth> {
  const hit = cache.get(tx);
  if (hit) return hit;
  const out = new Map<string, PnlMonth>();
  const bucket = (t: Transaction) => {
    const key = localDayKey(t.date).slice(0, 7);
    let m = out.get(key);
    if (!m) {
      m = emptyMonth();
      out.set(key, m);
    }
    return m;
  };

  for (const t of tx) {
    if ((t.scope ?? 'personal') !== 'business') continue;

    // Money that is not this month's result: counted beside the statement.
    if (t.cat === 'biz_owner_draw' && t.amount < 0) {
      if (!t.transferPairId?.startsWith('settle-')) bucket(t).ownerDraw -= t.amount;
      continue;
    }
    if (t.cat === 'biz_capital') {
      bucket(t).capital += t.amount;
      continue;
    }
    if (t.transferPairId) {
      if (t.cat === 'biz_deposit') bucket(t).deposit -= t.amount;
      continue;
    }

    // 채무만: a debt, whatever splits the row still carries.
    if (t.cat === 'biz_transfer') continue;

    for (const part of expandByCategory(t)) {
      const cat = part.cat;
      if (cat === 'biz_capex') {
        bucket(t).capex -= part.amount;
        continue;
      }
      if (cat === 'biz_deposit') {
        bucket(t).deposit -= part.amount;
        continue;
      }
      if (cat === 'biz_nonop') {
        bucket(t).nonop += part.amount;
        continue;
      }
      if (!isSpendingCategory(cat)) continue;
      const m = bucket(t);
      if (isRevenueCategory(cat)) {
        m.revenue += part.amount;
        m.sales[GROUP_OF[cat] ?? 'other'] += part.amount;
        continue;
      }
      if (CATEGORIES[cat]?.kind === 'income') {
        m.nonop += part.amount;
        continue;
      }
      const cost = -part.amount;
      if (VAT_INPUT_CATS.has(cat) && !RAW_MATERIAL_CATS.has(cat) && !t.fxCurrency) {
        m.taxedCost += cost;
      }
      if (COGS_CATS.has(cat)) {
        m.cogs += cost;
        if (RAW_MATERIAL_CATS.has(cat)) m.raw += cost;
        continue;
      }
      if (cat === 'biz_tax') {
        const paid = taxPaidKind(t);
        if (paid === 'income') m.incomeTaxPaid += cost;
        else if (paid === 'vat') m.vatPaid += cost;
      }
      add(m.byCat, cat, cost);
      if (FIXED_CATS.has(cat) || t.recurring) {
        m.fixed += cost;
        add(m.fixedByCat, cat, cost);
      } else {
        m.variable += cost;
      }
    }
  }
  cache.set(tx, out);
  return out;
}

export type Pnl = Omit<PnlMonth, 'byCat' | 'fixedByCat'> & {
  gross: number;
  operating: number;
  /** Costs by category (매출원가 excluded), largest first. */
  byCategory: [string, number][];
  /** 고정비 by category, largest first. */
  fixedItems: [string, number][];
  /** Sales needed to cover fixed costs; null when sales don't cover their own variable cost. */
  breakEven: number | null;
};

/** The statement for the given months ('YYYY-MM'). */
export function computePnl(months: ReadonlyMap<string, PnlMonth>, keys: readonly string[]): Pnl {
  const sum = emptyMonth();
  for (const k of keys) {
    const m = months.get(k);
    if (!m) continue;
    sum.revenue += m.revenue;
    for (const g of SALES_GROUPS) sum.sales[g] += m.sales[g];
    sum.cogs += m.cogs;
    sum.fixed += m.fixed;
    sum.variable += m.variable;
    sum.capex += m.capex;
    sum.deposit += m.deposit;
    sum.capital += m.capital;
    sum.nonop += m.nonop;
    sum.ownerDraw += m.ownerDraw;
    sum.raw += m.raw;
    sum.taxedCost += m.taxedCost;
    sum.incomeTaxPaid += m.incomeTaxPaid;
    sum.vatPaid += m.vatPaid;
    m.byCat.forEach((v, c) => add(sum.byCat, c, v));
    m.fixedByCat.forEach((v, c) => add(sum.fixedByCat, c, v));
  }
  const { byCat, fixedByCat, ...rest } = sum;
  const gross = sum.revenue - sum.cogs;
  // Each won of sales leaves this share after the costs that scale with it.
  const marginRate = sum.revenue > 0 ? (sum.revenue - sum.cogs - sum.variable) / sum.revenue : 0;
  const sorted = (map: Map<string, number>) =>
    [...map.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  return {
    ...rest,
    gross,
    operating: gross - sum.fixed - sum.variable,
    byCategory: sorted(byCat),
    fixedItems: sorted(fixedByCat),
    breakEven: marginRate > 0 ? Math.round(sum.fixed / marginRate) : null,
  };
}

/** 'YYYY-MM' keys of `count` months ending with the month of `end`, oldest first. */
export function monthKeys(end: Date, count: number): string[] {
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(end.getFullYear(), end.getMonth() - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

/** The months of a calendar quarter / year containing `d`. */
export function quarterKeys(d: Date): string[] {
  const q = Math.floor(d.getMonth() / 3) * 3;
  return monthKeys(new Date(d.getFullYear(), q + 2, 1), 3);
}
export function yearKeys(year: number): string[] {
  return monthKeys(new Date(year, 11, 1), 12);
}

/**
 * The money outside 영업이익, each row named for the way it went — a 보증금
 * that came back reads 회수, not as one paid out (the amount is shown unsigned).
 */
export function outsideRows(
  p: Pick<PnlMonth, 'capex' | 'deposit' | 'capital' | 'nonop'>,
): { label: string; value: number }[] {
  return [
    { label: p.capex >= 0 ? '설비 투자' : '설비 환불·매각', value: p.capex },
    { label: p.deposit >= 0 ? '보증금 지급' : '보증금 회수', value: p.deposit },
    { label: p.capital >= 0 ? '투자·출자금' : '출자금 반환', value: p.capital },
    { label: p.nonop >= 0 ? '환급·이자' : '환급·이자 취소', value: p.nonop },
  ].filter((r) => r.value !== 0);
}

/** 대표 인출 as a share of 영업이익 — null when there is no profit to compare with. */
export function drawShare(ownerDraw: number, operating: number): number | null {
  return operating > 0 ? Math.round((ownerDraw / operating) * 100) : null;
}

// ─── 종합소득세 (추정) ───

/** 종합소득 기본공제 (본인). */
export const BASIC_DEDUCTION = 1_500_000;
/** 설비 is spread over this many years (정액법, 추정). */
export const DEPRECIATION_YEARS = 5;

/**
 * 종합소득세 기본세율 (2023년 귀속분부터):
 * 1,400만 이하 6% · 5,000만 이하 15% − 126만 · 8,800만 이하 24% − 576만 ·
 * 1.5억 이하 35% − 1,544만 · 3억 이하 38% − 1,994만 · 5억 이하 40% − 2,594만 ·
 * 10억 이하 42% − 3,594만 · 초과 45% − 6,594만
 */
export function incomeTaxOn(taxable: number): number {
  if (taxable <= 0) return 0;
  const t = taxable;
  if (t <= 14_000_000) return Math.round(t * 0.06);
  if (t <= 50_000_000) return Math.round(t * 0.15 - 1_260_000);
  if (t <= 88_000_000) return Math.round(t * 0.24 - 5_760_000);
  if (t <= 150_000_000) return Math.round(t * 0.35 - 15_440_000);
  if (t <= 300_000_000) return Math.round(t * 0.38 - 19_940_000);
  if (t <= 500_000_000) return Math.round(t * 0.4 - 25_940_000);
  if (t <= 1_000_000_000) return Math.round(t * 0.42 - 35_940_000);
  return Math.round(t * 0.45 - 65_940_000);
}

/**
 * Straight-line depreciation charged in `year` on 설비 bought in earlier and
 * this year's months: cost ÷ (5 × 12) for every month owned, from the month
 * of purchase up to `through` (0–11; the whole year when left out).
 */
export function depreciationIn(
  year: number,
  months: ReadonlyMap<string, Pick<PnlMonth, 'capex'>>,
  through = 11,
): number {
  const life = DEPRECIATION_YEARS * 12;
  let total = 0;
  for (const [key, m] of months) {
    if (!(m.capex > 0)) continue;
    const [y, mo] = key.split('-').map(Number);
    const start = y * 12 + (mo - 1);
    const end = start + life - 1;
    const from = Math.max(start, year * 12);
    const to = Math.min(end, year * 12 + through);
    if (to < from) continue;
    total += (m.capex / life) * (to - from + 1);
  }
  return Math.round(total);
}

export type IncomeTaxEstimate = {
  /** 총수입금액 — sales only (일반과세자: without their VAT). */
  revenue: number;
  /** 필요경비 — operating costs; 설비, 보증금 and 소득세 are not in it. */
  costs: number;
  /** 감가상각비 (추정) on 설비. */
  depreciation: number;
  /** 사업소득금액: revenue − costs − depreciation (negative = 결손금). */
  income: number;
  /** 결손금 (positive) when the year lost money — carried forward. */
  loss: number;
  basic: number;
  /** 과세표준 */
  taxable: number;
  tax: number;
  /** 지방소득세 (10%) */
  local: number;
  total: number;
};

const UMBRELLA = /노란우산/;

/**
 * 노란우산 공제 paid in during `year`: what landed in the 노란우산 account (the
 * 정기결제 posts a transfer into it), or — with no such account — payments
 * whose shop or memo names it. Null when nothing points to 노란우산 at all.
 */
export function umbrellaPaidIn(
  tx: readonly Transaction[],
  accounts: readonly { id: string; name: string; bank?: string }[],
  year: number,
): number | null {
  const ids = new Set(
    accounts.filter((a) => UMBRELLA.test(`${a.name} ${a.bank ?? ''}`)).map((a) => a.id),
  );
  const prefix = String(year);
  let sum = 0;
  let seen = ids.size > 0;
  for (const t of tx) {
    if (ids.size > 0) {
      if (!ids.has(t.acc) || t.amount <= 0) continue;
    } else if (t.amount >= 0 || !UMBRELLA.test(`${t.merchant} ${t.memo ?? ''}`)) continue;
    seen = true;
    if (localDayKey(t.date).startsWith(prefix)) sum += Math.abs(t.amount);
  }
  return seen ? sum : null;
}

/**
 * The year's 종합소득세 on the business income alone (추정).
 *
 * 종합소득세 · 지방소득세 paid from the business are never 필요경비. A
 * 일반과세자's 부가세 passes through: sales, taxed costs and 설비 count without
 * their 1/11, the 부가세 paid is not a cost, 면세 원재료 count less the
 * 의제매입세액 the 부가세 returns credit on them, and 인건비 · 4대보험 · 이자 ·
 * 보험료 in full. A 간이과세자 counts what was paid. `today` given, 설비 of the
 * year still running is charged up to this month, as the rest is recorded.
 */
export function incomeTaxFor(
  year: number,
  months: ReadonlyMap<string, PnlMonth>,
  taxpayer: TaxpayerType = 'general',
  today?: Date,
): IncomeTaxEstimate {
  const keys = yearKeys(year);
  const p = computePnl(months, keys);
  let revenue = p.revenue;
  let costs = p.cogs + p.fixed + p.variable - p.incomeTaxPaid;
  const running = today?.getFullYear() === year;
  let depreciation = depreciationIn(year, months, running ? today.getMonth() : 11);
  if (taxpayer !== 'simplified') {
    revenue -= vatOf(revenue);
    costs -= p.vatPaid + vatOf(p.taxedCost);
    for (const half of [keys.slice(0, 6), keys.slice(6)]) {
      const h = computePnl(months, half);
      costs -= deemedInput(h.revenue, h.raw).tax;
    }
    depreciation -= vatOf(depreciation);
  }
  const income = revenue - costs - depreciation;
  const taxable = Math.max(0, income - BASIC_DEDUCTION);
  const tax = incomeTaxOn(taxable);
  const local = Math.round(tax * 0.1);
  return {
    revenue,
    costs,
    depreciation,
    income,
    loss: income < 0 ? -income : 0,
    basic: BASIC_DEDUCTION,
    taxable,
    tax,
    local,
    total: tax + local,
  };
}
