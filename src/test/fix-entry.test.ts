import { describe, expect, it } from 'vitest';
import { noticeTwin, noticeTwinTitle } from '@/lib/auto-categorize';
import { notificationTwin } from '@/lib/dup-guard';
import {
  holdCharge,
  holdChargeCandidates,
  holdsReady,
  linkCharges,
  linkedRows,
  makeHold,
  markPaidEarly,
  skippedThisYear,
  unlinkPatch,
} from '@/lib/holds';
import { parseHoldText, parseQuickText } from '@/lib/quick-parse';
import { detectSubscriptions, reviewSubscriptions, sameShop } from '@/lib/subscriptions';
import { deriveTemplates } from '@/lib/templates';
import type { Hold, RecurringItem, Transaction } from '@/lib/types';

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 9, 12, 0, 0);
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY).toISOString();

let seq = 0;
const notice = (over: Partial<Transaction>): Transaction => ({
  id: `n${seq++}`,
  date: hoursAgo(23),
  amount: -1_390_000,
  cat: 'shopping',
  merchant: 'APPLE STORE 가로수길',
  acc: 'kb-card',
  scope: 'personal',
  source: 'notification',
  ...over,
});

describe('C04 살게요 on a hold the card already paid', () => {
  const hold = (over: Partial<Hold>): Hold => ({
    id: 'h1',
    name: '애플스토어',
    amount: 1_390_000,
    scope: 'personal',
    createdAt: hoursAgo(26),
    ...over,
  });

  it('A: paid within the 24 hours — the charge is found and the hold is bought', () => {
    const h = hold({});
    const paid = notice({ date: hoursAgo(23) });
    expect(holdCharge(h, [paid])?.id).toBe(paid.id);
    const [linked] = linkCharges(markPaidEarly([h], [paid]), [paid]);
    expect(linked).toMatchObject({ paidEarly: true, decision: 'buy', txId: paid.id });
    expect(linked.decidedAt).toBe(paid.date);
    // The home 할 일 no longer asks to decide it.
    expect(holdsReady([linked], NOW.getTime())).toEqual([]);
  });

  it('B: paid after the 24 hours — found all the same', () => {
    const h = hold({});
    const paid = notice({ date: hoursAgo(3) });
    expect(holdCharge(h, [paid])?.id).toBe(paid.id);
    const [linked] = linkCharges([h], [paid]);
    expect(linked).toMatchObject({ decision: 'buy', txId: paid.id });
    expect(linked.paidEarly).toBeUndefined();
  });

  it('a held price that was an estimate still finds the charge', () => {
    const paid = notice({ amount: -1_385_000, date: hoursAgo(1) });
    expect(holdCharge(hold({}), [paid])?.id).toBe(paid.id);
  });

  it('a hold named for the thing: a lone charge within 10% counts when 살게요 asks', () => {
    const h = hold({ name: '아이패드' });
    const paid = notice({ amount: -1_385_000, date: hoursAgo(3) });
    expect(holdCharge(h, [paid])).toBeUndefined();
    expect(linkCharges([h], [paid])[0]).toBe(h);
    expect(holdCharge(h, [paid], { byAmount: true })?.id).toBe(paid.id);
    // Two such charges: which one it was can't be told.
    const other = notice({ amount: -1_400_000, merchant: '하이마트', date: hoursAgo(2) });
    expect(holdCharge(h, [paid, other], { byAmount: true })).toBeUndefined();
  });

  it('never a hand entry, the other ledger, a charge before the hold, or one already linked', () => {
    const h = hold({});
    const rows = [
      notice({ source: undefined, date: hoursAgo(3) }),
      notice({ scope: 'business', date: hoursAgo(3) }),
      notice({ date: hoursAgo(30) }),
      notice({ amount: -300_000, date: hoursAgo(3) }),
    ];
    expect(holdCharge(h, rows, { byAmount: true })).toBeUndefined();
    const taken = notice({ date: hoursAgo(3) });
    expect(holdCharge(h, [taken], { taken: new Set([taken.id]) })).toBeUndefined();
  });

  it('two holds never share one charge', () => {
    const a = hold({ id: 'a', createdAt: hoursAgo(30) });
    const b = hold({ id: 'b', createdAt: hoursAgo(28) });
    const paid = notice({ date: hoursAgo(3) });
    const linked = linkCharges([a, b], [paid]);
    expect(linked.filter((h) => h.txId === paid.id)).toHaveLength(1);
  });

  it('on its own, only a charge within a month of the hold is linked', () => {
    const h = hold({ createdAt: daysAgo(45) });
    const late = notice({ date: daysAgo(2) });
    expect(linkCharges([h], [late])[0]).toBe(h);
    // Asked by 살게요, it is the charge.
    expect(holdCharge(h, [late])?.id).toBe(late.id);
  });

  it('올해 참은 돈 leaves out a hold let go but bought after all', () => {
    const h = hold({ decision: 'skip', decidedAt: hoursAgo(2) });
    const paid = notice({ date: hoursAgo(1) });
    const [linked] = linkCharges([h], [paid]);
    expect(linked).toMatchObject({ decision: 'skip', txId: paid.id });
    expect(skippedThisYear([h], NOW)).toEqual({ total: 1_390_000, count: 1 });
    expect(skippedThisYear([linked], NOW)).toEqual({ total: 0, count: 0 });
  });

  it('a hold paid early but stored before linking existed is not announced again', () => {
    expect(holdsReady([hold({ paidEarly: true })], NOW.getTime())).toEqual([]);
  });
});

describe('I1 살게요 by amount alone never takes another hold’s charge, and a wrong link comes undone', () => {
  const hold = (over: Partial<Hold>): Hold => ({
    id: 'h',
    name: '패딩',
    amount: 389_000,
    scope: 'personal',
    createdAt: daysAgo(3),
    ...over,
  });
  const padding = hold({ id: 'padding' });
  const hotel = hold({ id: 'hotel', name: '제주 호텔', amount: 420_000 });
  const holds = [padding, hotel];
  const paidHotel = notice({
    merchant: '호텔신라',
    amount: -420_000,
    cat: 'travel',
    date: daysAgo(1),
  });
  /** What 살게요 asks, as the 보류함 does. */
  const asked = (h: Hold, tx: Transaction[], all: Hold[] = holds) =>
    holdCharge(h, tx, { byAmount: true, taken: linkedRows(all, h.id), rivals: all });

  it('the 389,000 hold first: the 420,000 charge is the 420,000 hold’s', () => {
    expect(asked(padding, [paidHotel])).toBeUndefined();
    expect(asked(hotel, [paidHotel])?.id).toBe(paidHotel.id);
    // A charge only it can claim is still its own.
    const paidPadding = notice({ merchant: '무신사', amount: -385_000, date: daysAgo(2) });
    expect(asked(padding, [paidHotel, paidPadding])?.id).toBe(paidPadding.id);
  });

  it('a charge at another hold’s shop is that hold’s, even further from its amount', () => {
    const shop = hold({ id: 'shop', name: '호텔신라', amount: 300_000 });
    expect(asked(padding, [paidHotel], [padding, shop])).toBeUndefined();
    // …unless that hold already has its charge.
    expect(asked(padding, [paidHotel], [padding, { ...shop, txId: 'other' }])?.id).toBe(
      paidHotel.id,
    );
  });

  it('by amount alone, only in the month after the hold was written down', () => {
    const old = hold({ createdAt: daysAgo(45) });
    const late = notice({ merchant: '무신사', amount: -389_000, date: daysAgo(2) });
    expect(asked(old, [late], [old])).toBeUndefined();
    // Entering it by hand still asks about it.
    expect(holdChargeCandidates(old, [late]).map((t) => t.id)).toEqual([late.id]);
  });

  it('turned down, a charge is never linked or taken as paid early again', () => {
    const h = hold({ name: '애플스토어', amount: 1_390_000, createdAt: hoursAgo(26) });
    const paid = notice({ date: hoursAgo(23) });
    const [linked] = linkCharges(markPaidEarly([h], [paid]), [paid]);
    expect(linked).toMatchObject({ decision: 'buy', txId: paid.id, paidEarly: true });
    // 결정 취소 (or '아니에요' on 살게요's toast).
    const back = { ...linked, ...unlinkPatch(linked) };
    expect(back).toMatchObject({ notTx: [paid.id], paidEarly: false });
    expect(back.decision).toBeUndefined();
    expect(back.txId).toBeUndefined();
    expect(linkCharges(markPaidEarly([back], [paid]), [paid])[0]).toBe(back);
    expect(holdCharge(back, [paid], { byAmount: true })).toBeUndefined();
    expect(holdChargeCandidates(back, [paid])).toEqual([]);
    // Undecided again, it is asked about again.
    expect(holdsReady([back], NOW.getTime()).map((x) => x.id)).toEqual([h.id]);
    // '이미 결제됐어요' with no row found: only the paid-early mark goes.
    expect(unlinkPatch({ ...h, paidEarly: true })).toEqual({
      decision: undefined,
      decidedAt: undefined,
      txId: undefined,
      paidEarly: false,
    });
  });

  it('entering a held purchase by hand asks about every charge it may have been, nearest first', () => {
    const near = notice({ merchant: '무신사', amount: -392_000, date: daysAgo(2) });
    const nearer = notice({ merchant: '29CM', amount: -389_000, date: daysAgo(1) });
    const other = notice({ scope: 'business', amount: -389_000, date: daysAgo(1) });
    const tooFar = notice({ merchant: '하이마트', amount: -450_000, date: daysAgo(1) });
    expect(
      holdChargeCandidates(padding, [paidHotel, near, nearer, other, tooFar]).map((t) => t.id),
    ).toEqual([nearer.id, near.id, paidHotel.id]);
    // Not one linked to another hold.
    expect(holdChargeCandidates(padding, [near], new Set([near.id]))).toEqual([]);
  });
});

describe('I2/I3 on their own, a link or a paid-early mark needs the price and the ledger', () => {
  const hold = (over: Partial<Hold>): Hold => ({
    id: 'c',
    name: '쿠팡',
    amount: 400_000,
    scope: 'personal',
    createdAt: hoursAgo(30),
    ...over,
  });

  it('another 쿠팡 order far over the amount is not the held thing until 살게요 asks', () => {
    const order = notice({ merchant: '쿠팡', amount: -700_000, date: hoursAgo(20) });
    expect(linkCharges([hold({})], [order])[0].txId).toBeUndefined();
    expect(markPaidEarly([hold({})], [order])[0].paidEarly).toBeUndefined();
    expect(holdCharge(hold({}), [order])?.id).toBe(order.id);
    const skipped = hold({ decision: 'skip', decidedAt: hoursAgo(4), createdAt: hoursAgo(30) });
    expect(linkCharges([skipped], [order])[0]).toBe(skipped);
    // A little over is the held thing.
    const bought = notice({ merchant: '쿠팡', amount: -450_000, date: hoursAgo(20) });
    expect(linkCharges([hold({})], [bought])[0]).toMatchObject({
      decision: 'buy',
      txId: bought.id,
    });
  });

  it('a business order is not a personal hold paid early', () => {
    const biz = notice({
      merchant: '쿠팡',
      amount: -330_000,
      scope: 'business',
      cat: 'biz_packaging',
      date: hoursAgo(20),
    });
    const h = hold({ amount: 300_000 });
    expect(markPaidEarly([h], [biz])[0].paidEarly).toBeUndefined();
    expect(holdsReady(linkCharges(markPaidEarly([h], [biz]), [biz]), NOW.getTime())).toHaveLength(
      1,
    );
    // A 대납 hold's charge filed as 대납 in the business ledger is.
    const daenap = { ...h, reimburse: true as const };
    expect(markPaidEarly([daenap], [{ ...biz, reimburse: 'due' }])[0].paidEarly).toBe(true);
  });

  it('a hold the user said was not paid early is not marked again', () => {
    const paid = notice({ merchant: '쿠팡', amount: -400_000, date: hoursAgo(20) });
    const h = hold({ paidEarly: false });
    expect(markPaidEarly([h], [paid])[0]).toBe(h);
  });
});

describe('C27 a 대납 hold', () => {
  it('stays in the personal ledger and keeps 대납, its category and its card', () => {
    const h = makeHold(
      {
        name: '모니터',
        amount: 1_200_000,
        scope: 'personal',
        cat: 'shopping',
        acc: 'amex',
        reimburse: true,
      },
      NOW,
    );
    expect(h).toMatchObject({
      scope: 'personal',
      cat: 'shopping',
      acc: 'amex',
      reimburse: true,
    });
    expect(makeHold({ name: '의자', amount: 400_000, scope: 'personal' }, NOW)).not.toHaveProperty(
      'reimburse',
    );
  });

  it('finds its card charge even once the notice was filed as 대납 in the business ledger', () => {
    const h: Hold = {
      ...makeHold({ name: '모니터', amount: 1_200_000, scope: 'personal', reimburse: true }, NOW),
      createdAt: hoursAgo(26),
    };
    const paid = notice({
      amount: -1_200_000,
      merchant: 'LG전자 베스트샵',
      scope: 'business',
      reimburse: 'due',
      acc: 'amex',
      date: hoursAgo(2),
    });
    expect(holdCharge(h, [paid], { byAmount: true })?.id).toBe(paid.id);
    // A plain personal hold does not reach into the business ledger.
    expect(holdCharge({ ...h, reimburse: undefined }, [paid], { byAmount: true })).toBeUndefined();
  });

  it('on its own, takes no charge still in my ledger: 살게요 finds it, to file it as 대납', () => {
    const h: Hold = {
      ...makeHold({ name: '쿠팡', amount: 300_000, scope: 'personal', reimburse: true }, NOW),
      createdAt: hoursAgo(30),
    };
    const mine = notice({ merchant: '쿠팡', amount: -300_000, date: hoursAgo(20) });
    expect(markPaidEarly([h], [mine])[0].paidEarly).toBeUndefined();
    expect(linkCharges([h], [mine])[0].txId).toBeUndefined();
    expect(holdsReady([h], NOW.getTime()).map((x) => x.id)).toEqual([h.id]);
    expect(holdCharge(h, [mine], { byAmount: true })?.id).toBe(mine.id);
    // Once filed as 대납, it is the hold's on its own.
    const filed = { ...mine, scope: 'business' as const, reimburse: 'due' as const };
    expect(linkCharges([h], [filed])[0]).toMatchObject({ decision: 'buy', txId: mine.id });
  });
});

describe('C31 a shop sells more than its subscription', () => {
  const row = (over: Partial<Transaction>): Transaction => ({
    id: `s${seq++}`,
    date: daysAgo(4),
    amount: -7_890,
    cat: 'subs',
    merchant: '쿠팡(와우멤버십)',
    acc: 'card',
    scope: 'personal',
    source: 'notification',
    ...over,
  });
  const item = (over: Partial<RecurringItem>): RecurringItem => ({
    id: 'r1',
    name: '쿠팡 와우',
    emoji: '',
    amount: 7_890,
    day: 5,
    cat: 'subs',
    scope: 'personal',
    acc: 'card',
    mode: 'card',
    ...over,
  });

  it('a 쿠팡 order is not the 와우 charge', () => {
    const tx = [
      row({ merchant: '쿠팡', amount: -45_000, cat: 'shopping', date: daysAgo(1) }),
      row({}),
    ];
    const [r] = reviewSubscriptions([item({})], tx, null, NOW);
    expect(r.last?.amount).toBe(-7_890);
    expect(r.priceChanged).toBe(false);
  });

  it('nor a small order next to the billing day, when the charge at the price is there', () => {
    const tx = [
      row({ merchant: '쿠팡', amount: -8_900, cat: 'shopping', date: daysAgo(3) }),
      row({}),
    ];
    const [r] = reviewSubscriptions([item({})], tx, null, NOW);
    expect(r.last?.amount).toBe(-7_890);
    expect(r.priceChanged).toBe(false);
  });

  it('네이버플러스 is not every 네이버페이 purchase', () => {
    const tx = [
      row({ merchant: '네이버페이', amount: -32_000, cat: 'shopping', date: daysAgo(1) }),
    ];
    const [r] = reviewSubscriptions(
      [item({ name: '네이버플러스 멤버십', amount: 4_900 })],
      tx,
      null,
      NOW,
    );
    expect(r.last).toBeUndefined();
    expect(r.priceChanged).toBe(false);
  });

  it('KT is not KTX', () => {
    expect(sameShop('KTX', 'KT')).toBe(false);
    expect(sameShop('KTX 서울-부산', 'KT')).toBe(false);
    expect(sameShop('쿠팡이츠', '쿠팡')).toBe(false);
    expect(sameShop('쿠팡(와우멤버십)', '쿠팡 와우')).toBe(true);
    expect(sameShop('NETFLIX.COM', '넷플릭스')).toBe(true);
    const tx = [
      row({ merchant: 'KTX 서울-부산', amount: -59_800, cat: 'transit', date: daysAgo(4) }),
    ];
    const [r] = reviewSubscriptions(
      [item({ name: 'KT', amount: 55_000, cat: 'telecom' })],
      tx,
      null,
      NOW,
    );
    expect(r.last).toBeUndefined();
  });

  it('a pay app in front of the name is not another shop (I5)', () => {
    expect(sameShop('카카오페이 멜론', '멜론')).toBe(true);
    expect(sameShop('GOOGLE PLAY 멜론', '멜론')).toBe(true);
    expect(sameShop('카카오페이 멜론', '넷플릭스')).toBe(false);
    expect(sameShop('네이버페이', '쿠팡')).toBe(false);
    const [r] = reviewSubscriptions(
      [item({ name: '멜론', amount: 10_900, cat: 'subs', day: 5 })],
      [row({ merchant: '카카오페이 멜론', amount: -10_900, cat: 'culture' })],
      null,
      NOW,
    );
    expect(r.last?.merchant).toBe('카카오페이 멜론');
  });

  it('nor an order in the days before the billing day, before it comes (I7)', () => {
    const tx = [
      row({ merchant: '쿠팡', amount: -8_900, cat: 'shopping', date: hoursAgo(2) }),
      row({ date: daysAgo(27) }),
    ];
    const [r] = reviewSubscriptions([item({ day: 12 })], tx, null, NOW);
    expect(r.last?.amount).toBe(-7_890);
    expect(r.priceChanged).toBe(false);
    // Nor is it the first charge of a trial.
    const added = `r-${(NOW.getTime() - 5 * DAY).toString(36)}`;
    const [fresh] = reviewSubscriptions([item({ id: added, day: 12 })], tx.slice(0, 1), null, NOW);
    expect(fresh.last).toBeUndefined();
    expect(fresh.trial).toBe(false);
  });

  it('a new price charged a day or two early is flagged once the billing day is over', () => {
    const early = row({ merchant: 'NETFLIX.COM', amount: -17_000, date: daysAgo(1) });
    const before = row({ merchant: 'NETFLIX.COM', amount: -13_500, date: daysAgo(30) });
    const netflix = item({ name: '넷플릭스', amount: 13_500, day: 10 });
    const [now] = reviewSubscriptions([netflix], [early, before], null, NOW);
    expect(now.priceChanged).toBe(false);
    const [later] = reviewSubscriptions(
      [netflix],
      [early, before],
      null,
      new Date(NOW.getTime() + 3 * DAY),
    );
    expect(later.last?.amount).toBe(-17_000);
    expect(later.priceChanged).toBe(true);
  });

  it('a real price change on the billing day is still flagged', () => {
    const tx = [
      row({ merchant: 'NETFLIX.COM', amount: -17_000, date: daysAgo(1) }),
      row({ merchant: 'NETFLIX.COM', amount: -13_500, date: daysAgo(31) }),
    ];
    const [r] = reviewSubscriptions(
      [item({ name: '넷플릭스', amount: 13_500, day: 8 })],
      tx,
      null,
      NOW,
    );
    expect(r.last?.amount).toBe(-17_000);
    expect(r.priceChanged).toBe(true);
  });

  it('an item with no price still takes its shop’s latest charge', () => {
    const tx = [row({ merchant: '쿠팡', amount: -45_000, cat: 'shopping', date: daysAgo(1) })];
    const [r] = reviewSubscriptions([item({ amount: 0 })], tx, null, NOW);
    expect(r.last?.amount).toBe(-45_000);
    expect(r.priceChanged).toBe(false);
  });

  it('a purchase from before the item was added does not make it a trial', () => {
    const added = `r-${(NOW.getTime() - 5 * DAY).toString(36)}`;
    const [r] = reviewSubscriptions([item({ id: added })], [row({ date: daysAgo(20) })], null, NOW);
    expect(r.trial).toBe(false);
    const [trial] = reviewSubscriptions(
      [item({ id: added })],
      [row({ date: daysAgo(4) })],
      null,
      NOW,
    );
    expect(trial.trial).toBe(true);
  });

  it('자주 쓰는 거래: a 쿠팡 or KTX chip survives a registered 쿠팡 와우 or KT', () => {
    const typed = (merchant: string, amount: number, cat: string) =>
      Array.from({ length: 3 }, () =>
        row({ merchant, amount: -amount, cat, source: undefined, date: daysAgo(2) }),
      );
    const r = deriveTemplates(
      [
        ...typed('쿠팡', 32_000, 'shopping'),
        ...typed('KTX', 59_800, 'transit'),
        ...typed('쿠팡 와우', 7_890, 'subs'),
      ],
      {
        scope: 'personal',
        kind: 'expense',
        now: NOW,
        recurring: [item({}), item({ id: 'r2', name: 'KT', amount: 55_000, cat: 'telecom' })],
      },
    );
    expect(r.map((t) => t.merchant).sort()).toEqual(['KTX', '쿠팡']);
  });
});

describe('B5 찾은 구독: three months, or two of something that says it is one', () => {
  const row = (over: Partial<Transaction>): Transaction => ({
    id: `b${seq++}`,
    date: daysAgo(1),
    amount: -10_000,
    cat: 'etc',
    merchant: '가게',
    acc: 'card',
    scope: 'personal',
    source: 'notification',
    ...over,
  });
  const monthly = (over: Partial<Transaction>, ago: number[]) =>
    ago.map((n) => row({ ...over, date: daysAgo(n) }));
  const found = (rows: Transaction[]) =>
    detectSubscriptions(rows, [], NOW)
      .map((f) => f.merchant)
      .sort();

  it('two charges of fuel, a bakery or cosmetics are not a subscription', () => {
    expect(
      found([
        ...monthly({ merchant: 'OO주유소', cat: 'transit', amount: -60_000 }, [33, 3]),
        ...monthly({ merchant: '베이커리 카페', cat: 'date', amount: -18_000 }, [31, 1]),
        ...monthly({ merchant: '화장품 가게', cat: 'beauty', amount: -15_000 }, [30, 2]),
        ...monthly(
          { merchant: 'OO축산', cat: 'biz_purchase', amount: -400_000, scope: 'business' },
          [32, 2],
        ),
      ]),
    ).toEqual([]);
  });

  it('two are enough when the name or the category says subscription', () => {
    expect(
      found([
        ...monthly({ merchant: '네이버플러스 멤버십', cat: 'etc', amount: -4_900 }, [32, 2]),
        ...monthly({ merchant: 'CLAUDE.AI', cat: 'subs', amount: -29_000 }, [31, 1]),
        ...monthly({ merchant: '알뜰폰', cat: 'telecom', amount: -9_900 }, [30, 1]),
      ]),
    ).toEqual(['CLAUDE.AI', '네이버플러스 멤버십', '알뜰폰']);
  });

  it('…but not a name of everyday spending that only sounds like one (I4)', () => {
    expect(
      found([
        ...monthly(
          { merchant: '롯데프리미엄아울렛 파주', cat: 'shopping', amount: -89_000 },
          [33, 3],
        ),
        ...monthly({ merchant: 'GS칼텍스 프리미엄셀프', cat: 'transit', amount: -70_000 }, [31, 1]),
        ...monthly({ merchant: '프리미엄 한우 정육', cat: 'food', amount: -54_000 }, [30, 2]),
        ...monthly(
          { merchant: '정기 원재료', cat: 'biz_purchase', amount: -300_000, scope: 'business' },
          [32, 2],
        ),
      ]),
    ).toEqual([]);
    // Three months of it is a habit worth a look.
    expect(
      found(
        monthly({ merchant: '네이버플러스 멤버십', cat: 'shopping', amount: -4_900 }, [62, 32, 2]),
      ),
    ).toEqual(['네이버플러스 멤버십']);
  });

  it('three steady months of anything still count', () => {
    expect(
      found([
        ...monthly({ merchant: '후불교통', cat: 'transit', amount: -50_000 }, [92, 62, 32, 2]),
        ...monthly({ merchant: '쿠팡(와우멤버십)', cat: 'subs', amount: -7_890 }, [94, 64, 34, 4]),
      ]),
    ).toEqual(['쿠팡(와우멤버십)', '후불교통']);
  });
});

describe('C60 a back-dated entry meets its card notice', () => {
  const late = new Date(2026, 11, 9, 21, 0);
  const paid = notice({
    amount: -18_500,
    merchant: '우아한형제들',
    cat: 'food',
    date: new Date(2026, 11, 8, 12, 31).toISOString(),
  });
  const draft = (
    d: Date,
    over: Partial<{ amount: number; scope: 'personal' | 'business' }> = {},
  ) => ({
    amount: -18_500,
    date: d.toISOString(),
    scope: 'personal' as const,
    ...over,
  });

  it("'어제' typed at 21:00 finds yesterday's 12:31 notice", () => {
    const d = draft(new Date(2026, 11, 8, 21, 0));
    expect(notificationTwin([paid], d)).toBeUndefined();
    expect(noticeTwin([paid], d, late)?.id).toBe(paid.id);
    // 빠른 입력 '어제 배민 18500' carries the same date.
    const q = parseQuickText('어제 배민 18500', late);
    expect(
      q &&
        noticeTwin(
          [paid],
          { amount: -q.amount, date: q.date.toISOString(), scope: 'personal' },
          late,
        )?.id,
    ).toBe(paid.id);
  });

  it('not another day, another ledger or another amount', () => {
    expect(noticeTwin([paid], draft(new Date(2026, 11, 7, 21, 0)), late)).toBeUndefined();
    expect(
      noticeTwin([paid], draft(new Date(2026, 11, 8, 21, 0), { scope: 'business' }), late),
    ).toBeUndefined();
    expect(
      noticeTwin([paid], draft(new Date(2026, 11, 8, 21, 0), { amount: -18_000 }), late),
    ).toBeUndefined();
  });

  it('an entry for today keeps the one-hour window', () => {
    const today = notice({ amount: -18_500, date: new Date(2026, 11, 9, 12, 31).toISOString() });
    expect(noticeTwin([today], draft(late), late)).toBeUndefined();
    expect(noticeTwin([today], draft(new Date(2026, 11, 9, 13, 0)), late)?.id).toBe(today.id);
  });

  it('the question names the day when it was not today', () => {
    expect(noticeTwinTitle(paid, late)).toBe(
      '12월 8일 12:31에 자동 기록된 18,500원(우아한형제들)이 있어요',
    );
    expect(
      noticeTwinTitle({ ...paid, date: new Date(2026, 11, 9, 12, 31).toISOString() }, late),
    ).toBe('12:31에 자동 기록된 18,500원(우아한형제들)이 있어요');
  });
});

describe('C61 an amount spaced at 만 or 억', () => {
  it.each([
    ['스타벅스 1만 5천', 15_000, '스타벅스'],
    ['관리비 15만 3천원', 153_000, '관리비'],
    ['택시 1만 5000', 15_000, '택시'],
    ['전세 1억 2000만', 120_000_000, '전세'],
    ['12일 관리비 15만 3천원', 153_000, '관리비'],
    ['월급 300만 5천 입금', 3_005_000, '월급'],
    ['택시 1만 5,000', 15_000, '택시'],
    // I8: 천만 · 백만, and a 천 part followed by the rest.
    ['전세 1억 5천만', 150_000_000, '전세'],
    ['보증금 5천만원', 50_000_000, '보증금'],
    ['노트북 3백만', 3_000_000, '노트북'],
    ['배민 1만 8천 500', 18_500, '배민'],
    ['관리비 15만 3천 200원', 153_200, '관리비'],
    // R3: 천 and 백 inside the 만 group; after 억, a 천 or 백 with no 만 means 만, as said.
    ['2천5백만 전세', 25_000_000, '전세'],
    ['1억2천5백만', 125_000_000, ''],
    ['보증금 1억2천5백만', 125_000_000, '보증금'],
    ['보증금 1억 5천', 150_000_000, '보증금'],
    ['보증금 1억5천', 150_000_000, '보증금'],
    ['전세 1억 2천5백', 125_000_000, '전세'],
    ['스타벅스 1만 5천', 15_000, '스타벅스'],
    ['커피 2천5백', 2_500, '커피'],
  ])('%s → %i at %s', (line, amount, merchant) => {
    expect(parseQuickText(line, NOW)).toMatchObject({ amount, merchant });
  });

  it('leaves what is not one amount alone', () => {
    expect(parseQuickText('편의점 사용가능 50만 3천원', NOW)).toMatchObject({
      amount: 3_000,
      merchant: '편의점',
    });
    expect(parseQuickText('버스 2000 3천', NOW)).toMatchObject({ amount: 3_000 });
    expect(parseQuickText('월세 50만 관리비 10만', NOW)).toMatchObject({
      amount: 500_000,
      merchant: '월세 관리비 10만',
    });
    expect(parseQuickText('피자 1만 2판', NOW)).toMatchObject({ amount: 10_000 });
    // A 천 amount on its own does not take the next number.
    expect(parseQuickText('커피 5천 300', NOW)).toMatchObject({ amount: 5_000 });
    expect(parseQuickText('택시 1만 8천 50', NOW)).toMatchObject({ amount: 18_000 });
  });

  it('a hold line too', () => {
    expect(parseHoldText('보류 에어팟 35만 9천', NOW)).toEqual({ name: '에어팟', amount: 359_000 });
  });
});

describe("'31일' after a 30-day month", () => {
  it('means the last month that had a 31st', () => {
    const dec1 = new Date(2026, 11, 1, 9, 0);
    const q = parseQuickText('31일 관리비 15만', dec1);
    expect(q).toMatchObject({ amount: 150_000, merchant: '관리비' });
    expect(q?.date.getMonth()).toBe(9); // 10월 31일
    expect(q?.date.getDate()).toBe(31);
    const mar1 = new Date(2027, 2, 1, 9, 0);
    const r = parseQuickText('30일 관리비 15만', mar1);
    expect([r?.date.getFullYear(), r?.date.getMonth(), r?.date.getDate()]).toEqual([2027, 0, 30]);
  });
});
