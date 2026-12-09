'use client';

import { isPaymentMonth, loanPayment } from '@/lib/loans';
import { allTransactions, commitGenerated } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { Account, Loan, Transaction } from '@/lib/types';

const LAST_RUN_KEY = 'asset/auto-loan-last/v1';

const isOn = (l: Loan) =>
  !!l.autoPayment &&
  !!l.linkedAccountId &&
  !!l.paymentDay &&
  l.paymentDay >= 1 &&
  l.paymentDay <= 31 &&
  l.remaining > 0;

type Due = { loanId: string; id: string; date: Date };

/**
 * Payment days that have passed since each auto-paid loan was last settled —
 * from the loans and their cursors alone (within the trailing 3 months, the
 * same window as 정기결제), oldest month first.
 */
function duePayments(loans: Loan[], now: Date, lastRun: number): Due[] {
  const due: Due[] = [];
  for (let monthBack = 2; monthBack >= 0; monthBack--) {
    const m = new Date(now.getFullYear(), now.getMonth() - monthBack, 1);
    for (const loan of loans) {
      if (!isOn(loan)) continue;
      // Quarterly (or rarer) loans skip the months in between.
      if (!isPaymentMonth(loan, m.getFullYear(), m.getMonth())) continue;
      const lastDayOfMonth = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
      const targetDay = Math.min(loan.paymentDay as number, lastDayOfMonth);
      const date = new Date(m.getFullYear(), m.getMonth(), targetDay, 9, 0, 0);
      if (date > now) continue;
      // Loans saved before postedThrough existed share the global last-run stamp.
      const settled = loan.postedThrough ? new Date(loan.postedThrough).getTime() : lastRun;
      if (date.getTime() <= settled) continue;
      due.push({ loanId: loan.id, id: `loan-${m.getFullYear()}-${m.getMonth()}-${loan.id}`, date });
    }
  }
  return due;
}

/**
 * For every loan with autoPayment enabled, post the payment on each payment
 * day that has passed since the loan was last settled: interest and principal
 * as separate rows out of the linked account, and the loan's remaining balance
 * lowered by the principal. `postedThrough` is stamped when auto payment is
 * switched on, so payments the entered `remaining` already reflects are skipped.
 *
 * What is due is worked out from the cursors first; on most launches nothing
 * is, and neither the accounts nor the ledger are read. Rows are written with
 * commitGenerated (rows first, balances in one write) — it runs no row side
 * effects, so the principal is taken off the loan here, once.
 *
 * Idempotent: each (loan id, year, month) combo creates at most one payment,
 * keyed by `loan-{year}-{month}-{loanId}` (and `…-p` for its principal). A
 * payment already in the ledger under those ids — a run cut short before its
 * cursor, or a payment synced from another device — is not posted again, and
 * its cursor still moves, so the ledger is not searched for it on every launch.
 * If the user changes paymentDay later, already-processed months are not retried.
 */
export function ensureAutoLoanPayment() {
  if (typeof window === 'undefined') return;

  const loans = readStorageValue<Loan[]>(KEYS.loans, []);
  if (!loans.some(isOn)) return;

  const now = new Date();
  const lastRunStr = window.localStorage.getItem(LAST_RUN_KEY);
  const lastRun = lastRunStr ? new Date(lastRunStr).getTime() : 0;
  const due = duePayments(loans, now, lastRun);
  if (due.length === 0) return;

  // Copies, so a later month sees the remaining an earlier one lowered.
  const updated = loans.map((l) => ({ ...l }));
  const byId = new Map(updated.map((l) => [l.id, l]));
  // A loan whose account is gone waits (unposted, cursor kept) until it is linked again.
  const accountIds = new Set(readStorageValue<Account[]>(KEYS.accounts, []).map((a) => a.id));
  const payable = due.filter((d) => accountIds.has(byId.get(d.loanId)?.linkedAccountId ?? ''));
  if (payable.length === 0) return;

  const wanted = new Set(payable.flatMap((d) => [d.id, `${d.id}-p`]));
  const existing = new Set<string>();
  for (const t of allTransactions()) if (wanted.has(t.id)) existing.add(t.id);

  const rows: Transaction[] = [];
  // Loans whose cursor moves: a payment posted now, or one already in the ledger.
  const settled = new Set<string>();

  for (const d of payable) {
    const loan = byId.get(d.loanId);
    if (!loan) continue;
    if (existing.has(d.id) || existing.has(`${d.id}-p`)) {
      settled.add(loan.id);
      continue;
    }
    // Paid off by an earlier month of this run.
    if (loan.remaining <= 0) continue;
    settled.add(loan.id);

    const { interest, principal } = loanPayment(loan, d.date);
    if (interest + principal <= 0) continue;

    // Two rows, so the interest stays visible on its own. In the personal ledger
    // both count as spending; in the business one the principal is not a cost.
    const row = {
      date: d.date.toISOString(),
      merchant: loan.name,
      acc: loan.linkedAccountId as string,
      scope: loan.scope,
      recurring: true,
    };
    if (interest > 0) {
      rows.push({ ...row, id: d.id, amount: -interest, cat: 'loan_payment', memo: '이자 (자동)' });
    }
    if (principal > 0) {
      rows.push({
        ...row,
        id: interest > 0 ? `${d.id}-p` : d.id,
        amount: -principal,
        cat: loan.scope === 'business' ? 'biz_loan_principal' : 'loan_principal',
        memo: '원금 상환 (자동)',
      });
    }

    loan.remaining = Math.max(0, loan.remaining - principal);
  }

  if (settled.size === 0) return;

  // Rows (and their balances) first, then the loans' cursor and remaining balance.
  commitGenerated(rows);
  const stamp = now.toISOString();
  writeStorageValue(
    KEYS.loans,
    updated.map((l) => (settled.has(l.id) ? { ...l, postedThrough: stamp } : l)),
  );
  window.localStorage.setItem(LAST_RUN_KEY, stamp);
}
