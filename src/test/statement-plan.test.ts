import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Statement, StatementLine } from '@/lib/statement';
import {
  type Choices,
  type PlanContext,
  planStatement,
  settleStatement,
  statementAccount,
} from '@/lib/statement-plan';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Transaction } from '@/lib/types';

/** A statement against the ledger: nothing twice, nothing lost, and the balance the bank says. */

const acc = (o: Partial<Account> & { id: string }): Account => ({
  name: o.id,
  bank: '',
  type: 'bank',
  balance: 1_000_000,
  color: '#000',
  scope: 'personal',
  ...o,
});
const kb = acc({ id: 'kb', name: '생활비 통장', bank: 'KB국민은행', main: true });
const shinhan = acc({ id: 'sh', name: '신한 저축', bank: '신한은행', last4: '3456' });
const card = acc({ id: 'cd', name: '삼성카드', bank: '삼성카드', type: 'card', balance: -300_000 });
const biz = acc({ id: 'biz', name: '사업 통장', bank: 'IBK기업은행', scope: 'business' });
const friend = acc({ id: 'fr', name: '김철수', type: 'receivable', balance: 300_000 });
const cash = acc({ id: 'cash', name: '현금', type: 'cash', balance: 50_000 });
const ALL = [kb, shinhan, card, biz, friend, cash];

const when = (d: number, h = 12, m = 0) => new Date(2026, 11, d, h, m).toISOString();
let seq = 0;
const tx = (d: number, amount: number, merchant: string, o: Partial<Transaction> = {}) =>
  ({
    id: `tn-${++seq}`,
    date: when(d, 10),
    amount,
    cat: amount < 0 ? 'food' : 'income',
    merchant,
    acc: 'kb',
    scope: 'personal',
    ...o,
  }) as Transaction;
type Raw = [d: number, amount: number, name: string, note?: string, h?: number];
const bank = (rows: Raw[], closing?: number): Statement => ({
  kind: 'bank',
  lines: rows.map(
    ([d, amount, name, note = '', h = 10], n): StatementLine => ({
      n,
      date: when(d, h),
      timed: true,
      amount,
      name,
      note,
    }),
  ),
  closing,
  unread: 0,
});
const cardList = (rows: Raw[]): Statement => ({ ...bank(rows), kind: 'card' });

const ctx = (history: Transaction[], o: Partial<PlanContext> = {}): PlanContext => ({
  accounts: ALL,
  history,
  rules: [],
  customCategories: [],
  me: '홍길동',
  ...o,
});
const NOW = new Date(2026, 11, 25, 15);
const pick = (o: Partial<Choices> = {}): Choices => ({
  skip: new Set(),
  cats: new Map(),
  drop: new Set(),
  balance: true,
  ...o,
});
const kinds = (st: Statement, c: PlanContext, a = kb) =>
  planStatement(st, a, c, NOW).items.map((i) => i.kind);
const rowsOf = (st: Statement, c: PlanContext, a = kb) =>
  planStatement(st, a, c, NOW).items.map((i) => i.rows.map((t) => [t.acc, t.amount, t.cat]));

describe('what is written down already', () => {
  it('under another name, the day after, or twice a day', () => {
    const c = ctx([
      tx(20, -4_500, '커피'),
      tx(20, -4_500, '이디야'),
      tx(22, -30_000, '저녁'),
      tx(10, -9_900, '넷플릭스'),
    ]);
    const st = bank([
      [12, -9_900, 'NETFLIX.COM'],
      [20, -4_500, '이디야 종로점', '', 9],
      [20, -4_500, '이디야 종로점', '', 15],
      [20, -4_500, '이디야 종로점', '', 19],
      [21, -30_000, '더미식당'],
      [24, -30_000, '더미식당'],
    ]);
    expect(kinds(st, c)).toEqual(['known', 'known', 'known', 'new', 'known', 'new']);
  });

  it('a notice of another hour is another charge', () => {
    const n = tx(20, -4_500, '이디야', { source: 'notification', date: when(20, 19) });
    const st = bank([
      [20, -4_500, '이디야 종로점', '', 9],
      [20, -4_500, '이디야 종로점', '', 19],
    ]);
    expect(kinds(st, ctx([n]))).toEqual(['new', 'known']);
  });

  it('a bill the app posted takes the real sum; a split row is one', () => {
    const c = ctx([
      tx(5, -50_000, 'SKT', { id: 'recur-2026-11-a', recurring: true, cat: 'telecom' }),
      tx(6, -20_000, '마트', { id: 'tn-abc' }),
      tx(6, -10_000, '마트', { id: 'tn-abc-smk12345' }),
      tx(7, -100_000, '전세대출', { id: 'loan-2026-11-L', cat: 'loan_payment' }),
      tx(7, -400_000, '전세대출', { id: 'loan-2026-11-L-p', cat: 'loan_principal' }),
    ]);
    const p = planStatement(
      bank([
        [6, -30_000, '이마트'],
        [7, -52_300, 'SKT통신요금'],
        [8, -503_000, '대출원리금'],
      ]),
      kb,
      c,
      NOW,
    );
    expect(p.items.map((i) => [i.kind, i.fixes])).toEqual([
      ['known', undefined],
      ['known', 'amount'],
      ['known', 'amount'],
    ]);
    expect(p.items.flatMap((i) => i.edits)).toEqual([
      ['recur-2026-11-a', { amount: -52_300 }],
      ['loan-2026-11-L-p', { amount: -403_000 }],
    ]);
  });

  it('a row put on the wrong account comes over; the same sum elsewhere does not', () => {
    const c = ctx([
      tx(20, -12_000, '교촌치킨', { acc: 'cd', id: 'a' }),
      tx(20, -12_000, '주유소', { acc: 'cd', id: 'b' }),
    ]);
    const p = planStatement(bank([[20, -12_000, '교촌치킨 역삼점']]), kb, c, NOW);
    expect(p.items[0]).toMatchObject({ kind: 'known', fixes: 'account' });
    expect(p.items[0].edits).toEqual([['a', { acc: 'kb' }]]);
    expect(kinds(bank([[20, -12_000, '올리브영']]), c)).toEqual(['new']);
  });

  it('a charge and its 취소 are neither; a refund of a recorded one is money back there', () => {
    expect(
      kinds(
        cardList([
          [20, -30_000, '쿠팡'],
          [21, 30_000, '쿠팡', '취소'],
        ]),
        ctx([]),
        card,
      ),
    ).toEqual(['void', 'void']);
    const c = ctx([tx(20, -30_000, '쿠팡', { acc: 'cd', cat: 'shopping' })]);
    expect(
      rowsOf(
        cardList([
          [20, -30_000, '쿠팡'],
          [21, 30_000, '쿠팡', '취소'],
        ]),
        c,
        card,
      ),
    ).toEqual([[], [['cd', 30_000, 'shopping']]]);
  });
});

describe('what a new line is', () => {
  it('my own accounts, me, a card bill, cash, a friend paying back', () => {
    const st = bank([
      [1, -100_000, '신한 저축'],
      [2, -200_000, '홍길동'],
      [3, -412_000, '삼성카드'],
      [4, -50_000, 'ATM출금'],
      [5, 100_000, '김철수'],
      [6, 2_500_000, '(주)회사', '급여'],
      [7, 120, '예금이자'],
      [8, -4_500, '삼성카드 체크'],
    ]);
    const r = rowsOf(st, ctx([]));
    expect(r.slice(0, 5)).toEqual([
      [
        ['kb', -100_000, 'transfer'],
        ['sh', 100_000, 'transfer'],
      ],
      [['kb', -200_000, 'transfer']],
      [
        ['kb', -412_000, 'transfer'],
        ['cd', 412_000, 'transfer'],
      ],
      [
        ['kb', -50_000, 'transfer'],
        ['cash', 50_000, 'transfer'],
      ],
      [
        ['kb', 100_000, 'transfer'],
        ['fr', -100_000, 'transfer'],
      ],
    ]);
    expect(r[5]).toEqual([['kb', 2_500_000, 'salary']]);
    expect(r[6]).toEqual([['kb', 120, 'interest']]);
    expect(r[7][0][2]).not.toBe('transfer');
  });

  it('a card company paying a shop in is its sales', () => {
    const st = bank([[3, 412_000, '삼성카드']]);
    expect(rowsOf(st, ctx([]), biz)).toEqual([[['biz', 412_000, 'biz_sales_card']]]);
  });

  it('joins the side the other bank already told', () => {
    const c = ctx([
      tx(3, 100_000, '홍길동', { id: 'n1', acc: 'sh', cat: 'income', source: 'notification' }),
    ]);
    const p = planStatement(bank([[3, -100_000, '홍길동']]), kb, c, NOW);
    expect(p.items[0].rows).toHaveLength(1);
    expect(p.items[0].edits[0]).toMatchObject([
      'n1',
      { cat: 'transfer', transferTo: 'kb', transferPairId: p.items[0].rows[0].transferPairId },
    ]);
  });
});

describe('whose statement it is', () => {
  it('by its number, else the only account there', () => {
    const two = [...ALL, acc({ id: 'sh2', bank: '신한은행', last4: '9999' })];
    const by = (o: Partial<Statement>) =>
      statementAccount({ kind: 'bank', ...o }, o.number ? two : ALL)?.id;
    expect(by({ issuer: '신한은행', number: '110-123-123456' })).toBe('sh');
    expect(by({ issuer: 'KB국민은행' })).toBe('kb');
    expect(by({})).toBeUndefined();
    expect(statementAccount({ kind: 'card', issuer: '삼성카드' }, ALL)?.id).toBe('cd');
  });

  it('a file that names no bank is known by the rows it repeats', () => {
    const line = (d: number, amount: number, n: number): StatementLine =>
      ({ n, date: when(d), timed: true, amount, name: 'x', note: '' }) as StatementLine;
    const lines = [line(3, -5_000, 0), line(4, -7_700, 1), line(5, -9_900, 2)];
    const mine = [tx(3, -5_000, 'a', { acc: 'sh' }), tx(4, -7_700, 'b', { acc: 'sh' })];
    const by = (history: Transaction[]) =>
      statementAccount({ kind: 'bank', lines }, ALL, history)?.id;
    expect(by(mine)).toBe('sh');
    expect(by(mine.slice(1))).toBeUndefined();
    expect(by([...mine, tx(3, -5_000, 'c'), tx(4, -7_700, 'd')])).toBeUndefined();
  });
});

describe('the balance', () => {
  // The stores need the window the setup makes: loaded inside the test, not above.
  const put = (key: string, value: unknown) =>
    window.localStorage.setItem(key, JSON.stringify(value));
  const get = <T>(key: string): T => JSON.parse(window.localStorage.getItem(key) ?? '[]') as T;
  const allAccounts = () => get<Account[]>(KEYS.accounts);
  const allTransactions = () => get<Transaction[]>(KEYS.transactions);
  beforeEach(() => {
    vi.resetModules();
    put(KEYS.accounts, ALL);
    put(KEYS.transactions, []);
  });
  const balance = (id: string) => allAccounts().find((a) => a.id === id)?.balance;
  const run = async (st: Statement, choices = pick(), a = 'kb') => {
    vi.resetModules();
    const { applyStatement } = await import('@/lib/statement-apply');
    const accounts = allAccounts();
    const account = accounts.find((x) => x.id === a) as Account;
    const c = ctx(allTransactions(), { accounts });
    const plan = planStatement(st, account, c, NOW);
    const w = settleStatement(plan, choices, c.history, NOW);
    const undo = applyStatement(a, w);
    expect(balance(a)).toBe(w.balance.to);
    return { plan, w, undo };
  };

  it('a first statement over a balance typed in: nothing moves', async () => {
    const { w } = await run(
      bank(
        [
          [1, -5_000, '가'],
          [2, 9_000, '나'],
          [3, -4_000, '다'],
        ],
        1_000_000,
      ),
    );
    expect(balance('kb')).toBe(1_000_000);
    expect(w.balance.correction).toBe(0);
    expect(w.add.every((t) => t.id.startsWith('imp-'))).toBe(true);
  });

  it('only the rows it lacks move it; the same file again adds nothing', async () => {
    put(KEYS.transactions, [tx(3, -1_000, '라')]);
    const st = bank(
      [
        [1, -5_000, '가'],
        [3, -1_000, '라'],
        [4, -20_000, '마'],
        [5, -30_000, '바'],
      ],
      950_000,
    );
    const { w } = await run(st);
    expect(w.balance).toMatchObject({ to: 950_000, correction: 0 });
    expect(w.add.filter((t) => !t.id.startsWith('imp-')).map((t) => t.merchant)).toEqual([
      '바',
      '마',
    ]);
    const again = await run(st);
    expect(again.w.add).toEqual([]);
    expect(balance('kb')).toBe(950_000);
  });

  it('what the lines cannot explain is one 잔액 보정, and rows after the file stay on top', async () => {
    put(KEYS.transactions, [tx(24, -7_000, '나중')]);
    const { w } = await run(
      bank(
        [
          [1, -5_000, '가'],
          [5, -30_000, '바'],
        ],
        777_777,
      ),
    );
    expect(balance('kb')).toBe(770_777);
    expect(w.add.filter((t) => t.cat === 'adjust')).toHaveLength(1);
  });

  it('left alone when asked, and by a statement older than the last check', async () => {
    put(KEYS.transactions, [tx(1, -7_000, '먼저')]);
    await run(bank([[5, -30_000, '바']], 777_777), pick({ balance: false }));
    expect(balance('kb')).toBe(970_000);
    put(
      KEYS.accounts,
      ALL.map((a) => ({ ...a, checkedAt: when(24) })),
    );
    put(KEYS.transactions, []);
    await run(bank([[6, -30_000, '사']], 777_777));
    expect(balance('kb')).toBe(1_000_000);
  });

  it('undone, everything is as it was', async () => {
    const before = [
      tx(3, 100_000, '홍길동', { id: 'n1', acc: 'sh', source: 'notification' }),
      tx(5, -50_000, 'SKT', { id: 'recur-2026-11-a', recurring: true, cat: 'telecom' }),
      tx(6, -12_000, '교촌치킨', { acc: 'cd', id: 'mv' }),
      tx(6, -3_333, '잘못 적음', { id: 'wrong' }),
    ];
    put(KEYS.transactions, before);
    const { undo, w } = await run(
      bank(
        [
          [2, -412_000, '삼성카드'],
          [3, -100_000, '홍길동'],
          [5, -52_000, 'SKT'],
          [6, -12_000, '교촌치킨 역삼'],
          [7, -1_000, '새 거래'],
        ],
        500_000,
      ),
      pick({ drop: new Set(['wrong']) }),
    );
    expect(balance('kb')).toBe(500_000);
    expect(allTransactions().some((t) => t.id === 'wrong')).toBe(false);
    expect(w.edits).toHaveLength(3);
    undo();
    const key = (t: Transaction) => t.id;
    const strip = (list: Transaction[]) =>
      JSON.parse(JSON.stringify([...list].sort((a, b) => key(a).localeCompare(key(b)))));
    expect(strip(allTransactions())).toEqual(strip(before));
    expect(JSON.parse(JSON.stringify(allAccounts()))).toEqual(ALL);
  });
});
