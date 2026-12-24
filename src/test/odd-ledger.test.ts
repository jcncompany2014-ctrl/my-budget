import { describe, expect, it, vi } from 'vitest';
import { odd } from '../../e2e/odd.mjs';
import { NOW } from '../../e2e/seed.mjs';

/** What the app does by itself on every launch, on ledgers nobody would plan. */
const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);
type Row = { id: string; acc: string; amount: number; opening?: boolean };
type Acc = { id: string; balance: number };

const saved = <T>(key: string): T[] => JSON.parse(window.localStorage.getItem(key) ?? '[]');
const everything = () => {
  const all: Record<string, string> = {};
  for (let i = 0; i < window.localStorage.length; i++) {
    const k = window.localStorage.key(i) as string;
    all[k] = window.localStorage.getItem(k) as string;
  }
  return all;
};

async function open(seed: number) {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  window.localStorage.clear();
  for (const [k, v] of Object.entries(odd(seed))) window.localStorage.setItem(k, JSON.stringify(v));
  vi.resetModules();
  const launch = [
    (await import('@/lib/data-fixes')).runDataFixes,
    (await import('@/lib/auto-payroll')).ensureAutoPayroll,
    (await import('@/lib/auto-recurring')).ensureAutoRecurring,
    (await import('@/lib/auto-loan-payment')).ensureAutoLoanPayment,
    (await import('@/lib/auto-credit-line')).ensureAutoCreditLine,
    (await import('@/lib/auto-card-payment')).ensureAutoCardPayment,
    (await import('@/lib/money-check')).ensureMonthlySnapshot,
  ];
  return () => {
    for (const step of launch) step();
  };
}

describe('이상한 장부', () => {
  let posted = 0;
  for (const seed of SEEDS) {
    it(`${seed}번: 자동 기록은 한 번만, 잔액은 적힌 만큼만 움직인다`, async () => {
      const launch = await open(seed);
      const { isHistoryOnly } = await import('@/lib/integrity');
      const rows = saved<Row>('asset/transactions/v2');
      const before = new Map(saved<Acc>('asset/accounts/v2').map((a) => [a.id, a.balance]));
      const had = new Set(rows.map((t) => t.id));
      launch();
      const after = saved<Row>('asset/transactions/v2');
      const ids = after.map((t) => t.id);
      posted += ids.length - had.size;
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of had) expect(ids).toContain(id);
      const moved = new Map<string, number>();
      for (const t of after) {
        expect(Number.isFinite(t.amount)).toBe(true);
        if (!had.has(t.id) && !isHistoryOnly(t))
          moved.set(t.acc, (moved.get(t.acc) ?? 0) + t.amount);
      }
      for (const a of saved<Acc>('asset/accounts/v2'))
        expect(a.balance).toBeCloseTo((before.get(a.id) ?? 0) + (moved.get(a.id) ?? 0), 1);

      // The next launch, and one after the app was closed, have nothing left to do.
      const once = everything();
      launch();
      expect(everything()).toEqual(once);
    });
  }

  it('위 장부들에서 자동 기록이 실제로 생겼다', () => {
    expect(posted).toBeGreaterThan(100);
  });

  it('백업은 그대로 돌아온다', async () => {
    for (const seed of SEEDS.slice(0, 30)) {
      const launch = await open(seed);
      launch();
      const { applyBackup, exportAll } = await import('@/lib/backup');
      const { PERSISTED } = await import('@/lib/persisted-keys');
      const file = JSON.parse(JSON.stringify(exportAll()));
      const was = everything();
      window.localStorage.clear();
      expect(applyBackup(file).unreadable, `seed ${seed}`).toBe(0);
      const now = everything();
      for (const { key } of PERSISTED) {
        if (key in was && was[key] !== '[]') expect(now[key], `${seed} ${key}`).toBe(was[key]);
      }
    }
  });

  it('데이터 점검이 고친 것은 다시 나오지 않는다', async () => {
    for (const seed of SEEDS) {
      await open(seed);
      const { applyRepairs, checkDataIntegrity } = await import('@/lib/data-check');
      const found = checkDataIntegrity().issues;
      applyRepairs(found);
      const left = checkDataIntegrity().issues.filter((i) => 'repair' in i && i.repair);
      expect(left, `seed ${seed}`).toEqual([]);
    }
  });
});
