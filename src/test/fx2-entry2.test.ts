import { describe, expect, it } from 'vitest';
import { noticeTwin } from '@/lib/auto-categorize';
import { CATEGORIES } from '@/lib/categories';
import { favoriteOf, favoriteRow, savingsTransferTo } from '@/lib/favorites';
import {
  chargeLabel,
  heldTwins,
  holdCharge,
  holdChargeCandidates,
  holdPaidBy,
  linkCharges,
  linkedRows,
  markPaidEarly,
  releasePatch,
  skippedThisYear,
} from '@/lib/holds';
import { parseQuickText } from '@/lib/quick-parse';
import type { Account, Favorite, Hold, Transaction } from '@/lib/types';

const NOW = new Date(2026, 11, 9, 12, 0, 0);
const at = (day: number, hour = 12, min = 0) => new Date(2026, 11, day, hour, min).toISOString();

let seq = 0;
const notice = (over: Partial<Transaction>): Transaction => ({
  id: `n${seq++}`,
  date: at(5),
  amount: -100_000,
  cat: 'shopping',
  merchant: '가게',
  acc: 'card',
  scope: 'personal',
  source: 'notification',
  ...over,
});
const hold = (over: Partial<Hold>): Hold => ({
  id: 'h',
  name: '물건',
  amount: 100_000,
  scope: 'personal',
  createdAt: at(1, 10),
  ...over,
});

describe('R1 살게요 on a 대납 hold files nothing the user did not confirm', () => {
  const monitor = hold({
    id: 'monitor',
    name: '모니터',
    amount: 1_200_000,
    cat: 'shopping',
    acc: 'card',
    reimburse: true,
  });
  // An unrelated personal purchase within 10% of the held amount, since the hold.
  const himart = notice({
    id: 'himart',
    merchant: '하이마트',
    amount: -1_150_000,
    date: at(5, 15),
  });

  it('a personal charge found by amount is not taken: the entry screen asks about it', () => {
    // What 살게요 used to take — and file as 대납, moving it to the business ledger.
    expect(
      holdCharge(monitor, [himart], {
        byAmount: true,
        taken: linkedRows([monitor], monitor.id),
        rivals: [monitor],
      })?.id,
    ).toBe(himart.id);
    expect(holdPaidBy(monitor, [himart], [monitor])).toBeUndefined();
    // /add lists it with its date, amount and shop ('이 결제였나요?').
    expect(holdChargeCandidates(monitor, [himart]).map((t) => t.id)).toEqual([himart.id]);
    expect(heldTwins(monitor, undefined, [himart], [monitor]).map((t) => t.id)).toEqual([
      himart.id,
    ]);
  });

  it('…even one at the shop, or one it was paid early with', () => {
    const shop = notice({ id: 'lg', merchant: '모니터 할인점', amount: -1_200_000, date: at(2) });
    expect(holdPaidBy(monitor, [shop], [monitor])).toBeUndefined();
    expect(holdPaidBy({ ...monitor, paidEarly: true }, [himart], [monitor])).toBeUndefined();
  });

  it('a charge already filed as 대납 is linked as it is', () => {
    const filed = {
      ...himart,
      scope: 'business' as const,
      cat: 'biz_etc',
      reimburse: 'due' as const,
    };
    expect(holdPaidBy(monitor, [filed], [monitor])).toBe(filed);
  });

  it('a personal hold still takes its charge by amount, and a paid-early one with no row is paid', () => {
    const tv = { ...monitor, id: 'tv', reimburse: undefined };
    expect(holdPaidBy(tv, [himart], [tv])).toBe(himart);
    expect(holdPaidBy({ ...tv, paidEarly: true }, [], [tv])).toBe('paid');
    expect(holdPaidBy(tv, [], [tv])).toBeUndefined();
    // Its own link, whatever the rules say now.
    const linked = notice({ id: 'linked', merchant: '다른 가게', amount: -50_000 });
    expect(holdPaidBy({ ...tv, txId: 'linked' }, [linked], [tv])).toBe(linked);
  });

  it('the toast names the row with its amount', () => {
    expect(chargeLabel(himart)).toBe('하이마트 1,150,000원');
  });
});

describe('R2 two holds for one shop', () => {
  const ipad = hold({ id: 'ipad', name: '애플 아이패드', amount: 1_390_000, createdAt: at(4) });
  const iphone = hold({ id: 'iphone', name: '애플 아이폰', amount: 1_550_000, createdAt: at(5) });
  const apple = notice({
    id: 'apple',
    merchant: 'APPLE STORE',
    amount: -1_550_000,
    date: at(8),
  });

  it('a charge goes to the hold nearest its amount, not the older one', () => {
    const [a, b] = linkCharges([ipad, iphone], [apple]);
    expect(a).toBe(ipad);
    expect(b).toMatchObject({ txId: apple.id, decision: 'buy' });
    // Written the other way round, the same.
    const older = { ...iphone, createdAt: at(3) };
    expect(linkCharges([older, ipad], [apple]).map((h) => h.txId)).toEqual([apple.id, undefined]);
    // 살게요 asks the same way.
    expect(holdPaidBy(ipad, [apple], [ipad, iphone])).toBeUndefined();
    expect(holdPaidBy(iphone, [apple], [ipad, iphone])).toBe(apple);
    // A lone hold for the shop still takes it.
    expect(holdCharge(ipad, [apple])?.id).toBe(apple.id);
  });

  it('two charges, one each', () => {
    const pad = notice({ id: 'pad', merchant: 'APPLE STORE', amount: -1_390_000, date: at(7) });
    expect(linkCharges([ipad, iphone], [pad, apple]).map((h) => h.txId)).toEqual([
      pad.id,
      apple.id,
    ]);
  });

  it('a hold linked earlier in the pass claims no other charge', () => {
    const small = hold({ id: 'small', name: '쿠팡', amount: 300_000, createdAt: at(1, 9) });
    const big = hold({ id: 'big', name: '쿠팡', amount: 340_000, createdAt: at(1, 21) });
    const first = notice({ id: 'first', merchant: '쿠팡', amount: -300_000, date: at(2) });
    const second = notice({ id: 'second', merchant: '쿠팡', amount: -315_000, date: at(3) });
    expect(linkCharges([small, big], [first, second]).map((h) => h.txId)).toEqual([
      first.id,
      second.id,
    ]);
  });

  it('paid early: only the hold nearest the amount', () => {
    const soon = notice({
      id: 'soon',
      merchant: 'APPLE STORE',
      amount: -1_550_000,
      date: at(5, 18),
    });
    const marked = markPaidEarly([{ ...ipad, createdAt: at(5, 9) }, iphone], [soon]);
    expect(marked.map((h) => h.paidEarly)).toEqual([undefined, true]);
  });

  it('/add still asks about the same payment when another hold has it', () => {
    const ipadLinked = { ...ipad, txId: apple.id, decision: 'buy' as const, decidedAt: apple.date };
    const holds = [ipadLinked, iphone];
    // The hold's own candidates leave it out…
    expect(holdChargeCandidates(iphone, [apple], linkedRows(holds, iphone.id))).toEqual([]);
    // …the same-amount twin does not, once.
    expect(heldTwins(iphone, apple, [apple], holds).map((t) => t.id)).toEqual([apple.id]);
    expect(heldTwins({ ...iphone, notTx: [apple.id] }, apple, [apple], holds)).toEqual([]);
    expect(heldTwins(ipadLinked, apple, [apple], holds).map((t) => t.id)).toEqual([apple.id]);
  });

  it('the hold that loses the row is open again — or still let go', () => {
    const bought = { ...ipad, txId: apple.id, decision: 'buy' as const, decidedAt: apple.date };
    expect({ ...bought, ...releasePatch(bought, apple.id) }).toMatchObject({
      decision: undefined,
      txId: undefined,
      notTx: [apple.id],
    });
    const letGo = { ...ipad, decision: 'skip' as const, decidedAt: at(6), txId: apple.id };
    const back = { ...letGo, ...releasePatch(letGo, apple.id) };
    expect(back).toMatchObject({ decision: 'skip', decidedAt: at(6), notTx: [apple.id] });
    expect(back.txId).toBeUndefined();
    expect(skippedThisYear([back], NOW)).toEqual({ total: 1_390_000, count: 1 });
  });
});

describe('R3 a glued amount (the 2천5백만 · 1억5천 cases are in fix-entry C61)', () => {
  it('never cuts an amount after one of its units', () => {
    // Unreadable as a whole: nothing, not "1백" and 2천만.
    expect(parseQuickText('전세 1백2천만', NOW)).toBeNull();
    // A name that starts with a unit word still lets its amount go.
    expect(parseQuickText('만두5천', NOW)).toMatchObject({ amount: 5_000, merchant: '만두' });
    expect(parseQuickText('천안호두과자1만', NOW)).toMatchObject({
      amount: 10_000,
      merchant: '천안호두과자',
    });
    expect(parseQuickText('스타벅스5천원', NOW)).toMatchObject({
      amount: 5_000,
      merchant: '스타벅스',
    });
  });
});

describe('R4 a ★ saved from an entry and tapped on 빠른 입력', () => {
  const acc = (over: Partial<Account>): Account => ({
    id: 'x',
    name: '계좌',
    bank: '은행',
    type: 'bank',
    balance: 0,
    color: '#000',
    scope: 'personal',
    ...over,
  });
  const main = acc({ id: 'main', main: true });
  const card = acc({ id: 'card', type: 'card' });
  const savings = acc({ id: 'savings', savingsTarget: true });
  const bizMain = acc({ id: 'biz', scope: 'business', main: true });
  const all = [main, card, savings, bizMain];
  const personal = all.filter((a) => a.scope === 'personal');
  const ctx = { accounts: personal, allAccounts: all, history: [], rules: [] };

  it('a 대납 entry is saved in 개인 and replays as 대납', () => {
    const fav = favoriteOf(
      {
        name: '모니터암',
        amount: 89_000,
        cat: 'shopping',
        acc: 'card',
        scope: 'personal',
        type: 'expense',
        reimburse: true,
      },
      NOW,
    ) as Favorite;
    expect(fav).toMatchObject({ scope: 'personal', cat: 'shopping', reimburse: true });
    expect(fav.emoji).toBe(CATEGORIES.shopping.emoji);
    const row = favoriteRow(fav, ctx, NOW);
    expect(row).toMatchObject({
      amount: -89_000,
      acc: 'card',
      scope: 'business',
      reimburse: 'due',
      merchant: '모니터암',
      createdAt: NOW.toISOString(),
      id: `tn-${NOW.getTime().toString(36)}`,
    });
    expect(CATEGORIES[row?.cat ?? '']?.scope).toBe('business');
  });

  it('a plain ★ replays as it was saved; one whose account is gone uses the usual one', () => {
    const fav = favoriteOf(
      { name: '점심', amount: 9_000, cat: 'food', acc: 'card', scope: 'personal', type: 'expense' },
      NOW,
    ) as Favorite;
    expect(fav).not.toHaveProperty('reimburse');
    expect(favoriteRow(fav, ctx, NOW)).toMatchObject({
      scope: 'personal',
      acc: 'card',
      cat: 'food',
    });
    expect(favoriteRow({ ...fav, acc: 'gone' }, ctx, NOW)?.acc).toBe('main');
    expect(
      favoriteRow({ ...fav, acc: 'gone' }, { ...ctx, accounts: [], allAccounts: [] }, NOW),
    ).toBeNull();
    expect(
      favoriteOf(
        {
          name: '점심',
          amount: 9_000,
          cat: 'no-such-category',
          acc: 'card',
          scope: 'personal',
          type: 'expense',
        },
        NOW,
      ),
    ).toBeNull();
  });

  it('a 저축 entry moved into the savings account offers no ★', () => {
    const entry = {
      scope: 'personal' as const,
      type: 'expense' as const,
      cat: 'saving',
      acc: 'main',
    };
    expect(savingsTransferTo(personal, entry)?.id).toBe('savings');
    expect(savingsTransferTo(personal, { ...entry, acc: 'savings' })).toBeUndefined();
    expect(savingsTransferTo(personal, { ...entry, cat: 'food' })).toBeUndefined();
    expect(savingsTransferTo(personal, { ...entry, type: 'income' })).toBeUndefined();
    expect(
      savingsTransferTo([bizMain], { ...entry, scope: 'business', acc: 'biz' }),
    ).toBeUndefined();
    expect(savingsTransferTo(personal, { ...entry, acc: 'gone' })).toBeUndefined();
  });
});

describe('item 5: the entry screen checks its own account and a back-dated day', () => {
  const late = new Date(2026, 11, 9, 21, 0);
  // The notice was filed in the business ledger, on the personal card.
  const filed = notice({
    id: 'filed',
    amount: -18_500,
    merchant: '배민',
    scope: 'business',
    cat: 'biz_meal',
    date: new Date(2026, 11, 8, 12, 31).toISOString(),
  });
  const draft = {
    amount: -18_500,
    date: new Date(2026, 11, 8, 21, 0).toISOString(),
    scope: 'personal' as const,
  };

  it('a back-dated entry on the same card finds it in the other ledger', () => {
    expect(noticeTwin([filed], { ...draft, acc: 'card', backdated: true }, late)?.id).toBe(
      filed.id,
    );
    expect(noticeTwin([filed], { ...draft, backdated: true }, late)).toBeUndefined();
    expect(noticeTwin([filed], { ...draft, acc: 'other', backdated: true }, late)).toBeUndefined();
  });

  it('a back-dated personal entry finds the day’s notice filed as 대납, account or not', () => {
    const daenap = { ...filed, reimburse: 'due' as const, acc: 'other-card' };
    expect(noticeTwin([daenap], draft, late)?.id).toBe(daenap.id);
    expect(noticeTwin([daenap], { ...draft, scope: 'business' }, late)?.id).toBe(daenap.id);
  });

  it('within the hour on the same card, and the flag decides the day', () => {
    const today = { ...filed, date: new Date(2026, 11, 9, 20, 40).toISOString() };
    expect(noticeTwin([today], { ...draft, date: late.toISOString(), acc: 'card' }, late)?.id).toBe(
      today.id,
    );
    expect(noticeTwin([filed], { ...draft, acc: 'card', backdated: false }, late)).toBeUndefined();
  });
});
