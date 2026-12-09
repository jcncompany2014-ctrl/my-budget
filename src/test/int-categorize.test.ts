import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  autoCategorize,
  fallbackCategory,
  guessCategory,
  lookupMerchant,
} from '@/lib/auto-categorize';
import { expenseCategoriesByScope, incomeCategoriesByScope } from '@/lib/categories';
import {
  applyRules,
  type CategoryRule,
  categorySide,
  sameName,
  withRule,
} from '@/lib/category-rules';
import { type ImportContext, resolveCategory } from '@/lib/inbox-import';
import { parseQuickText, quickCategory, quickFits, resolveQuick } from '@/lib/quick-parse';
import { costPatch, toBusinessPatch, toPersonalPatch } from '@/lib/reimburse';
import type { Scope, Transaction } from '@/lib/types';

const NOW = new Date(2026, 11, 9, 12, 0, 0);
const daysAgo = (n: number) =>
  new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - n, 12).toISOString();

let seq = 0;
const row = (
  merchant: string,
  cat: string,
  ago: number,
  amount = -10_000,
  scope: Scope = 'personal',
): Transaction => ({
  id: `r${seq++}`,
  date: daysAgo(ago),
  amount,
  cat,
  merchant,
  acc: scope === 'business' ? 'biz' : 'card',
  scope,
});

const ctx = (over: Partial<ImportContext> = {}): ImportContext => ({
  accounts: [],
  history: [],
  rules: [],
  customCategories: [],
  fxRate: () => null,
  ...over,
});

/** A card charge read by the inbox, and the same name typed on 빠른 입력 — nothing learned yet. */
const fresh = (merchant: string, scope: Scope = 'personal') => {
  const card = resolveCategory(merchant, scope, ctx());
  const typed = quickCategory(merchant, scope, 'expense', [], []);
  return card === typed ? card : `${card} ≠ ${typed}`;
};

const line = (s: string) => {
  const q = parseQuickText(s, NOW);
  if (!q) throw new Error(`unparsed: ${s}`);
  return q;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('real merchants, nothing learned yet: rules → history → built-in table → 기타', () => {
  it.each([
    ['배달의민족', 'food'],
    ['(주)우아한형제들', 'food'],
    ['쿠팡이츠', 'food'],
    ['CoupangEats', 'food'],
    ['요기요', 'food'],
    ['스타벅스 역삼점', 'cafe'],
    ['STARBUCKS', 'cafe'],
    ['메가커피', 'cafe'],
    ['메가MGC커피 선릉역점', 'cafe'],
    ['카페 온도', 'cafe'],
    ['KT', 'telecom'],
    ['KT 통신요금', 'telecom'],
    ['SKT', 'telecom'],
    ['LG U+', 'telecom'],
    ['알뜰폰 요금', 'telecom'],
    ['통신비', 'telecom'],
    ['삼성화재', 'insurance'],
    ['현대해상', 'insurance'],
    ['DB손해보험', 'insurance'],
    ['운전자보험', 'insurance'],
    ['Claude.ai', 'subs'],
    ['CLAUDE.AI SUBSCRIPTION', 'subs'],
    ['ChatGPT', 'subs'],
    ['OPENAI *CHATGPT SUBSCR', 'subs'],
    ['주유소', 'transit'],
    ['GS칼텍스 역삼주유소', 'transit'],
    ['SK에너지', 'transit'],
    ['쿠팡', 'shopping'],
    ['Coupang', 'shopping'],
    ['쿠팡(쿠페이)', 'shopping'],
    ['아파트 관리비', 'living'],
    ['전기요금', 'living'],
    ['서울도시가스', 'living'],
    ['수도요금', 'living'],
    ['한국전력공사', 'living'],
    ['넷플릭스', 'subs'],
    ['NETFLIX.COM', 'subs'],
    ['유튜브 프리미엄', 'subs'],
    ['Spotify', 'subs'],
    ['처음 보는 가게', 'etc'],
  ])('%s → %s', (merchant, cat) => {
    expect(fresh(merchant)).toBe(cat);
  });

  it.each([
    ['정육점', 'biz_purchase'],
    ['OO축산', 'biz_purchase'],
    ['OO농산', 'biz_purchase'],
    ['식자재마트', 'biz_purchase'],
    ['포장재', 'biz_packaging'],
    ['OO포장', 'biz_packaging'],
    ['보냉백', 'biz_packaging'],
    ['아이스팩', 'biz_packaging'],
    ['CJ대한통운', 'biz_shipping'],
    ['우체국택배', 'biz_shipping'],
    ['로젠택배', 'biz_shipping'],
    ['토스페이먼츠', 'biz_fee'],
    ['네이버페이 수수료', 'biz_fee'],
  ])('business %s → %s', (merchant, cat) => {
    expect(fresh(merchant, 'business')).toBe(cat);
  });

  it('the business ledger files what nothing knows under 기타 경비, never a personal category', () => {
    for (const m of [
      '스타벅스',
      '쿠팡',
      'SK텔레콤',
      '처음 보는 가게',
      '포장마차',
      '배민 포장 주문',
      // Words of a hint in another sense: takeout, a cinema, a market, a boiler, a store, a tour.
      '배민 포장',
      '메가박스 코엑스',
      '경동시장',
      '경동나비엔',
      '우체국쇼핑',
      '한진관광',
    ]) {
      expect(fresh(m, 'business')).toBe('biz_etc');
    }
    expect(fresh('경동택배', 'business')).toBe('biz_shipping');
    expect(fresh('서울강남우체국', 'business')).toBe('biz_shipping');
    expect(fresh('한진택배', 'business')).toBe('biz_shipping');
  });

  it('기타 is the last word, per ledger and side', () => {
    expect(fallbackCategory('personal', 'expense')).toBe('etc');
    expect(fallbackCategory('business', 'expense')).toBe('biz_etc');
    expect(fallbackCategory('personal', 'income')).toBe('income');
    expect(fallbackCategory('business', 'income')).toBe('biz_other');
  });
});

describe('rule beats history beats the table', () => {
  const HIST = [row('GS25 역삼점', 'cafe', 2), row('GS25 역삼점', 'cafe', 9)];
  const RULES: CategoryRule[] = [{ id: 'r', match: 'gs25', cat: 'shopping' }];

  it('at every entry point', () => {
    expect(resolveCategory('GS25 역삼점', 'personal', ctx({ history: HIST, rules: RULES }))).toBe(
      'shopping',
    );
    expect(resolveCategory('GS25 역삼점', 'personal', ctx({ history: HIST }))).toBe('cafe');
    expect(resolveCategory('GS25 역삼점', 'personal', ctx())).toBe('living');
    expect(resolveQuick(line('GS25 역삼점 3000'), 'personal', HIST, RULES).cat).toBe('shopping');
    expect(resolveQuick(line('GS25 역삼점 3000'), 'personal', HIST, []).cat).toBe('cafe');
    expect(resolveQuick(line('GS25 역삼점 3000'), 'personal', [], []).cat).toBe('living');
  });

  it('another branch of a franchise follows how the franchise was filed, before the table', () => {
    expect(resolveCategory('GS25 선릉점', 'personal', ctx({ history: HIST }))).toBe('cafe');
  });

  it('an answer the entry cannot take passes the turn to the next', () => {
    // History says 이체; a card charge is spending, so the table answers.
    const moved = [row('GS25 역삼점', 'transfer', 1)];
    expect(resolveCategory('GS25 역삼점', 'personal', ctx({ history: moved }))).toBe('living');
    // So is a rule it cannot take.
    const rules: CategoryRule[] = [{ id: 'r', match: 'gs25', cat: 'transfer' }];
    expect(resolveCategory('GS25 역삼점', 'personal', ctx({ rules }))).toBe('living');
  });
});

describe('a franchise is not another one that shares its letters', () => {
  const H = [
    ...[1, 3, 5, 8, 12, 20].map((d) => row('쿠팡이츠', 'food', d)),
    row('KTX 서울-부산', 'transit', 2),
    row('KTX 서울-부산', 'transit', 30),
    row('스타벅스 강남점', 'date', 4),
    row('스타벅스 강남점', 'date', 9),
  ];

  it('쿠팡 is not 쿠팡이츠, KT is not KTX', () => {
    expect(H.length).toBeGreaterThanOrEqual(10); // Bayes is in play
    expect(autoCategorize('쿠팡', 'personal', H)).toBe('shopping');
    expect(autoCategorize('쿠팡 로켓배송', 'personal', H, 'expense')).toBe('shopping');
    expect(autoCategorize('KT', 'personal', H)).toBe('telecom');
    expect(autoCategorize('쿠팡이츠 역삼', 'personal', H)).toBe('food');
  });

  it('learns from the same franchise under another name or branch', () => {
    expect(autoCategorize('스타벅스 종로점', 'personal', H)).toBe('date');
    expect(resolveCategory('STARBUCKS', 'personal', ctx({ history: H }))).toBe('date');
  });

  it('in the business ledger too, from its own rows only', () => {
    const biz = [...H, row('Coupang', 'biz_packaging', 11, -80_000, 'business')];
    expect(autoCategorize('쿠팡 로켓배송', 'business', biz, 'expense')).toBe('biz_packaging');
    expect(autoCategorize('쿠팡 로켓배송', 'personal', biz, 'expense')).toBe('shopping');
  });
});

describe('the side of the amount', () => {
  const SHOP = [
    row('쿠팡', 'shopping', 3, -32_000),
    row('쿠팡', 'shopping', 10, -18_000),
    row('쿠팡', 'shopping', 2, 18_000), // a refund left under 쇼핑
  ];
  const PAY = [row('월급', 'salary', 5, 3_000_000), row('월급', 'salary', 35, 3_000_000)];
  const anything = () => true;

  it('money in never gets a spending category, from history or the table', () => {
    expect(autoCategorize('쿠팡', 'personal', SHOP, 'income')).toBeNull();
    expect(guessCategory('쿠팡', 'personal', SHOP, [], 'income', anything)).toBeNull();
    expect(resolveQuick(line('쿠팡 환불 18000'), 'personal', SHOP, [])).toEqual({
      cat: 'income',
      type: 'income',
      merchant: '쿠팡',
    });
    // A refund filed as one is what money in there is.
    const filed = [...SHOP, row('쿠팡', 'refund', 1, 5_000)];
    expect(guessCategory('쿠팡', 'personal', filed, [], 'income', anything)).toBe('refund');
  });

  it('a side that never saw the words gives no answer, however many rows it has', () => {
    const ledger = [
      ...[5, 35, 65, 95].map((d) => row('월급', 'salary', d, 3_000_000)),
      ...[1, 4, 9, 15, 22, 30].map((d) => row('쿠팡', 'shopping', d, -20_000)),
    ];
    // Bayes kept to money in knows only 급여: words seen under 쇼핑 are no reason for it.
    expect(autoCategorize('쿠팡 환불', 'personal', ledger, 'income')).toBeNull();
    expect(autoCategorize('환불', 'personal', ledger, 'income')).toBeNull();
    expect(resolveQuick(line('쿠팡 환불 20000'), 'personal', ledger, [])).toMatchObject({
      cat: 'income',
      type: 'income',
    });
    expect(autoCategorize('월급 정산', 'personal', ledger, 'expense')).toBeNull();
    expect(autoCategorize('월급날 보너스', 'personal', ledger, 'income')).toBe('salary');
  });

  it('money out never gets an income category', () => {
    expect(autoCategorize('월급', 'personal', PAY, 'expense')).toBeNull();
    expect(guessCategory('월급', 'personal', PAY, [], 'expense', anything)).toBeNull();
    expect(guessCategory('월급', 'personal', PAY, [], 'income', anything)).toBe('salary');
  });

  it('a custom category goes by the way its money moved', () => {
    const wine = [row('와인앤모어', 'cc-wine', 3, -45_000)];
    expect(autoCategorize('와인앤모어', 'personal', wine, 'expense')).toBe('cc-wine');
    expect(autoCategorize('와인앤모어', 'personal', wine, 'income')).toBeNull();
  });

  it('a rule for one side is not asked about the other', () => {
    const rules: CategoryRule[] = [
      { id: 'in', match: '쿠팡', cat: 'refund', exact: true },
      { id: 'out', match: '쿠팡', cat: 'living', exact: true },
    ];
    expect(applyRules('쿠팡', rules, 'personal', 'income')).toBe('refund');
    expect(applyRules('쿠팡', rules, 'personal', 'expense')).toBe('living');
    expect(resolveQuick(line('쿠팡 9900'), 'personal', [], rules).cat).toBe('living');
    expect(resolveQuick(line('쿠팡 환불 9900'), 'personal', [], rules).cat).toBe('refund');
  });

  it('the entry screen guesses for 수입 too, from what it offers', () => {
    const offered = (list: { id: string }[]) => (c: string) => list.some((x) => x.id === c);
    const income = offered(incomeCategoriesByScope('personal'));
    const spend = offered(expenseCategoriesByScope('personal'));
    expect(guessCategory('월급', 'personal', PAY, [], 'income', income)).toBe('salary');
    expect(guessCategory('쿠팡', 'personal', SHOP, [], 'income', income)).toBeNull();
    expect(income(fallbackCategory('personal', 'income'))).toBe(true);
    expect(guessCategory('쿠팡', 'personal', SHOP, [], 'expense', spend)).toBe('shopping');
  });

  it('sides of the built-in categories', () => {
    expect(categorySide('food')).toBe('expense');
    expect(categorySide('biz_packaging')).toBe('expense');
    expect(categorySide('salary')).toBe('income');
    expect(categorySide('biz_sales_market')).toBe('income');
    expect(categorySide('cc-wine')).toBeUndefined();
  });
});

describe('a rule of one ledger never wins in the other', () => {
  it('even newer and naming the whole merchant', () => {
    const rules: CategoryRule[] = [
      { id: 'b', match: '쿠팡', cat: 'biz_packaging', exact: true },
      { id: 'p', match: '쿠팡', cat: 'living' },
    ];
    expect(resolveCategory('쿠팡', 'personal', ctx({ rules }))).toBe('living');
    expect(resolveCategory('쿠팡', 'business', ctx({ rules }))).toBe('biz_packaging');
  });

  it('a typed line in 개인 ignores a 사업 rule and still learns from the table', () => {
    const rules: CategoryRule[] = [{ id: 'b', match: '쿠팡', cat: 'biz_packaging' }];
    expect(resolveQuick(line('쿠팡 9900'), 'personal', [], rules).cat).toBe('shopping');
    expect(resolveQuick(line('쿠팡 9900'), 'business', [], rules).cat).toBe('biz_packaging');
  });

  it('nor stands in front of a rule of this one', () => {
    const customCategories = [
      { id: 'cc-biz', name: '비품', emoji: '📎', color: '#888888', scope: 'business' as const },
    ];
    const rules: CategoryRule[] = [
      // An older rule with no ledger of its own, for a custom category of 사업.
      { id: 'old', match: '쿠팡', cat: 'cc-biz' },
      { id: 'p', match: '쿠팡', cat: 'living' },
    ];
    expect(resolveCategory('쿠팡', 'personal', ctx({ rules, customCategories }))).toBe('living');
    expect(resolveCategory('쿠팡', 'business', ctx({ rules, customCategories }))).toBe('cc-biz');
  });

  it("by the rule's own ledger, whatever its category", () => {
    const rules: CategoryRule[] = [{ id: 'x', match: '스타벅스', cat: 'food', scope: 'business' }];
    expect(applyRules('스타벅스', rules, 'personal')).toBeNull();
    expect(resolveCategory('스타벅스', 'personal', ctx({ rules }))).toBe('cafe');
    // …and a personal category is never filed in the business ledger.
    expect(resolveCategory('스타벅스', 'business', ctx({ rules }))).toBe('biz_etc');
  });
});

describe('a whole-name rule', () => {
  const rules: CategoryRule[] = [{ id: 'x', match: 'Coupang Eats', cat: 'date', exact: true }];

  it('matches the whole name, case and spaces aside', () => {
    expect(applyRules('COUPANG EATS', rules, 'personal')).toBe('date');
    expect(applyRules('coupangeats', rules, 'personal')).toBe('date');
    expect(applyRules(' Coupang  Eats ', rules, 'personal')).toBe('date');
  });

  it('never part of one', () => {
    expect(applyRules('Coupang Eats 역삼', rules, 'personal')).toBeNull();
    expect(resolveCategory('Coupang Eats 역삼', 'personal', ctx({ rules }))).toBe('food');
  });

  it('reads names the way "이 소비처 전부" picks the rows to move', () => {
    expect(sameName('STARBUCKS 역삼', 'starbucks역삼')).toBe(true);
    expect(sameName('스타벅스 역삼', '스타벅스 역삼 2호')).toBe(false);
    expect(sameName('', '')).toBe(false);
  });
});

describe('"이 소비처 전부" (withRule with an exact rule for the row\'s ledger)', () => {
  it('replaces only the rule for the same name in the same ledger on the same side', () => {
    const rules: CategoryRule[] = [
      { id: 'old', match: '쿠팡 ', cat: 'shopping' },
      { id: 'biz', match: '쿠팡', cat: 'biz_packaging' },
      { id: 'in', match: '쿠팡', cat: 'refund', scope: 'personal', exact: true },
      { id: 'other', match: '쿠팡이츠', cat: 'food' },
    ];
    const next = withRule(rules, {
      id: 'new',
      match: '쿠팡',
      cat: 'living',
      scope: 'personal',
      exact: true,
    });
    expect(next.map((r) => r.id)).toEqual(['new', 'biz', 'in', 'other']);
    expect(applyRules('쿠팡', next, 'personal', 'expense')).toBe('living');
    expect(applyRules('쿠팡', next, 'personal', 'income')).toBe('refund');
    expect(applyRules('쿠팡', next, 'business', 'expense')).toBe('biz_packaging');
    expect(applyRules('쿠팡이츠', next, 'personal', 'expense')).toBe('food');
  });
});

describe('대납 rows moving between ledgers', () => {
  const paid = (merchant: string): Transaction => ({
    ...row(merchant, 'biz_etc', 1, -33_000, 'business'),
    reimburse: 'due',
  });

  it('back to 개인 with nothing known: 기타, not 생활', () => {
    expect(toPersonalPatch(paid('동네 철물점'), []).cat).toBe('etc');
    expect(toPersonalPatch(paid('스타벅스'), []).cat).toBe('cafe');
  });

  it('follow my rules for the ledger they move to', () => {
    const rules: CategoryRule[] = [
      { id: 'b', match: '쿠팡', cat: 'biz_packaging' },
      { id: 'p', match: '쿠팡', cat: 'living' },
    ];
    const mine = { ...paid('쿠팡'), scope: 'personal' as const, cat: 'shopping' };
    expect(toBusinessPatch(mine, [], rules).cat).toBe('biz_packaging');
    expect(toPersonalPatch(paid('쿠팡'), [], rules).cat).toBe('living');
    expect(costPatch(paid('쿠팡'), true, [], rules).cat).toBe('biz_packaging');
    expect(toBusinessPatch(mine, [], [rules[1]]).cat).toBe('biz_etc');
  });
});

describe('빠른 입력 when the account is in the other ledger', () => {
  it('guesses again for that ledger', () => {
    const biz = [row('스타벅스 강남점', 'biz_meal', 3, -9_000, 'business')];
    expect(quickCategory('스타벅스', 'business', 'expense', [], [])).toBe('biz_etc');
    expect(quickCategory('스타벅스', 'business', 'expense', biz, [])).toBe('biz_meal');
    expect(quickCategory('스타벅스', 'personal', 'expense', biz, [])).toBe('cafe');
    expect(quickCategory('환불', 'business', 'income', [], [])).toBe('biz_other');
  });

  it('takes only a category of that ledger and side, never a transfer', () => {
    expect(quickFits('cafe', 'personal', 'expense')).toBe(true);
    expect(quickFits('cafe', 'business', 'expense')).toBe(false);
    expect(quickFits('salary', 'personal', 'expense')).toBe(false);
    expect(quickFits('saving', 'personal', 'expense')).toBe(false);
    expect(quickFits('biz_sales_market', 'business', 'income')).toBe(true);
  });

  it('reads the direction from the rows at the name, not the whole ledger', () => {
    const h = [row('엄마', 'gift', 3, 200_000), row('엄마', 'gift', 40, 100_000)];
    expect(lookupMerchant('엄마', 'personal', h)?.rows).toEqual([0, 1]);
    expect(resolveQuick(line('엄마 10만'), 'personal', h, [])).toEqual({
      cat: 'gift',
      type: 'income',
      merchant: '엄마',
    });
  });
});
