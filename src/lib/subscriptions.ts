import { findBrand } from '@/lib/brands';
import { isExpense } from '@/lib/format';
import {
  chargeKRW,
  daysUntilItem,
  isSubscription,
  nextOccurrence,
  occurrenceIn,
  runsInMonth,
} from '@/lib/recurring';
import { sameMerchant } from '@/lib/same-charge';
import type { RecurringItem, Scope, Transaction } from '@/lib/types';

/**
 * 구독 정리: what each subscription really charged, which ones changed price or
 * just turned from a trial into a charge, charges that kept coming after a
 * cancellation, and monthly charges nobody registered.
 */

const DAY_MS = 86_400_000;
/** How far back charges are looked at. */
export const LOOKBACK_DAYS = 120;
/** A price this much off the registered one is a 가격 변동. */
export const PRICE_CHANGE = 0.02;
/** A charge within this of the price, filed under the item's category, is the item's. */
const PRICE_TOLERANCE = 0.1;
/** A new price is looked for this many days either side of the billing day… */
const BILLING_SLACK_DAYS = 3;
/** …from half to twice the old one. */
const NEW_PRICE_MIN = 0.5;
const NEW_PRICE_MAX = 2;
/** An off-price charge this close after one at the price is another purchase at the shop. */
const SAME_CYCLE_MS = 7 * DAY_MS;
/** 체험 전환: an item added, and first charged, within this many days. */
const TRIAL_DAYS = 45;
/** …and not charged more than this many days before it was added. */
const ADDED_LATE_DAYS = 3;

const within = (paid: number, expected: number, tol: number) =>
  expected > 0 && Math.abs(paid - expected) <= expected * tol;

/**
 * Pay apps and app stores that bill for a shop: in front of its name
 * ('카카오페이 멜론', 'GOOGLE PLAY 멜론') they are the brand found, not the shop.
 */
const PAY_APPS = new Set([
  'kakaopay',
  'kakao',
  'naver',
  'toss',
  'payco',
  'paypal',
  'google',
  'apple',
]);

/**
 * The same shop by brand ("넷플릭스" · "NETFLIX.COM"), else by name. Two
 * names of different brands are two shops however they are spelled: "KTX" is
 * not "KT", "쿠팡이츠" is not "쿠팡" — unless one brand is only the pay app.
 */
export function sameShop(a: string, b: string): boolean {
  const x = findBrand(a);
  const y = findBrand(b);
  if (x && y) {
    if (x.id === y.id) return true;
    if (!PAY_APPS.has(x.id) && !PAY_APPS.has(y.id)) return false;
  }
  return sameMerchant(a, b);
}

/** Whether a won amount is about what the item charges (±10%) — any amount when it has no price. */
export function atItemPrice(
  item: Pick<RecurringItem, 'amount' | 'usd'>,
  won: number,
  usdKrw: number | null = null,
): boolean {
  const price = chargeKRW(item, usdKrw);
  return !(price > 0) || within(won, price, PRICE_TOLERANCE);
}

/** The charge against the item's price (1 = the same) — in dollars when the notice carried them. */
function priceRatio(item: RecurringItem, t: Transaction, expected: number): number {
  if (item.usd && item.usd > 0 && t.fxCurrency === 'USD' && t.fxAmount) {
    return t.fxAmount / item.usd;
  }
  return expected > 0 ? -t.amount / expected : 0;
}

const atPrice = (ratio: number) => Math.abs(ratio - 1) <= PRICE_TOLERANCE;

/** The item's billing day (its local midnight) within three days of `at`, or null. */
function billingDayNear(
  item: Pick<RecurringItem, 'day' | 'everyMonths' | 'month'>,
  at: number,
): number | null {
  const d = new Date(at);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  for (const k of [-1, 0, 1]) {
    const due = occurrenceIn(item.day, d.getFullYear(), d.getMonth() + k);
    if (!runsInMonth(item, due.getMonth())) continue;
    const dueDay = new Date(due.getFullYear(), due.getMonth(), due.getDate()).getTime();
    if (Math.abs(Math.round((day - dueDay) / DAY_MS)) <= BILLING_SLACK_DAYS) return dueDay;
  }
  return null;
}

/**
 * An off-price charge in the days before the billing day, while that day (and
 * the next, for a late notice) is not over: another purchase at the shop
 * until the usual charge fails to come.
 */
function aheadOfBilling(item: RecurringItem, c: Charge, expected: number, now: number): boolean {
  if (c.t.recurring || !(expected > 0) || atPrice(priceRatio(item, c.t, expected))) return false;
  const due = billingDayNear(item, c.at);
  return due !== null && c.at < due && now < due + 2 * DAY_MS;
}

/** A spending row and when it happened. */
export type Charge = { t: Transaction; at: number };

/** Spending rows of the last `days` days, newest first — the pool the checks below read. */
export function recentSpending(
  tx: readonly Transaction[],
  now: Date = new Date(),
  days = LOOKBACK_DAYS,
): Charge[] {
  const to = now.getTime();
  const from = to - days * DAY_MS;
  const out: Charge[] = [];
  for (const t of tx) {
    if (!isExpense(t)) continue;
    const at = Date.parse(t.date);
    if (at >= from && at <= to) out.push({ t, at });
  }
  return out.sort((a, b) => b.at - a.at);
}

/**
 * Whether `t` is a charge of this item: spending in its ledger at the same
 * shop (name or brand) — within 10% of its price, or a new price (half to
 * twice it) within three days of its billing day: a shop sells more than its
 * subscription (쿠팡 와우 · a 쿠팡 order) — or filed under its category within
 * 10% of its price on its account — the category alone would match every 구독
 * row. A row the app posted counts only when it was posted for this item.
 */
export function isChargeOf(item: RecurringItem, t: Transaction, expected: number): boolean {
  if (!isExpense(t) || (t.scope ?? 'personal') !== item.scope) return false;
  if (t.recurring) return t.id.startsWith('recur-') && t.id.endsWith(`-${item.id}`);
  if (sameShop(t.merchant, item.name)) {
    // No price to hold it to: the shop is all there is.
    if (!(expected > 0)) return true;
    const ratio = priceRatio(item, t, expected);
    if (atPrice(ratio)) return true;
    if (
      ratio >= NEW_PRICE_MIN &&
      ratio <= NEW_PRICE_MAX &&
      billingDayNear(item, Date.parse(t.date)) !== null
    ) {
      return true;
    }
  }
  return (
    t.cat === item.cat &&
    within(-t.amount, expected, PRICE_TOLERANCE) &&
    (!item.acc || t.acc === item.acc)
  );
}

/**
 * How far the charged price is from the registered one (+0.1 = 10% more).
 * Null when it can't be told: a dollar price charged in won with no live rate
 * (an exchange-rate move would read as a price change).
 */
export function priceChange(
  item: Pick<RecurringItem, 'amount' | 'usd'>,
  t: Pick<Transaction, 'amount' | 'fxAmount' | 'fxCurrency'>,
  usdKrw: number | null,
): number | null {
  if (item.usd && item.usd > 0) {
    if (t.fxCurrency === 'USD' && t.fxAmount) return t.fxAmount / item.usd - 1;
    return usdKrw ? -t.amount / (item.usd * usdKrw) - 1 : null;
  }
  return item.amount > 0 ? -t.amount / item.amount - 1 : null;
}

/** When the item was added, read from its id ('r-' + base-36 ms); null when the id carries none. */
export function createdAtOf(
  item: Pick<RecurringItem, 'id'>,
  now: Date = new Date(),
): number | null {
  const m = /^r-([0-9a-z]+)$/.exec(item.id);
  if (!m) return null;
  const ms = Number.parseInt(m[1], 36);
  return ms > Date.UTC(2020, 0, 1) && ms <= now.getTime() + DAY_MS ? ms : null;
}

export type SubscriptionReview = {
  item: RecurringItem;
  /** One charge, a month and a year, in won (dollar items at `usdKrw`). */
  charge: number;
  monthly: number;
  yearly: number;
  next: Date | null;
  daysUntil: number | null;
  /** The latest charge within the lookback. */
  last?: Transaction;
  /** Relative price change of `last` against the registered price. */
  change: number | null;
  priceChanged: boolean;
  /** Added and first charged within 45 days — a free trial that turned into a charge? */
  trial: boolean;
};

/** The subscriptions among `items` (cancelled ones included), reviewed against the ledger. */
export function reviewSubscriptions(
  items: readonly RecurringItem[],
  tx: readonly Transaction[],
  usdKrw: number | null,
  now: Date = new Date(),
): SubscriptionReview[] {
  const subs = items.filter(isSubscription);
  if (subs.length === 0) return [];
  const pool = recentSpending(tx, now);
  const at = now.getTime();
  return subs.map((item) => {
    const charge = chargeKRW(item, usdKrw);
    // A 쿠팡 order three days before the 와우 billing day is no new price — yet.
    const mine = pool.filter(
      (c) => isChargeOf(item, c.t, charge) && !aheadOfBilling(item, c, charge, at),
    );
    // An off-price charge within a week of one at the price is another
    // purchase at the shop, not a new price.
    const newest = mine[0];
    const usual = mine.find((c) => atPrice(priceRatio(item, c.t, charge)));
    const last = (usual && newest.at - usual.at <= SAME_CYCLE_MS ? usual : newest)?.t;
    const change = last ? priceChange(item, last, usdKrw) : null;
    const created = createdAtOf(item, now);
    const first = mine[mine.length - 1];
    const recent = now.getTime() - TRIAL_DAYS * DAY_MS;
    // A charge from well before the item was added was not its first.
    const fresh =
      created !== null &&
      created >= recent &&
      !!first &&
      first.at >= recent &&
      first.at >= created - ADDED_LATE_DAYS * DAY_MS;
    const every = item.everyMonths ?? 1;
    return {
      item,
      charge,
      monthly: charge / every,
      yearly: (charge * 12) / every,
      next: nextOccurrence(item, now),
      daysUntil: daysUntilItem(item, now),
      last,
      change,
      priceChanged: change !== null && Math.abs(change) > PRICE_CHANGE,
      trial: fresh,
    };
  });
}

/** A cancelled subscription that still charged after it was cancelled. */
export type ChargedAfterCancel = { item: RecurringItem; row: Transaction };

/**
 * Charges that arrived after their subscription was cancelled: the same
 * charge (shop or category, as sameCharge) within 10% of its price, dated after
 * `cancelledAt`. A category-only match has to be on the item's account. Newest first.
 */
export function chargedAfterCancel(
  items: readonly RecurringItem[],
  tx: readonly Transaction[],
  usdKrw: number | null = null,
): ChargedAfterCancel[] {
  const cancelled = items
    .filter((r) => r.cancelledAt)
    .map((r) => ({ r, since: Date.parse(r.cancelledAt as string), price: chargeKRW(r, usdKrw) }))
    .filter((c) => Number.isFinite(c.since));
  if (cancelled.length === 0) return [];
  const earliest = Math.min(...cancelled.map((c) => c.since));
  const out: (ChargedAfterCancel & { at: number })[] = [];
  for (const t of tx) {
    if (!isExpense(t) || t.recurring) continue;
    const at = Date.parse(t.date);
    if (!(at > earliest)) continue;
    for (const { r, since, price } of cancelled) {
      if (at <= since || (t.scope ?? 'personal') !== r.scope) continue;
      if (!within(-t.amount, price, PRICE_TOLERANCE)) continue;
      const shop = sameShop(t.merchant, r.name);
      if (
        shop ||
        (t.cat === r.cat && (!r.acc || t.acc === r.acc) && !otherShop(t.merchant, r, items))
      ) {
        out.push({ item: r, row: t, at });
      }
    }
  }
  return out.sort((a, b) => b.at - a.at).map(({ item, row }) => ({ item, row }));
}

/** Named for a shop other than the item's: another brand (a pay app names no shop), or another item of mine. */
function otherShop(merchant: string, r: RecurringItem, items: readonly RecurringItem[]): boolean {
  const x = findBrand(merchant);
  const y = findBrand(r.name);
  if (x && y && x.id !== y.id && !PAY_APPS.has(x.id) && !PAY_APPS.has(y.id)) return true;
  return items.some((o) => o.id !== r.id && o.scope === r.scope && sameShop(merchant, o.name));
}

/** Monthly charges nobody registered as 정기결제. */
export type FoundSubscription = {
  /** `${scope}:${merchant}` — stable per shop. */
  key: string;
  merchant: string;
  /** The latest charge, in won. */
  amount: number;
  cat: string;
  scope: Scope;
  /** Typical day of the month. */
  day: number;
  /** Account of the latest charge. */
  acc: string;
  count: number;
  lastAt: string;
};

const shopKey = (merchant: string) => {
  const brand = findBrand(merchant);
  return brand ? `brand:${brand.id}` : merchant.toLowerCase().replace(/[\s()[\]·.,_*-]/g, '');
};

/** A category of charges that come every month… */
const SUB_CATS = new Set([
  'subs',
  'telecom',
  'insurance',
  'education',
  'biz_cloud',
  'biz_insurance',
]);
/** …or a name that says subscription, outside the spending that repeats by chance… */
const SUB_NAME = /멤버십|맴버십|구독|프리미엄|premium|정기|월정액|membership|subscr/i;
/** …such as meals, coffee, fuel, shopping, beauty, groceries ('GS칼텍스 프리미엄셀프', '프리미엄 아울렛'). */
const VARIABLE_CATS = new Set([
  'food',
  'cafe',
  'transit',
  'shopping',
  'beauty',
  'living',
  'date',
  'biz_purchase',
  'biz_packaging',
  'biz_shipping',
  'biz_meal',
  'biz_travel',
]);
const saysSubscription = (t: Transaction) =>
  SUB_CATS.has(t.cat) || (!VARIABLE_CATS.has(t.cat) && SUB_NAME.test(t.merchant));

/**
 * Subscriptions hiding in the ledger: the same shop charging about the same
 * price (±10%) about once a month — 24 to 38 days apart — three times in the
 * last 120 days (twice when its category, or its name outside everyday
 * spending, says subscription: two fill-ups a month apart are no
 * subscription), the latest within 40 days. Rows the app posted itself and
 * shops already registered (by name, brand, or category at that price) are
 * left out.
 */
export function detectSubscriptions(
  tx: readonly Transaction[],
  items: readonly RecurringItem[],
  now: Date = new Date(),
  usdKrw: number | null = null,
  days = LOOKBACK_DAYS,
): FoundSubscription[] {
  const groups = new Map<string, Charge[]>();
  for (const c of recentSpending(tx, now, days)) {
    const name = c.t.merchant.trim();
    if (c.t.recurring || !name) continue;
    const k = `${c.t.scope ?? 'personal'}::${shopKey(name)}`;
    const g = groups.get(k);
    if (g) g.push(c);
    else groups.set(k, [c]);
  }

  const out: FoundSubscription[] = [];
  for (const charges of groups.values()) {
    if (charges.length < 2) continue;
    // Newest first: the current price anchors the run.
    let run: Charge[] | null = null;
    const tried = new Set<number>();
    for (const anchor of charges) {
      // A daily coffee repeats one price dozens of times; each price is tried once.
      if (tried.has(anchor.t.amount)) continue;
      tried.add(anchor.t.amount);
      const same = charges
        .filter((c) => within(-c.t.amount, -anchor.t.amount, PRICE_TOLERANCE))
        .sort((a, b) => a.at - b.at);
      if (same.length < 2) continue;
      const monthly = same.every(
        (c, i) =>
          i === 0 || (c.at - same[i - 1].at >= 24 * DAY_MS && c.at - same[i - 1].at <= 38 * DAY_MS),
      );
      if (!monthly || now.getTime() - same[same.length - 1].at > 40 * DAY_MS) continue;
      if (same.length < 3 && !saysSubscription(same[same.length - 1].t)) continue;
      run = same;
      break;
    }
    if (!run) continue;
    const latest = run[run.length - 1].t;
    const scope = latest.scope ?? 'personal';
    const merchant = latest.merchant.trim();
    const amount = -latest.amount;
    const registered = items.some(
      (r) =>
        r.scope === scope &&
        (sameShop(r.name, merchant) ||
          (r.cat === latest.cat && within(amount, chargeKRW(r, usdKrw), PRICE_TOLERANCE))),
    );
    if (registered) continue;
    const dayList = run.map((c) => new Date(c.at).getDate()).sort((a, b) => a - b);
    out.push({
      key: `${scope}:${merchant}`,
      merchant,
      amount,
      cat: latest.cat,
      scope,
      day: dayList[Math.floor(dayList.length / 2)],
      acc: latest.acc,
      count: run.length,
      lastAt: latest.date,
    });
  }
  return out.sort((a, b) => b.amount - a.amount);
}
