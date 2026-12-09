'use client';

import { interestCategory, isPaymentMonth, loanPayment, principalCategory } from '@/lib/loans';
import { isOwnerLoanDebt } from '@/lib/owner-ledger';
import { sameMerchant } from '@/lib/same-charge';
import {
  allTransactions,
  commitGenerated,
  patchTransactions,
  splitTransaction,
} from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { Account, Loan, Transaction } from '@/lib/types';

const LAST_RUN_KEY = 'asset/auto-loan-last/v1';

// The 대표 차입금 is repaid through 정산 (/reimburse), which moves both ledgers.
const isOn = (l: Loan) =>
  !!l.autoPayment &&
  !!l.linkedAccountId &&
  !!l.paymentDay &&
  l.paymentDay >= 1 &&
  l.paymentDay <= 31 &&
  l.remaining > 0 &&
  !isOwnerLoanDebt(l);

type Due = { loanId: string; id: string; date: Date };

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
 * The row that already records this payment — the bank's 출금 notice or a hand
 * entry: on the loan's account, within 3 days of the due date, at about the
 * instalment, filed or named like a loan. The closest amount wins, then the
 * closest day.
 */
function findTwin(
  loan: Loan,
  due: Date,
  amount: number,
  rows: readonly Transaction[],
  taken: ReadonlySet<string>,
): Transaction | undefined {
  let best: Transaction | undefined;
  let bestGap = Number.POSITIVE_INFINITY;
  let bestDt = Number.POSITIVE_INFINITY;
  for (const t of rows) {
    if (t.acc !== loan.linkedAccountId || taken.has(t.id)) continue;
    const dt = Math.abs(Date.parse(t.date) - due.getTime());
    if (!(dt <= SAME_PAYMENT_MS)) continue;
    const gap = Math.abs(-t.amount - amount);
    if (gap > Math.max(1_000, amount * TOLERANCE) || !looksLikeLoan(t, loan)) continue;
    if (gap > bestGap || (gap === bestGap && dt >= bestDt)) continue;
    best = t;
    bestGap = gap;
    bestDt = dt;
  }
  return best;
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
 * The 대표 차입금 never pays itself: it is repaid through 정산.
 *
 * A payment the ledger already records — the bank's 출금 notice, or a hand
 * entry — is not posted again: that row is filed as the payment instead (split
 * into its interest and principal parts, `autoId` naming the payment) and the
 * loan settles on it.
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

  // One pass over the ledger: the payments already posted (or re-filed), and
  // the outflows near a due date that may record one.
  const wanted = new Set(payable.flatMap((d) => [d.id, `${d.id}-p`]));
  const accs = new Set(payable.map((d) => byId.get(d.loanId)?.linkedAccountId));
  const times = payable.map((d) => d.date.getTime());
  const lo = Math.min(...times) - SAME_PAYMENT_MS;
  const hi = Math.max(...times) + SAME_PAYMENT_MS;
  const existing = new Set<string>();
  const candidates: Transaction[] = [];
  for (const t of allTransactions()) {
    if (wanted.has(t.id)) existing.add(t.id);
    if (t.autoId) {
      if (wanted.has(t.autoId)) existing.add(t.autoId);
      continue;
    }
    if (t.recurring || t.amount >= 0 || t.transferPairId || !accs.has(t.acc)) continue;
    const at = Date.parse(t.date);
    if (at >= lo && at <= hi) candidates.push(t);
  }

  const rows: Transaction[] = [];
  // Recorded rows that are a payment: re-filed, each for one payment only.
  const refile: {
    t: Transaction;
    d: Due;
    interest: number;
    principal: number;
    scope: Loan['scope'];
  }[] = [];
  const taken = new Set<string>();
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

    const twin = findTwin(loan, d.date, interest + principal, candidates, taken);
    if (twin) {
      taken.add(twin.id);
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
      refile.push({ t: twin, d, interest: part, principal: rest, scope: loan.scope });
      loan.remaining = Math.max(0, loan.remaining - rest);
      continue;
    }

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

  // The recorded rows keep their id and amount (the balance already moved):
  // only what they are filed as changes, the principal split off on its own row.
  for (const { t, d, interest, principal, scope } of refile) {
    if (t.splits?.length) {
      patchTransactions([t.id], { autoId: d.id });
      continue;
    }
    const own = interest > 0 ? interestCategory(scope) : principalCategory(scope);
    patchTransactions([t.id], { cat: own, autoId: d.id });
    if (interest > 0 && principal > 0) {
      splitTransaction(t.id, principal, { cat: principalCategory(scope), autoId: `${d.id}-p` });
    }
  }
  // Rows (and their balances) first, then the loans' cursor and remaining balance.
  commitGenerated(rows);
  const stamp = now.toISOString();
  writeStorageValue(
    KEYS.loans,
    updated.map((l) => (settled.has(l.id) ? { ...l, postedThrough: stamp } : l)),
  );
  window.localStorage.setItem(LAST_RUN_KEY, stamp);
}
