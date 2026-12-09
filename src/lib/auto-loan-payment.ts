'use client';

import { adoptRecorded } from '@/lib/auto-recurring';
import {
  interestCategory,
  isPaymentMonth,
  loanPayment,
  principalCategory,
  termsMissing,
} from '@/lib/loans';
import { isOwnerLoanDebt } from '@/lib/owner-ledger';
import { sameMerchant } from '@/lib/same-charge';
import { allTransactions, commitGenerated, splitTransaction } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { Account, Loan, Transaction } from '@/lib/types';

const LAST_RUN_KEY = KEYS.autoLoanLast;

// The 대표 차입금 is repaid through 정산 (/reimburse), which moves both ledgers.
// A loan with no rate entered waits for one (its cursor kept): there is no
// payment to work out, and a guess would be posted beside the bank's debit.
const isOn = (l: Loan) =>
  !!l.autoPayment &&
  !!l.linkedAccountId &&
  !!l.paymentDay &&
  l.paymentDay >= 1 &&
  l.paymentDay <= 31 &&
  l.remaining > 0 &&
  !termsMissing(l) &&
  !isOwnerLoanDebt(l);

type Due = { loanId: string; id: string; date: Date };
/** A payment to settle now: what is due, and how it splits. */
type Payment = { d: Due; loan: Loan; interest: number; principal: number };

/** A bank debit lands within a few days of its due date. */
const SAME_PAYMENT_MS = 3 * 86_400_000;
/** What the bank takes can differ a little from the computed instalment (interest days, rate moves). */
const TOLERANCE = 0.1;
const LOAN_CATS = new Set(['loan_payment', 'loan_principal', 'biz_loan_principal', 'biz_interest']);
/** How a bank names a loan debit that names neither the loan nor its lender. */
const LOAN_WORDS = /대출|원리금|캐피탈|할부금|상환/;

const PRINCIPAL_CATS = new Set(['loan_principal', 'biz_loan_principal']);

/** The principal parts of a row split by hand. */
const principalOf = (t: Transaction) =>
  (t.splits ?? []).reduce(
    (sum, s) => sum + (PRINCIPAL_CATS.has(s.cat) ? Math.abs(s.amount) : 0),
    0,
  );

/** Filed or named like this loan's payment — an equal amount alone is a coincidence. */
const looksLikeLoan = (t: Transaction, loan: Loan) =>
  LOAN_CATS.has(t.cat) ||
  !!t.splits?.some((s) => LOAN_CATS.has(s.cat)) ||
  sameMerchant(t.merchant, loan.name) ||
  sameMerchant(t.merchant, loan.lender ?? '') ||
  LOAN_WORDS.test(t.merchant);

/**
 * The rows that already record these payments — the bank's 출금 notice or a
 * hand entry: on the loan's account, within 3 days of the due date, at about
 * the instalment, filed or named like a loan. A row records one payment, and
 * the closest pairs are matched first (amount, then day, then the older due
 * date) across every payment of the run — so a loan never takes the debit of
 * another loan due beside it, in the same month or across a month's end.
 */
function findTwins(
  payments: readonly Payment[],
  rows: readonly Transaction[],
): Map<Payment, Transaction> {
  const pairs: { p: Payment; t: Transaction; gap: number; dt: number }[] = [];
  for (const p of payments) {
    const amount = p.interest + p.principal;
    for (const t of rows) {
      if (t.acc !== p.loan.linkedAccountId) continue;
      const dt = Math.abs(Date.parse(t.date) - p.d.date.getTime());
      if (!(dt <= SAME_PAYMENT_MS)) continue;
      const gap = Math.abs(-t.amount - amount);
      if (gap > Math.max(1_000, amount * TOLERANCE) || !looksLikeLoan(t, p.loan)) continue;
      pairs.push({ p, t, gap, dt });
    }
  }
  pairs.sort((a, b) => a.gap - b.gap || a.dt - b.dt || a.p.d.date.getTime() - b.p.d.date.getTime());
  const out = new Map<Payment, Transaction>();
  const taken = new Set<string>();
  for (const { p, t } of pairs) {
    if (out.has(p) || taken.has(t.id)) continue;
    out.set(p, t);
    taken.add(t.id);
  }
  return out;
}

/**
 * A recorded payment as the rows the app would have posted: the interest under
 * the payment's id, the principal split off as `…-p`, so every screen finds the
 * payment and deleting the principal gives it back to the loan. A row with
 * only one part is filed as that part; one split by hand keeps its parts.
 */
function adoption(r: {
  t: Transaction;
  p: Payment;
  interest: number;
  principal: number;
}): [Transaction, Partial<Transaction> & { id: string }][] {
  const { t, interest, principal } = r;
  const { d, loan } = r.p;
  if (t.splits?.length) return [[t, { id: d.id }]];
  if (interest > 0 && principal > 0) {
    // The principal piece is the app's split, not a notice of its own: a restore
    // must never keep it as one that arrived late.
    const parts = splitTransaction(t.id, principal, {
      cat: principalCategory(loan.scope),
      source: undefined,
    });
    if (parts) {
      return [
        [t, { id: d.id, cat: interestCategory(loan.scope) }],
        [parts[1], { id: `${d.id}-p` }],
      ];
    }
  }
  const cat = interest > 0 ? interestCategory(loan.scope) : principalCategory(loan.scope);
  return [[t, { id: d.id, cat }]];
}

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
 * The 대표 차입금 never pays itself: it is repaid through 정산. A loan with no
 * rate entered, or whose account is gone, waits with its cursor kept.
 *
 * A payment the ledger already records — the bank's 출금 notice, or a hand
 * entry — is not posted again: that row becomes the payment instead (split
 * into its interest and principal parts under the payment's own ids, the
 * bank's figure standing) and the loan settles on it.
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

  // One pass over the ledger: the payments already posted (or recorded and
  // adopted under their ids), and the outflows near a due date that may record one.
  const wanted = new Set(payable.flatMap((d) => [d.id, `${d.id}-p`]));
  const accs = new Set(payable.map((d) => byId.get(d.loanId)?.linkedAccountId));
  const times = payable.map((d) => d.date.getTime());
  const lo = Math.min(...times) - SAME_PAYMENT_MS;
  const hi = Math.max(...times) + SAME_PAYMENT_MS;
  const existing = new Set<string>();
  const candidates: Transaction[] = [];
  for (const t of allTransactions()) {
    if (wanted.has(t.id)) existing.add(t.id);
    if (t.recurring || t.amount >= 0 || t.transferPairId || !accs.has(t.acc)) continue;
    const at = Date.parse(t.date);
    if (at >= lo && at <= hi) candidates.push(t);
  }

  const rows: Transaction[] = [];
  // Recorded rows that are a payment: adopted, each for one payment only.
  const recorded: { t: Transaction; p: Payment; interest: number; principal: number }[] = [];
  // Loans whose cursor moves: a payment posted now, or one already in the ledger.
  const settled = new Set<string>();

  // Every payment due, oldest first, at what its schedule asks for — a payment's
  // balance is the one the one before it left — so the rows that record them are
  // matched across the whole run at once.
  const owed = new Map(updated.map((l) => [l.id, l.remaining]));
  const payments: Payment[] = [];
  for (const d of [...payable].sort((a, b) => a.date.getTime() - b.date.getTime())) {
    const loan = byId.get(d.loanId);
    if (!loan) continue;
    if (existing.has(d.id) || existing.has(`${d.id}-p`)) {
      settled.add(loan.id);
      continue;
    }
    const remaining = owed.get(loan.id) ?? 0;
    // Paid off by an earlier payment of this run.
    if (remaining <= 0) continue;
    settled.add(loan.id);
    const { interest, principal } = loanPayment({ ...loan, remaining }, d.date);
    owed.set(loan.id, Math.max(0, remaining - principal));
    if (interest + principal > 0) payments.push({ d, loan, interest, principal });
  }
  const twins = findTwins(payments, candidates);

  for (const p of payments) {
    const { d, loan } = p;
    // Paid off by a recorded payment that took more than its schedule.
    if (loan.remaining <= 0) continue;
    // From the balance the payments before it really left.
    const { interest, principal } = loanPayment(loan, d.date);
    const twin = twins.get(p);
    if (twin) {
      // The bank's figure stands: interest as scheduled, the rest principal —
      // all of it interest while no principal is due. A row split by hand
      // keeps its parts.
      const paid = -twin.amount;
      const part = twin.splits?.length
        ? paid - principalOf(twin)
        : principal > 0
          ? Math.min(interest, paid)
          : paid;
      const rest = Math.max(0, Math.min(loan.remaining, paid - part));
      recorded.push({ t: twin, p, interest: part, principal: rest });
      loan.remaining = Math.max(0, loan.remaining - rest);
      continue;
    }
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
      rows.push({
        ...row,
        id: d.id,
        amount: -interest,
        cat: interestCategory(loan.scope),
        memo: '이자 (자동)',
      });
    }
    if (principal > 0) {
      rows.push({
        ...row,
        id: interest > 0 ? `${d.id}-p` : d.id,
        amount: -principal,
        cat: principalCategory(loan.scope),
        memo: '원금 상환 (자동)',
      });
    }

    loan.remaining = Math.max(0, loan.remaining - principal);
  }

  if (settled.size === 0) return;

  // Rows (and their balances) first, then the recorded rows, then the loans'
  // cursor and remaining balance.
  commitGenerated(rows);
  adoptRecorded(recorded.flatMap(adoption));
  const stamp = now.toISOString();
  writeStorageValue(
    KEYS.loans,
    updated.map((l) => (settled.has(l.id) ? { ...l, postedThrough: stamp } : l)),
  );
  window.localStorage.setItem(LAST_RUN_KEY, stamp);
}
