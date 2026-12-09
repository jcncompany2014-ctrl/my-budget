import { dueTotal } from '@/lib/reimburse';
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
