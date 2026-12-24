import { describe, expect, it } from 'vitest';
import { isHistoryOnly } from '@/lib/integrity';
import type { Statement } from '@/lib/statement';
import {
  type Choices,
  type PlanContext,
  planStatement,
  type StatementWrite,
  settleStatement,
} from '@/lib/statement-plan';
import type { Account, Transaction } from '@/lib/types';

/**
 * Made-up months: what really happened at the bank, and a ledger that has only
 * part of it — other names, other days, other sums where the app guessed.
 * Whatever is missing, the import must bring in exactly that, end on the
 * bank's balance, and find nothing new the second time.
 */

function random(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SHOPS = ['이디야', '이마트', '쿠팡', 'GS25', '올리브영', '김밥천국', '주유소', '약국'];
const NOW = new Date(2026, 11, 25, 15);
const NONE: Choices = { skip: new Set(), cats: new Map(), drop: new Set(), balance: true };
const kb: Account = {
  id: 'kb',
  name: '생활비',
  bank: 'KB국민은행',
  type: 'bank',
  balance: 0,
  color: '#000',
  scope: 'personal',
};
const other: Account = { ...kb, id: 'sh', name: '저축', bank: '신한은행' };

/** Pure stand-in for writing it: ledger and both balances. */
function apply(c: PlanContext, w: StatementWrite): PlanContext {
  const gone = new Set(w.remove);
  const edits = new Map<string, Partial<Transaction>>();
  for (const [id, p] of w.edits) edits.set(id, { ...edits.get(id), ...p });
  const kept = c.history.filter((t) => !gone.has(t.id)).map((t) => ({ ...t, ...edits.get(t.id) }));
  const history = [...w.add, ...kept];
  const live = (rows: Transaction[], id: string) =>
    rows.reduce((s, t) => s + (t.acc === id && !isHistoryOnly(t) ? t.amount : 0), 0);
  return {
    ...c,
    history,
    accounts: c.accounts.map((a) => ({
      ...a,
      balance: a.balance + live(history, a.id) - live(c.history, a.id),
      ...(a.id === 'kb' && w.checkedAt ? { checkedAt: w.checkedAt } : {}),
    })),
  };
}

function world(seed: number) {
  const r = random(seed);
  const int = (n: number) => Math.floor(r() * n);
  const pick = <T>(list: readonly T[]) => list[int(list.length)];
  const opening = int(3_000_000);
  type Move = { at: Date; amount: number; name: string; note: string };
  const truth: Move[] = [];
  const count = 1 + int(60);
  for (let i = 0; i < count; i++) {
    const at = new Date(2026, 11, 1 + int(24), 7 + int(16), int(60), int(60));
    const kind = r();
    // Few prices, so the same sum comes up again and again.
    const price = (1 + int(6)) * 1_500;
    if (kind < 0.75) truth.push({ at, amount: -price, name: pick(SHOPS), note: '체크카드' });
    else if (kind < 0.85) truth.push({ at, amount: price * 10, name: '박영수', note: '입금' });
    else if (kind < 0.95) truth.push({ at, amount: -price * 20, name: '저축', note: '이체' });
    else truth.push({ at, amount: -(50_000 + int(5_000)), name: 'SKT', note: '자동이체' });
  }
  truth.sort((a, b) => a.at.getTime() - b.at.getTime());

  const ledger: Transaction[] = [];
  const cat = (m: Move) =>
    m.name === '저축'
      ? 'transfer'
      : m.name === 'SKT'
        ? 'telecom'
        : m.amount > 0
          ? 'income'
          : 'food';
  truth.forEach((m, i) => {
    if (r() < 0.45) return;
    const base = {
      amount: m.amount,
      cat: cat(m),
      merchant: m.name,
      acc: 'kb',
      scope: 'personal' as const,
    };
    if (m.name === 'SKT' && r() < 0.7) {
      const day = new Date(m.at.getFullYear(), m.at.getMonth(), m.at.getDate() - int(3), 0);
      ledger.push({
        ...base,
        id: `recur-2026-11-k${i}`,
        amount: -52_000,
        date: day.toISOString(),
        recurring: true,
      });
    } else if (r() < 0.5) {
      const s = new Date(m.at.getTime() + int(60_000));
      ledger.push({ ...base, id: `ntf-${i}`, date: s.toISOString(), source: 'notification' });
    } else {
      // Typed at some hour of that day, by whatever name.
      const d = new Date(m.at.getFullYear(), m.at.getMonth(), m.at.getDate(), int(24));
      const merchant = r() < 0.3 ? '간식' : m.name;
      ledger.push({ ...base, merchant, id: `tn-${i}`, date: d.toISOString() });
    }
  });
  const closing = opening + truth.reduce((s, m) => s + m.amount, 0);
  const statement: Statement = {
    kind: 'bank',
    lines: truth.map((m, n) => ({
      n,
      date: m.at.toISOString(),
      timed: true,
      amount: m.amount,
      name: m.name,
      note: m.note,
    })),
    closing,
    unread: 0,
  };
  const c: PlanContext = {
    accounts: [{ ...kb, balance: r() < 0.3 ? closing : opening + int(100_000) }, other],
    history: ledger,
    rules: [],
    customCategories: [],
  };
  return { statement, truth, closing, c };
}

const tally = (amounts: number[]) => {
  const m = new Map<number, number>();
  for (const a of amounts) m.set(a, (m.get(a) ?? 0) + 1);
  return [...m].sort((a, b) => a[0] - b[0]);
};

describe('any month, any gaps', () => {
  it('ends with every line once and the bank’s balance; twice is the same as once', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const { statement, truth, closing, c } = world(seed);
      const account = c.accounts[0];
      const plan = planStatement(statement, account, c, NOW);
      const w = settleStatement(plan, NONE, c.history, NOW);
      const after = apply(c, w);
      const where = `seed ${seed}`;
      const rows = after.history.filter((t) => t.acc === 'kb' && t.cat !== 'adjust');
      // What a hand-typed or app-posted row left over would show up here as an extra.
      const extra = new Set(plan.only.map((t) => t.id));
      const mine = rows.filter((t) => !extra.has(t.id));
      expect(tally(mine.map((t) => t.amount)), where).toEqual(tally(truth.map((m) => m.amount)));
      expect(extra.size, where).toBeLessThanOrEqual(1);
      expect(Math.round(after.accounts[0].balance), where).toBe(closing);
      expect(w.balance.to, where).toBe(after.accounts[0].balance);
      expect(new Set(after.history.map((t) => t.id)).size, where).toBe(after.history.length);

      const again = planStatement(statement, after.accounts[0], after, NOW);
      expect(again.items.filter((i) => i.kind === 'new' || i.fixes).length, where).toBe(0);
      expect(settleStatement(again, NONE, after.history, NOW).add, where).toEqual([]);
    }
  });
});
