import { isLocked } from '@/lib/account-kinds';
import { fallbackCategory, guessCategory } from '@/lib/auto-categorize';
import {
  billSummary,
  type CardBill,
  type CardNotice,
  issuerKind,
  namesIssuer,
  noticeSummary,
  parseCardNotification,
  type SkipReason,
} from '@/lib/card-notification';
import { CATEGORIES, isIncomeCategory, isTransferCategory } from '@/lib/categories';
import type { CategoryRule } from '@/lib/category-rules';
import { localDayKey } from '@/lib/dates';
import { HAND_TWIN_MS } from '@/lib/dup-guard';
import { refundedCategory } from '@/lib/flow';
import {
  incomeCategory,
  isBorrowed,
  isMyName,
  isScheduledMove,
  type MoveContext,
  moveCategory,
  myAccountsNamed,
  owedBy,
  pairAsTransfer,
} from '@/lib/money-moves';
import { canReimburse, toBusinessPatch, usuallyReimbursed } from '@/lib/reimburse';
import {
  isVariableBill,
  postedAmountMatches,
  sameBrand,
  sameCharge,
  sameMerchant,
} from '@/lib/same-charge';
import { isSettleGap } from '@/lib/settle-gap';
import type {
  Account,
  CardRef,
  CustomCategory,
  Loan,
  RecurringItem,
  Scope,
  Transaction,
} from '@/lib/types';

/**
 * Turns queued card notifications into ledger changes. Pure — the caller
 * supplies a snapshot of accounts/history and applies the returned plan — so
 * matching rules (card → account, duplicates, 승인취소) are unit-testable.
 */

export type InboxItem = { id: string; text: string; at: string };

export type InboxLogEntry = {
  /** Server item id. */
  id: string;
  /** When the notification reached the server. */
  at: string;
  raw: string;
  /**
   * `unparsed`: a payment it could not turn into a change (no amount, no account,
   * no rate, a 승인취소 with no charge to take back).
   * `skipped`: not a payment — a bill notice (reason `bill`: its amount and day were
   * saved on the card), a transfer, an advertisement.
   * `refund`: older imports only — a 승인취소 with nothing to match was added as income.
   */
  status: 'added' | 'duplicate' | 'cancelled' | 'refund' | 'unparsed' | 'skipped';
  summary: string;
  /** Why nothing was recorded. */
  reason?: SkipReason | 'no-account' | 'no-rate' | 'no-charge' | 'ignored';
  /**
   * The card this notice named, while no account is known to be its own: the
   * row sits on the best guess until the user says where the card belongs.
   */
  card?: CardRef;
  /** Added/refund row, or the existing row it duplicated / cancelled. */
  txId?: string;
  /** Rows a cancellation deleted — kept so it can be undone. */
  removed?: Transaction[];
  /** The cancelled 대납 had been settled already: what I owe the business back for it. */
  owedBack?: number;
  /** The user reversed this cancellation (its row was restored). */
  undone?: boolean;
};

const SKIP_LABEL: Record<NonNullable<InboxLogEntry['reason']>, string> = {
  declined: '승인 거절',
  ad: '광고',
  bill: '카드 결제예정 알림',
  notice: '청구·안내 알림',
  transfer: '이체 알림',
  'not-transaction': '결제 알림 아님',
  'no-amount': '금액을 못 읽음',
  'no-account': '기록할 계좌 없음',
  'no-rate': '환율을 모름',
  'no-charge': '취소할 거래 없음',
  ignored: '무시한 카드',
};

/** Why a text was left unrecorded, in a few words. */
export function skipLabel(reason: InboxLogEntry['reason']): string {
  // An entry an older version logged may carry a word this one doesn't know.
  return (reason && SKIP_LABEL[reason]) || '못 읽은 알림';
}

export type ImportContext = {
  accounts: Account[];
  history: Transaction[];
  rules: CategoryRule[];
  customCategories: CustomCategory[];
  /** 1 unit of `currency` in KRW, or null when unknown. */
  fxRate: (currency: string) => number | null;
  /**
   * Earlier import log: a second notice for a charge or a 승인취소 already dealt
   * with is recognised, and a notice it accounts for is not planned again.
   */
  log?: InboxLogEntry[];
  /**
   * Rows a notice was already matched to (from the whole log, not just the
   * recent part) — each row answers for one notice only.
   */
  claimed?: string[];
  /** Cards the user said not to ask about (CardAsk → 무시). */
  ignore?: CardRef[];
  /**
   * 정기결제 items: which accounts are savings a card never draws on, and which
   * bill a row the app posted is (one that moves from month to month).
   */
  recurring?: RecurringItem[];
  /** Loans: the lender a notice for a loan payment the app posted names. */
  loans?: Loan[];
  /** My own name: money a bank says it sent to (or got from) me only moved. */
  me?: string;
};

export type ImportPlan = {
  add: Transaction[];
  remove: string[];
  log: InboxLogEntry[];
  /** What the notices taught about my accounts (card digits, issuer). */
  learn: Array<{ id: string; patch: Partial<Account> }>;
  /**
   * Earlier log entries this batch settles, changed in place: a 승인취소 that
   * came before its approval, a row that turned out to be one the app posted.
   */
  relog?: Array<{ id: string; patch: Partial<InboxLogEntry> }>;
};

/** Rough rates for when live FX is unreachable — the row is marked 환율 추정. */
const FALLBACK_FX: Record<string, number> = {
  USD: 1400,
  EUR: 1500,
  JPY: 9.3,
  GBP: 1800,
  CNY: 195,
  HKD: 180,
  SGD: 1050,
  AUD: 920,
  CAD: 1000,
  CHF: 1600,
  TWD: 44,
  THB: 40,
  VND: 0.055,
  PHP: 24,
  MYR: 300,
  IDR: 0.086,
  NZD: 830,
};

/** Notification ↔ notification (SMS + push for one charge), same shop name. */
const NOTICE_DUP_MS = 3 * 60_000;
/**
 * One payment is announced by the card company, the pay app and the wallet,
 * each naming the shop its own way ("스타벅스" · "STARBUCKS" · "스타벅스코리아").
 * The same amount this close together is one purchase whatever the name says.
 */
const NOTICE_ANY_MS = 2 * 60_000;
const CANCEL_LOOKBACK_MS = 60 * 86_400_000;
/** One bank's 출금 and the other's 입금 for one move of mine: minutes apart, or a slow SMS. */
const OWN_MOVE_MS = 10 * 60_000;
/** …and with neither naming me, only this close together. */
const AT_ONCE_MS = 60_000;
/** A card's 승인취소 comes at once; its money reaches the bank up to this much later. */
const REFUND_LAG_MS = 14 * 86_400_000;
/** Notification ↔ a 정기결제 the app posted itself: charged within a few days of its date. */
const RECURRING_DUP_MS = 3 * 86_400_000;
/**
 * A loan payment the app posted (interest and `-p` principal) against the
 * bank's debit: interest days and rate moves put it this far off, at least
 * 1,000원 — as when the app takes a recorded debit as the payment.
 */
const LOAN_TOLERANCE = 0.1;
const LOAN_CATS = new Set(['loan_payment', 'loan_principal', 'biz_loan_principal', 'biz_interest']);
/** How a bank names a loan debit that names neither the loan nor its lender. */
const LOAN_WORDS = /대출|원리금|캐피탈|할부금|상환/;
/**
 * A row typed at the till, this close to the notice, is its charge on whatever
 * card or bank and under whatever name it was typed — in cash, if it names no
 * other shop. Further away (up to HAND_TWIN_MS, or later that day) a row on
 * another account must name the same shop.
 */
const AT_THE_TILL_MS = 20 * 60_000;

const ISSUER_KEYWORDS: Record<string, string[]> = {
  KB국민카드: ['KB', '국민'],
  NH농협카드: ['NH', '농협'],
  BC카드: ['BC', '비씨'],
  씨티카드: ['씨티', '시티'],
  IBK기업은행: ['IBK', '기업'],
  카카오뱅크: ['카카오뱅크', '카뱅'],
  카카오페이: ['카카오페이'],
  네이버페이: ['네이버'],
  토스뱅크: ['토스'],
  토스페이: ['토스'],
  'Apple Pay': ['애플', 'Apple'],
  // Banks, as their own notices name them.
  KB국민은행: ['KB', '국민'],
  NH농협은행: ['NH', '농협'],
  신한은행: ['신한'],
  우리은행: ['우리'],
  하나은행: ['하나'],
  케이뱅크: ['케이뱅크', 'K뱅크'],
  SC제일은행: ['SC', '제일'],
  Sh수협은행: ['수협'],
  한국씨티은행: ['씨티', '시티'],
  iM뱅크: ['iM', 'DGB', '대구'],
  BNK부산은행: ['부산'],
  BNK경남은행: ['경남'],
  MG새마을금고: ['새마을', 'MG'],
};

export function issuerKeywords(issuer: string): string[] {
  return ISSUER_KEYWORDS[issuer] ?? [issuer.replace(/카드|은행|뱅크$/g, '') || issuer];
}

function digitsMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== '*' && b[i] !== '*' && a[i] !== b[i]) return false;
  }
  return true;
}

/** The digits both numbers end in agree — a bank prints only the tail of an account number. */
export function tailMatch(a: string, b: string): boolean {
  const x = a.replace(/\D/g, '');
  const y = b.replace(/\D/g, '');
  const n = Math.min(x.length, y.length);
  return n >= 3 && x.slice(-n) === y.slice(-n);
}

/** The one personal credit card, when there is exactly one. */
function soleCard(accounts: Account[]): Account | undefined {
  const cards = accounts.filter((a) => a.scope === 'personal' && a.type === 'card');
  return cards.length === 1 ? cards[0] : undefined;
}

/** A payment notice is about a card or the bank account behind one — never a brokerage or cash. */
const payable = (a: Account) => a.type === 'card' || a.type === 'bank';

const NONE: ReadonlySet<string> = new Set();

/** Savings no card draws on — 청약, 적금, 노란우산 (account-kinds' isLocked). */
function lockedIds(
  accounts: readonly Account[],
  recurring: readonly RecurringItem[] = [],
): ReadonlySet<string> {
  const ids = accounts.filter((a) => isLocked(a, recurring)).map((a) => a.id);
  return ids.length > 0 ? new Set(ids) : NONE;
}

export function sameCard(a: CardRef, b: CardRef): boolean {
  if ((a.issuer ?? '') !== (b.issuer ?? '')) return false;
  if (a.last4 && b.last4) return digitsMatch(a.last4, b.last4);
  return !a.last4 && !b.last4;
}

export function cardLabel(c: CardRef): string {
  return [c.issuer, c.last4].filter(Boolean).join(' ') || '카드';
}

/** What an account gains by being told a card is its own. */
export function cardPatch(a: Account, card: CardRef): Partial<Account> {
  const patch: Partial<Account> = {
    cards: a.cards?.some((c) => sameCard(c, card)) ? a.cards : [...(a.cards ?? []), card],
  };
  if (!a.last4 && card.last4) patch.last4 = card.last4;
  if (
    a.type === 'card' &&
    !(a.bank ?? '').trim() &&
    card.issuer &&
    issuerKind(card.issuer) === 'card'
  ) {
    patch.bank = card.issuer;
  }
  return patch;
}

/** Money a notice says left a bank account: the bank's own notice, or a 체크 card. */
const fromBank = (n: CardNotice) =>
  n.sender === 'bank' || !!n.debit || (!!n.issuer && /은행|뱅크$/.test(n.issuer));

/**
 * Where a notice that names no account of mine lands. A wallet or pay-app
 * notice ("Apple Pay", "…에서 3,000원 결제했어요") is a card payment: with a
 * single card on file it can only be that card. A bank's own notice, or a
 * ledger with several cards, falls to the main account — and money that left
 * a bank account is never put on a credit card, nor on savings that are locked.
 */
function fallbackAccount(
  accounts: Account[],
  n?: CardNotice,
  locked: ReadonlySet<string> = NONE,
): Account | undefined {
  const spendable = accounts.filter(
    (a) => a.type !== 'receivable' && a.type !== 'investment' && !locked.has(a.id),
  );
  const usable = spendable.length > 0 ? spendable : accounts.filter((a) => a.type !== 'receivable');
  if (n && fromBank(n)) {
    const notCard = usable.filter((a) => a.type !== 'card');
    const mine = notCard.filter((a) => a.scope === 'personal');
    return mine.find((a) => a.main) ?? mine.find((a) => a.type === 'bank') ?? mine[0] ?? notCard[0];
  }
  const personal = usable.filter((a) => a.scope === 'personal');
  return (
    (n ? soleCard(usable) : undefined) ??
    personal.find((a) => a.main) ??
    personal.find((a) => a.type === 'card') ??
    personal[0] ??
    usable[0]
  );
}

type Match = {
  account: Account | undefined;
  /** The notice itself identified the account (card digits or issuer). */
  named: boolean;
  /** Facts worth saving on the account, so the next notice finds it at once. */
  learn?: Partial<Account>;
  /** The card is not known to be this account's — ask once where it belongs. */
  ask?: CardRef;
  /** A card the user said to leave alone, and nothing names an account of mine: not recorded. */
  ignored?: boolean;
};

/**
 * Which account a notice is about. Certain when the card was learned before,
 * its digits are on an account, or its issuer names one of my cards. A card
 * nothing answers to takes the one card account that is still blank; failing
 * that the row goes to the best guess and the card is put to the user once —
 * unless the user said not to ask about it. A card never draws on `locked`
 * savings; a bank's own notice about one is about it.
 */
function matchAccount(
  n: CardNotice,
  accounts: Account[],
  ignore: readonly CardRef[] = [],
  locked: ReadonlySet<string> = NONE,
): Match {
  const m = n.sender === 'bank' ? matchBank(n, accounts, locked) : matchCard(n, accounts, locked);
  const asked = m.ask;
  if (!asked || !ignore.some((c) => sameCard(c, asked))) return m;
  // Only a guess put it on my account: 무시 means it is not mine to record.
  return m.named ? { ...m, ask: undefined } : { account: undefined, named: false, ignored: true };
}

/**
 * A bank's own notice ("[KB] … 123***456 출금 12,500"): one of my bank accounts
 * at that bank — the one whose number ends in the printed digits when several
 * could be — and never a credit card. Nothing answering: the main account, asked once.
 */
function matchBank(n: CardNotice, accounts: Account[], locked: ReadonlySet<string>): Match {
  const ref: CardRef = { issuer: n.issuer, last4: n.last4 };
  const banks = accounts.filter((a) => a.type === 'bank');
  if (n.issuer || n.last4) {
    const learned = banks.find((a) => a.cards?.some((c) => sameCard(c, ref)));
    if (learned) return { account: learned, named: true };
  }
  const words = n.issuer ? issuerKeywords(n.issuer) : [];
  const named = banks.filter((a) =>
    words.some((w) => (a.bank ?? '').includes(w) || (a.name ?? '').includes(w)),
  );
  if (n.last4) {
    const tail = n.last4;
    const hits = (named.length > 0 ? named : banks).filter(
      (a) => !!a.last4 && tailMatch(a.last4, tail),
    );
    if (hits.length === 1) return { account: hits[0], named: true };
  }
  if (named.length === 1) {
    const only = named[0];
    // Its own digits say it is another account at the same bank.
    const another = !!n.last4 && !!only.last4 && !tailMatch(only.last4, n.last4);
    if (!another) {
      return {
        account: only,
        named: true,
        learn:
          n.last4 && !only.cards?.some((c) => sameCard(c, ref))
            ? { cards: [...(only.cards ?? []), ref] }
            : undefined,
      };
    }
  }
  return {
    account: fallbackAccount(accounts, n, locked),
    named: false,
    // Without the bank's name there is nothing to show the user, or to add as an account.
    ask: n.issuer ? ref : undefined,
  };
}

/**
 * The notice prints the digits of another card than the ones this account has
 * been told: a second card of the same company, not this one.
 */
function anotherCard(a: Account, n: CardNotice): boolean {
  const printed = n.last4;
  if (a.type !== 'card' || !printed) return false;
  const known = [a.last4?.trim(), ...(a.cards ?? []).map((c) => c.last4)].filter(
    (d): d is string => !!d && d.length === printed.length,
  );
  return known.length > 0 && !known.some((d) => digitsMatch(d, printed));
}

function matchCard(n: CardNotice, accounts: Account[], locked: ReadonlySet<string> = NONE): Match {
  const card: CardRef = { issuer: n.issuer, last4: n.last4 };
  // A 청약 or 적금 at the card's bank is never what a 체크 card draws on.
  const mine = accounts.filter((a) => payable(a) && !locked.has(a.id));
  const identifies = !!n.last4 || (!!n.issuer && issuerKind(n.issuer) !== 'pay');

  if (identifies) {
    const learned = mine.find((a) => a.cards?.some((c) => sameCard(c, card)));
    if (learned) return { account: learned, named: true };
  }
  if (n.last4) {
    const hit = mine.find((a) => a.last4 && digitsMatch(a.last4.trim(), n.last4 as string));
    if (hit) return { account: hit, named: true };
  }
  if (n.issuer) {
    const words = issuerKeywords(n.issuer);
    const named = mine.filter(
      (a) =>
        words.some((w) => (a.bank ?? '').includes(w) || (a.name ?? '').includes(w)) &&
        !anotherCard(a, n),
    );
    // A 체크 card draws on the bank account; anything else is the credit card.
    // Of two cards it could be, the guess is my own one, never the business card.
    const first = n.debit ? 'bank' : 'card';
    const pick =
      named.find((a) => a.type === first && a.scope === 'personal') ??
      named.find((a) => a.type === first) ??
      named[0];
    if (pick) {
      const alike = named.filter((a) => a.type === pick.type);
      // Sure only when the notice's kind of card has exactly one home here: a
      // credit card of a bank I only keep an account at, a 체크 card with only
      // the credit card on file, or two accounts it could equally be, are guesses.
      const sure = pick.type === first && alike.length === 1;
      if (!sure && identifies) return { account: pick, named: true, ask: card };
      return {
        account: pick,
        named: true,
        learn: sure && n.last4 ? learnCard(pick, card) : undefined,
      };
    }
    // Learned under this issuer; this notice just prints the digits differently (or not at all).
    const sameIssuer = mine.filter(
      (a) =>
        a.cards?.some((c) => c.issuer === n.issuer && (!c.last4 || !n.last4)) && !anotherCard(a, n),
    );
    if (sameIssuer.length === 1) return { account: sameIssuer[0], named: true };
  }
  if (identifies && !n.debit && (!n.issuer || issuerKind(n.issuer) === 'card')) {
    // A ledger that has just the one personal card, still unnamed (the "신용카드"
    // it starts with): the first card to show up is that card. Once other cards
    // exist, or the account's name already says whose it is, it is asked instead.
    const cards = accounts.filter((a) => a.type === 'card' && a.scope === 'personal');
    const only = cards.length === 1 ? cards[0] : undefined;
    if (
      only &&
      !only.last4 &&
      !only.cards?.length &&
      !(only.bank ?? '').trim() &&
      !namesIssuer(only.name ?? '')
    ) {
      return { account: only, named: true, learn: cardPatch(only, card) };
    }
  }
  return {
    account: fallbackAccount(accounts, n, locked),
    named: false,
    ask: identifies ? card : undefined,
  };
}

/**
 * What an account learns from a notice that is surely its own: a credit card
 * its digits; a bank account the 체크 card that draws on it — kept among its
 * cards, since its own last4 is the account number the bank's notices print.
 */
function learnCard(a: Account, card: CardRef): Partial<Account> | undefined {
  if (a.type === 'bank') {
    return a.cards?.some((c) => sameCard(c, card))
      ? undefined
      : { cards: [...(a.cards ?? []), card] };
  }
  return a.last4 || !card.last4 ? undefined : { last4: card.last4 };
}

export function resolveAccount(
  n: CardNotice,
  accounts: Account[],
  recurring: readonly RecurringItem[] = [],
): Account | undefined {
  return matchAccount(n, accounts, [], lockedIds(accounts, recurring)).account;
}

/** Days of the month at most `span` apart, across the month's end too. */
function nearDay(a: number, b: number, span = 3): boolean {
  const d = Math.abs(a - b);
  return Math.min(d, 31 - d) <= span;
}

/**
 * The card a bill announcement is about — only when that is certain, since its
 * amount becomes what the card is expected to take. A bill never asks: with
 * several cards of its company and no digits, only the card paid on its due
 * day is sure.
 */
function billTarget(
  bill: CardBill,
  accounts: Account[],
): { account: Account; learn?: Partial<Account> } | undefined {
  const n: CardNotice = {
    kind: 'approval',
    amount: bill.amount,
    currency: 'KRW',
    merchant: '',
    issuer: bill.issuer,
    last4: bill.last4,
    overseas: false,
  };
  const m = matchCard(n, accounts);
  if (m.account?.type === 'card' && m.named && !m.ask)
    return { account: m.account, learn: m.learn };
  if (bill.issuer && !bill.last4) {
    const words = issuerKeywords(bill.issuer);
    const due = Number(bill.due.slice(8, 10));
    const onDay = accounts.filter(
      (a) =>
        a.type === 'card' &&
        !!a.billingDay &&
        nearDay(a.billingDay, due) &&
        words.some((w) => (a.bank ?? '').includes(w) || (a.name ?? '').includes(w)),
    );
    if (onDay.length === 1) return { account: onDay[0] };
  }
  // A bill that names no card company or digits, with one card on file: that card's.
  if (!bill.issuer && !bill.last4) {
    const only = soleCard(accounts);
    if (only) return { account: only };
  }
  return undefined;
}

/** What a bill teaches its card: the amount and day, and the payment day it lacked. */
export function billPatch(a: Account, bill: CardBill, at: string): Partial<Account> | null {
  const prev = a.announcedBill;
  // An older notice arriving late never replaces a newer bill.
  if (prev && (prev.due > bill.due || (prev.due === bill.due && prev.at > at))) return null;
  const patch: Partial<Account> = { announcedBill: { amount: bill.amount, due: bill.due, at } };
  if (!a.billingDay) patch.billingDay = Number(bill.due.slice(8, 10));
  return patch;
}

function categoryInScope(cat: string, scope: Scope, custom: readonly CustomCategory[]): boolean {
  const scopeOf = CATEGORIES[cat]?.scope ?? custom.find((c) => c.id === cat)?.scope;
  return scopeOf === scope;
}

/** A card charge is money out: this ledger's rules and history for spending, else 기타. */
export function resolveCategory(merchant: string, scope: Scope, ctx: MoveContext): string {
  const usable = (cat: string) =>
    categoryInScope(cat, scope, ctx.customCategories) &&
    !isTransferCategory(cat) &&
    !isIncomeCategory(cat);
  // Nothing matched: 기타, not a guess that would quietly fill another budget.
  return (
    guessCategory(merchant, scope, ctx.history, ctx.rules, 'expense', usable) ??
    fallbackCategory(scope, 'expense')
  );
}

/** null when the currency has no rate at all — recording it as 0원 would be worse than not recording. */
function toKrw(n: CardNotice, ctx: ImportContext): { amount: number; estimated: boolean } | null {
  if (n.currency === 'KRW') return { amount: n.amount, estimated: false };
  const live = ctx.fxRate(n.currency);
  const rate = live ?? FALLBACK_FX[n.currency];
  if (!rate || rate <= 0) return null;
  return { amount: Math.round(n.amount * rate), estimated: live === null };
}

/** Trust the printed time unless it's clearly off (delayed SMS, wrong year guess). */
function noticeTime(n: CardNotice, received: Date): Date {
  const printed = n.date?.getTime();
  return printed !== undefined && Math.abs(printed - received.getTime()) < 3 * 86_400_000
    ? new Date(printed)
    : received;
}

/** A charge or 승인취소 as one notice told it, in the notice's own currency. */
type Seen = {
  /** The notice's queue id. */
  id: string;
  /** Its text as logged — the same text again is the Shortcut sending it twice. */
  raw: string;
  currency: string;
  amount: number;
  merchant: string;
  /** When it says it happened (noticeTime). */
  at: number;
  /** When it reached the server. */
  received: number;
  issuer?: string;
  last4?: string;
  sender?: 'bank';
};

/** An approval, and the row that holds its charge. */
type Echo = Seen & { txId: string };

/** The 승인취소 that took a row back: when it says it happened, and when it reached the server. */
type Taker = { at: number; received: number };

function seenOf(id: string, raw: string, n: CardNotice, at: number, received: number): Seen {
  const { currency, amount, merchant, issuer, last4, sender } = n;
  return { id, raw, currency, amount, merchant, at, received, issuer, last4, sender };
}

/** A notice's text without the spacing and the "[Web발신]" line a forward can add or drop. */
const plainText = (s: string) =>
  s.replace(/\[(?:Web발신|웹발신|국외발신|국제발신|해외발신)\]/gi, '').replace(/\s+/g, '');

/** The same text again: the Shortcut sending one message twice. */
function sameText(a: string, b: string): boolean {
  return a === b || plainText(a) === plainText(b);
}

/**
 * What earlier imports saw: approvals and the rows they were recorded as or
 * matched to, 승인취소 already dealt with and the rows they took back — so the
 * next notice for either is known for what it is, whatever rate a foreign
 * amount converts at today. `open`: 승인취소 that found nothing to take back,
 * still waiting for the approval they cancel. `deposits`: money in, and its row.
 */
function pastNotices(log: readonly InboxLogEntry[] | undefined): {
  echoes: Echo[];
  cancels: Seen[];
  taken: Map<string, Taker>;
  open: Seen[];
  deposits: Echo[];
} {
  const echoes: Echo[] = [];
  const cancels: Seen[] = [];
  const taken = new Map<string, Taker>();
  const open: Seen[] = [];
  const deposits: Echo[] = [];
  const take = (txId: string, by: Taker) => {
    const prev = taken.get(txId);
    taken.set(
      txId,
      prev ? { at: Math.min(prev.at, by.at), received: Math.min(prev.received, by.received) } : by,
    );
  };
  for (const e of log ?? []) {
    // An entry restored from an old file can lack its text: one bad entry must not stop imports.
    if (!e || typeof e.raw !== 'string') continue;
    const took = e.status === 'cancelled' && !e.undone ? e.txId : undefined;
    const txId = (e.status === 'added' || e.status === 'duplicate') && e.txId;
    const cancel =
      e.status === 'cancelled' ||
      e.status === 'refund' ||
      (e.status === 'unparsed' && e.reason === 'no-charge');
    if (!txId && !cancel) continue;
    const received = new Date(e.at);
    const r = parseCardNotification(e.raw, received);
    if (!r.ok) {
      if (took) take(took, { at: received.getTime(), received: received.getTime() });
      continue;
    }
    const seen = seenOf(
      e.id,
      e.raw,
      r.notice,
      noticeTime(r.notice, received).getTime(),
      received.getTime(),
    );
    if (took) take(took, { at: seen.at, received: seen.received });
    if (r.notice.kind === 'cancel' && cancel) {
      cancels.push(seen);
      if (e.status === 'unparsed') open.push(seen);
    } else if (r.notice.kind === 'approval' && txId) echoes.push({ ...seen, txId });
    else if (r.notice.kind === 'deposit' && txId) deposits.push({ ...seen, txId });
  }
  return { echoes, cancels, taken, open, deposits };
}

/**
 * Notices the log says were dealt with without a row of their own to bring
 * back: matched to another row, cancelled, skipped, left for review — and an
 * approval whose row a 승인취소 then took. Planning one again would undo what
 * was decided (a second refund, a claimed row matched twice); a notice whose
 * row may simply be missing after a restore is not among them.
 */
export function settledNoticeIds(log: readonly InboxLogEntry[]): string[] {
  const entries = log.filter((e) => !!e && typeof e.id === 'string');
  const cancelled = new Set(
    entries.flatMap((e) => (e.status === 'cancelled' && e.txId ? [e.txId] : [])),
  );
  return entries
    .filter((e) =>
      e.status === 'added' || e.status === 'refund' ? !!e.txId && cancelled.has(e.txId) : true,
    )
    .map((e) => e.id);
}

/** Equal amounts in one currency: won to the won, foreign money to the cent. */
function sameAmount(a: number, b: number, currency: string): boolean {
  return currency === 'KRW' ? a === b : Math.abs(a - b) < 0.005;
}

/** Whether a row holds this charge's money: foreign money compared as such, won to the won. */
function sameMoney(
  t: Transaction,
  krw: number,
  fx: { amount: number; currency: string } | undefined,
): boolean {
  const own =
    t.fxCurrency && t.fxAmount ? { amount: Math.abs(t.fxAmount), currency: t.fxCurrency } : null;
  if (fx && own && fx.currency === own.currency) return Math.abs(fx.amount - own.amount) < 0.005;
  // One side was converted at some day's rate: close in won is the same money.
  if (fx || own) return Math.abs(-t.amount - krw) <= krw * 0.03;
  return -t.amount === krw;
}

/** A card company and the bank of its group: "KB국민카드" and "KB국민은행", "수협카드" and "Sh수협은행". */
function sameGroup(a: string, b: string): boolean {
  const core = (s: string) => s.replace(/(?:카드|은행)$/, '');
  const [x, y] = [core(a), core(b)];
  return x.length >= 2 && y.length >= 2 && (x.endsWith(y) || y.endsWith(x));
}

/**
 * Whether two notices can be about one card. Pay apps and wallets name no card;
 * a card company names its own, and its digits when it prints them. A 체크
 * payment leaves the bank too: the card company and its group's bank both
 * tell of it, and a bank's own notice prints its account's digits, not the card's.
 */
function cardsAgree(
  a: { issuer?: string; last4?: string; sender?: 'bank' },
  b: { issuer?: string; last4?: string; sender?: 'bank' },
): boolean {
  if (!a.issuer || !b.issuer) return true;
  if (issuerKind(a.issuer) === 'pay' || issuerKind(b.issuer) === 'pay') return true;
  if (a.issuer !== b.issuer) return sameGroup(a.issuer, b.issuer);
  if ((a.sender === 'bank') !== (b.sender === 'bank')) return true;
  return !a.last4 || !b.last4 || digitsMatch(a.last4, b.last4);
}

/**
 * Two different texts one card company sent about one card are two approvals,
 * never one told twice: a card company announces a charge once (rung up again
 * — 일시불, then 할부 — before the first was voided). The same text again is the
 * Shortcut sending it twice; a pay app or the bank telling of it is another channel.
 */
function twoApprovals(
  a: Seen,
  b: { issuer?: string; last4?: string; sender?: 'bank' },
  raw: string,
): boolean {
  return (
    !!a.issuer &&
    a.issuer === b.issuer &&
    issuerKind(a.issuer) === 'card' &&
    a.sender !== 'bank' &&
    b.sender !== 'bank' &&
    !!a.last4 &&
    !!b.last4 &&
    digitsMatch(a.last4, b.last4) &&
    !sameText(a.raw, raw)
  );
}

/** The notice printed a shop, rather than the parser naming it after the card or bank. */
function noticeNamesShop(n: CardNotice): boolean {
  const bank = n.issuer ?? '은행';
  return ![`${bank} 출금`, `${bank} 입금`, `${n.issuer} 결제`, '카드 결제'].includes(n.merchant);
}

/** A typed row's merchant is a name the user gave, not what the screen filled in. */
function typedName(t: Transaction): boolean {
  const m = t.merchant.trim();
  return m !== '' && m !== '거래' && m !== CATEGORIES[t.cat]?.name;
}

/**
 * When a typed row was saved: its own stamp, else the time in its id ('tn' +
 * Date.now() in base 36, as the entry screens make it). Undefined for rows
 * made any other way.
 */
function savedAt(t: Transaction): number | undefined {
  const stamped = t.createdAt ? Date.parse(t.createdAt) : Number.NaN;
  if (Number.isFinite(stamped)) return stamped;
  const m = /^tn-?([0-9a-z]{7,9})$/.exec(t.id);
  const ms = m ? Number.parseInt(m[1], 36) : Number.NaN;
  // 2020 … 2100: a time, not some other counter.
  return ms > 1_577_836_800_000 && ms < 4_102_444_800_000 ? ms : undefined;
}

/**
 * The leg one bank's notice wrote for the other bank (`ntf-…-x`): that bank's
 * own notice, when it comes, is about this row.
 */
const isUntoldLeg = (t: Transaction) => t.source === 'notification' && t.id.endsWith('-x');

/** Another account of mine is what a bank's 출금 names: its name, or its own institution. */
const namesMyAccount = (merchant: string, from: Account, accounts: readonly Account[]) =>
  myAccountsNamed(merchant, from, accounts).length > 0;

/** `a` sorts before `b`, comparing one key after another. */
function ranksBefore(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

/** A loan's payment posted as two rows (interest, `-p` principal) leaves the bank as one sum. */
function loanTotal(row: Transaction, pool: readonly Transaction[]): number {
  const principal = `${row.id}-p`;
  return pool.reduce((sum, t) => (t.id === row.id || t.id === principal ? sum + t.amount : sum), 0);
}

function sameEvent(dt: number, merchantA: string, merchantB: string): boolean {
  return dt <= NOTICE_ANY_MS || (dt <= NOTICE_DUP_MS && sameMerchant(merchantA, merchantB));
}

function fxLabel(amount: number, currency: string): string {
  return `${currency} ${amount.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function planImport(
  items: InboxItem[],
  ctx: ImportContext,
  opts: { allowDuplicate?: boolean } = {},
): ImportPlan {
  const plan: ImportPlan = { add: [], remove: [], log: [], learn: [] };
  // What one notice teaches, the next one in the batch already knows.
  let accounts = ctx.accounts;
  // Ledger rows this batch takes out (cancelled, or put back changed under their id).
  const removed = new Set<string>();
  const existingIds = new Set(ctx.history.map((t) => t.id));
  // `taken`: rows a 승인취소 took back (and when it said so), in earlier pulls
  // and in this one. `open`: 승인취소 still waiting for the approval they cancel.
  const { echoes, cancels, taken, open, deposits } = pastNotices(ctx.log);
  // Accounts a card or bank notice can be about — never cash.
  const payableIds = new Set(ctx.accounts.filter(payable).map((a) => a.id));
  const locked = lockedIds(ctx.accounts, ctx.recurring);
  const settled = new Set(opts.allowDuplicate ? [] : settledNoticeIds(ctx.log ?? []));
  // The row each notice was recorded as — under the id the app gave it when it
  // took the row as a 정기결제 or a loan payment, if it did.
  const recordedAs = new Map<string, string>();
  for (const e of ctx.log ?? []) {
    if (e && (e.status === 'added' || e.status === 'refund') && e.txId)
      recordedAs.set(e.id, e.txId);
  }
  // Rows a notice has already been matched to — one each.
  const claimed = new Set<string | undefined>(
    ctx.claimed ??
      (ctx.log ?? []).filter((e) => e.status === 'duplicate' && e.txId).map((e) => e.txId),
  );
  // Accounts a row can have landed on without its notice naming one.
  const fallbackIds = new Set(
    [fallbackAccount(ctx.accounts, undefined, locked)?.id, soleCard(ctx.accounts)?.id].filter(
      Boolean,
    ),
  );
  /** The loan a row the app posted for a loan payment (`loan-y-m-<id>`, or its `-p`) pays. */
  const loanOf = (t: Transaction) => {
    const id = /^loan-\d{4}-\d{1,2}-(.+)$/.exec(t.id)?.[1];
    return id ? ctx.loans?.find((l) => id === l.id || id === `${l.id}-p`) : undefined;
  };
  /** The 정기결제 item a row the app posted (`recur-y-m-<id>`) is the payment of. */
  const itemOf = (t: Transaction) => {
    const id = /^recur-\d{4}-\d{1,2}-(.+)$/.exec(t.id)?.[1];
    return id ? ctx.recurring?.find((r) => r.id === id) : undefined;
  };
  /** An earlier log entry changed in place — in this batch's log, or the one already saved. */
  const relog = (id: string, patch: Partial<InboxLogEntry>) => {
    const here = plan.log.find((l) => l.id === id);
    if (here) Object.assign(here, patch);
    else (plan.relog ??= []).push({ id, patch });
  };
  /** A changed row in place of the one under its id — in the ledger, or added in this batch. */
  const replace = (next: Transaction) => {
    const planned = plan.add.findIndex((t) => t.id === next.id);
    if (planned >= 0) {
      plan.add[planned] = next;
      return;
    }
    removed.add(next.id);
    plan.remove.push(next.id);
    plan.add.push(next);
  };
  /** A row out — of the ledger, and of this batch if it was only planned or changed in it. */
  const drop = (id: string) => {
    const planned = plan.add.findIndex((t) => t.id === id);
    if (planned >= 0) plan.add.splice(planned, 1);
    if (existingIds.has(id) && !removed.has(id)) plan.remove.push(id);
    removed.add(id);
  };

  for (const item of items) {
    if (existingIds.has(`ntf-${item.id}`)) continue; // re-delivered after an earlier import
    // …its row since taken by the app as a 정기결제 or a loan payment, under that id.
    const own = recordedAs.get(item.id);
    if (own && existingIds.has(own)) continue;
    // Still queued (a restore, a held acknowledgement), but already dealt with.
    if (settled.has(item.id)) continue;
    const received = new Date(item.at);
    const parsed = parseCardNotification(item.text, received);
    const raw = item.text.slice(0, 500);
    if (!parsed.ok && parsed.reason === 'bill') {
      // The card company announcing its bill: never a row, but the card learns
      // what it will take and on which day.
      const target = billTarget(parsed.bill, accounts);
      const patch = target && {
        ...target.learn,
        ...billPatch(target.account, parsed.bill, item.at),
      };
      if (target && patch && Object.keys(patch).length > 0) {
        plan.learn.push({ id: target.account.id, patch });
        accounts = accounts.map((a) => (a.id === target.account.id ? { ...a, ...patch } : a));
      }
      plan.log.push({
        id: item.id,
        at: item.at,
        raw,
        status: 'skipped',
        reason: 'bill',
        summary: billSummary(parsed.bill),
      });
      continue;
    }
    if (!parsed.ok) {
      plan.log.push({
        id: item.id,
        at: item.at,
        raw,
        // No amount in a payment text is a misread; the rest are simply not payments.
        status: parsed.reason === 'no-amount' ? 'unparsed' : 'skipped',
        reason: parsed.reason,
        summary: item.text.replace(/\s+/g, ' ').slice(0, 60),
      });
      continue;
    }
    const n = parsed.notice;
    const { account, named, learn, ask, ignored } = matchAccount(n, accounts, ctx.ignore, locked);
    if (ignored) {
      plan.log.push({
        id: item.id,
        at: item.at,
        raw,
        status: 'skipped',
        reason: 'ignored',
        summary: noticeSummary(n),
      });
      continue;
    }
    if (!account) {
      plan.log.push({
        id: item.id,
        at: item.at,
        raw,
        status: 'unparsed',
        reason: 'no-account',
        summary: noticeSummary(n),
      });
      continue;
    }
    if (learn) {
      plan.learn.push({ id: account.id, patch: learn });
      accounts = accounts.map((a) => (a.id === account.id ? { ...a, ...learn } : a));
    }
    const scope = account.scope;
    const when = noticeTime(n, received);
    const summary = noticeSummary(n);
    const krw = toKrw(n, ctx);
    if (!krw) {
      plan.log.push({
        id: item.id,
        at: item.at,
        raw,
        status: 'unparsed',
        reason: 'no-rate',
        summary,
      });
      continue;
    }
    const fx = n.currency !== 'KRW' ? { amount: n.amount, currency: n.currency } : n.fx;
    // A ledger row this batch took out is gone; what the batch adds (a new row,
    // or one moved or corrected under its old id) is not.
    const pool = [...plan.add, ...ctx.history.filter((t) => !removed.has(t.id))];
    const at = when.getTime();
    const day = localDayKey(when);
    const seen = seenOf(item.id, raw, n, at, received.getTime());
    const dt = (t: Transaction) => Math.abs(Date.parse(t.date) - at);
    const money = (t: Transaction) => sameMoney(t, krw.amount, fx);
    /** Money out on its own — not a transfer leg. A 대납 row kept as 채무만 is a charge too. */
    const spent = (t: Transaction) =>
      t.amount < 0 &&
      !t.transferPairId &&
      !isSettleGap(t) &&
      (t.reimburse !== undefined || !isTransferCategory(t.cat));
    const byName = (t: Transaction) =>
      sameMerchant(t.merchant, n.merchant) || sameBrand(t.merchant, n.merchant);
    /**
     * No earlier notice for this row named another card (a split bill is two
     * charges), or was another text from this card's company (two approvals).
     */
    const cardFits = (txId: string) =>
      !echoes.some((e) => e.txId === txId && (!cardsAgree(e, n) || twoApprovals(e, n, raw)));
    let cat: string | undefined;
    const category = () => {
      cat ??= resolveCategory(n.merchant, scope, ctx);
      return cat;
    };

    /** What a bank's own line names is me or an account of mine: the money only moved. */
    const mine = (noticeNamesShop(n) ? myAccountsNamed(n.merchant, account, accounts) : []).filter(
      (a) => a.type !== 'card' || n.kind !== 'deposit',
    ); // a card company paying in is a 정산
    const ownMove = mine.length > 0 || isMyName(n.merchant, ctx.me);
    /** `row` is the bank's word on a move between two of my accounts: it says so, or its name does. */
    const saysOwn = (t: Transaction) => {
      const acc = accounts.find((a) => a.id === t.acc);
      return (
        isTransferCategory(t.cat) ||
        isMyName(t.merchant, ctx.me) ||
        (!!acc && namesMyAccount(t.merchant, acc, accounts))
      );
    };
    /**
     * The other bank's notice of this very move: the same sum the other way, on
     * another account, within minutes — and one of the two names me or my
     * account (or they are so close that nothing else fits).
     */
    const otherSide = (amount: number): Transaction | undefined =>
      pool
        .filter(
          (t) =>
            t.amount === amount &&
            t.acc !== account.id &&
            t.source === 'notification' &&
            t.noticeSender === 'bank' &&
            !t.transferPairId &&
            !t.reimburse &&
            !t.splits?.length &&
            dt(t) <= (ownMove || saysOwn(t) ? OWN_MOVE_MS : AT_ONCE_MS),
        )
        .sort((a, b) => dt(a) - dt(b))[0];
    /** The bank's own row for this notice — a plain one, before it is known to be a transfer. */
    const bankRow = (amount: number, cat: string): Transaction => ({
      id: `ntf-${item.id}`,
      date: when.toISOString(),
      amount,
      cat,
      merchant: n.merchant,
      acc: account.id,
      scope,
      source: 'notification',
      noticeSender: 'bank',
    });
    /** Log a row this notice was recorded as. */
    const recordedRow = (txId: string) =>
      plan.log.push({ id: item.id, at: item.at, raw, status: 'added', summary, txId, card: ask });
    const alreadyThere = (txId: string) => {
      claimed.add(txId);
      plan.log.push({ id: item.id, at: item.at, raw, status: 'duplicate', summary, txId });
    };
    const leaveMove = () =>
      plan.log.push({
        id: item.id,
        at: item.at,
        raw,
        status: 'skipped',
        reason: 'transfer',
        summary,
      });
    /**
     * Money between my own accounts, as the bank's notice about one side tells
     * it (`amount` signed): paired with the other bank's notice when that came,
     * a transfer with the account it names, else a lone 이체 row that waits for
     * the other side. False when the notice is not about such a move.
     */
    const recordMove = (amount: number): boolean => {
      const twin = otherSide(-amount);
      const twinAcc = twin && accounts.find((a) => a.id === twin.acc);
      if (twin && twinAcc) {
        const row = bankRow(amount, moveCategory(scope));
        const legs =
          amount < 0
            ? pairAsTransfer(row, twin, account, twinAcc, item.id)
            : pairAsTransfer(twin, row, twinAcc, account, item.id);
        for (const leg of legs) {
          if (leg.id === twin.id) replace(leg);
          else plan.add.push(leg);
        }
        recordedRow(row.id);
        return true;
      }
      if (!ownMove) return false;
      const named = mine.length === 1 ? mine[0] : undefined;
      const sum = Math.abs(amount);
      const [from, to] = amount < 0 ? [account.id, named?.id] : [named?.id, account.id];
      // The app posts this one itself on its day, or it is a card's bill, counted purchase by purchase.
      if (named?.type === 'card' || isScheduledMove(ctx.recurring, { amount: sum, at, from, to })) {
        leaveMove();
        return true;
      }
      const row = bankRow(amount, moveCategory(scope));
      if (named) {
        const other: Transaction = {
          ...bankRow(-amount, moveCategory(named.scope)),
          id: `${row.id}-x`,
          acc: named.id,
          scope: named.scope,
        };
        plan.add.push(
          ...(amount < 0
            ? pairAsTransfer(row, other, account, named, item.id)
            : pairAsTransfer(other, row, named, account, item.id)),
        );
      } else plan.add.push(row);
      recordedRow(row.id);
      return true;
    };

    if (n.kind === 'deposit') {
      if (!opts.allowDuplicate) {
        // The very same text again: the Shortcut sending one message twice. Two
        // people paying the same sum in one minute read differently.
        const again = deposits.find((e) => e.id !== item.id && sameText(e.raw, raw));
        if (again) {
          plan.log.push({
            id: item.id,
            at: item.at,
            raw,
            status: 'duplicate',
            summary,
            txId: again.txId,
          });
          continue;
        }
        // Already written down: the arriving leg of a transfer, or typed by hand.
        const sameDay = (t: Transaction) => localDayKey(t.date) === day;
        const there = pool
          .filter((t) => {
            if (t.amount !== krw.amount || claimed.has(t.id)) return false;
            if (t.transferPairId || isTransferCategory(t.cat)) {
              return (
                t.acc === account.id &&
                t.source !== 'notification' &&
                (t.recurring ? dt(t) <= RECURRING_DUP_MS : sameDay(t))
              );
            }
            if (t.source || t.recurring || !sameDay(t)) return false;
            return t.acc === account.id || ((t.scope ?? 'personal') === scope && byName(t));
          })
          .sort(
            (a, b) => Number(b.acc === account.id) - Number(a.acc === account.id) || dt(a) - dt(b),
          )[0];
        // …or the arriving leg another bank's notice already wrote with its own.
        const leg =
          there ??
          pool.find(
            (t) =>
              t.source === 'notification' &&
              !!t.transferPairId &&
              t.acc === account.id &&
              t.amount === krw.amount &&
              isUntoldLeg(t) &&
              !claimed.has(t.id) &&
              dt(t) <= OWN_MOVE_MS,
          );
        if (leg) {
          deposits.push({ ...seen, txId: leg.id });
          alreadyThere(leg.id);
          continue;
        }
        // Money back for a charge its 승인취소 already took out.
        const back = /취소|환불|반환/.test(item.text);
        if (
          back &&
          cancels.some(
            (c) =>
              c.currency === 'KRW' &&
              c.amount === krw.amount &&
              Math.abs(at - c.at) <= REFUND_LAG_MS &&
              (sameMerchant(c.merchant, n.merchant) || !noticeNamesShop(n)),
          )
        ) {
          plan.log.push({ id: item.id, at: item.at, raw, status: 'duplicate', summary });
          continue;
        }
        if (recordMove(krw.amount)) {
          deposits.push({ ...seen, txId: `ntf-${item.id}` });
          continue;
        }
        const friend = owedBy(n.merchant, krw.amount, scope, accounts);
        if (friend) {
          const row = bankRow(krw.amount, moveCategory(scope));
          const paid: Transaction = {
            ...bankRow(-krw.amount, moveCategory(friend.scope)),
            id: `${row.id}-x`,
            acc: friend.id,
            memo: '빌려준 돈 상환',
          };
          plan.add.push(...pairAsTransfer(paid, row, friend, account, item.id));
          // The next deposit of this batch sees what is still owed.
          accounts = accounts.map((a) =>
            a.id === friend.id ? { ...a, balance: a.balance - krw.amount } : a,
          );
          deposits.push({ ...seen, txId: row.id });
          recordedRow(row.id);
          continue;
        }
      }
      const refunded =
        scope === 'personal' && /취소|환불|반환/.test(item.text)
          ? refundedCategory(
              { merchant: n.merchant, amount: krw.amount, date: when.toISOString() },
              ctx.history,
            )
          : null;
      const row = bankRow(
        krw.amount,
        refunded ??
          (isBorrowed(n.merchant)
            ? moveCategory(scope)
            : incomeCategory(n.merchant, '', scope, ctx)),
      );
      plan.add.push(row);
      deposits.push({ ...seen, txId: row.id });
      recordedRow(row.id);
      continue;
    }

    if (n.kind === 'cancel') {
      // The card company and the pay app both announce one cancellation; the
      // second notice finds nothing left to cancel.
      const again = cancels.find(
        (c) =>
          !opts.allowDuplicate &&
          c.id !== item.id &&
          c.currency === n.currency &&
          sameAmount(c.amount, n.amount, n.currency) &&
          sameEvent(Math.abs(c.at - at), c.merchant, n.merchant) &&
          cardsAgree(c, n),
      );
      if (again) {
        plan.log.push({ id: item.id, at: item.at, raw, status: 'duplicate', summary });
        continue;
      }
      cancels.push(seen);
      // The rows this shop's approval was recorded as, or matched to (a typed row
      // may bear another name) — and whether that approval was on this card.
      const links = echoes.filter(
        (e) =>
          e.currency === n.currency &&
          sameAmount(e.amount, n.amount, n.currency) &&
          (sameMerchant(e.merchant, n.merchant) || sameBrand(e.merchant, n.merchant)),
      );
      const linked = new Set(links.filter((e) => cardsAgree(e, n)).map((e) => e.txId));
      const elsewhere = new Set(links.filter((e) => !cardsAgree(e, n)).map((e) => e.txId));
      /** 2: that shop (or its approval's row), 1: the brand only, 0: something else. */
      const likeness = (t: Transaction) =>
        sameMerchant(t.merchant, n.merchant) || linked.has(t.id)
          ? 2
          : sameBrand(t.merchant, n.merchant)
            ? 1
            : 0;
      const charges = pool.filter((t) => {
        if (!spent(t) || !money(t) || likeness(t) === 0) return false;
        const d = Date.parse(t.date);
        return at - d <= CANCEL_LOOKBACK_MS && d <= at + 10 * 60_000;
      });
      /** Of two approvals it could be, the one charged the way it says (일시불, or 3개월). */
      const terms = (t: Transaction) =>
        (t.installment?.months ?? 1) === Math.max(1, n.installment ?? 1) ? 1 : 0;
      const newest = (rows: Transaction[]) =>
        rows.sort(
          (a, b) =>
            likeness(b) - likeness(a) || terms(b) - terms(a) || b.date.localeCompare(a.date),
        )[0];
      // A cancel that names its card takes that card's charge; failing that, the
      // row its approval became, or one a notice naming no card left on the
      // default account. Never a charge on another card.
      const target =
        named && !ask
          ? (newest(charges.filter((t) => t.acc === account.id)) ??
            newest(charges.filter((t) => linked.has(t.id))) ??
            newest(
              charges.filter(
                (t) =>
                  t.source === 'notification' && fallbackIds.has(t.acc) && !elsewhere.has(t.id),
              ),
            ))
          : newest(charges);
      if (target) {
        removed.add(target.id);
        taken.set(target.id, { at, received: seen.received });
        const planned = plan.add.findIndex((t) => t.id === target.id);
        if (planned >= 0) plan.add.splice(planned, 1);
        else plan.remove.push(target.id);
        plan.log.push({
          id: item.id,
          at: item.at,
          raw,
          status: 'cancelled',
          summary,
          txId: target.id,
          // A row the ledger held can be put back; one only planned in this batch never got there.
          removed: existingIds.has(target.id) ? [target] : undefined,
          owedBack: target.reimburse === 'done' ? -target.amount : undefined,
        });
        continue;
      }
      // 부분취소: part of one charge came back. On the card the notice names, the
      // one larger charge at this shop shrinks by it — ledger, category and 대납 kept.
      if (n.currency === 'KRW' && /부분\s?(?:승인\s?)?취소/.test(item.text)) {
        const larger = pool.filter((t) => {
          if (t.acc !== account.id || !spent(t) || t.splits?.length || t.fxCurrency) return false;
          if (removed.has(t.id)) return false;
          if (!(-t.amount > krw.amount) || !sameMerchant(t.merchant, n.merchant)) return false;
          const d = Date.parse(t.date);
          return at - d <= CANCEL_LOOKBACK_MS && d <= at + 10 * 60_000;
        });
        if (larger.length === 1) {
          const [row] = larger;
          const note = `부분취소 ${krw.amount.toLocaleString('ko-KR')}원`;
          replace({
            ...row,
            amount: row.amount + krw.amount,
            memo: [row.memo, note].filter(Boolean).join(' · '),
          });
          plan.log.push({
            id: item.id,
            at: item.at,
            raw,
            status: 'cancelled',
            summary,
            txId: row.id,
            owedBack: row.reimburse === 'done' ? krw.amount : undefined,
          });
          continue;
        }
      }
      // Nothing to take back: left for the user, never booked as income — or
      // for its approval, when that comes in after it.
      plan.log.push({
        id: item.id,
        at: item.at,
        raw,
        status: 'unparsed',
        reason: 'no-charge',
        summary,
        card: ask,
      });
      open.push(seen);
      continue;
    }

    /**
     * What the app posted on its day for this charge, on this account — a
     * 정기결제, a loan payment, a transfer into savings — agreeing on what it
     * was (an equal amount alone is a coincidence). A bill that moves or a
     * dollar price is the same charge a little off; a loan's two rows leave the
     * bank as one sum, the interest days and rate moves putting it a little off.
     */
    const postedOn = (accId: string): Transaction | undefined => {
      const gap = (t: Transaction): number | undefined => {
        if (t.id.startsWith('loan-')) {
          if (-t.amount === krw.amount) return 0;
          if (t.id.endsWith('-p')) return undefined;
          const sum = -loanTotal(t, pool);
          const off = Math.abs(sum - krw.amount);
          return off <= Math.max(1_000, sum * LOAN_TOLERANCE) ? off : undefined;
        }
        // Into savings: the sum it is set at.
        if (t.transferPairId) return -t.amount === krw.amount ? 0 : undefined;
        const item = itemOf(t);
        const fits = postedAmountMatches(
          {
            krw: -t.amount,
            fxAmount: t.fxAmount,
            fxCurrency: t.fxCurrency,
            // A bill the 정기결제 itself says moves (통신비, 관리비, 전기·가스).
            variable:
              isVariableBill(t) ||
              (!!item &&
                (item.cat === 'telecom' ||
                  item.cat === 'biz_utility' ||
                  /관리비|전기|가스|수도/.test(item.name))),
          },
          { krw: krw.amount, fxAmount: fx?.amount, fxCurrency: fx?.currency },
        );
        return fits ? Math.abs(-t.amount - krw.amount) : undefined;
      };
      /** Filed or named like this row's payment: its loan's name or lender, a loan's words. */
      const alike = (t: Transaction) => {
        if (sameCharge(t, { merchant: n.merchant, cat: category() })) return true;
        if (t.transferPairId) {
          // A bank's 출금 is about its account; elsewhere it names the savings.
          return n.sender === 'bank' || namesMyAccount(n.merchant, account, accounts);
        }
        if (!t.id.startsWith('loan-')) return false;
        const loan = loanOf(t);
        return (
          LOAN_CATS.has(category()) ||
          LOAN_WORDS.test(n.merchant) ||
          (!!loan &&
            (sameMerchant(n.merchant, loan.name) ||
              (!!loan.lender && sameMerchant(n.merchant, loan.lender))))
        );
      };
      let best: { row: Transaction; rank: number[] } | undefined;
      for (const t of pool) {
        if (!t.recurring || !(t.id.startsWith('recur-') || t.id.startsWith('loan-'))) continue;
        // Money out: spent, or sent to savings (never the `-in` leg).
        if (t.amount >= 0 || (!spent(t) && !t.transferPairId)) continue;
        if (t.acc !== accId || claimed.has(t.id) || dt(t) > RECURRING_DUP_MS || !alike(t)) continue;
        const g = gap(t);
        if (g === undefined) continue;
        // Named alike over the same category only, then the nearest amount, then day.
        const rank = [byName(t) ? 0 : 1, g, dt(t)];
        if (!best || ranksBefore(rank, best.rank)) best = { row: t, rank };
      }
      return best?.row;
    };

    /** The row that already holds this charge, if any — and whether the app posted it. */
    const recorded = (): { row: Transaction; posted?: boolean } | undefined => {
      const closest = (rows: Transaction[]) => rows.sort((a, b) => dt(a) - dt(b))[0];
      // Another notice recorded it: the card company, the pay app and the wallet
      // announce one payment within minutes. They can land in different ledgers.
      const noticed = closest(
        pool.filter(
          (t) =>
            t.source === 'notification' &&
            spent(t) &&
            money(t) &&
            sameEvent(dt(t), t.merchant, n.merchant) &&
            cardFits(t.id),
        ),
      );
      if (noticed) return { row: noticed };

      const posted = postedOn(account.id);
      if (posted) return { row: posted, posted: true };

      // Typed by hand, in this ledger (a 사업 대납 row is my own money) or on this
      // account: at the till, as typed; within the hour either way — or, for a
      // notice that waited on the server, that day, typed after the notice
      // arrived. Off the notice's account (cash, another card) only under the
      // shop's name; a row on its account first.
      const paidFrom = (t: Transaction) => (t.reimburse ? 'personal' : (t.scope ?? 'personal'));
      /** The notice can be about the row's account: the one it named — naming none, any card or bank. */
      const onIts = (t: Transaction) => t.acc === account.id || (!named && payableIds.has(t.acc));
      const sameShop = (t: Transaction) => typedName(t) && byName(t);
      const best = (rows: Transaction[]) =>
        rows.sort((a, b) => Number(onIts(b)) - Number(onIts(a)) || dt(a) - dt(b))[0];
      const typed = pool.filter(
        (t) =>
          !t.source &&
          !t.recurring &&
          spent(t) &&
          money(t) &&
          !claimed.has(t.id) &&
          (paidFrom(t) === scope || t.acc === account.id),
      );
      /** Typed at the till: on any card or bank — in cash, only naming no other shop. */
      const atTill = (t: Transaction) =>
        dt(t) <= AT_THE_TILL_MS && (payableIds.has(t.acc) || !typedName(t));
      const near = best(
        typed.filter((t) => dt(t) <= HAND_TWIN_MS && (onIts(t) || sameShop(t) || atTill(t))),
      );
      if (near) return { row: near };
      const later = best(
        typed.filter((t) => {
          if (localDayKey(t.date) !== day) return false;
          const saved = savedAt(t);
          const after = saved !== undefined ? saved > received.getTime() : Date.parse(t.date) > at;
          return after && (sameShop(t) || (onIts(t) && (!typedName(t) || !noticeNamesShop(n))));
        }),
      );
      if (later) return { row: later };

      // A bank's 출금 for money moved between my own accounts: the transfer recorded.
      if (n.sender === 'bank') {
        const leg = closest(
          pool.filter(
            (t) =>
              t.acc === account.id &&
              t.amount === -krw.amount &&
              (!!t.transferPairId || isTransferCategory(t.cat)) &&
              // One its own notice recorded is another move of the same sum.
              (t.source !== 'notification' || isUntoldLeg(t)) &&
              !claimed.has(t.id) &&
              (t.recurring ? dt(t) <= RECURRING_DUP_MS : localDayKey(t.date) === day),
          ),
        );
        if (leg) return { row: leg };
      }
      return undefined;
    };

    let dup: { row: Transaction; posted?: boolean } | undefined;
    if (!opts.allowDuplicate) {
      // Another notice for this very charge (SMS and push, one SMS sent twice, a
      // later pull): compared in its own currency, so a rate that moved is no matter.
      // Never this notice's own earlier row (a restore can have lost it). A charge
      // a 승인취소 took back is not announced again: the same amount right after
      // it is a new approval (rung up again, paid with the right card) — unless
      // it is the very same text sent twice, from before the cancel: printed
      // before it, or on the server before it. The same text printed in the
      // cancel's own minute and sent after it is the charge rung up again.
      const echo = echoes.find((e) => {
        if (
          e.id === item.id ||
          e.txId === `ntf-${item.id}` ||
          e.currency !== n.currency ||
          !sameAmount(e.amount, n.amount, n.currency) ||
          !sameEvent(Math.abs(e.at - at), e.merchant, n.merchant)
        ) {
          return false;
        }
        const by = taken.get(e.txId);
        if (by && !(sameText(e.raw, raw) && (at < by.at || seen.received < by.received))) {
          return false;
        }
        return cardFits(e.txId);
      });
      const row = echo && pool.find((t) => t.id === echo.txId);
      if (echo && !row) {
        // Its row is gone (deleted, or cancelled): still this charge, not a new one.
        plan.log.push({
          id: item.id,
          at: item.at,
          raw,
          status: 'duplicate',
          summary,
          txId: echo.txId,
        });
        continue;
      }
      // Its 승인취소 came first and found nothing to take back: the two settle
      // each other — no row, and both entries say so.
      const cancel =
        !row &&
        open.find(
          (c) =>
            c.currency === n.currency &&
            sameAmount(c.amount, n.amount, n.currency) &&
            (sameMerchant(c.merchant, n.merchant) || sameBrand(c.merchant, n.merchant)) &&
            cardsAgree(c, n) &&
            at <= c.at + 10 * 60_000 &&
            c.at - at <= CANCEL_LOOKBACK_MS,
        );
      if (cancel) {
        open.splice(open.indexOf(cancel), 1);
        const txId = `ntf-${item.id}`;
        taken.set(txId, { at: cancel.at, received: cancel.received });
        echoes.push({ ...seen, txId });
        plan.log.push({ id: item.id, at: item.at, raw, status: 'added', summary, txId });
        relog(cancel.id, { status: 'cancelled', reason: undefined, txId });
        continue;
      }
      dup = row ? { row } : recorded();
    }
    if (dup) {
      let { row, posted } = dup;
      // The first notice named no card and went to the default account; this one
      // says which card it really was — move the row there instead of dropping the fact.
      if (
        row.source === 'notification' &&
        named &&
        row.acc !== account.id &&
        fallbackIds.has(row.acc)
      ) {
        // …unless that card already holds the payment the app posted for it: the
        // first row was that payment all along, and goes.
        const own = row.recurring ? undefined : postedOn(account.id);
        if (own) {
          const gone = row.id;
          drop(gone);
          for (const e of echoes) if (e.txId === gone) e.txId = own.id;
          // The notice that recorded it matched that payment too.
          if (gone.startsWith('ntf-')) relog(gone.slice(4), { status: 'duplicate', txId: own.id });
          row = own;
          posted = true;
        } else {
          // A row filed as 사업 대납 stays a business cost when it moves between my own
          // cards; on a business card it was never 대납 to begin with.
          const paidByMe = row.reimburse !== undefined && scope === 'personal';
          replace({
            ...row,
            acc: account.id,
            scope: paidByMe ? row.scope : scope,
            cat:
              paidByMe || (row.scope ?? 'personal') === scope
                ? row.cat
                : resolveCategory(row.merchant, scope, ctx),
            reimburse: paidByMe ? row.reimburse : undefined,
          });
        }
      }
      // What the app posted becomes what was charged — unless the notice's won
      // is only our own estimate of the same dollar price. Money sent to savings
      // is the sum it is set at.
      if (
        posted &&
        !row.id.startsWith('loan-') &&
        !row.transferPairId &&
        row.amount !== -krw.amount
      ) {
        const fxMoved =
          !!fx &&
          (row.fxCurrency !== fx.currency || Math.abs((row.fxAmount ?? 0) - fx.amount) >= 0.005);
        if (!krw.estimated || fxMoved) {
          replace({
            ...row,
            amount: -krw.amount,
            ...(fx ? { fxAmount: fx.amount, fxCurrency: fx.currency } : {}),
            memo: fx
              ? `${fxLabel(fx.amount, fx.currency)}${krw.estimated ? ' (환율 추정)' : ''}`
              : row.fxCurrency && row.fxAmount
                ? fxLabel(row.fxAmount, row.fxCurrency)
                : row.memo,
          });
        }
      }
      claimed.add(row.id);
      // A loan's interest and principal, taken as one sum: the bank's figure
      // stands — the interest as posted, the rest principal (the loan follows).
      if (posted && row.id.startsWith('loan-') && row.amount !== -krw.amount) {
        const principal = pool.find((t) => t.id === `${row.id}-p`);
        if (principal) {
          claimed.add(principal.id);
          const part = Math.min(-row.amount, krw.amount);
          const rest = krw.amount - part;
          if (part !== -row.amount) replace({ ...row, amount: -part });
          if (rest <= 0) drop(principal.id);
          else if (principal.amount !== -rest) replace({ ...principal, amount: -rest });
        } else {
          replace({ ...row, amount: -krw.amount });
        }
      }
      echoes.push({ ...seen, txId: row.id });
      plan.log.push({ id: item.id, at: item.at, raw, status: 'duplicate', summary, txId: row.id });
      continue;
    }

    // A bank's 출금 to another account of mine, not recorded yet: a transfer, not spending.
    if (!opts.allowDuplicate && n.sender === 'bank' && recordMove(-krw.amount)) {
      echoes.push({ ...seen, txId: `ntf-${item.id}` });
      continue;
    }

    const memo = [
      n.installment ? `${n.installment}개월 할부` : null,
      fx ? `${fxLabel(fx.amount, fx.currency)}${krw.estimated ? ' (환율 추정)' : ''}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    const tx: Transaction = {
      id: `ntf-${item.id}`,
      date: when.toISOString(),
      amount: -krw.amount,
      cat: category(),
      merchant: n.merchant,
      memo: memo || undefined,
      acc: account.id,
      scope,
      fxAmount: fx?.amount,
      fxCurrency: fx?.currency,
      source: 'notification',
      // The bank's own 출금 notice: the engine can take it for a moving bill without the log.
      ...(n.sender === 'bank' ? { noticeSender: 'bank' as const } : {}),
      // The card bills it in parts; the row keeps the whole price (the memo says so too).
      ...(n.installment && n.installment >= 2 ? { installment: { months: n.installment } } : {}),
    };
    // Bought for the business with my own card, like the last times at this shop.
    if (canReimburse(tx, accounts) && usuallyReimbursed(tx.merchant, pool)) {
      Object.assign(tx, toBusinessPatch(tx, ctx.history, ctx.rules));
    }
    plan.add.push(tx);
    echoes.push({ ...seen, txId: tx.id });
    plan.log.push({
      id: item.id,
      at: item.at,
      raw,
      status: 'added',
      summary,
      txId: tx.id,
      card: ask,
    });
  }
  return plan;
}

/**
 * Queue items this device can show it has handled, and so may take off the
 * server: its row is in the ledger (`ntf-<id>`), or its notice is in the
 * import log or among those just imported (`known`). An item that was only
 * skipped as seen before is not — if nothing here accounts for it, it stays
 * queued for a later import instead of being deleted unread.
 */
export function accountedIds(
  items: readonly { id: string }[],
  hasRow: (txId: string) => boolean,
  known: ReadonlySet<string>,
): string[] {
  return items.filter((i) => known.has(i.id) || hasRow(`ntf-${i.id}`)).map((i) => i.id);
}

/** Foreign currencies the plan will need a rate for (to prefetch live FX). */
export function currenciesNeeded(items: InboxItem[]): string[] {
  const out = new Set<string>();
  for (const item of items) {
    const r = parseCardNotification(item.text, new Date(item.at));
    if (r.ok && r.notice.currency !== 'KRW') out.add(r.notice.currency);
  }
  return [...out];
}
