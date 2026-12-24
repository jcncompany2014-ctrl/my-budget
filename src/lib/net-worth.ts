import { isLocked } from '@/lib/account-kinds';
import { DEPRECIATION_YEARS, type PnlMonth } from '@/lib/biz-pnl';
import { fmtShort } from '@/lib/format';
import { isOwnerLoanReceivable, type OwnerOwed } from '@/lib/owner-ledger';
import { type Currency, fxRateToKRW, type Quote, type QuoteId } from '@/lib/quotes';
import type { TaxpayerType } from '@/lib/taxpayer';
import type { Account, Investment, LineOfCredit, Loan, RecurringItem } from '@/lib/types';
import { vatOf } from '@/lib/vat';

type Quotes = Partial<Record<QuoteId, Quote>>;

/**
 * KRW value and cost of one holding. A live quote counts only together with
 * the rate of the currency it trades in: until both are in, the value is the
 * cached `currentValue` and `fxWaiting` says so (a foreign price read as won
 * would swing the figure wildly for the first second after a cold start).
 * Cost is null while the product currency's rate is unknown.
 */
export function valueInvestment(i: Investment, quotes: Quotes) {
  const live = i.autoQuote && i.quoteId ? quotes[i.quoteId as QuoteId] : undefined;
  const shares = i.shares ?? 0;
  const rate = live ? fxRateToKRW(live.currency) : null;
  const valueKRW = live && rate !== null ? live.price * rate * shares : i.currentValue;
  // No cost entered needs no rate.
  const costNative = shares * (i.avgPrice ?? 0);
  const costRate = costNative > 0 ? fxRateToKRW((i.currency ?? 'KRW') as Currency) : 1;
  const costKRW = costRate !== null ? costNative * costRate : null;
  return { live, rate, valueKRW, costKRW, fxWaiting: !!live && rate === null };
}

export type NetWorth = {
  /** Bank + cash balances. */
  cash: number;
  /** Investment accounts (linked holdings + confirmed 예수금) + unlinked holdings. */
  investment: number;
  /** 설비 bought by the business, at its estimated book value (see equipmentValue). */
  equipment: number;
  /** What the holdings cost; null while an FX rate is missing or nothing has a cost. */
  investmentCost: number | null;
  /**
   * 투자 손익 over the holdings that have a cost — account balances (예수금)
   * are not profit. Null while a rate is missing or no holding has a cost.
   */
  pnl: { value: number; cost: number } | null;
  /** Holdings valued at their cached figure because a live quote's FX rate is not in yet. */
  fxWaiting: number;
  /** Money owed to me — receivable accounts plus 사업 대납 the business has not paid back. */
  receivable: number;
  /** 대납 the business still owes its owner (a liability of the business ledger). */
  ownerPayable: number;
  /** Card balances — zero or negative. */
  cardDebt: number;
  loanDebt: number;
  creditLineUsed: number;
  net: number;
  /**
   * What each investment account is worth right now: its holdings plus its
   * confirmed 예수금 — or, with no holdings, its balance.
   */
  accountValue: (a: Account) => number;
  accountCost: (a: Account) => number | null;
  /** 손익 of one account's holdings that have a cost; null like `pnl`. */
  accountPnl: (a: Account) => { value: number; cost: number } | null;
  /** How many holdings are attached to an investment account. */
  accountHoldings: (a: Account) => number;
  /** Holdings not attached to any account in `accounts`. */
  unlinked: Investment[];
  unlinkedValue: number;
};

const add = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);

/** Running totals of a set of holdings. */
type Bucket = {
  value: number;
  cost: number | null;
  count: number;
  /** Value and cost of the holdings that have a cost — the ones a gain is measured on. */
  gainValue: number;
  gainCost: number | null;
};

const emptyBucket = (): Bucket => ({ value: 0, cost: 0, count: 0, gainValue: 0, gainCost: 0 });

function addHolding(b: Bucket, v: ReturnType<typeof valueInvestment>) {
  b.value += v.valueKRW;
  b.cost = add(b.cost, v.costKRW);
  b.count += 1;
  // A holding whose cost or live value can't be converted yet blanks the gain;
  // one with no cost stays out of it.
  if (v.costKRW === null || v.fxWaiting) b.gainCost = null;
  else if (v.costKRW > 0 && b.gainCost !== null) {
    b.gainValue += v.valueKRW;
    b.gainCost += v.costKRW;
  }
}

const gainOf = (b: Bucket | undefined) =>
  b && b.gainCost !== null && b.gainCost > 0
    ? { value: Math.round(b.gainValue), cost: Math.round(b.gainCost) }
    : null;

/**
 * Whether an investment account's balance counts as 예수금 beside its
 * holdings. Only once the user confirmed it: a balance kept from before the
 * holdings were linked was the account's value then (typed in, or the
 * transfers that bought them), and the holdings already count that money.
 */
export const countsDeposit = (a: Pick<Account, 'depositConfirmed'>) => a.depositConfirmed === true;

/**
 * Whether the 예수금 check of an investment account with holdings (`deposit`)
 * starts with an empty field. Until the 예수금 was confirmed, the balance may
 * be the account's whole value typed before the holdings were linked: shown
 * as the figure to confirm, one reflexive 맞아요 would make it count beside
 * the holdings again. The check then waits for a typed figure.
 */
export const depositStartsBlank = (
  a: Pick<Account, 'balance' | 'depositConfirmed'>,
  deposit: boolean,
) => deposit && !countsDeposit(a) && Math.round(a.balance) !== 0;

/**
 * Book value of the business's 설비 (biz_capex) on `today`: each month's
 * purchases less straight-line depreciation over `years` — the estimate the
 * 종소세 tab charges (depreciationIn): cost ÷ (years × 12) for every month
 * owned, from the month of purchase, this month included. A 일반과세자's 설비
 * counts without its 부가세, which the return gives back.
 */
export function equipmentValue(
  months: ReadonlyMap<string, Pick<PnlMonth, 'capex'>>,
  today: Date,
  taxpayer: TaxpayerType,
): number {
  const life = DEPRECIATION_YEARS * 12;
  const now = today.getFullYear() * 12 + today.getMonth();
  let total = 0;
  for (const [key, m] of months) {
    if (!(m.capex > 0)) continue;
    const [y, mo] = key.split('-').map(Number);
    const start = y * 12 + (mo - 1);
    if (start > now) continue;
    const used = Math.min(life, now - start + 1);
    const cost = taxpayer === 'simplified' ? m.capex : m.capex - vatOf(m.capex);
    total += cost * (1 - used / life);
  }
  return Math.round(total);
}

/** Net worth of one ledger. Pass collections already filtered to that scope. */
export function computeNetWorth(args: {
  accounts: Account[];
  investments: Investment[];
  loans: Loan[];
  creditLines: LineOfCredit[];
  quotes: Quotes;
  /**
   * Unsettled 사업 대납 (business costs paid with personal money): pass it as
   * `owedToMe` for the personal ledger, `owedToOwner` for the business one.
   */
  owedToMe?: number;
  owedToOwner?: number;
  /** The business ledger's 설비 at book value (equipmentValue); 0 for the personal one. */
  equipment?: number;
}): NetWorth {
  const { accounts, investments, loans, creditLines, quotes } = args;
  const ownerPayable = args.owedToOwner ?? 0;
  const equipment = Math.max(0, args.equipment ?? 0);
  const invAccounts = accounts.filter((a) => a.type === 'investment');
  const invAccountIds = new Set(invAccounts.map((a) => a.id));

  const byAccount = new Map<string, Bucket>();
  const all = emptyBucket();
  const loose = emptyBucket();
  const unlinked: Investment[] = [];
  let fxWaiting = 0;
  for (const i of investments) {
    const v = valueInvestment(i, quotes);
    if (v.fxWaiting) fxWaiting += 1;
    addHolding(all, v);
    if (i.linkedAccountId && invAccountIds.has(i.linkedAccountId)) {
      let b = byAccount.get(i.linkedAccountId);
      if (!b) {
        b = emptyBucket();
        byAccount.set(i.linkedAccountId, b);
      }
      addHolding(b, v);
    } else {
      unlinked.push(i);
      addHolding(loose, v);
    }
  }
  const unlinkedValue = loose.value;
  const unlinkedCost = loose.cost;
  const pnl = gainOf(all);

  // An investment account holds its products plus the cash waiting in it
  // (예수금) — counted once confirmed, so the same money never counts twice.
  const accountValue = (a: Account) => {
    const linked = a.type === 'investment' ? byAccount.get(a.id) : undefined;
    if (!linked) return a.balance;
    return Math.round(linked.value) + (countsDeposit(a) ? a.balance : 0);
  };
  const accountCost = (a: Account) => {
    const linked = byAccount.get(a.id);
    return linked ? linked.cost : 0;
  };

  const sum = (list: Account[]) => list.reduce((s, a) => s + a.balance, 0);
  const cash = sum(accounts.filter((a) => a.type === 'bank' || a.type === 'cash'));
  const receivable = sum(accounts.filter((a) => a.type === 'receivable')) + (args.owedToMe ?? 0);
  const cardDebt = sum(accounts.filter((a) => a.type === 'card'));
  const investment =
    invAccounts.reduce((s, a) => s + accountValue(a), 0) + Math.round(unlinkedValue);
  const totalCost = invAccounts.reduce<number | null>(
    (s, a) => add(s, accountCost(a)),
    unlinkedCost,
  );
  const loanDebt = loans.reduce((s, l) => s + l.remaining, 0);
  const creditLineUsed = creditLines.reduce((s, l) => s + l.used, 0);

  return {
    cash,
    investment,
    equipment,
    investmentCost: totalCost !== null && totalCost > 0 ? Math.round(totalCost) : null,
    pnl,
    fxWaiting,
    receivable,
    ownerPayable,
    cardDebt,
    loanDebt,
    creditLineUsed,
    net:
      cash +
      investment +
      equipment +
      receivable +
      cardDebt -
      loanDebt -
      creditLineUsed -
      ownerPayable,
    accountValue,
    accountCost,
    accountPnl: (a) => gainOf(byAccount.get(a.id)),
    accountHoldings: (a) => byAccount.get(a.id)?.count ?? 0,
    unlinked,
    unlinkedValue: Math.round(unlinkedValue),
  };
}

/**
 * The personal ledger's 받을 돈 in the parts home shows: 빌려준 돈 (friends
 * who still owe), 사업이 갚을 돈 (`owedToMe` 대납 plus the 사업자 대여금) and
 * the rest — a balance repaid past zero, money I owe back. The three add up to
 * computeNetWorth's `receivable` for the same accounts and `owedToMe`.
 */
export function receivableParts(
  accounts: readonly Account[],
  owedToMe: number,
): { lent: number; business: number; other: number } {
  const out = { lent: 0, business: owedToMe, other: 0 };
  for (const a of accounts) {
    if (a.type !== 'receivable') continue;
    if (a.balance <= 0) out.other += a.balance;
    else if (isOwnerLoanReceivable(a)) out.business += a.balance;
    else out.lent += a.balance;
  }
  return out;
}

export type CashSplit = {
  /** Bank and cash accounts that can be spent today (통장·현금). */
  spendable: Account[];
  /** Savings that can't be spent without a loss (묶인 돈: 적금 · 청약 · 공제). */
  locked: Account[];
  spendableTotal: number;
  lockedTotal: number;
  /** What the cards among `accounts` owe — their bills are paid from the spendable money. */
  cardOwed: number;
  /**
   * 바로 쓸 돈: the spendable balances less what the cards owe — for the
   * personal accounts, the figure home and the 돈 점검 show (emergencyFund).
   */
  spendableNet: number;
};

/** The wallet's split of bank and cash money into 통장·현금 and 묶인 돈, and 바로 쓸 돈. */
export function splitCash(
  accounts: readonly Account[],
  recurring: readonly RecurringItem[],
): CashSplit {
  const out: CashSplit = {
    spendable: [],
    locked: [],
    spendableTotal: 0,
    lockedTotal: 0,
    cardOwed: 0,
    spendableNet: 0,
  };
  for (const a of accounts) {
    if (a.type === 'card' && a.balance < 0) out.cardOwed -= a.balance;
    if (a.type !== 'bank' && a.type !== 'cash') continue;
    if (isLocked(a, recurring)) {
      out.locked.push(a);
      out.lockedTotal += a.balance;
    } else {
      out.spendable.push(a);
      out.spendableTotal += a.balance;
    }
  }
  out.spendableNet = out.spendableTotal - out.cardOwed;
  return out;
}

/**
 * 대표에게 갚을 돈 as the business ledger counts it — 대납 plus what is left
 * on the 대표 차입금 (`inOwner`, from loansBesideOwner) — the figure its tile
 * and 순자산 take. `flag` says when the personal 사업자 대여금 tells another
 * story: no 대표 차입금 is registered, or the two amounts differ.
 */
export function businessOwed(
  owed: Pick<OwnerOwed, 'reimburse' | 'loans'>,
  inOwner: number,
): OwnerOwed & { flag: string | null } {
  const lent = Math.round(owed.loans);
  const flag =
    lent > 0 && inOwner <= 0
      ? '대표 차입금 미등록'
      : lent > 0 && Math.round(inOwner) !== lent
        ? `대여금 ${fmtShort(lent)}과 다름`
        : null;
  return {
    reimburse: owed.reimburse,
    loans: inOwner,
    total: owed.reimburse + inOwner,
    flag,
  };
}
