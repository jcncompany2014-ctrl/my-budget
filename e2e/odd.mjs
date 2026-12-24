// Ledgers nobody would plan: deleted accounts still named by their rows, zero
// and huge sums, halves of transfers, a loan with no term, a budget of 0, names
// that never end. Made from a number, so a ledger that breaks a screen can be
// made again.
import { NOW } from './seed.mjs';

const DAY = 86_400_000;

function random(seed) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = [
  '가게',
  'A',
  '',
  ' ',
  '😀🎉',
  '<b>굵게</b> & "따옴표"',
  '아주아주길고끝나지않는이름을가진가게의본점과지점과또다른지점',
  'SUPERCALIFRAGILISTICEXPIALIDOCIOUS-STORE.COM/KR',
  '0',
  'constructor',
  '(주)',
  '→ 어딘가',
];
const SUMS = [0, 1, 0.37, 999, 12_345.67, 50_000, 1_234_567, 98_765_432, 12_345_678_901];
const CATS = [
  'food',
  'cafe',
  'salary',
  'refund',
  'adjust',
  'transfer',
  'loan_payment',
  'loan_principal',
  'savings',
  'biz_sales',
  'biz_purchase',
  'biz_tax',
  'biz_transfer',
  'biz_owner_draw',
  'owner_pay',
  'my-own',
  'deleted-long-ago',
];

export function odd(seed) {
  const r = random(seed);
  const int = (n) => Math.floor(r() * n);
  const pick = (list) => list[int(list.length)];
  const maybe = (p, v) => (r() < p ? v() : undefined);
  const scope = () => (r() < 0.5 ? 'personal' : 'business');
  const sum = () => pick(SUMS);
  const name = () => pick(NAMES);
  const iso = (back, ahead = 0) =>
    new Date(NOW + (r() * (back + ahead) - back) * DAY).toISOString();
  const day = (back, ahead = 0) => iso(back, ahead).slice(0, 10);
  const many = (n, make) => Array.from({ length: int(n + 1) }, (_, i) => make(i));
  const dom = () => pick([1, 15, 28, 29, 30, 31]);
  const color = '#3182F6';

  const accounts = many(9, (i) => ({
    id: `a${i}`,
    name: name(),
    bank: maybe(0.8, name) ?? '',
    type: pick(['bank', 'card', 'cash', 'investment', 'receivable']),
    balance: sum() * (r() < 0.4 ? -1 : 1),
    color,
    scope: scope(),
    main: maybe(0.3, () => true),
    last4: maybe(0.2, () => '12*4'),
    billingDay: maybe(0.4, dom),
    cycleStartDay: maybe(0.2, dom),
    billingAccountId: maybe(0.4, () => `a${int(12)}`),
    autoBilling: maybe(0.3, () => true),
    checkedAt: maybe(0.4, () => iso(400)),
    locked: maybe(0.2, () => true),
    maturity: maybe(0.2, () => day(900, 900)),
    target: maybe(0.2, sum),
    lentAt: maybe(0.2, () => day(900)),
    promisedAt: maybe(0.2, () => day(200, 200)),
    ownerLoan: maybe(0.1, () => true),
  }));
  const acc = () => (r() < 0.85 && accounts.length > 0 ? pick(accounts).id : 'gone');

  const transactions = many(140, (i) => {
    const amount = sum() * (r() < 0.75 ? -1 : 1);
    return {
      id: `${pick(['tn-', 'imp-', 'ntf-', 'recur-2026-5-', 'loan-2026-4-', 'cardpay-2026-5-'])}${i}`,
      date: r() < 0.05 ? iso(6_000, 700) : iso(420, 40),
      amount,
      cat: pick(CATS),
      merchant: name(),
      acc: acc(),
      scope: maybe(0.9, scope),
      memo: maybe(0.3, name),
      recurring: maybe(0.1, () => true),
      transferPairId: maybe(0.15, () => `xfer-${int(12)}`),
      transferTo: maybe(0.1, acc),
      splits: maybe(0.08, () => [
        { cat: pick(CATS), amount: amount / 2 },
        { cat: pick(CATS), amount: sum() },
      ]),
      installment: maybe(0.08, () => ({
        months: pick([1, 2, 12, 60]),
        paidBefore: maybe(0.4, () => int(70)),
      })),
      reimburse: maybe(0.1, () => pick(['due', 'done'])),
      outstanding: maybe(0.1, () => true),
      fxAmount: maybe(0.05, () => 20),
      fxCurrency: maybe(0.05, () => pick(['USD', 'JPY', 'XXX'])),
      vendor: maybe(0.1, name),
      location: maybe(0.1, () => 'l0'),
      taxDocId: maybe(0.1, () => 'doc'),
    };
  });

  const data = {
    'asset/accounts/v2': accounts,
    'asset/transactions/v2': transactions,
    'asset/custom-cats/v1': [
      { id: 'my-own', name: name(), emoji: '', color, scope: scope(), kind: 'expense' },
    ],
    'asset/budgets/v1': Object.fromEntries(many(6, () => [pick(CATS), pick([0, 1, 300_000])])),
    'asset/goals/v1': many(4, (i) => ({
      id: `g${i}`,
      name: name(),
      emoji: '🎯',
      target: sum(),
      current: sum(),
      due: pick(['', day(300), day(0, 900)]),
      color,
      scope: scope(),
      accountIds: maybe(0.4, () => [acc(), 'gone']),
      kind: maybe(0.3, () => 'months'),
      targetMonths: maybe(0.3, () => int(13)),
    })),
    'asset/recurring/v1': many(8, (i) => ({
      id: `r${i}`,
      name: name(),
      emoji: '',
      amount: sum(),
      day: dom(),
      cat: pick(CATS),
      scope: scope(),
      acc: maybe(0.6, acc),
      toAcc: maybe(0.2, acc),
      postedThrough: maybe(0.6, () => iso(40)),
      everyMonths: maybe(0.3, () => 12),
      month: maybe(0.3, () => 1 + int(12)),
      usd: maybe(0.2, () => 20),
      until: maybe(0.2, () => day(100, 300)),
      mode: maybe(0.5, () => pick(['post', 'card', 'none'])),
      cancelledAt: maybe(0.2, () => iso(60)),
    })),
    'asset/loans/v1': many(4, (i) => ({
      id: `L${i}`,
      name: name(),
      emoji: '🏦',
      scope: scope(),
      lender: name(),
      principal: sum(),
      remaining: sum(),
      rate: pick([0, 0.1, 4.5, 24]),
      termMonths: pick([0, 1, 12, 360]),
      monthlyPayment: maybe(0.4, sum),
      startDate: pick([day(900), day(0, 60)]),
      dueDate: pick([day(100), day(0, 4_000), '']),
      color,
      linkedAccountId: maybe(0.6, acc),
      paymentDay: maybe(0.7, dom),
      autoPayment: maybe(0.5, () => true),
      paymentEveryMonths: maybe(0.2, () => 3),
      paymentAnchor: maybe(0.2, () => day(200)),
      graceUntil: maybe(0.2, () => day(200, 400)),
      postedThrough: maybe(0.5, () => iso(60)),
    })),
    'asset/credit-lines/v1': many(2, (i) => ({
      id: `c${i}`,
      name: name(),
      emoji: '',
      scope: scope(),
      bank: name(),
      limit: pick([0, 10_000_000]),
      used: sum(),
      rate: pick([0, 7.2]),
      interestDay: maybe(0.7, dom),
      linkedAccountId: maybe(0.6, acc),
      autoInterest: maybe(0.6, () => true),
      color,
    })),
    'asset/investments/v1': many(5, (i) => ({
      id: `i${i}`,
      name: name(),
      scope: scope(),
      kind: pick(['stock', 'fund', 'crypto', 'other']),
      shares: maybe(0.7, () => pick([0, 0.00012, 10])),
      avgPrice: maybe(0.7, () => pick([0, 1.5, 70_000])),
      currentValue: sum(),
      color,
      currency: maybe(0.5, () => pick(['KRW', 'USD', 'USDT', 'JPY'])),
      leverage: maybe(0.2, () => 10),
      linkedAccountId: maybe(0.5, acc),
    })),
    'asset/vendors/v1': many(3, (i) => ({
      id: `v${i}`,
      name: name(),
      scope: 'business',
      kind: pick(['client', 'supplier', 'both']),
      color,
    })),
    'asset/employees/v1': many(3, (i) => ({
      id: `e${i}`,
      name: name(),
      baseSalary: sum(),
      startDate: pick([day(900), day(0, 60)]),
      active: r() < 0.7,
      color,
    })),
    'asset/locations/v1': many(2, (i) => ({
      id: `l${i}`,
      name: name(),
      emoji: '🏪',
      color,
      active: r() < 0.7,
    })),
    'asset/favorites/v1': many(4, (i) => ({
      id: `f${i}`,
      name: name(),
      emoji: '',
      amount: sum(),
      cat: pick(CATS),
      acc: acc(),
      scope: scope(),
      type: pick(['expense', 'income']),
    })),
    'asset/challenges/v1': many(3, (i) => ({
      id: `h${i}`,
      name: name(),
      emoji: '🔥',
      scope: scope(),
      cat: maybe(0.6, () => pick(CATS)),
      limit: pick([0, 100_000]),
      startDate: day(40),
      endDate: day(20, 40),
      active: r() < 0.8,
    })),
    'asset/holds/v1': many(4, (i) => ({
      id: `h-${i}`,
      name: name(),
      amount: sum(),
      scope: scope(),
      createdAt: iso(30),
      alternatives: maybe(0.3, () => [name(), name()]),
      decision: maybe(0.4, () => pick(['buy', 'skip'])),
      decidedAt: maybe(0.4, () => iso(10)),
      txId: maybe(0.2, () => 'gone'),
      acc: maybe(0.3, acc),
    })),
    'asset/category-rules/v1': many(3, (i) => ({
      id: `rule-${i}`,
      match: name(),
      pattern: name(),
      cat: pick(CATS),
      scope: scope(),
    })),
  };
  // Undefined fields are absent ones once saved; some stores are not there at all.
  for (const key of Object.keys(data)) if (r() < 0.1) delete data[key];
  return JSON.parse(JSON.stringify(data));
}
