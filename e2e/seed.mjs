// A small made-up ledger: two personal accounts, a card, a business account.
export const NOW = Date.parse('2026-06-15T12:00:00+09:00');

const at = (day, hour = 12) => `${day}T${String(hour - 9).padStart(2, '0')}:00:00.000Z`;
const row = (id, day, amount, cat, merchant, more = {}) => ({
  id,
  date: at(day),
  amount,
  cat,
  merchant,
  acc: 'bank',
  scope: 'personal',
  ...more,
});

export const seed = () => ({
  'asset/mode/v1': 'personal',
  'asset/accounts/v2': [
    {
      id: 'bank',
      name: '생활통장',
      bank: '가나은행',
      type: 'bank',
      balance: 1_000_000,
      color: '#3182F6',
      scope: 'personal',
      main: true,
    },
    {
      id: 'save',
      name: '저축통장',
      bank: '가나은행',
      type: 'bank',
      balance: 500_000,
      color: '#00B956',
      scope: 'personal',
    },
    {
      id: 'card',
      name: '다라카드',
      bank: '다라카드',
      type: 'card',
      balance: -120_000,
      color: '#6B7684',
      scope: 'personal',
      billingDay: 25,
      billingAccountId: 'bank',
    },
    {
      id: 'shop',
      name: '사업통장',
      bank: '마바은행',
      type: 'bank',
      balance: 2_000_000,
      color: '#F59E0B',
      scope: 'business',
      main: true,
    },
  ],
  'asset/transactions/v2': [
    row('t1', '2026-06-14', -12_000, 'food', '김밥집'),
    row('t2', '2026-06-13', -45_000, 'food', '동네마트', { acc: 'card' }),
    row('t3', '2026-06-10', -30_000, 'transit', '지하철'),
    row('t4', '2026-06-01', 2_500_000, 'salary', '월급'),
    row('t5', '2026-05-20', -80_000, 'shopping', '옷가게'),
    row('t6', '2026-05-12', -15_000, 'food', '김밥집'),
    row('b1', '2026-06-12', 700_000, 'biz_sales', '온라인 매출', {
      acc: 'shop',
      scope: 'business',
    }),
    row('b2', '2026-06-11', -200_000, 'biz_purchase', '원료상', { acc: 'shop', scope: 'business' }),
  ],
  'asset/budgets/v1': { food: 300_000 },
});
