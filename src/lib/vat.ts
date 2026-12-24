import { REVENUE_CATS } from '@/lib/categories';
import { localDayKey } from '@/lib/dates';
import { expandByCategory } from '@/lib/format';
import type { TaxpayerType } from '@/lib/taxpayer';
import type { Transaction } from '@/lib/types';

/**
 * 부가세 — one set of rules for the 세금 screen, the business home and the
 * cash forecast.
 *
 * Amounts in the ledger are what was paid (공급대가, VAT included), so the tax
 * in them is 1/11. The result is SIGNED: negative means the office pays back
 * (환급 — a quarter with 설비 purchases and little revenue). 간이과세자 never get
 * a refund and file once a year.
 */

/**
 * 매출: what customers paid — every revenue category, legacy 현금/배달앱 rows
 * included (REVENUE_CATS). 투자·출자금 and 환급·이자 are never 매출.
 */
export const VAT_OUTPUT_CATS: ReadonlySet<string> = REVENUE_CATS;

/**
 * 매입세액 공제 대상: purchases that carry VAT on a 세금계산서/카드 영수증.
 * 설비 counts here although it is outside 영업이익. Left out on purpose:
 * 접대비(식대), 보험·4대보험, 인건비, 세금, 대출 이자, 보증금, 출장·교통,
 * 대표 인출 and transfers (대납 정산 too). 원재료 (RAW_MATERIAL_CATS) are in
 * the list but counted apart: 의제매입세액 for a 일반과세자, nothing for a 간이.
 */
export const VAT_INPUT_CATS = new Set([
  'biz_purchase',
  'biz_packaging',
  'biz_shipping',
  'biz_rent',
  'biz_utility',
  'biz_cloud',
  'biz_marketing',
  'biz_fee',
  'biz_lab',
  'biz_capex',
  'biz_supplies',
  'biz_etc',
]);

/**
 * 원재료 bought VAT-exempt (미가공 농축수산물): there is no 1/11 in them. A
 * 일반과세자 manufacturer claims 의제매입세액 instead — 4/104 of what was paid,
 * up to a share of the period's 과세표준: 개인 50% when it is 2억 or less, 40%
 * above (2026 on; the sources differ, so the lower reading).
 * https://bolta.io/insight/deemed-input-tax-credit
 * https://thr-tax.co.kr/columns/view/7277
 * https://bolta.io/insight/deemed-input-vat-deduction-rate-guide
 * 간이과세자 get none. 포장재 · 택배 · 검사 · 임대료 · 수수료 · 설비 are taxed
 * purchases (1/11).
 */
export const RAW_MATERIAL_CATS: ReadonlySet<string> = new Set(['biz_purchase']);
/** 의제매입세액 공제율 (중소 제조업 · 개인). */
export const DEEMED_INPUT_RATE = 4 / 104;
/** 의제매입 한도: the share of the period's 과세표준 the 원재료 may count up to. */
export const deemedLimitRate = (base: number) => (base <= 200_000_000 ? 0.5 : 0.4);

/**
 * 의제매입세액 of one 과세기간, from its sales (VAT included) and 원재료: what
 * the 부가세 return credits, and what the 종소세 takes off the 원재료 cost.
 */
export function deemedInput(sales: number, raw: number): { base: number; tax: number } {
  const net = sales - vatOf(sales);
  if (net <= 0 || raw <= 0) return { base: 0, tax: 0 };
  const base = Math.min(raw, Math.round(net * deemedLimitRate(net)));
  return { base, tax: Math.round(base * DEEMED_INPUT_RATE) };
}

/**
 * 신용카드매출전표 등 발행세액공제 (부가가치세법 제46조, 시행령 제88조): a share of
 * what customers paid by card, 결제대행 or through a 오픈마켓, VAT included.
 * 현금영수증 sales count too, but the ledger does not tell them from other
 * cash, so they are left out. Only for a business that sells mainly to
 * consumers (소매업 …), which the 업종 decides: it is a switch, off until set.
 * https://www.law.go.kr/법령/부가가치세법/제46조
 */
export const CARD_CREDIT_CATS: ReadonlySet<string> = new Set([
  'biz_sales_sub',
  'biz_sales_card',
  'biz_sales_market',
  'biz_sales_app',
]);
/** Its rate and yearly 한도: 1.3% and 1,000만 through 2027, 1% and 500만 after. */
export const cardCreditRule = (year: number) =>
  year <= 2027 ? { percent: 1.3, cap: 10_000_000 } : { percent: 1, cap: 5_000_000 };
/** None when last year's 공급가액 was above this. */
export const CARD_CREDIT_SALES_MAX = 1_000_000_000;

/** 예정고지 is not sent when half the last period's tax is under this. */
export const VAT_NOTICE_MIN = 500_000;

/** 'VAT' only as a word of its own ('VAT 2기', 'VAT2기'): never inside 'Renovation' or 'private'. */
const VAT_NAME = /부가(가치)?세|(?<![a-z])vat(?![a-z])/i;
const INCOME_TAX_NAME = /소득세|종소세|종합소득/;
/** 근로소득세 · 원천세 withheld from wages are part of 인건비, not the owner's tax. */
const WAGE_TAX_NAME = /근로|원천/;

/** What a 세금·공과 row pays, by its name: 부가세, 종합소득세 (지방소득세 too) or something else. */
export function taxPaidKind(t: Pick<Transaction, 'merchant' | 'memo'>): 'vat' | 'income' | null {
  const text = `${t.merchant ?? ''} ${t.memo ?? ''}`;
  if (VAT_NAME.test(text)) return 'vat';
  if (INCOME_TAX_NAME.test(text) && !WAGE_TAX_NAME.test(text)) return 'income';
  return null;
}

/** 간이과세자: 업종별 부가가치율 — 제조업 (소매·음식점 would be 15%). */
export const SIMPLIFIED_VALUE_ADDED = 0.2;
/** 간이과세자 매입 공제율 (공급대가 × 0.5%) — on taxed purchases only, never 면세 원재료. */
export const SIMPLIFIED_INPUT_RATE = 0.005;
/** 간이과세자: a year's 공급대가 under this pays nothing (납부의무 면제). */
export const SIMPLIFIED_EXEMPT_UNDER = 48_000_000;

/** The VAT inside an amount that includes it. */
export const vatOf = (gross: number) => Math.round(gross / 11);

/** A due date that falls on a weekend moves to the Monday after. Public holidays are not known. */
export function nextBusinessDay(d: Date): Date {
  const out = new Date(d.getTime());
  const dow = out.getDay();
  if (dow === 6) out.setDate(out.getDate() + 2);
  else if (dow === 0) out.setDate(out.getDate() + 1);
  return out;
}

export type VatPeriod = {
  /** '2026-2' (2기), '2026-1' (1기), '2026' (간이 — the whole year). */
  key: string;
  year: number;
  /** 1기 · 2기; null for a 간이과세자's yearly period. */
  half: 1 | 2 | null;
  /** First instant (local). */
  from: Date;
  /** Last instant (local). */
  to: Date;
  /** 'YYYY-MM' of every month in it. */
  months: string[];
  /** When the return is filed and paid — weekends rolled to Monday. */
  due: Date;
  /**
   * 예정고지 (일반: 4/25 for 1기, 10/25 for 2기) or 예정부과 (간이: 7/25) —
   * half the last period's tax, paid on the notice and credited on the return.
   */
  notice: Date;
  /** '2026년 2기' */
  label: string;
  /** '2기' (간이: '2026년') */
  short: string;
};

const ym = (y: number, m: number) => `${y}-${String(m + 1).padStart(2, '0')}`;

/** A 과세기간: 1기 Jan–Jun (due 7/25), 2기 Jul–Dec (due 1/25 the year after); half null = the year. */
export function vatPeriod(year: number, half: 1 | 2 | null): VatPeriod {
  const first = half === 2 ? 6 : 0;
  const last = half === 1 ? 5 : 11;
  const months: string[] = [];
  for (let m = first; m <= last; m++) months.push(ym(year, m));
  const dueRaw = half === 1 ? new Date(year, 6, 25, 9) : new Date(year + 1, 0, 25, 9);
  const noticeMonth = half === 1 ? 3 : half === 2 ? 9 : 6;
  return {
    key: half ? `${year}-${half}` : String(year),
    year,
    half,
    from: new Date(year, first, 1),
    to: new Date(year, last + 1, 0, 23, 59, 59, 999),
    months,
    due: nextBusinessDay(dueRaw),
    notice: nextBusinessDay(new Date(year, noticeMonth, 25, 9)),
    label: half ? `${year}년 ${half}기` : `${year}년`,
    short: half ? `${half}기` : `${year}년`,
  };
}

/** The period a day belongs to. 간이과세자 have one period a year. */
export function vatPeriodOf(d: Date, taxpayer: TaxpayerType = 'general'): VatPeriod {
  if (taxpayer === 'simplified') return vatPeriod(d.getFullYear(), null);
  return vatPeriod(d.getFullYear(), d.getMonth() < 6 ? 1 : 2);
}

/** The period `delta` periods before/after `p`. */
export function shiftVatPeriod(p: VatPeriod, delta: number): VatPeriod {
  if (p.half === null) return vatPeriod(p.year + delta, null);
  const i = p.year * 2 + (p.half - 1) + delta;
  return vatPeriod(Math.floor(i / 2), ((((i % 2) + 2) % 2) + 1) as 1 | 2);
}

/**
 * The return that is due next: on 1/10 that is last year's 2기 (due 1/25), not
 * the 1기 that has just begun.
 */
export function upcomingVatPeriod(today: Date, taxpayer: TaxpayerType = 'general'): VatPeriod {
  const day0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const cur = vatPeriodOf(today, taxpayer);
  const prev = shiftVatPeriod(cur, -1);
  return prev.due.getTime() >= day0.getTime() ? prev : cur;
}

export type VatMonth = {
  /** 매출 (공급대가), signed — a refunded sale lowers it. */
  sales: number;
  /** Paid by card or through a 마켓, inside `sales`. */
  card: number;
  /**
   * 공제 대상 매입 (공급대가), signed — a refund lowers it. 원재료 included; a
   * charge in a foreign currency is not (no 세금계산서, no Korean VAT in it).
   */
  purchases: number;
  /** 원재료 (면세) inside `purchases`. */
  raw: number;
  /** 설비 purchases inside `purchases`. */
  capex: number;
  capexRows: number;
  /** 부가세 paid this month (세금·공과 rows that name it), positive. */
  paid: number;
};

const cache = new WeakMap<readonly Transaction[], Map<string, VatMonth>>();

/**
 * Per-month VAT bases of the business ledger, one pass, cached per
 * transactions array (pass the store's full array). 대납 rows — business
 * costs paid with a personal card — are business rows and count.
 */
export function vatByMonth(tx: readonly Transaction[]): Map<string, VatMonth> {
  const hit = cache.get(tx);
  if (hit) return hit;
  const out = new Map<string, VatMonth>();
  for (const t of tx) {
    if ((t.scope ?? 'personal') !== 'business' || t.transferPairId) continue;
    if (t.cat === 'biz_transfer') continue; // 채무만, whatever splits it still carries
    let m: VatMonth | undefined;
    for (const part of expandByCategory(t)) {
      const output = VAT_OUTPUT_CATS.has(part.cat);
      const payment = part.cat === 'biz_tax' && part.amount < 0 && taxPaidKind(t) === 'vat';
      if (!output && !payment && !VAT_INPUT_CATS.has(part.cat)) continue;
      if (!m) {
        const key = localDayKey(t.date).slice(0, 7);
        m = out.get(key);
        if (!m) {
          m = { sales: 0, card: 0, purchases: 0, raw: 0, capex: 0, capexRows: 0, paid: 0 };
          out.set(key, m);
        }
      }
      if (output) {
        m.sales += part.amount;
        if (CARD_CREDIT_CATS.has(part.cat)) m.card += part.amount;
        continue;
      }
      if (payment) {
        m.paid -= part.amount;
        continue;
      }
      if (t.fxCurrency) continue;
      m.purchases -= part.amount;
      if (RAW_MATERIAL_CATS.has(part.cat)) m.raw -= part.amount;
      if (part.cat === 'biz_capex') {
        m.capex -= part.amount;
        if (part.amount < 0) m.capexRows += 1;
      }
    }
  }
  cache.set(tx, out);
  return out;
}

export type VatEstimate = {
  simplified: boolean;
  sales: number;
  /** 매입 credited at 1/11 (간이: at 0.5%) — without 원재료. */
  purchases: number;
  /** 면세 원재료 (일반 only; 0 for 간이). */
  raw: number;
  /** The part of `raw` within the 한도 — what 의제매입세액 is worked out on. */
  deemedBase: number;
  /** 의제매입세액 (4/104). */
  deemed: number;
  /** 매출세액 (간이: 매출 × 부가가치율 × 10%). */
  output: number;
  /** 매입세액 (간이: 매입 × 0.5%). */
  input: number;
  /** Sales paid by card or through a 마켓. */
  card: number;
  /** 카드매출 세액공제, when it is switched on. It lowers the tax to 0 and no further. */
  cardCredit: number;
  /** output − input − deemed − cardCredit, signed (간이: never below 0). */
  net: number;
  /** 예정고지로 이미 낸 돈: the amount typed in, else 부가세 paid in vatNoticeMonths. */
  prepaid: number;
  /** What the return settles: positive = 납부, negative = 환급. */
  payable: number;
  /** 부가세 recorded as paid on the return: in vatReturnMonths, a late payment included. */
  paid: number;
  capex: number;
  /** 설비 rows in the period — the return can be filed early (조기환급). */
  capexRows: number;
  /** 간이과세자 under the yearly threshold: nothing to pay. */
  exempt: boolean;
};

/** 'YYYY-MM' of each month from `from` up to (not including) `until`. */
function monthsBetween(from: Date, until: Date): string[] {
  const out: string[] = [];
  const stop = until.getFullYear() * 12 + until.getMonth();
  for (let i = from.getFullYear() * 12 + from.getMonth(); i < stop; i++) {
    out.push(ym(Math.floor(i / 12), i % 12));
  }
  return out;
}

/**
 * Where a 부가세 payment for `period`'s 예정고지 (예정부과) is looked for: from
 * the notice month to the period's end — a notice paid late still counts.
 * 일반 1기 4–6월, 2기 10–12월; 간이 7–12월.
 */
export const vatNoticeMonths = (period: VatPeriod): string[] =>
  monthsBetween(period.notice, new Date(period.to.getFullYear(), period.to.getMonth() + 1, 1));

/**
 * Where a payment of `period`'s return is looked for: from the month after the
 * period up to the next notice month — a return paid late still counts.
 * 일반 1기 7–9월, 2기 1–3월; 간이 1–6월. With vatNoticeMonths, every month
 * belongs to exactly one period.
 */
export const vatReturnMonths = (period: VatPeriod): string[] =>
  monthsBetween(
    new Date(period.to.getFullYear(), period.to.getMonth() + 1, 1),
    shiftVatPeriod(period, 1).notice,
  );

/** 부가세 recorded as paid in the given months ('YYYY-MM'). */
export const vatPaidIn = (months: ReadonlyMap<string, VatMonth>, keys: readonly string[]) =>
  keys.reduce((s, k) => s + (months.get(k)?.paid ?? 0), 0);

export type VatOptions = {
  taxpayer?: TaxpayerType;
  /** 예정고지 paid, as typed in. */
  prepaid?: number;
  /** 카드매출 세액공제 applies to this business. */
  cardCredit?: boolean;
};

/** What is left of the year's 카드매출 세액공제 for `period`: 2기 gets what 1기 did not use. */
function cardCreditRoom(
  months: ReadonlyMap<string, VatMonth>,
  period: VatPeriod,
  opts: VatOptions,
): number {
  let before = 0;
  for (let m = 0; m < 12; m++) before += months.get(ym(period.year - 1, m))?.sales ?? 0;
  if (before - vatOf(before) > CARD_CREDIT_SALES_MAX) return 0;
  const { cap } = cardCreditRule(period.year);
  if (period.half !== 2) return cap;
  return cap - estimateVat(months, shiftVatPeriod(period, -1), opts).cardCredit;
}

/** The return for `period` from the month bases. */
export function estimateVat(
  months: ReadonlyMap<string, VatMonth>,
  period: VatPeriod,
  opts: VatOptions = {},
): VatEstimate {
  let sales = 0;
  let card = 0;
  let purchases = 0;
  let raw = 0;
  let capex = 0;
  let capexRows = 0;
  for (const key of period.months) {
    const m = months.get(key);
    if (!m) continue;
    sales += m.sales;
    card += m.card;
    purchases += m.purchases;
    raw += m.raw;
    capex += m.capex;
    capexRows += m.capexRows;
  }
  const simplified = opts.taxpayer === 'simplified';
  const typed = Number(opts.prepaid ?? 0);
  const prepaid =
    Number.isFinite(typed) && typed > 0
      ? Math.round(typed)
      : Math.round(vatPaidIn(months, vatNoticeMonths(period)));
  let output: number;
  let input: number;
  let net: number;
  let deemedBase = 0;
  let deemed = 0;
  let exempt = false;
  purchases -= raw;
  if (simplified) {
    // 면세 원재료 earn a 간이과세자 nothing.
    raw = 0;
    output = Math.round(sales * SIMPLIFIED_VALUE_ADDED * 0.1);
    input = Math.round(Math.max(0, purchases) * SIMPLIFIED_INPUT_RATE);
    net = Math.max(0, output - input);
    exempt = period.half === null && sales < SIMPLIFIED_EXEMPT_UNDER;
    if (exempt) net = 0;
  } else {
    output = vatOf(sales);
    input = vatOf(purchases);
    ({ base: deemedBase, tax: deemed } = deemedInput(sales, raw));
    net = output - input - deemed;
  }
  let cardCredit = 0;
  if (opts.cardCredit && net > 0 && card > 0) {
    const full = Math.round((card * cardCreditRule(period.year).percent) / 100);
    cardCredit = Math.max(0, Math.min(full, net, cardCreditRoom(months, period, opts)));
    net -= cardCredit;
  }
  return {
    simplified,
    sales,
    purchases,
    raw,
    deemedBase,
    deemed,
    output,
    input,
    card,
    cardCredit,
    net,
    prepaid,
    payable: net - prepaid,
    paid: Math.round(vatPaidIn(months, vatReturnMonths(period))),
    capex,
    capexRows,
    exempt,
  };
}

/**
 * The 예정고지 an individual 일반과세자 is sent for `period` (4/25 · 10/25):
 * half the previous period's tax — none under 50만원, none for 간이과세자.
 */
export function vatNoticeFor(
  months: ReadonlyMap<string, VatMonth>,
  period: VatPeriod,
  taxpayer: TaxpayerType = 'general',
  cardCredit = false,
): number {
  if (taxpayer === 'simplified' || period.half === null) return 0;
  const prev = estimateVat(months, shiftVatPeriod(period, -1), { taxpayer, cardCredit });
  const half = Math.floor(Math.max(0, prev.net) / 2);
  return half >= VAT_NOTICE_MIN ? half : 0;
}

/**
 * 조기환급: 설비 bought in a month (or two or three running, inside one
 * quarter) that ends in a refund on its own can be claimed by the 25th of the
 * month after, instead of waiting for the return. The claim that can still be
 * made — the one due first — or null. The period's last month has none: the
 * return itself is that claim.
 */
export function earlyRefund(
  months: ReadonlyMap<string, VatMonth>,
  period: VatPeriod,
  today: Date,
): { months: string[]; amount: number; due: Date } | null {
  if (period.half === null) return null;
  const day0 = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const nowKey = ym(today.getFullYear(), today.getMonth());
  for (let last = 0; last < period.months.length - 1; last++) {
    if (period.months[last] > nowKey) break;
    const [y, m] = period.months[last].split('-').map(Number);
    const due = nextBusinessDay(new Date(y, m, 25, 9));
    if (due.getTime() < day0) continue;
    let best: { months: string[]; amount: number; due: Date } | null = null;
    for (let first = last - (last % 3); first <= last; first++) {
      const span = period.months.slice(first, last + 1);
      let sales = 0;
      let taxed = 0;
      let raw = 0;
      let capex = 0;
      for (const key of span) {
        const row = months.get(key);
        if (!row) continue;
        sales += row.sales;
        taxed += row.purchases - row.raw;
        raw += row.raw;
        capex += row.capex;
      }
      const net = vatOf(sales) - vatOf(taxed) - deemedInput(sales, raw).tax;
      if (capex > 0 && net < 0 && -net > (best?.amount ?? 0)) {
        best = { months: span, amount: -net, due };
      }
    }
    if (best) return best;
  }
  return null;
}

/** One-off: the return for `period` straight from rows (tests, small lists). */
export function vatFromRows(
  rows: readonly Transaction[],
  period: VatPeriod,
  opts: VatOptions = {},
): VatEstimate {
  return estimateVat(vatByMonth(rows), period, opts);
}

// ─── 세무 일정 ───

export type TaxDue = {
  id: string;
  title: string;
  detail: string;
  date: Date;
  /** Whole days from today (0 = today). */
  daysUntil: number;
  kind: 'vat' | 'income' | 'payroll';
};

type Rule = {
  id: string;
  title: string;
  detail: string;
  kind: TaxDue['kind'];
  /** [month 1–12, day] — the next of them is shown; month 0 = every month. */
  dates: [number, number][];
  /** Only for a business with employees. */
  employees?: boolean;
  taxpayer?: TaxpayerType;
};

const RULES: Rule[] = [
  {
    id: 'vat-2',
    title: '부가세 2기 확정',
    detail: '7~12월 신고·납부',
    kind: 'vat',
    dates: [[1, 25]],
    taxpayer: 'general',
  },
  {
    id: 'vat-1',
    title: '부가세 1기 확정',
    detail: '1~6월 신고·납부',
    kind: 'vat',
    dates: [[7, 25]],
    taxpayer: 'general',
  },
  {
    id: 'vat-pre',
    title: '부가세 예정고지',
    detail: '고지서 받은 경우 납부',
    kind: 'vat',
    dates: [
      [4, 25],
      [10, 25],
    ],
    taxpayer: 'general',
  },
  {
    id: 'vat-simple',
    title: '부가세 신고 (간이)',
    detail: '1~12월 신고·납부',
    kind: 'vat',
    dates: [[1, 25]],
    taxpayer: 'simplified',
  },
  {
    id: 'vat-simple-pre',
    title: '부가세 예정부과 (간이)',
    detail: '고지서 받은 경우 납부',
    kind: 'vat',
    dates: [[7, 25]],
    taxpayer: 'simplified',
  },
  {
    id: 'income',
    title: '종합소득세',
    detail: '지난해 소득 신고·납부',
    kind: 'income',
    dates: [[5, 31]],
  },
  {
    id: 'income-mid',
    title: '종소세 중간예납',
    detail: '고지서 받은 경우 납부',
    kind: 'income',
    dates: [[11, 30]],
  },
  {
    id: 'withholding',
    title: '원천세',
    detail: '지난달 급여분 신고·납부',
    kind: 'payroll',
    dates: [[0, 10]],
    employees: true,
  },
  {
    id: 'simple-statement',
    title: '간이지급명세서',
    detail: '반기 근로소득분 제출',
    kind: 'payroll',
    dates: [
      [1, 31],
      [7, 31],
    ],
    employees: true,
  },
  {
    id: 'insurance',
    title: '4대보험 보수총액 신고',
    detail: '지난해 보수 신고',
    kind: 'payroll',
    dates: [[3, 10]],
    employees: true,
  },
];

function nextOf(rule: Rule, day0: Date): Date {
  const candidates: Date[] = [];
  for (const [m, d] of rule.dates) {
    if (m === 0) {
      for (let k = 0; k <= 2; k++) {
        candidates.push(nextBusinessDay(new Date(day0.getFullYear(), day0.getMonth() + k, d, 9)));
      }
    } else {
      for (const y of [day0.getFullYear() - 1, day0.getFullYear(), day0.getFullYear() + 1]) {
        candidates.push(nextBusinessDay(new Date(y, m - 1, d, 9)));
      }
    }
  }
  const ahead = candidates.filter((c) => c.getTime() >= day0.getTime());
  ahead.sort((a, b) => a.getTime() - b.getTime());
  return ahead[0];
}

/** What is due next, soonest first. Payroll filings only show for a business with employees. */
export function taxCalendar(
  today: Date,
  opts: { taxpayer?: TaxpayerType; employees?: boolean } = {},
): TaxDue[] {
  const taxpayer = opts.taxpayer ?? 'general';
  const day0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return RULES.filter(
    (r) => (!r.employees || opts.employees) && (!r.taxpayer || r.taxpayer === taxpayer),
  )
    .map((r) => {
      const date = nextOf(r, day0);
      const dueDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      return {
        id: r.id,
        title: r.title,
        detail: r.detail,
        kind: r.kind,
        date,
        daysUntil: Math.round((dueDay.getTime() - day0.getTime()) / 86_400_000),
      };
    })
    .sort((a, b) => a.daysUntil - b.daysUntil);
}

/** 'D-day' on the day itself, 'D-3' before it. */
export const dDay = (days: number) => (days <= 0 ? 'D-day' : `D-${days}`);
