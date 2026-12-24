import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handEntryTwin } from '@/lib/dup-guard';
import {
  type ImportContext,
  type InboxItem,
  type InboxLogEntry,
  planImport,
} from '@/lib/inbox-import';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Loan, RecurringItem, Transaction } from '@/lib/types';

/**
 * fx2 capture: one charge is one row however its notices arrive — again after a
 * 승인취소, after the app took its row as a 정기결제 or loan payment, after the
 * app posted the payment itself, before or after the cancel that voids it.
 */

const acc = (over: Partial<Account>): Account => ({
  id: 'x',
  name: 'x',
  bank: '',
  type: 'bank',
  balance: 0,
  color: '#000',
  scope: 'personal',
  ...over,
});

const main = acc({ id: 'main', name: '주거래', bank: '토스뱅크', main: true });
const amex = acc({
  id: 'amex',
  name: '아멕스카드',
  bank: '현대카드',
  type: 'card',
  cards: [{ issuer: '현대카드', last4: '5678' }],
});
const kb = acc({ id: 'kb', name: '국민은행', bank: 'KB국민은행' });
const cash = acc({ id: 'cash', name: '지갑', type: 'cash' });

function ctx(over: Partial<ImportContext> = {}): ImportContext {
  return {
    accounts: [main, amex, kb, cash],
    history: [],
    rules: [],
    customCategories: [],
    fxRate: () => null,
    ...over,
  };
}

let seq = 0;
const item = (text: string, at: Date, id = `x${seq++}-0000abcd`): InboxItem => ({
  id,
  text,
  at: at.toISOString(),
});
/** Local time on a day of November 2026. */
const day = (d: number, h: number, m = 0, s = 0) => new Date(2026, 10, d, h, m, s);
const statuses = (p: { log: InboxLogEntry[] }) => p.log.map((l) => l.status);
const claimedBy = (log: readonly InboxLogEntry[]) =>
  log.flatMap((e) => (e.status === 'duplicate' && e.txId ? [e.txId] : []));

/** What the app holds between pulls: the ledger, and the import log newest first. */
type Held = { history: Transaction[]; log: InboxLogEntry[] };
const EMPTY: Held = { history: [], log: [] };

/** One pull on top of `held`, its plan applied the way the client applies it. */
function pull(held: Held, items: InboxItem[], over: Partial<ImportContext> = {}) {
  const plan = planImport(items, {
    ...ctx(over),
    history: held.history,
    log: held.log,
    claimed: claimedBy(held.log),
  });
  const gone = new Set(plan.remove);
  const fresh = new Set(plan.log.map((l) => l.id));
  const patches = new Map<string, Partial<InboxLogEntry>>();
  for (const { id, patch } of plan.relog ?? []) patches.set(id, { ...patches.get(id), ...patch });
  const log = [...[...plan.log].reverse(), ...held.log.filter((e) => !fresh.has(e.id))].map((e) =>
    patches.has(e.id) ? { ...e, ...patches.get(e.id) } : e,
  );
  return {
    plan,
    held: { history: [...held.history.filter((t) => !gone.has(t.id)), ...plan.add], log },
  };
}

// ── 1 · the same text after a 승인취소 ─────────────────────────────

describe('fx2 capimp-identical-reapproval — the very same text after its 승인취소', () => {
  const at = (m: number, s: number) => day(8, 12, m, s);
  const APPROVE = '[Web발신]\n현대카드(5678)승인 홍*동 132,000원 일시불 11/08 12:00 한우마을';
  const CANCEL_SAME_MINUTE =
    '[Web발신]\n현대카드(5678)승인취소 홍*동 132,000원 일시불 11/08 12:00 한우마을';
  const CANCEL_NEXT_MINUTE =
    '[Web발신]\n현대카드(5678)승인취소 홍*동 132,000원 일시불 11/08 12:01 한우마을';

  it('printed before the cancel and sent again after it: still the cancelled charge', () => {
    let held = pull(EMPTY, [item(APPROVE, at(0, 20))]).held;
    held = pull(held, [item(CANCEL_NEXT_MINUTE, at(1, 20))]).held;
    const { plan } = pull(held, [item(APPROVE, at(1, 40))]);
    expect(statuses(plan)).toEqual(['duplicate']);
    expect(plan.add).toEqual([]);
  });

  it('rung up again in the cancel’s own minute, in three pulls: a new charge', () => {
    let held = pull(EMPTY, [item(APPROVE, at(0, 10))]).held;
    const second = pull(held, [item(CANCEL_SAME_MINUTE, at(0, 40))]);
    expect(statuses(second.plan)).toEqual(['cancelled']);
    held = second.held;
    expect(held.history).toEqual([]);

    const { plan } = pull(held, [item(APPROVE, at(1, 0))]);
    expect(statuses(plan)).toEqual(['added']);
    expect(plan.add.map((t) => [t.acc, t.amount])).toEqual([['amex', -132_000]]);
  });

  it('…and in one pull', () => {
    const { plan } = pull(EMPTY, [
      item(APPROVE, at(0, 10)),
      item(CANCEL_SAME_MINUTE, at(0, 40)),
      item(APPROVE, at(1, 0)),
    ]);
    expect(statuses(plan)).toEqual(['added', 'cancelled', 'added']);
    expect(plan.add.map((t) => t.amount)).toEqual([-132_000]);
  });

  it('a copy that reached the server before the cancel, read after it, is the first one again', () => {
    const held = pull(EMPTY, [item(APPROVE, at(0, 10))]).held;
    // The old address's queue is read after this one's: the copy comes after the cancel.
    const { plan } = pull(held, [item(CANCEL_SAME_MINUTE, at(0, 40)), item(APPROVE, at(0, 30))]);
    expect(statuses(plan)).toEqual(['cancelled', 'duplicate']);
    expect(plan.add).toEqual([]);
  });
});

// ── 2 · a notice re-delivered after the app took its row ──────────

const put = <T>(key: string, value: T) => window.localStorage.setItem(key, JSON.stringify(value));
const read = <T>(key: string, fallback: T): T => {
  const raw = window.localStorage.getItem(key);
  return raw ? (JSON.parse(raw) as T) : fallback;
};
const iso = (y: number, m: number, d: number, h = 9, min = 0) =>
  new Date(y, m, d, h, min).toISOString();

/** The context the client builds from what is stored. */
function stored(): ImportContext {
  const log = read<InboxLogEntry[]>(KEYS.inboxLog, []);
  return {
    accounts: read<Account[]>(KEYS.accounts, []),
    history: read<Transaction[]>(KEYS.transactions, []),
    rules: [],
    customCategories: [],
    fxRate: () => null,
    log,
    claimed: claimedBy(log),
    recurring: read<RecurringItem[]>(KEYS.recurring, []),
    loans: read<Loan[]>(KEYS.loans, []),
  };
}

/** A pull written to storage as the client writes it (balances aside). */
function importNow(items: InboxItem[]) {
  const plan = planImport(items, stored());
  const gone = new Set(plan.remove);
  put(KEYS.transactions, [
    ...read<Transaction[]>(KEYS.transactions, []).filter((t) => !gone.has(t.id)),
    ...plan.add,
  ]);
  const fresh = new Set(plan.log.map((l) => l.id));
  put(KEYS.inboxLog, [
    ...[...plan.log].reverse(),
    ...read<InboxLogEntry[]>(KEYS.inboxLog, []).filter((e) => !fresh.has(e.id)),
  ]);
  return plan;
}

const carLoan = (extra: Partial<Loan> = {}): Loan => ({
  id: 'car',
  name: '자동차 할부',
  emoji: '',
  scope: 'personal',
  lender: '한빛캐피탈',
  principal: 20_000_000,
  remaining: 12_000_000,
  rate: 6,
  termMonths: 60,
  monthlyPayment: 360_000,
  startDate: '2024-12-17',
  dueDate: '2029-12-17',
  color: '#000',
  autoPayment: true,
  paymentDay: 17,
  linkedAccountId: 'kb',
  postedThrough: iso(2026, 10, 17, 12),
  ...extra,
});
const savings = (extra: Partial<RecurringItem> = {}): RecurringItem => ({
  id: 'sv',
  name: '정기적금',
  emoji: '',
  amount: 300_000,
  day: 25,
  cat: 'saving',
  scope: 'personal',
  acc: 'kb',
  toAcc: 'save',
  postedThrough: iso(2026, 10, 25, 12),
  ...extra,
});
const kbMain = acc({
  id: 'kb',
  name: '국민은행',
  bank: 'KB국민은행',
  main: true,
  balance: 2_000_000,
});
const saveAcc = acc({ id: 'save', name: '적금 통장', bank: '우리은행', balance: 1_000_000 });

describe('fx2 adopted-notice-redelivery — re-delivered after the app took its row', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.resetModules();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a loan payment (interest and -p) the bank’s 출금 became: nothing happens again', async () => {
    const LOAN = '[KB]12/17 08:00 123***456 출금 360,000 잔액 1,640,000 한빛캐피탈';
    put(KEYS.accounts, [kbMain]);
    put(KEYS.loans, [carLoan()]);
    put(KEYS.transactions, []);
    vi.setSystemTime(new Date(2026, 11, 17, 8, 5));
    // The SMS, and the Shortcut sending it twice.
    const first = item(LOAN, new Date(2026, 11, 17, 8, 1), 'q-loan-1');
    const again = item(LOAN, new Date(2026, 11, 17, 8, 2), 'q-loan-2');
    expect(statuses(importNow([first, again]))).toEqual(['added', 'duplicate']);

    vi.setSystemTime(new Date(2026, 11, 17, 10));
    (await import('@/lib/auto-loan-payment')).ensureAutoLoanPayment();
    const ids = read<Transaction[]>(KEYS.transactions, []).map((t) => t.id);
    expect(ids.sort()).toEqual(['loan-2026-11-car', 'loan-2026-11-car-p']);
    expect(read<InboxLogEntry[]>(KEYS.inboxLog, []).map((e) => e.txId)).toEqual([
      'loan-2026-11-car',
      'loan-2026-11-car',
    ]);

    // Still queued (a held acknowledgement, a restore): both come in again.
    const plan = planImport([first, again], stored());
    expect(plan).toMatchObject({ add: [], remove: [], log: [] });
  });

  it('a savings transfer whose 출금 the app took as its out-leg: nothing happens again', async () => {
    const OUT = '[KB]12/25 08:30 123***456 출금 300,000 잔액 1,700,000 정기적금';
    put(KEYS.accounts, [kbMain, saveAcc]);
    put(KEYS.recurring, [savings()]);
    put(KEYS.transactions, []);
    vi.setSystemTime(new Date(2026, 11, 25, 8, 35));
    const q = item(OUT, new Date(2026, 11, 25, 8, 31), 'q-save-1');
    expect(statuses(importNow([q]))).toEqual(['added']);

    vi.setSystemTime(new Date(2026, 11, 25, 10));
    (await import('@/lib/auto-recurring')).ensureAutoRecurring();
    const rows = read<Transaction[]>(KEYS.transactions, []);
    expect(rows.map((t) => t.id).sort()).toEqual(['recur-2026-11-sv', 'recur-2026-11-sv-in']);
    expect(rows.find((t) => t.id === 'recur-2026-11-sv')?.transferPairId).toBe('recur-2026-11-sv');
    expect(read<InboxLogEntry[]>(KEYS.inboxLog, [])[0].txId).toBe('recur-2026-11-sv');

    const plan = planImport([q], stored());
    expect(plan).toMatchObject({ add: [], remove: [], log: [] });
  });

  it('a row typed by hand from the notice (빠른 입력): its entry points at it', () => {
    const typed: Transaction = {
      id: 'tn-mj3k2x1a',
      date: day(29, 14, 23).toISOString(),
      amount: -5_000,
      cat: 'cafe',
      merchant: '스타벅스',
      acc: 'amex',
      scope: 'personal',
    };
    const q = item('[Web발신] 현대카드5678 승인 홍*동 11/29 14:23 스타벅스', day(29, 14, 24));
    const log: InboxLogEntry[] = [
      { id: q.id, at: q.at, raw: q.text, status: 'added', summary: '', txId: typed.id },
    ];
    const plan = planImport([q], ctx({ history: [typed], log }));
    expect(plan).toMatchObject({ add: [], remove: [], log: [] });
  });
});

// ── 3 · the notice after the app posted the payment (C09) ─────────

describe('fx2 C09 — a notice that comes in after the app posted its payment', () => {
  const interest: Transaction = {
    id: 'loan-2026-10-car',
    date: day(17, 9).toISOString(),
    amount: -60_000,
    cat: 'loan_payment',
    merchant: '자동차 할부',
    memo: '이자 (자동)',
    acc: 'kb',
    scope: 'personal',
    recurring: true,
  };
  const principal: Transaction = {
    ...interest,
    id: 'loan-2026-10-car-p',
    amount: -300_000,
    cat: 'loan_principal',
    memo: '원금 상환 (자동)',
  };
  const loans = [carLoan()];
  const debit = (amount: string, shop = '한빛캐피탈') =>
    item(`[KB]11/17 08:00 123***456 출금 ${amount} 잔액 1,000,000 ${shop}`, day(17, 10, 30));

  it('a loan’s two rows are the bank’s one debit a little off: the rest is principal', () => {
    const plan = planImport([debit('361,250')], ctx({ history: [interest, principal], loans }));
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: interest.id });
    expect(plan.remove).toEqual([principal.id]);
    expect(plan.add).toEqual([{ ...principal, amount: -301_250 }]);
  });

  it('…or a little under it', () => {
    const plan = planImport([debit('358,900')], ctx({ history: [interest, principal], loans }));
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: interest.id });
    expect(plan.add).toEqual([{ ...principal, amount: -298_900 }]);
  });

  it('named only by the bank’s words for a loan, it is still the payment', () => {
    const plan = planImport(
      [debit('361,250', '대출원리금')],
      ctx({ history: [interest, principal], loans }),
    );
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: interest.id });
  });

  it('far off, or named like nothing of the loan, is its own charge', () => {
    const far = planImport([debit('420,000')], ctx({ history: [interest, principal], loans }));
    expect(statuses(far)).toEqual(['added']);
    const other = planImport(
      [debit('361,250', '김밥천국')],
      ctx({ history: [interest, principal], loans }),
    );
    expect(statuses(other)).toEqual(['added']);
  });

  it('a 관리비 filed under another category still moves from month to month', () => {
    const items = [
      savings({ id: 'apt', name: '아파트 관리비', amount: 250_000, cat: 'etc', toAcc: undefined }),
    ];
    const posted: Transaction = {
      id: 'recur-2026-10-apt',
      date: day(25, 9).toISOString(),
      amount: -250_000,
      cat: 'etc',
      merchant: '아파트 관리비',
      memo: '정기결제 (자동)',
      acc: 'kb',
      scope: 'personal',
      recurring: true,
    };
    const plan = planImport(
      [item('[KB]11/25 10:12 123***456 출금 243,120 잔액 1,000,000 아파트관리비', day(25, 10, 13))],
      ctx({ history: [posted], recurring: items }),
    );
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: posted.id });
    expect(plan.add).toEqual([{ ...posted, amount: -243_120 }]);
  });

  it('a fixed price is the posted row only at that price', () => {
    const gym: Transaction = {
      id: 'recur-2026-10-gym',
      date: day(25, 9).toISOString(),
      amount: -50_000,
      cat: 'health',
      merchant: '헬스장',
      acc: 'kb',
      scope: 'personal',
      recurring: true,
    };
    const at = planImport(
      [item('[KB]11/25 10:12 123***456 출금 50,000 잔액 1,000,000 헬스장', day(25, 10, 13))],
      ctx({ history: [gym] }),
    );
    expect(at.log[0]).toMatchObject({ status: 'duplicate', txId: gym.id });
    const off = planImport(
      [item('[KB]11/25 10:12 123***456 출금 55,000 잔액 1,000,000 헬스장', day(25, 10, 13))],
      ctx({ history: [gym] }),
    );
    expect(statuses(off)).toEqual(['added']);
  });

  it('a transfer into savings: its 출금 at the set sum is the out-leg, never spending', () => {
    const out: Transaction = {
      id: 'recur-2026-10-sv',
      date: day(25, 9).toISOString(),
      amount: -300_000,
      cat: 'saving',
      merchant: '정기적금',
      memo: '정기결제 (자동)',
      acc: 'kb',
      scope: 'personal',
      recurring: true,
      transferPairId: 'recur-2026-10-sv',
      transferTo: 'save',
    };
    const inLeg: Transaction = {
      ...out,
      id: 'recur-2026-10-sv-in',
      amount: 300_000,
      cat: 'transfer',
      acc: 'save',
      transferTo: 'kb',
    };
    const history = [out, inLeg];
    const accounts = [kbMain, saveAcc];
    const plan = planImport(
      [item('[KB]11/25 10:30 123***456 출금 300,000 잔액 1,700,000 정기적금', day(25, 10, 31))],
      ctx({ accounts, history, recurring: [savings()] }),
    );
    expect(plan).toMatchObject({ add: [], remove: [] });
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: out.id });
  });
});

// ── 4 · a 체크 card never draws on savings ─────────────────────────

describe('fx2 capimp-c48-locked — a 체크 card and a 청약 at its bank', () => {
  const kbMainOnly = acc({ id: 'kbmain', name: 'KB 주거래', bank: 'KB국민은행' });
  const housing = acc({ id: 'kbsub', name: 'KB 주택청약', bank: 'KB국민은행' });
  const toss = acc({ id: 'toss', name: '토스', bank: '토스뱅크', main: true });
  const DEBIT = 'KB국민체크 승인 홍*동 12,500원 11/08 14:23 스타벅스';
  const subscription: RecurringItem = savings({
    id: 'house',
    name: '주택청약',
    amount: 100_000,
    toAcc: 'kbsub',
    acc: 'toss',
  });

  it('a digitless 체크 notice goes on the everyday account, without asking', () => {
    const plan = planImport(
      [item(DEBIT, day(8, 14, 24))],
      ctx({ accounts: [toss, kbMainOnly, housing], recurring: [subscription] }),
    );
    expect(plan.add[0]?.acc).toBe('kbmain');
    expect(plan.log[0].card).toBeUndefined();
  });

  it('…also when the 청약 is marked locked by hand', () => {
    const plan = planImport(
      [item(DEBIT, day(8, 14, 24))],
      ctx({ accounts: [toss, kbMainOnly, { ...housing, locked: true }] }),
    );
    expect(plan.add[0]?.acc).toBe('kbmain');
    expect(plan.log[0].card).toBeUndefined();
  });

  it('two everyday accounts at that bank are still a guess, and asked about', () => {
    const plan = planImport(
      [item(DEBIT, day(8, 14, 24))],
      ctx({ accounts: [toss, kbMainOnly, { ...housing, name: 'KB 생활비' }] }),
    );
    expect(plan.log[0].card).toEqual({ issuer: 'KB국민카드' });
  });
});

// ── 5 · rung up again before the first was voided ────────────────

describe('fx2 capimp-reapproval-before-cancel — two approvals, then one 승인취소', () => {
  const ONCE = '[Web발신]\n현대카드(5678)승인 홍*동 132,000원 일시불 11/08 12:00 한우마을';
  const IN_PARTS = '[Web발신]\n현대카드(5678)승인 홍*동 132,000원 3개월 11/08 12:01 한우마을';
  const VOID_ONCE = '[Web발신]\n현대카드(5678)승인취소 홍*동 132,000원 일시불 11/08 12:02 한우마을';
  const VOID_PARTS = '[Web발신]\n현대카드(5678)승인취소 홍*동 132,000원 3개월 11/08 12:02 한우마을';

  it('both are recorded, and the 일시불 cancel takes the 일시불 one', () => {
    const { plan } = pull(EMPTY, [
      item(ONCE, day(8, 12, 0, 10)),
      item(IN_PARTS, day(8, 12, 1, 10)),
      item(VOID_ONCE, day(8, 12, 2, 10)),
    ]);
    expect(statuses(plan)).toEqual(['added', 'added', 'cancelled']);
    expect(plan.add).toHaveLength(1);
    expect(plan.add[0]).toMatchObject({ amount: -132_000, installment: { months: 3 } });
  });

  it('…in three pulls, and the 3개월 cancel takes the 3개월 one', () => {
    let held = pull(EMPTY, [item(ONCE, day(8, 12, 0, 10))]).held;
    const second = pull(held, [item(IN_PARTS, day(8, 12, 1, 10))]);
    expect(statuses(second.plan)).toEqual(['added']);
    held = second.held;
    expect(held.history).toHaveLength(2);
    const third = pull(held, [item(VOID_PARTS, day(8, 12, 2, 10))]);
    expect(statuses(third.plan)).toEqual(['cancelled']);
    expect(third.held.history).toHaveLength(1);
    expect(third.held.history[0].installment).toBeUndefined();
  });

  it('the same text sent twice is still one approval', () => {
    const { plan } = pull(EMPTY, [item(ONCE, day(8, 12, 0, 10)), item(ONCE, day(8, 12, 0, 30))]);
    expect(statuses(plan)).toEqual(['added', 'duplicate']);
  });
});

// ── 6 · the 승인취소 before its approval ─────────────────────────

describe('fx2 capimp-cancel-then-approval — a cancel that came in first', () => {
  const APPROVE = '[Web발신]\n현대카드(5678)승인 홍*동 50,000원 일시불 11/08 19:30 한우마을';
  const VOID = '[Web발신]\n현대카드(5678)승인취소 홍*동 50,000원 일시불 11/08 19:40 한우마을';

  it('in two pulls: no row, and both entries say the charge was cancelled', () => {
    const first = pull(EMPTY, [item(VOID, day(8, 19, 41), 'c-void')]);
    expect(first.plan.log[0]).toMatchObject({ status: 'unparsed', reason: 'no-charge' });

    const second = pull(first.held, [item(APPROVE, day(8, 19, 42), 'c-approve')]);
    expect(second.plan.add).toEqual([]);
    expect(second.plan.remove).toEqual([]);
    expect(second.plan.log).toEqual([
      expect.objectContaining({ id: 'c-approve', status: 'added', txId: 'ntf-c-approve' }),
    ]);
    expect(second.plan.relog).toEqual([
      { id: 'c-void', patch: { status: 'cancelled', reason: undefined, txId: 'ntf-c-approve' } },
    ]);
    const cancel = second.held.log.find((e) => e.id === 'c-void');
    expect(cancel).toMatchObject({ status: 'cancelled', txId: 'ntf-c-approve' });
    expect(cancel?.reason).toBeUndefined();
    expect(cancel?.removed).toBeUndefined();

    // Sent again later: still that charge. A new purchase there afterwards is its own.
    const later = pull(second.held, [
      item(APPROVE, day(8, 19, 50)),
      item(
        '[Web발신]\n현대카드(5678)승인 홍*동 50,000원 일시불 11/08 20:10 한우마을',
        day(8, 20, 11),
      ),
    ]);
    expect(statuses(later.plan)).toEqual(['duplicate', 'added']);
    expect(later.plan.add).toHaveLength(1);
  });

  it('in one pull', () => {
    const { plan } = pull(EMPTY, [
      item(VOID, day(8, 19, 41), 'c1-void'),
      item(APPROVE, day(8, 19, 42), 'c1-approve'),
    ]);
    expect(plan.add).toEqual([]);
    expect(plan.log.map((l) => [l.id, l.status, l.txId])).toEqual([
      ['c1-void', 'cancelled', 'ntf-c1-approve'],
      ['c1-approve', 'added', 'ntf-c1-approve'],
    ]);
  });

  it('an approval on another card, or another day, is not what it cancels', () => {
    const first = pull(EMPTY, [item(VOID, day(8, 19, 41))]);
    const other = pull(first.held, [
      item(
        '[Web발신]\n신한카드(4321)승인 홍*동 50,000원 일시불 11/08 19:30 한우마을',
        day(8, 19, 42),
      ),
    ]);
    expect(statuses(other.plan)).toEqual(['added']);
    const after = pull(first.held, [
      item(
        '[Web발신]\n현대카드(5678)승인 홍*동 50,000원 일시불 11/09 12:00 한우마을',
        day(9, 12, 1),
      ),
    ]);
    expect(statuses(after.plan)).toEqual(['added']);
  });
});

// ── c40 · a notice naming no card, then the card that holds a posted payment ──

describe('fx2 c40-unnamed-first — the wallet’s notice first, then the card’s', () => {
  const posted: Transaction = {
    id: 'recur-2026-10-netflix',
    date: day(9, 9).toISOString(),
    amount: -17_000,
    cat: 'subs',
    merchant: '넷플릭스',
    memo: '정기결제 (자동)',
    acc: 'amex',
    scope: 'personal',
    recurring: true,
  };
  const PUSH = 'NETFLIX.COM에서 17,000원 결제했어요';
  const SMS = '[Web발신]\n현대카드(5678)승인 홍*동 17,000원 일시불 11/09 12:00 NETFLIX.COM';
  // Two cards: a notice naming none of them lands on the main account.
  const shinhan = acc({
    id: 'shinhan',
    name: '신한카드',
    bank: '신한카드',
    type: 'card',
    last4: '1234',
  });
  const accounts = [main, shinhan, amex, kb, cash];

  it('in two pulls: the card’s posted payment is the charge, the row on the main account goes', () => {
    const first = pull({ history: [posted], log: [] }, [item(PUSH, day(9, 12, 0, 10), 'p-push')], {
      accounts,
    });
    expect(first.plan.add.map((t) => [t.id, t.acc])).toEqual([['ntf-p-push', 'main']]);

    const second = pull(first.held, [item(SMS, day(9, 12, 0, 40), 'p-sms')], { accounts });
    expect(second.plan.add).toEqual([]);
    expect(second.plan.remove).toEqual(['ntf-p-push']);
    expect(second.plan.log[0]).toMatchObject({ status: 'duplicate', txId: posted.id });
    expect(second.plan.relog).toEqual([
      { id: 'p-push', patch: { status: 'duplicate', txId: posted.id } },
    ]);
    expect(second.held.history.map((t) => t.id)).toEqual([posted.id]);
  });

  it('in one pull', () => {
    const { plan } = pull(
      { history: [posted], log: [] },
      [item(PUSH, day(9, 12, 0, 10), 'p1-push'), item(SMS, day(9, 12, 0, 40), 'p1-sms')],
      { accounts },
    );
    expect(plan).toMatchObject({ add: [], remove: [] });
    expect(plan.log.map((l) => [l.status, l.txId])).toEqual([
      ['duplicate', posted.id],
      ['duplicate', posted.id],
    ]);
  });

  it('with no posted payment there, the row still moves to the card', () => {
    const first = pull(EMPTY, [item(PUSH, day(9, 12, 0, 10), 'p2-push')], { accounts });
    const second = pull(first.held, [item(SMS, day(9, 12, 0, 40), 'p2-sms')], { accounts });
    expect(second.plan.remove).toEqual(['ntf-p2-push']);
    expect(second.plan.add.map((t) => [t.id, t.acc])).toEqual([['ntf-p2-push', 'amex']]);
  });
});

// ── cont0 · a bank's 스마트출금 to my own brokerage ────────────────

describe('fx2 cont0-smart-withdrawal — the kind of 출금 is not the shop', () => {
  const kbsec = acc({ id: 'kbsec', name: 'KB증권', bank: 'KB증권', type: 'investment' });
  for (const kind of ['스마트출금', '인터넷출금', '모바일출금', '대체출금']) {
    it(`${kind} to my KB증권 account is a transfer, not spending`, () => {
      const plan = planImport(
        [item(`[KB]11/08 14:23 123***456 ${kind} 1,000,000 잔액 4,000,000 KB증권`, day(8, 14, 24))],
        ctx({ accounts: [kb, kbsec] }),
      );
      expect(plan.add.map((t) => [t.acc, t.amount, t.cat])).toEqual([
        ['kb', -1_000_000, 'transfer'],
        ['kbsec', 1_000_000, 'transfer'],
      ]);
      expect(plan.log[0]).toMatchObject({ status: 'added' });
    });
  }
});

// ── 10 · 빠른 입력: a line for a charge a notice already recorded ─────

describe('fx2 quick-add twin — a line typed for a charge a notice recorded', () => {
  const noticed = (over: Partial<Transaction> = {}): Transaction => ({
    id: 'ntf-a',
    date: day(8, 19).toISOString(),
    amount: -12_500,
    cat: 'food',
    merchant: 'GS25 역삼점',
    acc: 'card',
    scope: 'personal',
    source: 'notification',
    ...over,
  });
  const line = (over: Partial<Transaction>) => ({
    amount: -12_500,
    date: day(8, 19, 20).toISOString(),
    scope: 'personal' as const,
    acc: 'card',
    ...over,
  });

  it('on the same account, whichever ledger the notice was filed in', () => {
    const filed = noticed({ scope: 'business' });
    expect(handEntryTwin([filed], line({}), day(8, 19, 30))).toBe(filed);
    // Another account, another ledger: not that charge.
    expect(handEntryTwin([filed], line({ acc: 'cash' }), day(8, 19, 30))).toBeUndefined();
  });

  it('dated from the calendar: anywhere on that day; typed that day: within the hour', () => {
    const row = noticed();
    expect(handEntryTwin([row], line({ date: day(8, 9).toISOString() }), day(10, 9))).toBe(row);
    expect(
      handEntryTwin([row], line({ date: day(8, 9).toISOString() }), day(8, 9, 5)),
    ).toBeUndefined();
  });

  it('a 사업 대납 line on my own card finds the card’s notice in my own ledger', () => {
    const row = noticed();
    const due = line({ scope: 'business', reimburse: 'due', date: day(8, 9).toISOString() });
    expect(handEntryTwin([row], due, day(10, 9))).toBe(row);
    expect(handEntryTwin([row], { ...due, acc: 'cash' }, day(10, 9))).toBe(row);
  });
});
