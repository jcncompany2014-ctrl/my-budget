/**
 * Where a month's money went, read against the selves the user plans their
 * life around (the 2027 draft: five selves standing on three floors — 몸 ·
 * 돈 · 사람과 쉼). Spending is attributed through a default category map; a
 * category the map does not name belongs to no self and is simply not shown,
 * so the figures never claim more than they know.
 *
 * Default map:
 *   - every business-ledger cost                  → 짓는 사람
 *   - 교육                                        → 배우는 사람
 *   - 데이트 · 문화·여가 · 여행 · 카페·간식        → 사람과 쉼
 *   - 의료·건강 · 보험                             → 몸
 *
 * Only the places the default map fills are named here; the other selves
 * have no category that clearly belongs to them yet.
 */
export type SelfId = 'build' | 'learn' | 'rest' | 'body';

export const SELVES: readonly { id: SelfId; name: string }[] = [
  { id: 'build', name: '짓는 사람' },
  { id: 'learn', name: '배우는 사람' },
  { id: 'rest', name: '사람과 쉼' },
  { id: 'body', name: '몸' },
];

export type SelfMap = {
  /** Where every business-ledger cost goes. */
  business: SelfId;
  /** Personal spending categories → self. */
  categories: Readonly<Record<string, SelfId>>;
};

export const DEFAULT_SELF_MAP: SelfMap = {
  business: 'build',
  categories: {
    education: 'learn',
    date: 'rest',
    culture: 'rest',
    travel: 'rest',
    cafe: 'rest',
    health: 'body',
    insurance: 'body',
  },
};

export const selfName = (id: SelfId) => SELVES.find((s) => s.id === id)?.name ?? id;

/**
 * Money by self for one month: personal spending per category (splits already
 * under their own categories, as ledger-index's byCat holds it) plus the
 * business ledger's spending. Selves with nothing are left out; the order is
 * the fixed one above so months read side by side.
 */
export function moneyBySelf(
  personalByCat: ReadonlyMap<string, number>,
  businessSpend: number,
  map: SelfMap = DEFAULT_SELF_MAP,
): { id: SelfId; amount: number }[] {
  const sums = new Map<SelfId, number>();
  const add = (id: SelfId, v: number) => {
    if (v > 0) sums.set(id, (sums.get(id) ?? 0) + v);
  };
  add(map.business, businessSpend);
  for (const [cat, v] of personalByCat) {
    const id = map.categories[cat];
    if (id) add(id, v);
  }
  return SELVES.filter((s) => (sums.get(s.id) ?? 0) > 0).map((s) => ({
    id: s.id,
    amount: Math.round(sums.get(s.id) ?? 0),
  }));
}
