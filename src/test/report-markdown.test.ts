import { describe, expect, it } from 'vitest';
import { buildMoneySnapshot } from '@/lib/money-check';
import { DEFAULT_PRINCIPLES } from '@/lib/principles';
import { man, moneyCheckMarkdown } from '@/lib/report-markdown';
import type { Account, RecurringItem, Transaction } from '@/lib/types';

// Generic placeholders standing in for what must never reach the vault.
const PERSON = '홍길동';
const FRIEND = '김철수';
const ACCOUNT_NO = '987-654-321098';
const LAST4 = '7788';
const PHONE = '010-1234-5678';

let seq = 0;
const nov = (day: number, over: Partial<Transaction>): Transaction => ({
  id: `m${seq++}`,
  date: new Date(2026, 10, day, 12).toISOString(),
  amount: -10_000,
  cat: 'food',
  merchant: '가게',
  acc: 'kb',
  scope: 'personal',
  ...over,
});

const account = (over: Partial<Account>): Account => ({
  id: 'x',
  name: '통장',
  bank: '은행',
  type: 'bank',
  balance: 0,
  color: '',
  scope: 'personal',
  ...over,
});

const accounts: Account[] = [
  account({
    id: 'kb',
    name: `${PERSON} 생활비`,
    bank: `국민 ${ACCOUNT_NO}`,
    last4: LAST4,
    balance: 4_200_000,
    main: true,
  }),
  account({
    id: 'friend',
    name: FRIEND,
    bank: `${FRIEND}에게 빌려준 돈`,
    type: 'receivable',
    balance: 5_000_000,
    lentAt: '2026-03-02',
    promisedAt: '2026-12-31',
  }),
  account({ id: 'card', name: `${PERSON} 카드`, bank: '카드사', last4: '4321', type: 'card' }),
  account({
    id: 'own',
    name: '사업자 대여금',
    bank: '내 사업자에 빌려준 돈',
    type: 'receivable',
    balance: 3_150_000,
  }),
];

const recurring: RecurringItem[] = [
  {
    id: 'phone',
    name: `통신 ${PHONE}`,
    emoji: '',
    amount: 33_000,
    day: 5,
    cat: 'subs',
    scope: 'personal',
    cancelledAt: new Date(2026, 10, 20).toISOString(),
  },
  { id: 'video', name: '영상', emoji: '', amount: 17_000, day: 3, cat: 'subs', scope: 'personal' },
];

const tx: Transaction[] = [
  nov(2, {
    merchant: `${FRIEND} 송금`,
    amount: -100_000,
    cat: 'transfer',
    transferPairId: 'x',
    memo: ACCOUNT_NO,
  }),
  nov(3, { amount: -45_000, cat: 'food', source: 'notification', acc: 'card' }),
  nov(4, { amount: 3_000_000, cat: 'owner_pay', transferPairId: 'p', merchant: PERSON }),
];

const snapshot = buildMoneySnapshot({
  ym: '2026-11',
  now: new Date(2026, 11, 3, 10),
  tx,
  accounts,
  recurring,
  budgets: { food: { limit: 500_000 }, _rest: { limit: 200_000 } },
  principles: DEFAULT_PRINCIPLES,
  history: { personal: { '2026-10-31': 120_000_000, '2026-11-30': 123_456_789 } },
  usdKrw: 1400,
});

const md = moneyCheckMarkdown(snapshot, {
  doneAt: '2026-12-03T10:00:00.000Z',
  checked: 3,
  total: 4,
  review: true,
});

describe('moneyCheckMarkdown', () => {
  it('carries no account names or numbers and no names of people', () => {
    for (const secret of [PERSON, FRIEND, ACCOUNT_NO, LAST4, '4321', PHONE, '5678', '생활비']) {
      expect(md).not.toContain(secret);
    }
  });

  it('answers the vault questions in 만원', () => {
    const lines = md.split('\n');
    expect(lines[0]).toBe('## 2026년 11월 돈 점검');
    expect(md).toContain('잔액 확인 3/4 · 반기 점검');
    expect(lines).toContain('### 자산 숫자');
    expect(lines).toContain('- 순자산 1억 2,346만원 (한 달 +346만원)');
    expect(lines).toContain('- 바로 쓸 돈 420만원');
    // Capture was thin: the plan (food 50만 + 그 외 전부 20만) stands in for the average.
    expect(lines).toContain('- 비상금 6.0개월 (추정)');
    expect(lines).toContain('- 들어온 돈 300만원 (보수 포함)');
    expect(lines).toContain('- 쓴 돈 5만원 (기록 3/30일, 실제보다 적을 수 있음)');
    // The lines and their names as home and 예산 show them.
    expect(lines).toContain('- 식비 5만원 / 50만원');
    expect(lines).toContain('- 그 외 전부 0만원 / 20만원');
    expect(lines).toContain('### 빌려준 돈');
    expect(lines).toContain('- 1건 · 500만원');
    expect(lines).toContain('- 사업이 갚을 돈 315만원 (대납 0만원 · 대여금 315만원)');
    expect(lines).toContain('### 구독');
    expect(lines).toContain('- 월 2만원 · 연 20만원 (1개)');
    expect(lines).toContain('- 해지한 것: 통신');
    expect(lines).toContain('### 가계부');
    expect(lines).toContain('- 자동 기록 1건 (전체 3건)');
    expect(md).not.toContain('다짐');
    expect(md.endsWith('\n')).toBe(true);
  });

  it('says when the check was skipped, adds 다짐 only when there was one, never names a number', () => {
    const auto = moneyCheckMarkdown(
      { ...snapshot, pledge: 2, subs: { ...snapshot.subs, cancelled: ['1234-5678-9012'] } },
      { doneAt: '2026-12-08T01:00:00.000Z', auto: true, checked: 0, total: 2 },
    );
    expect(auto).toContain('- 점검 안 함 (자동 기록');
    expect(auto).toContain('- 다짐 2건');
    expect(auto).toContain('- 해지한 것: 1개');
    expect(auto).not.toContain('1234');
    // Without a record: figures only.
    expect(moneyCheckMarkdown(snapshot).split('\n')[2]).toBe('### 자산 숫자');
  });
});

describe('man', () => {
  it('rounds to 만원 and writes 억 from there up', () => {
    expect(man(0)).toBe('0만원');
    expect(man(4_999)).toBe('0만원');
    expect(man(5_000)).toBe('1만원');
    expect(man(-35_000)).toBe('−4만원');
    expect(man(-3_000)).toBe('0만원');
    expect(man(4_200_000)).toBe('420만원');
    expect(man(100_000_000)).toBe('1억원');
    expect(man(123_456_789)).toBe('1억 2,346만원');
    expect(man(1_234_567_890)).toBe('12억 3,457만원');
  });
});
