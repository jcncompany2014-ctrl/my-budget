export type CategoryKind = 'expense' | 'income';
export type Scope = 'personal' | 'business';

export type Category = {
  id: string;
  name: string;
  emoji: string;
  color: string;
  kind?: CategoryKind;
  scope: Scope;
  /** Kept for rows that already use it, but no longer offered in pickers. */
  hidden?: boolean;
};

/** `receivable` — money owed to me (a personal loan to someone, an unsettled advance). */
export type AccountType = 'bank' | 'card' | 'cash' | 'investment' | 'receivable';

/** A card as a payment notification names it: the issuer and/or the digits it prints. */
export type CardRef = { issuer?: string; last4?: string };

export type Account = {
  id: string;
  name: string;
  bank: string;
  type: AccountType;
  balance: number;
  color: string;
  last4?: string;
  /** Cards whose notifications belong to this account — learned from the notices themselves. */
  cards?: CardRef[];
  main?: boolean;
  scope: Scope;
  /** When true, "저축" category transactions auto-create a transfer pair into this account. */
  savingsTarget?: boolean;
  /** Card: day of the month the bill is paid (결제일). */
  billingDay?: number;
  /** Card: day a new usage period starts (이용기간 시작일). Defaults from the payment day. */
  cycleStartDay?: number;
  /** Card: account the bill is paid from. */
  billingAccountId?: string;
  /** Card: post the payment automatically on the payment day. */
  autoBilling?: boolean;
  /** Card: payment days at or before this instant (ISO) are settled. Managed by the generator. */
  billingPostedThrough?: string;
  /**
   * Card: the bill the card company itself announced ("결제예정금액 … 결제일 12/14"),
   * learned from its notice. Preferred over the computed bill for that payment day.
   */
  announcedBill?: { amount: number; due: string; at: string };
  /**
   * Money that cannot be spent without loss (적금 · 청약 · 공제). When unset it is
   * inferred — see isLocked() in lib/account-kinds.ts.
   */
  locked?: boolean;
  /** 만기 ('YYYY-MM-DD') of locked savings. */
  maturity?: string;
  /** Last time the balance was confirmed against the bank or card app (ISO). */
  checkedAt?: string;
  /** A value this account is meant to reach or keep (투자 계좌 1,000만, 사업 여유비 370만). */
  target?: number;
  /** Receivable: when the money was lent ('YYYY-MM-DD'). */
  lentAt?: string;
  /** Receivable: the repayment date that was promised ('YYYY-MM-DD'). */
  promisedAt?: string;
  /**
   * Receivable: money lent to my own business (사업자 대여금). Inferred from the
   * name when unset — see isOwnerLoanReceivable() in lib/owner-ledger.ts.
   */
  ownerLoan?: boolean;
  /**
   * Investment account: its balance is 예수금 the user confirmed. Until then a
   * balance kept from before holdings were linked is not counted beside them
   * — see accountValue in lib/net-worth.ts.
   */
  depositConfirmed?: boolean;
};

export type Transaction = {
  id: string;
  date: string;
  amount: number;
  cat: string;
  merchant: string;
  memo?: string;
  acc: string;
  recurring?: boolean;
  scope?: Scope;

  /** Vendor (business mode) */
  vendor?: string;
  /** Business location (business mode, optional) */
  location?: string;
  /** Sub-category id, if applicable */
  subCat?: string;
  /** Tax document attached */
  taxDocId?: string;
  /** Outstanding payable/receivable (business mode) */
  outstanding?: boolean;
  /** Receipt / 증빙 marked */
  hasReceipt?: boolean;

  /** Transfer linkage */
  transferPairId?: string;
  /** When this is a transfer leg, the counterparty account id */
  transferTo?: string;
  /** When this is a transfer leg, was it cross-mode? */
  transferCrossMode?: boolean;

  /** Foreign currency original amount (display) */
  fxAmount?: number;
  fxCurrency?: string;

  /** Split breakdown — when present, each entry's amount sums to this tx's amount */
  splits?: { cat: string; amount: number; memo?: string }[];

  /** Recorded automatically from a card/pay notification (iPhone Shortcut → inbox). */
  source?: 'notification';
  /**
   * The notice was the bank's own about its account (CardNotice.sender): a 출금
   * or 자동이체, not a card's purchase.
   */
  noticeSender?: 'bank';
  /**
   * When a row typed by hand was saved (ISO). Rows without it are read by the
   * time in their id ('tn' + base-36 ms), else by their date.
   */
  createdAt?: string;

  /**
   * A business expense I paid with personal money (사업 대납): the row sits in
   * the business ledger (`scope: 'business'`) but `acc` is a personal account.
   * 'due' until the business pays me back, then 'done'.
   */
  reimburse?: 'due' | 'done';

  /**
   * Card 할부: the purchase is billed in `months` equal parts. `paidBefore` parts
   * had already been billed when the row was recorded (an opening balance).
   * `firstDue` ('YYYY-MM'): the payment month of the first part still owed, fixed
   * when `paidBefore` was set — without it that part is counted from the row's date.
   */
  installment?: { months: number; paidBefore?: number; firstDue?: string };

  /**
   * Opening row: its amount was already part of the account balance when the
   * row was recorded (loaded together with the balances). Adding, editing or
   * deleting it never moves a balance.
   */
  opening?: boolean;
  /**
   * On the outgoing leg of a 대납 settlement transfer: the rows it paid back.
   * Deleting the transfer makes them owed again.
   */
  settles?: string[];
  /**
   * How the row was filed before its account moved to the other ledger
   * (lib/account-move.ts): `from` is the ledger the account left, `scope` the
   * row's own then (a 대납 row's is the business's). Moving the account back
   * files the row that way again.
   */
  beforeMove?: {
    from: Scope;
    scope: Scope;
    cat: string;
    splits?: string[];
    reimburse?: 'due' | 'done';
  };
};

export type Budget = {
  limit: number;
};

export type SavingsGoal = {
  id: string;
  name: string;
  emoji: string;
  target: number;
  /** Typed amount — used only when the goal follows no account. */
  current: number;
  /** 'YYYY-MM-DD', or '' for a goal with no deadline. */
  due: string;
  color: string;
  scope: Scope;
  /** The goal follows these accounts' live value instead of `current`. */
  accountIds?: string[];
  /** 'months': the target is N months of personal spending (비상금), not a fixed amount. */
  kind?: 'amount' | 'months';
  targetMonths?: number;
};

/**
 * 큰 지출 룰: a purchase written down first and decided after 24 hours, with
 * up to two alternatives considered.
 */
export type Hold = {
  id: string;
  name: string;
  amount: number;
  scope: Scope;
  cat?: string;
  createdAt: string;
  alternatives?: string[];
  decision?: 'buy' | 'skip';
  decidedAt?: string;
  /**
   * A card charge of about this amount at a matching shop arrived before the
   * 24 hours were up; false once the user said it wasn't this purchase.
   */
  paidEarly?: boolean;
  /** The row that recorded the purchase: a card notice, or the entry 살게요 saved. */
  txId?: string;
  /** Rows the user said were not this purchase: never linked to it again. */
  notTx?: string[];
  /** Account it was going to be paid with. */
  acc?: string;
  /** Held as 사업 대납: a business cost paid with personal money (`scope` stays personal). */
  reimburse?: true;
};

export type RecurringItem = {
  id: string;
  name: string;
  emoji: string;
  amount: number;
  day: number;
  cat: string;
  scope: Scope;
  /** Account the payment leaves. Falls back to the scope's main account. */
  acc?: string;
  /** Destination account — when set, each run posts a transfer pair (적금·공제 납입). */
  toAcc?: string;
  /**
   * Occurrences at or before this instant (ISO) are settled and never generated.
   * Stamped at creation so a new item doesn't backfill past months.
   */
  postedThrough?: string;
  /** 1 = every month (default), 12 = once a year. */
  everyMonths?: 1 | 12;
  /** Yearly items: the month (1–12) it is charged in. */
  month?: number;
  /**
   * Priced in US dollars. `amount` keeps the last KRW estimate; what is posted
   * or expected converts this at the day's rate when one is known.
   */
  usd?: number;
  /** Last day it runs ('YYYY-MM-DD'): nothing is posted or expected after it. */
  until?: string;
  /**
   * How the charge reaches the ledger.
   * - 'post' (default): the app posts it on its day — bank 자동이체, 적금.
   * - 'card': the card notice records it; the app only expects it (곧 빠져나갈 돈,
   *   budgets, 구독 정리) and never posts it, so it can't be counted twice.
   * - 'none': counted in totals, never posted or expected on its own (bundled
   *   into another bill, e.g. 우주패스 on the phone bill).
   */
  mode?: 'post' | 'card' | 'none';
  /** Cancelled by the user (ISO). No longer expected; a charge that still arrives is flagged. */
  cancelledAt?: string;
  /** Last time the user chose to keep it in a review (ISO). */
  keptAt?: string;
};

export type Loan = {
  id: string;
  name: string;
  emoji: string;
  scope: Scope;
  lender: string;
  principal: number;
  remaining: number;
  rate: number;
  termMonths: number;
  monthlyPayment?: number;
  startDate: string;
  dueDate: string;
  color: string;
  /** Account the monthly payment is debited from. */
  linkedAccountId?: string;
  /** Day of month (1-31) the payment posts. Falls back to last day if month is shorter. */
  paymentDay?: number;
  /** When true, auto-loan-payment generates the monthly debit and decrements remaining. */
  autoPayment?: boolean;
  /** Months between payments — 1 (default) monthly, 3 quarterly. */
  paymentEveryMonths?: number;
  /** One known payment date ('YYYY-MM-DD'); a loan paid every N months is counted from it. */
  paymentAnchor?: string;
  /** 거치 기간: payments due on or before this day ('YYYY-MM-DD') are interest only. */
  graceUntil?: string;
  /**
   * Payments due at or before this instant (ISO) are settled and never auto-posted.
   * Stamped when auto payment is switched on, so `remaining` isn't decremented for past months.
   */
  postedThrough?: string;
  /**
   * Money the business borrowed from its owner (대표 차입금) — the business side
   * of a personal 사업자 대여금. Inferred from the name when unset.
   */
  ownerLoan?: boolean;
};

/**
 * Revolving line of credit (마이너스 통장). Limit is the upper bound on draw,
 * used is the current outstanding balance (= negative net-worth contribution).
 * Interest accrues monthly on `used` at `rate`; v1 deducts it from a linked
 * account on `interestDay` rather than rolling it into `used`.
 */
export type LineOfCredit = {
  id: string;
  name: string;
  emoji: string;
  scope: Scope;
  bank: string;
  limit: number;
  used: number;
  rate: number;
  interestDay?: number;
  linkedAccountId?: string;
  autoInterest?: boolean;
  /**
   * Interest days at or before this instant (ISO) are settled. Stamped the first
   * time the generator sees the line with auto interest on; dropped when it is off.
   */
  postedThrough?: string;
  color: string;
};

export type Vendor = {
  id: string;
  name: string;
  scope: Scope;
  kind: 'client' | 'supplier' | 'both';
  contact?: string;
  memo?: string;
  color: string;
};

export type Employee = {
  id: string;
  name: string;
  position?: string;
  baseSalary: number;
  startDate: string;
  active: boolean;
  color: string;
};

export type BusinessLocation = {
  id: string;
  name: string;
  emoji: string;
  color: string;
  active: boolean;
};

export type Investment = {
  id: string;
  name: string;
  scope: Scope;
  ticker?: string;
  kind: 'stock' | 'fund' | 'crypto' | 'other';
  shares?: number;
  /** Average purchase price in the investment's native currency (`currency`). */
  avgPrice?: number;
  /** Cached evaluation in KRW — last known total value (live quote × shares × FX → KRW). */
  currentValue: number;
  color: string;
  /** Live quote source id, e.g. "binance:BTCUSDT", "yahoo:AAPL", "yahoo:005930.KS". */
  quoteId?: string;
  /** When true, currentValue is recomputed from live quote × shares. */
  autoQuote?: boolean;
  /** Native currency of this product (USD for US stocks, JPY for JP, USDT for crypto). */
  currency?: 'KRW' | 'USD' | 'JPY' | 'USDT' | 'EUR' | 'CNY' | 'HKD';
  /** Crypto only — 1 = spot, >1 = leveraged. Multiplies displayed % P&L. */
  leverage?: number;
  /** Optional investment account this product is held in (a link to any other account counts as none). */
  linkedAccountId?: string;
};

export type Favorite = {
  id: string;
  name: string;
  emoji: string;
  amount: number;
  cat: string;
  acc: string;
  scope: Scope;
  type: 'expense' | 'income';
  /** Saved from a 사업 대납 entry: replayed, it is filed as 대납 again. */
  reimburse?: true;
};

export type Challenge = {
  id: string;
  name: string;
  emoji: string;
  scope: Scope;
  cat?: string;
  limit: number;
  startDate: string;
  endDate: string;
  active: boolean;
};

/** Custom category that the user adds on top of the built-in set. */
export type CustomCategory = {
  id: string;
  name: string;
  emoji: string;
  color: string;
  scope: Scope;
  kind?: CategoryKind;
  parent?: string; // sub-category support
};
