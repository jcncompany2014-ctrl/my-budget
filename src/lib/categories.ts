import { findBrand } from '@/lib/brands';
import type { Category, Scope } from '@/lib/types';

export const CATEGORIES: Record<string, Category> = {
  // ─── Personal expense ───
  food: { id: 'food', name: '식비', emoji: '🍚', color: '#FF8A1F', scope: 'personal' },
  cafe: { id: 'cafe', name: '카페·간식', emoji: '☕', color: '#A47148', scope: 'personal' },
  transit: { id: 'transit', name: '교통', emoji: '🚇', color: '#3182F6', scope: 'personal' },
  shopping: { id: 'shopping', name: '쇼핑', emoji: '🛍️', color: '#F472B6', scope: 'personal' },
  living: { id: 'living', name: '생활', emoji: '🏠', color: '#14B8A6', scope: 'personal' },
  health: { id: 'health', name: '의료·건강', emoji: '💊', color: '#EF4444', scope: 'personal' },
  beauty: { id: 'beauty', name: '미용', emoji: '💄', color: '#EC4899', scope: 'personal' },
  culture: { id: 'culture', name: '문화·여가', emoji: '🎬', color: '#8B5CF6', scope: 'personal' },
  pet: { id: 'pet', name: '반려', emoji: '🐶', color: '#F59E0B', scope: 'personal' },
  travel: { id: 'travel', name: '여행', emoji: '✈️', color: '#06B6D4', scope: 'personal' },
  education: { id: 'education', name: '교육', emoji: '📚', color: '#4F46E5', scope: 'personal' },
  subs: { id: 'subs', name: '구독', emoji: '🔁', color: '#0EA5E9', scope: 'personal' },
  date: { id: 'date', name: '데이트', emoji: '💞', color: '#F43F5E', scope: 'personal' },
  telecom: { id: 'telecom', name: '통신', emoji: '📱', color: '#6366F1', scope: 'personal' },
  insurance: { id: 'insurance', name: '보험', emoji: '🛡️', color: '#0D9488', scope: 'personal' },
  etc: { id: 'etc', name: '기타', emoji: '🧺', color: '#94A3B8', scope: 'personal' },
  transfer: { id: 'transfer', name: '이체', emoji: '↔️', color: '#94A3B8', scope: 'personal' },
  saving: { id: 'saving', name: '저축', emoji: '🌱', color: '#1FBA6E', scope: 'personal' },
  // Interest is the cost of a loan; the principal part of a payment only moves
  // money from an account to the debt, so it is posted separately and not as spending.
  loan_payment: {
    id: 'loan_payment',
    name: '대출 이자',
    emoji: '🏛️',
    color: '#64748B',
    scope: 'personal',
  },
  // Personal: paying down a loan is money that left the household budget, so the
  // whole instalment — principal and interest — counts as spending.
  loan_principal: {
    id: 'loan_principal',
    name: '대출 원금',
    emoji: '🏛️',
    color: '#94A3B8',
    scope: 'personal',
  },
  // Business: repaying principal is not a cost, only the interest is.
  biz_loan_principal: {
    id: 'biz_loan_principal',
    name: '대출 원금',
    emoji: '🏛️',
    color: '#94A3B8',
    scope: 'business',
  },
  // 잔액 보정 — brings a balance in line with the bank; neither income nor spending.
  adjust: { id: 'adjust', name: '잔액 보정', emoji: '⚖️', color: '#94A3B8', scope: 'personal' },

  // ─── Personal income ───
  salary: {
    id: 'salary',
    name: '급여',
    emoji: '💼',
    color: '#00B956',
    kind: 'income',
    scope: 'personal',
  },
  bonus: {
    id: 'bonus',
    name: '상여·인센티브',
    emoji: '🎁',
    color: '#10B981',
    kind: 'income',
    scope: 'personal',
  },
  side: {
    id: 'side',
    name: '부수입',
    emoji: '💻',
    color: '#22C55E',
    kind: 'income',
    scope: 'personal',
  },
  interest: {
    id: 'interest',
    name: '이자·배당',
    emoji: '🏦',
    color: '#0EA5E9',
    kind: 'income',
    scope: 'personal',
  },
  refund: {
    id: 'refund',
    name: '환급·환불',
    emoji: '↩️',
    color: '#3182F6',
    kind: 'income',
    scope: 'personal',
  },
  gift: {
    id: 'gift',
    name: '용돈·선물',
    emoji: '❤️',
    color: '#EC4899',
    kind: 'income',
    scope: 'personal',
  },
  income: {
    id: 'income',
    name: '기타 수입',
    emoji: '💰',
    color: '#84CC16',
    kind: 'income',
    scope: 'personal',
  },

  // ─── Business expense ───
  biz_purchase: {
    id: 'biz_purchase',
    name: '원재료',
    emoji: '📦',
    color: '#F97316',
    scope: 'business',
  },
  biz_packaging: {
    id: 'biz_packaging',
    name: '포장재·보냉재',
    emoji: '🧊',
    color: '#F59E0B',
    scope: 'business',
  },
  biz_shipping: {
    id: 'biz_shipping',
    name: '배송비',
    emoji: '🚚',
    color: '#06B6D4',
    scope: 'business',
  },
  biz_rent: { id: 'biz_rent', name: '임대료', emoji: '🏢', color: '#0EA5E9', scope: 'business' },
  biz_payroll: {
    id: 'biz_payroll',
    name: '인건비',
    emoji: '👥',
    color: '#3182F6',
    scope: 'business',
  },
  biz_utility: {
    id: 'biz_utility',
    name: '관리비·공과금',
    emoji: '💡',
    color: '#FBBF24',
    scope: 'business',
  },
  biz_cloud: {
    id: 'biz_cloud',
    name: '통신·클라우드',
    emoji: '☁️',
    color: '#6366F1',
    scope: 'business',
  },
  biz_marketing: {
    id: 'biz_marketing',
    name: '마케팅·광고',
    emoji: '📣',
    color: '#EC4899',
    scope: 'business',
  },
  biz_supplies: {
    id: 'biz_supplies',
    name: '사무용품',
    emoji: '🖇️',
    color: '#A47148',
    scope: 'business',
  },
  biz_meal: {
    id: 'biz_meal',
    name: '거래처 식대',
    emoji: '🍽️',
    color: '#FF8A1F',
    scope: 'business',
  },
  biz_travel: {
    id: 'biz_travel',
    name: '출장·교통',
    emoji: '🚗',
    color: '#06B6D4',
    scope: 'business',
  },
  biz_insurance: {
    id: 'biz_insurance',
    name: '보험·4대보험',
    emoji: '🛡️',
    color: '#14B8A6',
    scope: 'business',
  },
  biz_tax: { id: 'biz_tax', name: '세금·공과', emoji: '🧾', color: '#EF4444', scope: 'business' },
  biz_fee: {
    id: 'biz_fee',
    name: '결제·판매 수수료',
    emoji: '💳',
    color: '#8B95A1',
    scope: 'business',
  },
  // 이자비용: a loan's or a 마이너스 통장's interest — a cost, with no VAT in it.
  // Rows filed before it existed stay 대출 이자 ('loan_payment').
  biz_interest: {
    id: 'biz_interest',
    name: '대출 이자',
    emoji: '🏛️',
    color: '#64748B',
    scope: 'business',
  },
  biz_lab: {
    id: 'biz_lab',
    name: '성분분석·인허가',
    emoji: '🧪',
    color: '#10B981',
    scope: 'business',
  },
  // An asset bought, not a cost of the month: outside 영업이익, inside 부가세 매입.
  biz_capex: {
    id: 'biz_capex',
    name: '설비·시설',
    emoji: '🏭',
    color: '#475569',
    scope: 'business',
  },
  // Money that comes back when the lease ends (임차보증금): never a cost.
  biz_deposit: {
    id: 'biz_deposit',
    name: '보증금',
    emoji: '🔑',
    color: '#64748B',
    scope: 'business',
  },
  biz_etc: { id: 'biz_etc', name: '기타 경비', emoji: '🧰', color: '#94A3B8', scope: 'business' },
  biz_transfer: {
    id: 'biz_transfer',
    name: '이체',
    emoji: '↔️',
    color: '#94A3B8',
    scope: 'business',
  },
  biz_owner_draw: {
    id: 'biz_owner_draw',
    name: '대표 인출',
    emoji: '🚪',
    color: '#6B7684',
    scope: 'business',
  },

  // ─── Business income ───
  biz_sales_sub: {
    id: 'biz_sales_sub',
    name: '정기구독 매출',
    emoji: '🔁',
    color: '#00B956',
    kind: 'income',
    scope: 'business',
  },
  biz_sales_card: {
    id: 'biz_sales_card',
    name: '단건 매출',
    emoji: '💳',
    color: '#00B956',
    kind: 'income',
    scope: 'business',
  },
  biz_sales_cash: {
    id: 'biz_sales_cash',
    name: '현금 매출',
    emoji: '💵',
    color: '#1FBA6E',
    kind: 'income',
    scope: 'business',
    hidden: true,
  },
  biz_sales_market: {
    id: 'biz_sales_market',
    name: '스마트스토어·마켓',
    emoji: '🛒',
    color: '#22C55E',
    kind: 'income',
    scope: 'business',
  },
  biz_sales_xfer: {
    id: 'biz_sales_xfer',
    name: '계좌 매출',
    emoji: '🏦',
    color: '#10B981',
    kind: 'income',
    scope: 'business',
  },
  biz_sales_app: {
    id: 'biz_sales_app',
    name: '배달앱 매출',
    emoji: '🛵',
    color: '#22C55E',
    kind: 'income',
    scope: 'business',
    hidden: true,
  },
  biz_other: {
    id: 'biz_other',
    name: '기타 매출',
    emoji: '💰',
    color: '#84CC16',
    kind: 'income',
    scope: 'business',
  },
  biz_capital: {
    id: 'biz_capital',
    name: '투자·출자금',
    emoji: '💼',
    color: '#3182F6',
    kind: 'income',
    scope: 'business',
  },
  // Money in that is not revenue: 세금 환급, 이자, 보증금 반환 차액 …
  biz_nonop: {
    id: 'biz_nonop',
    name: '환급·이자 (매출 아님)',
    emoji: '↩️',
    color: '#0EA5E9',
    kind: 'income',
    scope: 'business',
  },

  // Personal income for owner — when business pays the owner
  owner_pay: {
    id: 'owner_pay',
    name: '대표 보수',
    emoji: '💵',
    color: '#3182F6',
    kind: 'income',
    scope: 'personal',
  },
};

export const isIncomeCategory = (catId: string) => CATEGORIES[catId]?.kind === 'income';

/** Business money in that is never 매출: 투자·출자금 and 환급·이자. */
const NOT_REVENUE = new Set(['biz_capital', 'biz_nonop']);

/**
 * 매출 — every business income category, hidden legacy ones (현금 · 배달앱)
 * included, except money in that is not a sale. The one list behind the P&L,
 * 부가세 매출세액 and the 종합소득세 총수입금액.
 */
export const REVENUE_CATS: ReadonlySet<string> = new Set(
  Object.values(CATEGORIES)
    .filter((c) => c.scope === 'business' && c.kind === 'income' && !NOT_REVENUE.has(c.id))
    .map((c) => c.id),
);

export const isRevenueCategory = (catId: string) => REVENUE_CATS.has(catId);

export const isTransferCategory = (catId: string) =>
  catId === 'transfer' ||
  catId === 'biz_transfer' ||
  catId === 'biz_owner_draw' ||
  catId === 'biz_capital' ||
  catId === 'owner_pay';

/** Posted by the app itself (in either ledger), never picked by hand. */
const SYSTEM_CATS = new Set(['loan_principal', 'biz_loan_principal', 'adjust']);

export const categoriesByScope = (scope: Scope) =>
  Object.values(CATEGORIES).filter((c) => c.scope === scope && !SYSTEM_CATS.has(c.id) && !c.hidden);

export const expenseCategoriesByScope = (scope: Scope) =>
  categoriesByScope(scope).filter((c) => c.kind !== 'income' && !isTransferCategory(c.id));

// 투자·출자금 is offered as money in (an angel investment arrives as a deposit),
// though it stays out of revenue everywhere — see REVENUE_CATS above and
// TRANSFER_LIKE_CATS in format.ts.
export const incomeCategoriesByScope = (scope: Scope) =>
  categoriesByScope(scope).filter(
    (c) => c.kind === 'income' && (!isTransferCategory(c.id) || c.id === 'biz_capital'),
  );

/**
 * What a recorded row can be filed under. Money in is income — or money back,
 * which goes under the spending it came from and lowers it.
 */
export const categoriesForRow = (amount: number, scope: Scope) =>
  amount > 0
    ? [...incomeCategoriesByScope(scope), ...expenseCategoriesByScope(scope)]
    : expenseCategoriesByScope(scope);

/** Suggest a category by merchant name. Heuristic mapping. */
const MERCHANT_HINTS: Array<[RegExp, string]> = [
  [
    /스타벅스|투썸|이디야|메가\s?(?:커피|mgc|엠지씨)|컴포즈|폴바셋|할리스|빽다방|커피|cafe|coffee|카페|파리바게뜨|뚜레쥬르|베이커리|빵집|제과|던킨|배스킨|베스킨|설빙|공차|디저트|도넛/i,
    'cafe',
  ],
  [
    /치킨|피자|마라탕|김밥|버거|맥도날드|롯데리아|버거킹|kfc|서브웨이|식당|국밥|돈까스|돈가스|치즈|푸드|만두|냉면|쌀국수|식사|레스토랑|배달|배민|요기요|쿠팡이츠|본죽|도시락|한솥|분식|떡볶이|순대|백반|한식|중식|일식|초밥|스시|라멘|우동|짜장|짬뽕|족발|보쌈|곱창|삼겹|갈비|칼국수|국수|덮밥|뷔페|샐러드|포케|토스트|\bbhc\b|\bbbq\b|굽네|맘스터치|도미노|파파존스/i,
    'food',
  ],
  [
    /지하철|버스|택시|kakao\s?t|카카오\s?t|타다|티머니|코레일|\bktx\b|\bsrt\b|gs칼텍스|sk엔크린|s-oil|에쓰오일|주유/i,
    'transit',
  ],
  // Convenience stores were filed under 교통 by mistake — they're everyday 생활 spend.
  [/편의점|gs25|\bcu\b|세븐일레븐|7-eleven|이마트24|emart24|미니스톱/i, 'living'],
  [/cgv|메가박스|롯데시네마|영화|뮤지컬|콘서트|스파|찜질방|문화/i, 'culture'],
  [/올리브영|화장품|미용실|네일|헤어|뷰티|피부과|에스테틱/i, 'beauty'],
  // Before 의료·건강: "국민건강보험" is a premium, not a clinic.
  [
    /삼성화재|현대해상|db손해|db손보|kb손해|메리츠화재|한화손해|흥국화재|롯데손해|하나손해|캐롯손해|mg손해|농협손해|삼성생명|한화생명|교보생명|신한라이프|kb라이프|aia생명|라이나생명|동양생명|미래에셋생명|농협생명|흥국생명|abl생명|메트라이프|보험료|보험/i,
    'insurance',
  ],
  [/약국|병원|의원|치과|한의원|건강|영양제/i, 'health'],
  [
    /무신사|29cm|쿠팡|네이버쇼핑|11번가|지마켓|옥션|이마트|홈플러스|롯데마트|다이소|이케아/i,
    'shopping',
  ],
  // Before the 관리비 row of 생활: a phone or internet bill is 통신.
  [
    /\bkt\b|케이티|skt|sk텔레콤|lg\s?u\+|엘지유플러스|통신비|알뜰폰|헬로모바일|리브\s?엠|리브\s?m|liiv\s?m|kt\s?엠모바일|kt\s?m\s?모바일|브로드밴드|헬로비전|스카이라이프|세븐모바일|토스모바일|휴대폰\s?요금|핸드폰\s?요금/i,
    'telecom',
  ],
  // '한국전력공사' is the electricity bill.
  [/관리비|전기|전력|한전|수도|가스/i, 'living'],
  [/펫|동물병원|사료|반려/i, 'pet'],
  [/항공|호텔|여행|에어비앤비|airbnb/i, 'travel'],
  [/학원|교육|책|서점|yes24|알라딘|문제집|유데미|udemy|coursera|클래스101/i, 'education'],
  [
    /정기|구독|멤버십|premium|notion|chatgpt|claude|netflix|넷플릭스|유튜브|youtube|spotify|디즈니/i,
    'subs',
  ],
];

/**
 * Brands whose registry entry predates a more specific category: the carriers
 * were filed under 생활 before 통신 existed, and streaming under 문화 before
 * 구독 did.
 */
const BRAND_CAT: Record<string, string> = {
  skt: 'telecom',
  kt: 'telecom',
  lguplus: 'telecom',
  netflix: 'subs',
  youtube: 'subs',
  spotify: 'subs',
  disney: 'subs',
  tving: 'subs',
  wavve: 'subs',
  watcha: 'subs',
  melon: 'subs',
  coupangplay: 'subs',
};

/**
 * The business ledger's own table — [words, category, unless the name has
 * these]: brand categories are personal (a 스타벅스 there is 거래처 식대 or
 * not, a 쿠팡 order 원재료 or 포장재), so only these words.
 */
const BUSINESS_HINTS: Array<[RegExp, string, RegExp?]> = [
  // Not takeout ('포장마차', '포장 주문', '배민 포장') or a cinema (메가박스).
  [
    /포장|박스|보냉|아이스팩|드라이아이스|완충/i,
    'biz_packaging',
    /포장마차|포장\s?주문|배민|배달의민족|요기요|쿠팡이츠|메가박스|megabox/i,
  ],
  // 경동 alone is a market or a boiler maker; 우체국쇼핑 is a store, 한진관광 a travel agency.
  [
    /대한통운|cj\s?대한|우체국|택배|로젠|한진|롯데택배|경동\s?(?:택배|화물)|굿스플로/i,
    'biz_shipping',
    /우체국\s?쇼핑|한진\s?관광/i,
  ],
  [/토스페이먼츠|나이스페이|kg이니시스|이니시스|\bkcp\b|페이먼츠|수수료/i, 'biz_fee'],
  [/축산|정육|농산|수산|식자재|원재료|원료/i, 'biz_purchase'],
];

export function suggestCategory(merchant: string, scope: Scope): string | null {
  const m = merchant.trim();
  if (!m) return null;
  if (scope === 'business') {
    for (const [words, catId, unless] of BUSINESS_HINTS) {
      if (words.test(m) && !unless?.test(m)) return catId;
    }
    return null;
  }
  // A recognized franchise knows its own category ("APPLE.COM/BILL" → 구독).
  const brand = findBrand(m);
  const brandCat = brand ? (BRAND_CAT[brand.id] ?? brand.cat) : undefined;
  if (brandCat) return brandCat;
  for (const [pattern, catId] of MERCHANT_HINTS) {
    if (pattern.test(m)) return catId;
  }
  return null;
}
