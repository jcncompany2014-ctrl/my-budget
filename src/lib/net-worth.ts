import { isLocked } from '@/lib/account-kinds';
import { type Currency, fxRateToKRW, type Quote, type QuoteId } from '@/lib/quotes';
import type { Account, Investment, LineOfCredit, Loan, RecurringItem } from '@/lib/types';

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
  /** Investment accounts (linked holdings + the account's own balance) + unlinked holdings. */
  investment: number;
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
  /** What each investment account is worth right now: its holdings plus its own balance (예수금). */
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
}): NetWorth {
  const { accounts, investments, loans, creditLines, quotes } = args;
  const ownerPayable = args.owedToOwner ?? 0;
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

  // An investment account holds its products plus the cash waiting in it (예수금).
  const accountValue = (a: Account) => {
    const linked = a.type === 'investment' ? byAccount.get(a.id) : undefined;
    return linked ? Math.round(linked.value) + a.balance : a.balance;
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
    investmentCost: totalCost !== null && totalCost > 0 ? Math.round(totalCost) : null,
    pnl,
    fxWaiting,
    receivable,
    ownerPayable,
    cardDebt,
    loanDebt,
    creditLineUsed,
    net: cash + investment + receivable + cardDebt - loanDebt - creditLineUsed - ownerPayable,
    accountValue,
    accountCost,
    accountPnl: (a) => gainOf(byAccount.get(a.id)),
    accountHoldings: (a) => byAccount.get(a.id)?.count ?? 0,
    unlinked,
    unlinkedValue: Math.round(unlinkedValue),
  };
}

export type CashSplit = {
  /** Bank and cash accounts that can be spent today (바로 쓸 돈). */
  spendable: Account[];
  /** Savings that can't be spent without a loss (묶인 돈: 적금 · 청약 · 공제). */
  locked: Account[];
  spendableTotal: number;
  lockedTotal: number;
};

/** The wallet's split of bank and cash money into 바로 쓸 돈 and 묶인 돈. */
export function splitCash(
  accounts: readonly Account[],
  recurring: readonly RecurringItem[],
): CashSplit {
  const out: CashSplit = { spendable: [], locked: [], spendableTotal: 0, lockedTotal: 0 };
  for (const a of accounts) {
    if (a.type !== 'bank' && a.type !== 'cash') continue;
    if (isLocked(a, recurring)) {
      out.locked.push(a);
      out.lockedTotal += a.balance;
    } else {
      out.spendable.push(a);
      out.spendableTotal += a.balance;
    }
  }
  return out;
}
