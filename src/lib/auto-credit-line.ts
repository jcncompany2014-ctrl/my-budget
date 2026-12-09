'use client';

import { computeMonthlyInterest } from '@/lib/credit-lines';
import { interestCategory } from '@/lib/loans';
import { allTransactions, commitGenerated } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { Account, LineOfCredit, Transaction } from '@/lib/types';

const isOn = (l: LineOfCredit) =>
  !!l.autoInterest &&
  !!l.linkedAccountId &&
  !!l.interestDay &&
  l.interestDay >= 1 &&
  l.interestDay <= 31;

type Charge = { line: LineOfCredit; id: string; date: Date };

/**
 * For every line of credit with autoInterest enabled, debit the linked
 * account once per month on interestDay for the interest accrued on the
 * outstanding balance.
 *
 * Each line carries its own `postedThrough` cursor. A line seen for the first
 * time (new, or auto interest just switched on) is stamped and nothing is
 * posted — only interest days from then on generate a row. Without that, a
 * line entered today was charged three months of interest at once. Switching
 * auto interest off drops the cursor, so switching it back on starts fresh.
 *
 * The cursors are worked out first; when no cursor moves, nothing else is
 * read. Rows go through commitGenerated (rows first, balances in one write).
 * A line whose account is gone waits (unposted, cursor kept) until it is
 * linked again.
 *
 * v1 'account mode' only: interest leaves linkedAccount, used is unchanged.
 * Categorised as interest (대출 이자, or the business ledger's own); the memo
 * tells it apart.
 */
export function ensureAutoCreditLine() {
  if (typeof window === 'undefined') return;

  const lines = readStorageValue<LineOfCredit[]>(KEYS.creditLines, []);
  if (lines.length === 0) return;

  const now = new Date();
  const stamp = now.toISOString();
  const charges: Charge[] = [];
  let changed = false;

  const next = lines.map((line): LineOfCredit => {
    if (!isOn(line)) {
      if (!line.postedThrough) return line;
      changed = true;
      const off = { ...line };
      delete off.postedThrough;
      return off;
    }
    if (!line.postedThrough) {
      changed = true;
      return { ...line, postedThrough: stamp };
    }

    const settled = new Date(line.postedThrough).getTime();
    let due = false;
    // Up to the last 3 months — a long absence does not post a year of interest.
    for (let monthBack = 2; monthBack >= 0; monthBack--) {
      const m = new Date(now.getFullYear(), now.getMonth() - monthBack, 1);
      const lastDayOfMonth = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
      const targetDay = Math.min(line.interestDay ?? 1, lastDayOfMonth);
      const date = new Date(m.getFullYear(), m.getMonth(), targetDay, 9, 0, 0);
      if (date > now || date.getTime() <= settled) continue;
      // The day has passed either way: a month with nothing drawn must not be
      // charged later at whatever the balance has become by then.
      due = true;
      charges.push({ line, id: `loc-${m.getFullYear()}-${m.getMonth()}-${line.id}`, date });
    }
    if (!due) return line;
    changed = true;
    return { ...line, postedThrough: stamp };
  });

  if (!changed) return;

  const rows: Transaction[] = [];
  // Lines whose account is gone: their cursor stays where it was.
  const waiting = new Set<string>();
  if (charges.length > 0) {
    const accounts = readStorageValue<Account[]>(KEYS.accounts, []);
    for (const { line } of charges) {
      if (!accounts.some((a) => a.id === line.linkedAccountId)) waiting.add(line.id);
    }
    const wanted = new Set(charges.map((c) => c.id));
    const existing = new Set<string>();
    if (charges.some((c) => !waiting.has(c.line.id))) {
      for (const t of allTransactions()) if (wanted.has(t.id)) existing.add(t.id);
    }
    for (const { line, id, date } of charges) {
      if (existing.has(id) || waiting.has(line.id)) continue;
      const interest = computeMonthlyInterest(line.used, line.rate);
      if (interest <= 0) continue;
      rows.push({
        id,
        date: date.toISOString(),
        amount: -interest,
        cat: interestCategory(line.scope),
        merchant: line.name,
        memo: '마이너스 통장 이자 (자동)',
        acc: line.linkedAccountId as string,
        scope: line.scope,
        recurring: true,
      });
    }
  }
  const kept = waiting.size > 0 ? next.map((l, i) => (waiting.has(l.id) ? lines[i] : l)) : next;
  if (kept.every((l, i) => l === lines[i])) return;

  // Rows (and their balances) first: a failed save must not leave a cursor past a charge that is gone.
  commitGenerated(rows);
  writeStorageValue(KEYS.creditLines, kept);
}
