import { lastTransferTarget } from '@/lib/default-account';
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
  if (a.type !== 'receivable' || a.scope === 'business') return false;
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

/**
 * Accounts a plain transfer (/transfer) moves between: all but the 사업자
 * 대여금. A plain transfer would move it with no business side; it moves by
 * 대여 or 대여금 돌려받기, which write the 대표 차입금 too.
 */
export const plainTransferAccounts = (accounts: readonly Account[]): Account[] =>
  accounts.filter((a) => !isOwnerLoanReceivable(a));

export type OwnerOwed = {
  /** Unsettled 사업 대납 rows. */
  reimburse: number;
  /** 사업자 대여금 still outstanding (or, asked with the loans, see ownerOwed). */
  loans: number;
  total: number;
};

/**
 * What the business owes its owner right now. Given the business's `loans`
 * too — the business screens' rule (biz-forecast's ownerDebt) — the 대표
 * 차입금 still owed counts when there is no 사업자 대여금 account to mirror it.
 * The two are one sum; never both counted.
 */
export function ownerOwed(
  tx: readonly Transaction[],
  accounts: readonly Account[],
  loans?: readonly Loan[],
): OwnerOwed {
  const reimburse = dueTotal(tx as Transaction[]);
  let lent = 0;
  let receivable = false;
  for (const a of accounts) {
    if (!isOwnerLoanReceivable(a)) continue;
    receivable = true;
    if (a.balance > 0) lent += a.balance;
  }
  if (!receivable && loans) {
    for (const l of loans) if (isOwnerLoanDebt(l) && l.remaining > 0) lent += l.remaining;
  }
  return { reimburse, loans: lent, total: reimburse + lent };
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

/**
 * The id of the business row that repays the owner's loan — tx-effects lowers
 * the loan by it, and links it to the personal pair `xfer-{seq}` written with it.
 */
export const ownerRepaymentId = (seq: string, loanId: string) => `loan-repay-${seq}-${loanId}`;

const LEND_ID_PREFIX = 'loan-lend-';

/** The id of the business row of a 대여 — tx-effects raises the loan by it (see ownerRepaymentId). */
export const ownerLendId = (seq: string, loanId: string) => `${LEND_ID_PREFIX}${seq}-${loanId}`;

const isCashLike = (a: Account) => a.type === 'bank' || a.type === 'cash';

/**
 * The account a new transfer out of `fromId` starts on: where the last one
 * went (lastTransferTarget) — unless that was the 사업자 대여금. A 대여's
 * personal leg ends there, but the money went to the business, and a plain
 * transfer into the receivable would raise it with no business side. So the
 * next one starts on the business account the last 대여 paid into (else the
 * business main account), where /transfer records it as a 대여 again; from
 * anything but my own bank or cash, nowhere ('').
 */
export function defaultTransferTarget(
  history: Transaction[],
  accounts: Account[],
  fromId: string,
): string {
  const to = lastTransferTarget(history, accounts, fromId);
  const target = accounts.find((a) => a.id === to);
  if (!target || !isOwnerLoanReceivable(target)) return to;
  const from = accounts.find((a) => a.id === fromId);
  if (!from || from.scope !== 'personal' || !isCashLike(from)) return '';
  let lend: Transaction | undefined;
  for (const t of history) {
    if (!t.id.startsWith(LEND_ID_PREFIX) || (lend && t.date <= lend.date)) continue;
    lend = t;
  }
  const cash = accounts.filter((a) => a.scope === 'business' && isCashLike(a));
  const into = cash.find((a) => a.id === lend?.acc) ?? cash.find((a) => a.main) ?? cash[0];
  return into?.id ?? '';
}

/**
 * Personal → business cash with neither 대여 nor 출자 picked: the kind of the
 * owner's last such move — a 대여 (its `loan-lend-` row) or a 출자 (the
 * business leg filed 출자금) — and with neither on record, a 대여 while an
 * owner loan is still owed something. One 대여 long paid back does not make
 * every later 출자 start as a 대여.
 */
export function lendsByDefault(
  history: readonly Transaction[],
  accounts: readonly Account[],
  loans: readonly Loan[],
): boolean {
  let lend = '';
  let capital = '';
  for (const t of history) {
    if (t.amount <= 0) continue;
    if (t.id.startsWith(LEND_ID_PREFIX)) {
      if (t.date > lend) lend = t.date;
    } else if (t.cat === 'biz_capital' && t.transferPairId && t.date > capital) {
      capital = t.date;
    }
  }
  if (lend || capital) return lend > capital;
  return !!ownerLoanReceivable(accounts) || !!ownerLoanDebt(loans);
}

/** A 사업자 대여금 account, for the first 대여 when there is none yet. */
export function newOwnerLoanReceivable(id = `acc-lent-${Date.now().toString(36)}`): Account {
  return {
    id,
    name: '사업자 대여금',
    bank: '대여금',
    type: 'receivable',
    balance: 0,
    color: '#64748B',
    scope: 'personal',
    ownerLoan: true,
  };
}

/** The business side of it, 대표 차입금 — no schedule: it is paid back when the business can. */
export function newOwnerLoanDebt(id = `loan-${Date.now().toString(36)}`, startDate = ''): Loan {
  return {
    id,
    name: '대표 차입금',
    emoji: 'lucide:Landmark',
    scope: 'business',
    lender: '대표',
    principal: 0,
    remaining: 0,
    rate: 0,
    termMonths: 0,
    startDate,
    dueDate: '',
    color: '#64748B',
    ownerLoan: true,
  };
}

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

/**
 * 대여: the owner lends the business more (돌려받을 돈, unlike 출자).
 *
 * The mirror of buildOwnerLoanRepayment. Personal ledger — money leaves the
 * bank into the 사업자 대여금 receivable (a plain transfer pair). Business
 * ledger — one row into the business bank under 대출 원금, whose id ends with
 * the loan's id so the 대표 차입금 grows with it (and shrinks again when the
 * row is deleted). Neither ledger's net worth moves, and nothing is income.
 */
export function buildOwnerLoanAdvance(args: {
  amount: number;
  receivable: Account;
  personal: Account;
  business: Account;
  loan: Loan;
  /** ISO timestamp for every row. */
  date: string;
  /** Unique suffix for the ids (callers pass a timestamp). */
  seq: string;
  memo?: string;
}): Transaction[] {
  const { receivable, personal, business, loan, date, seq } = args;
  const amount = Math.round(Math.abs(args.amount));
  if (!(amount > 0)) return [];
  const memo = args.memo?.trim();
  const legs = buildTransferLegs({
    fromAcc: personal,
    toAcc: receivable,
    amount,
    date,
    memo: memo || '사업 대여',
    seq,
    merchants: { from: `사업 대여 → ${business.name}`, to: `사업 대여 ← ${personal.name}` },
  });
  const borrow: Transaction = {
    id: ownerLendId(seq, loan.id),
    date,
    amount,
    cat: 'biz_loan_principal',
    merchant: '대표 차입',
    memo: memo || `← ${personal.name}`,
    acc: business.id,
    scope: 'business',
  };
  return [...legs, borrow];
}

/** What a payment of `amount` would leave in `account`, as a message — null when it stays at or above zero. */
export function overdrawMessage(account: Account | undefined, amount: number): string | null {
  if (!account) return null;
  const after = account.balance - amount;
  return after < 0 ? `정산 후 ${account.name} 잔액 −${fmtShort(-after)}` : null;
}

/**
 * Why a repayment of `amount` can't be recorded as it stands, or null when it
 * can. A business balance the payment would take below zero is no reason: the
 * money has already moved, and the app's balance may only be behind the bank —
 * overdrawMessage says so beside the button instead. With no 사업자 대여금
 * (`receivable`) yet, the loan alone bounds it: the repayment makes one.
 */
export function ownerRepaymentProblem(args: {
  amount: number;
  receivable?: Account;
  loan?: Loan;
  business?: Account;
  personal?: Account;
}): string | null {
  const { amount, receivable, loan, business, personal } = args;
  if (!loan) return '사업 쪽 대표 차입금 미등록';
  if (!business || !personal) return '계좌를 골라 주세요';
  if (!(amount > 0)) return null;
  if (receivable && amount > receivable.balance) {
    return `대여금 ${fmtShort(receivable.balance)}보다 많아요`;
  }
  if (amount > loan.remaining) return `대표 차입금 남은 ${fmtShort(loan.remaining)}보다 많아요`;
  return null;
}
