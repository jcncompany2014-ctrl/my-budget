import { fmtShort } from '@/lib/format';
import { dueTotal } from '@/lib/reimburse';
import { buildTransferLegs } from '@/lib/transfers';
import type { Account, Loan, Transaction } from '@/lib/types';

/**
 * Money between the owner and the business (사업 ↔ 나).
 *
 * Two kinds of claim exist: 사업 대납 rows (a business cost paid with personal
 * money, `reimburse: 'due'`) and money lent outright — a personal receivable
 * (사업자 대여금) mirrored by a business loan (대표 차입금). They are recognised
 * at read time; an explicit `ownerLoan` flag on either side always wins.
 */

const OWNER_LOAN_RECEIVABLE = /사업자\s*대여|사업(?:자)?에\s*빌려|내\s*사업|대표\s*대여/;
const OWNER_LOAN_DEBT = /대표\s*차입|대표\s*(?:개인)?\s*자금|사장\s*차입/;

/** A personal receivable that is money lent to my own business. */
export function isOwnerLoanReceivable(a: Account): boolean {
  if (a.type !== 'receivable') return false;
  if (a.ownerLoan !== undefined) return a.ownerLoan;
  return OWNER_LOAN_RECEIVABLE.test(`${a.name ?? ''} ${a.bank ?? ''}`);
}

/** A business loan that is money borrowed from its owner. */
export function isOwnerLoanDebt(l: Loan): boolean {
  if (l.ownerLoan !== undefined) return l.ownerLoan;
  return l.scope === 'business' && OWNER_LOAN_DEBT.test(`${l.name ?? ''} ${l.lender ?? ''}`);
}

/** Money lent to friends and others — receivables that are not the owner's loan to the business. */
export const isFriendReceivable = (a: Account) =>
  a.type === 'receivable' && !isOwnerLoanReceivable(a);

export type OwnerOwed = {
  /** Unsettled 사업 대납 rows. */
  reimburse: number;
  /** 사업자 대여금 still outstanding. */
  loans: number;
  total: number;
};

/** What the business owes its owner right now. */
export function ownerOwed(tx: readonly Transaction[], accounts: readonly Account[]): OwnerOwed {
  const reimburse = dueTotal(tx as Transaction[]);
  const loans = accounts.reduce(
    (s, a) => (isOwnerLoanReceivable(a) && a.balance > 0 ? s + a.balance : s),
    0,
  );
  return { reimburse, loans, total: reimburse + loans };
}

/** The personal 사업자 대여금 account still owed something (the largest when there are several). */
export function ownerLoanReceivable(accounts: readonly Account[]): Account | undefined {
  let best: Account | undefined;
  for (const a of accounts) {
    if (!isOwnerLoanReceivable(a) || a.balance <= 0) continue;
    if (!best || a.balance > best.balance) best = a;
  }
  return best;
}

/** The business 대표 차입금 still outstanding (the largest when there are several). */
export function ownerLoanDebt(loans: readonly Loan[]): Loan | undefined {
  let best: Loan | undefined;
  for (const l of loans) {
    if (!isOwnerLoanDebt(l) || l.remaining <= 0) continue;
    if (!best || l.remaining > best.remaining) best = l;
  }
  return best;
}

/** The id of the business row that repays the owner's loan — tx-effects lowers the loan by it. */
export const ownerRepaymentId = (seq: string, loanId: string) => `loan-repay-${seq}-${loanId}`;

/**
 * 대여금 돌려받기: the business pays back part of what its owner lent it.
 *
 * Personal ledger — the receivable shrinks and the bank grows (a plain
 * transfer pair). Business ledger — one row out of the business bank under
 * 대출 원금, whose id ends with the loan's id so the loan's remaining balance
 * goes down with it (and comes back when the row is deleted). Neither ledger's
 * net worth moves.
 */
export function buildOwnerLoanRepayment(args: {
  amount: number;
  receivable: Account;
  personal: Account;
  business: Account;
  loan: Loan;
  /** ISO timestamp for every row. */
  date: string;
  /** Unique suffix for the ids (callers pass a timestamp). */
  seq: string;
}): Transaction[] {
  const { receivable, personal, business, loan, date, seq } = args;
  const amount = Math.round(Math.abs(args.amount));
  if (!(amount > 0)) return [];
  const legs = buildTransferLegs({
    fromAcc: receivable,
    toAcc: personal,
    amount,
    date,
    memo: '대여금 회수',
    seq,
    merchants: { from: `대여금 회수 → ${personal.name}`, to: `대여금 회수 ← ${business.name}` },
  });
  const repay: Transaction = {
    id: ownerRepaymentId(seq, loan.id),
    date,
    amount: -amount,
    cat: 'biz_loan_principal',
    merchant: '대표 차입금 상환',
    memo: `→ ${personal.name}`,
    acc: business.id,
    scope: 'business',
  };
  return [...legs, repay];
}

/** What a payment of `amount` would leave in `account`, as a message — null when it stays at or above zero. */
export function overdrawMessage(account: Account | undefined, amount: number): string | null {
  if (!account) return null;
  const after = account.balance - amount;
  return after < 0 ? `정산 후 ${account.name} 잔액 −${fmtShort(-after)}` : null;
}

/** Why a repayment of `amount` can't be recorded as it stands, or null when it can. */
export function ownerRepaymentProblem(args: {
  amount: number;
  receivable?: Account;
  loan?: Loan;
  business?: Account;
  personal?: Account;
}): string | null {
  const { amount, receivable, loan, business, personal } = args;
  if (!receivable) return '사업자 대여금 계좌 없음';
  if (!loan) return '사업 쪽 대표 차입금 미등록';
  if (!business || !personal) return '계좌를 골라 주세요';
  if (!(amount > 0)) return null;
  if (amount > receivable.balance) return `대여금 ${fmtShort(receivable.balance)}보다 많아요`;
  if (amount > loan.remaining) return `대표 차입금 남은 ${fmtShort(loan.remaining)}보다 많아요`;
  return overdrawMessage(business, amount);
}
