import { describe, expect, it } from 'vitest';
import { noticeSummary, parseCardNotification } from '@/lib/card-notification';
import {
  type ImportContext,
  type ImportPlan,
  type InboxItem,
  type InboxLogEntry,
  planImport,
} from '@/lib/inbox-import';
import type { Account, RecurringItem, Transaction } from '@/lib/types';

/** Money the bank says came in: read, filed, and never counted twice. */

const acc = (o: Partial<Account> & { id: string }): Account => ({
  name: o.id,
  bank: '',
  type: 'bank',
  balance: 1_000_000,
  color: '#000',
  scope: 'personal',
  ...o,
});
const kb = acc({ id: 'kb', name: '국민은행', bank: 'KB국민은행', main: true });
const shinhan = acc({ id: 'sh', name: '신한 생활비', bank: '신한은행' });
const biz = acc({ id: 'biz', name: '사업 통장', bank: 'IBK기업은행', scope: 'business' });
const friend = acc({ id: 'lent', name: '김철수', type: 'receivable', balance: 300_000 });
const savings = acc({ id: 'sav', name: '청년적금', bank: '신한은행', type: 'bank' });

const at = (h: number, m = 0, d = 25) => new Date(2026, 11, d, h, m);
let seq = 0;
const item = (text: string, when: Date, id = `d${++seq}`): InboxItem => ({
  id,
  text,
  at: when.toISOString(),
});
const ctx = (o: Partial<ImportContext> = {}): ImportContext => ({
  accounts: [kb, shinhan, biz],
  history: [],
  rules: [],
  customCategories: [],
  fxRate: () => null,
  me: '홍길동',
  ...o,
});
/** Applied: the ledger and log the next pull sees. */
const applied = (c: ImportContext, p: ImportPlan): ImportContext => {
  const gone = new Set(p.remove);
  const log: InboxLogEntry[] = [...[...p.log].reverse(), ...(c.log ?? [])];
  return { ...c, history: [...p.add, ...c.history.filter((t) => !gone.has(t.id))], log };
};
const sum = (rows: Transaction[], id: string) =>
  rows.filter((t) => t.acc === id).reduce((s, t) => s + t.amount, 0);

const KB_IN = (who: string, won: string, time = '14:23') =>
  `[Web발신]\n[KB]12/25 ${time} 123456**789 ${who} 전자금융입금 ${won} 잔액2,000,000`;
const KB_OUT = (who: string, won: string, time = '14:23') =>
  `[Web발신]\n[KB]12/25 ${time} 123456**789 ${who} 스마트폰출금 ${won} 잔액2,000,000`;
const SH_IN = (who: string, won: string, time = '14:23') =>
  `[Web발신]\n신한12/25 ${time} 110-***-123456 입금 ${won} 잔액 500,000 ${who}`;

describe('reading a bank’s 입금 notice', () => {
  const read = (t: string) => {
    const r = parseCardNotification(t, at(15));
    return r.ok ? r.notice : r.reason;
  };
  it.each([
    [KB_IN('김영희', '50,000'), 'KB국민은행', 50_000, '김영희'],
    [SH_IN('김영희', '100,000'), '신한은행', 100_000, '김영희'],
    ['[Web발신]\n우리 12/25 14:23\n*123456\n입금 100,000원\n김영희', '우리은행', 100_000, '김영희'],
    [
      '[Web발신]\n농협 입금100,000원\n12/25 14:23 356-****-1234-56 김영희 잔액500,000원',
      'NH농협은행',
      100_000,
      '김영희',
    ],
    ['[KB]12/25 14:23 123456**789 이자 입금 512 잔액1,000,512', 'KB국민은행', 512, '이자'],
  ])('%s', (text, issuer, amount, merchant) => {
    expect(read(text)).toMatchObject({ kind: 'deposit', issuer, amount, merchant, sender: 'bank' });
  });

  it('says so in its summary', () => {
    const r = parseCardNotification(KB_IN('김영희', '50,000'), at(15));
    expect(r.ok && noticeSummary(r.notice)).toBe('입금 50,000원 · 김영희');
  });

  it.each([
    ['홍길동님이 50,000원을 보냈어요', 'transfer'],
    ['국민은행 123-456-789 홍길동 앞으로 50,000원 입금 부탁드립니다', 'transfer'],
    ['[KB]12/25 14:23 123456**789 토스인증 입금 1 잔액1,000,512', 'notice'],
  ])('is not one: %s', (text, reason) => expect(read(text)).toBe(reason));

  it('reads a 자동이체 출금 as money out, and a card approval as before', () => {
    expect(read('[KB]12/25 14:23 123456**789 KT 자동이체출금 50,000 잔액1,000')).toMatchObject({
      kind: 'approval',
      merchant: 'KT',
      amount: 50_000,
    });
    expect(
      read('[Web발신]\n신한카드(1234)승인 홍*동 12,500원 일시불 12/25 14:23 GS25'),
    ).toMatchObject({ kind: 'approval', issuer: '신한카드', merchant: 'GS25' });
  });
});

describe('recording it', () => {
  it('files a deposit as income on its account', () => {
    const plan = planImport([item(KB_IN('(주)회사 급여', '3,000,000'), at(14, 24))], ctx());
    expect(plan.add).toMatchObject([
      { acc: 'kb', amount: 3_000_000, cat: 'salary', source: 'notification', noticeSender: 'bank' },
    ]);
    expect(plan.log[0]).toMatchObject({ status: 'added', txId: plan.add[0].id });
  });

  it('takes the words of the business ledger there', () => {
    const inn = (who: string, won: string) =>
      `[Web발신]\n[기업]12/25 14:23 123***456 입금 ${won}원 ${who} 잔액 9,000,000원`;
    const cats = ['네이버페이정산', '우아한형제들', '신한카드', '부가세환급', '박영수'].map(
      (w) => planImport([item(inn(w, '250,000'), at(14, 24))], ctx()).add[0].cat,
    );
    expect(cats).toEqual([
      'biz_sales_market',
      'biz_sales_app',
      'biz_sales_card',
      'biz_nonop',
      'biz_other',
    ]);
  });

  it('a card company paying the shop is a sale, also when its card is one of mine', () => {
    const mine = acc({ id: 'cd', name: '신한 사업자카드', bank: '신한카드', type: 'card' });
    const text = '[Web발신]\n[기업]12/25 14:23 123***456 입금 250,000원 신한카드 잔액 9,000,000원';
    const plan = planImport(
      [item(text, at(14, 24))],
      ctx({ accounts: [kb, shinhan, biz, { ...mine, scope: 'business' }] }),
    );
    expect(plan.add).toMatchObject([{ acc: 'biz', amount: 250_000, cat: 'biz_sales_card' }]);
  });

  it('money lent to me is no income', () => {
    const plan = planImport([item(KB_IN('대출금', '5,000,000'), at(14, 24))], ctx());
    expect(plan.add[0]).toMatchObject({ amount: 5_000_000, cat: 'transfer' });
  });

  it('the same text twice is one deposit; two people paying the same are two', () => {
    const one = KB_IN('김영희', '30,000');
    const plan = planImport(
      [item(one, at(14, 24)), item(one, at(14, 25)), item(KB_IN('박민수', '30,000'), at(14, 24))],
      ctx(),
    );
    expect(plan.add.map((t) => t.merchant)).toEqual(['김영희', '박민수']);
    expect(plan.log.map((l) => l.status)).toEqual(['added', 'duplicate', 'added']);
  });

  it('typed by hand that day, or a transfer already written, is not added again', () => {
    const typed: Transaction = {
      id: 'tn1',
      date: at(10).toISOString(),
      amount: 50_000,
      cat: 'gift',
      merchant: '용돈',
      acc: 'kb',
      scope: 'personal',
    };
    const leg: Transaction = {
      ...typed,
      id: 'tn2-b',
      amount: 70_000,
      cat: 'transfer',
      merchant: '← 신한 생활비',
      transferPairId: 'xfer-2',
      transferTo: 'sh',
    };
    const plan = planImport(
      [item(KB_IN('엄마', '50,000'), at(14, 24)), item(KB_IN('홍길동', '70,000'), at(14, 24))],
      ctx({ history: [typed, leg] }),
    );
    expect(plan.add).toEqual([]);
    expect(plan.log.map((l) => l.txId)).toEqual(['tn1', 'tn2-b']);
  });

  it('pays back what a friend owes, never more', () => {
    const c = ctx({ accounts: [kb, friend] });
    const plan = planImport(
      [
        item(KB_IN('김철수', '200,000'), at(14, 24)),
        item(KB_IN('김철수', '200,000', '14:40'), at(14, 41)),
      ],
      c,
    );
    expect(sum(plan.add, 'lent')).toBe(-200_000);
    expect(sum(plan.add, 'kb')).toBe(400_000);
    // The second is more than was left: money in, not a repayment.
    expect(plan.add.filter((t) => t.transferPairId)).toHaveLength(2);
  });

  it('a refund by bank lowers the spending it came from — and none after its 승인취소', () => {
    const bought: Transaction = {
      id: 'b1',
      date: at(10, 0, 20).toISOString(),
      amount: -40_000,
      cat: 'shopping',
      merchant: '무신사',
      acc: 'kb',
      scope: 'personal',
    };
    const plan = planImport(
      [item(KB_IN('무신사환불', '40,000'), at(14, 24))],
      ctx({ history: [bought] }),
    );
    expect(plan.add[0]).toMatchObject({ amount: 40_000, cat: 'shopping' });

    const card = item(
      '[Web발신]\n신한카드(1234)승인취소 홍*동 40,000원 12/25 14:00 무신사',
      at(14, 1),
    );
    const c = ctx({ history: [bought] });
    const next = applied(c, planImport([card], c));
    const later = planImport([item(KB_IN('무신사환불', '40,000'), at(14, 24))], next);
    expect(later.add).toEqual([]);
    expect(later.log[0].status).toBe('duplicate');
  });
});

describe('between my own accounts', () => {
  const out = () => item(KB_OUT('홍길동', '500,000'), at(14, 24), 'out');
  const inn = () => item(SH_IN('홍길동', '500,000'), at(14, 24), 'in');

  it.each([
    ['출금 first, one pull', () => [[out(), inn()]]],
    ['입금 first, one pull', () => [[inn(), out()]]],
    ['출금 first, two pulls', () => [[out()], [inn()]]],
    ['입금 first, two pulls', () => [[inn()], [out()]]],
  ])('two banks tell of one transfer — %s', (_name, pulls) => {
    let c = ctx();
    for (const batch of pulls()) c = applied(c, planImport(batch, c));
    expect(c.history).toHaveLength(2);
    expect(sum(c.history, 'kb')).toBe(-500_000);
    expect(sum(c.history, 'sh')).toBe(500_000);
    expect(new Set(c.history.map((t) => t.transferPairId)).size).toBe(1);
    expect(c.history.every((t) => t.cat === 'transfer')).toBe(true);
    expect(c.history[0].date).toBe(c.history[1].date);
    // Both notices again (a restore): nothing more.
    expect(planImport([out(), inn()], c).add).toEqual([]);
  });

  it('names the other account: written whole, and the other bank’s notice finds its leg', () => {
    let c = ctx();
    c = applied(c, planImport([item(KB_OUT('신한 생활비', '500,000'), at(14, 24), 'a')], c));
    expect(c.history.map((t) => [t.acc, t.amount])).toEqual([
      ['kb', -500_000],
      ['sh', 500_000],
    ]);
    c = applied(c, planImport([item(SH_IN('홍길동', '500,000'), at(14, 25), 'b')], c));
    expect(c.history).toHaveLength(2);
    // The same move a second time that day is another one.
    c = applied(
      c,
      planImport([item(KB_OUT('신한 생활비', '500,000', '18:00'), at(18, 1), 'c')], c),
    );
    expect(sum(c.history, 'kb')).toBe(-1_000_000);
  });

  it('to an account of mine the app does not know: moved, not spent', () => {
    const plan = planImport([out()], ctx());
    expect(plan.add).toMatchObject([{ acc: 'kb', amount: -500_000, cat: 'transfer' }]);
  });

  it('business money to me is a draw, not income twice', () => {
    const c = ctx();
    const plan = planImport(
      [
        item('[기업]12/25 14:23 123***456 출금 1,000,000원 홍길동 잔액 9,000,000원', at(14, 24)),
        item(KB_IN('홍길동', '1,000,000'), at(14, 24)),
      ],
      c,
    );
    expect(plan.add.map((t) => [t.acc, t.cat]).sort()).toEqual([
      ['biz', 'biz_owner_draw'],
      ['kb', 'owner_pay'],
    ]);
  });

  it('strangers paying each other the same sum a while apart stay two rows', () => {
    const plan = planImport(
      [
        item(KB_OUT('이마트', '30,000', '14:10'), at(14, 11)),
        item(SH_IN('김영희', '30,000', '14:23'), at(14, 24)),
      ],
      ctx(),
    );
    expect(plan.add.every((t) => !t.transferPairId)).toBe(true);
  });

  it('a savings transfer the app posts itself is left to it', () => {
    const r = {
      id: 'r1',
      name: '청년적금',
      emoji: '',
      amount: 300_000,
      day: 25,
      cat: 'saving',
      scope: 'personal',
      acc: 'kb',
      toAcc: 'sav',
    } as RecurringItem;
    const plan = planImport(
      [item(KB_OUT('청년적금', '300,000'), at(14, 24))],
      ctx({ accounts: [kb, savings], recurring: [r] }),
    );
    expect(plan.add).toEqual([]);
    expect(plan.log[0]).toMatchObject({ status: 'skipped', reason: 'transfer' });
  });
});
