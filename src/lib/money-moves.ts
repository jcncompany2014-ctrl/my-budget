import { autoCategorize, fallbackCategory, lookupMerchant } from '@/lib/auto-categorize';
import { CATEGORIES, isIncomeCategory, isTransferCategory } from '@/lib/categories';
import { applyRules, type CategoryRule } from '@/lib/category-rules';
import { isOwnerLoanReceivable } from '@/lib/owner-ledger';
import { merchantKey } from '@/lib/same-charge';
import { buildTransferLegs } from '@/lib/transfers';
import type { Account, CustomCategory, RecurringItem, Scope, Transaction } from '@/lib/types';

/**
 * What a line about a bank account says the money was — shared by the bank's
 * own notices (inbox-import) and its statement files (statement-plan). Money
 * between my own accounts, a friend paying back a loan and a loan paid out are
 * not income; the rest is, under the category its words or my ledger give it.
 */

export type MoveContext = {
  history: readonly Transaction[];
  rules: readonly CategoryRule[];
  customCategories: readonly CustomCategory[];
};

/** The neutral category of money that only moved: neither spending nor income. */
export const moveCategory = (scope: Scope) => (scope === 'business' ? 'biz_transfer' : 'transfer');

/**
 * My own account(s) a bank's line names as the other side: by the name I gave
 * it, else by its institution. `from` is the account the line is about.
 */
export function myAccountsNamed(
  name: string,
  from: Pick<Account, 'id' | 'bank'>,
  accounts: readonly Account[],
): Account[] {
  const m = merchantKey(name);
  if (m.length < 2) return [];
  const says = (word: string | undefined) => {
    const k = merchantKey(word ?? '');
    return k.length >= 2 && (m === k || (k.length >= 4 && m.startsWith(k)));
  };
  const others = accounts.filter((a) => a.id !== from.id && a.type !== 'receivable');
  const byName = others.filter((a) => says(a.name));
  if (byName.length > 0) return byName;
  return others.filter((a) => a.bank !== from.bank && says(a.bank));
}

/** The other side of the line is me: "홍길동", "홍길동(카카오)" — never a name it merely starts. */
export function isMyName(name: string, me: string | undefined): boolean {
  const k = merchantKey(me ?? '');
  if (k.length < 2) return false;
  const whole = merchantKey(name);
  if (whole === k) return true;
  const bare = merchantKey(name.replace(/[([].*$/, ''));
  return bare === k;
}

/** The 빌려준 돈 a deposit from this person pays back — not more than they owe. */
export function owedBy(
  name: string,
  amount: number,
  scope: Scope,
  accounts: readonly Account[],
): Account | undefined {
  const m = merchantKey(name);
  if (m.length < 2) return undefined;
  const hits = accounts.filter((a) => {
    if (a.type !== 'receivable' || a.scope !== scope || isOwnerLoanReceivable(a)) return false;
    if (a.balance < amount) return false;
    const k = merchantKey(a.name);
    return k === m || (m.length >= 3 && k.includes(m));
  });
  return hits.length === 1 ? hits[0] : undefined;
}

/** Money lent to me: it has to be paid back, so it is not income. */
export const isBorrowed = (words: string) =>
  /대출\s?(?:실행|금|신규|취급)|(?:신규|카드)\s?대출|카드론|현금\s?서비스|여신\s?실행/.test(words);

const PERSONAL_WORDS: Array<[RegExp, string]> = [
  [/상여|성과급|인센티브|보너스/, 'bonus'],
  [/급여|월급|봉급|임금/, 'salary'],
  [/이자|배당|분배금|이익금/, 'interest'],
  [/환급|환불|반환|취소|캐시\s?백|돌려/, 'refund'],
];
const BUSINESS_WORDS: Array<[RegExp, string]> = [
  // Before the shops' names: "네이버페이 환불" is money back, not a sale.
  [
    /이자|환급|환불|반환|취소|캐시\s?백|부가(?:가치)?세|국세|세무서|지원금|보조금|보험금/,
    'biz_nonop',
  ],
  [/배달의\s?민족|우아한\s?형제들|요기요|쿠팡\s?이츠|배민/, 'biz_sales_app'],
  [
    /스마트\s?스토어|네이버|쿠팡|11번가|십일번가|지마켓|G마켓|옥션|SSG|에스에스지|롯데온|오늘의\s?집|카카오\s?(?:쇼핑|선물|커머스)/i,
    'biz_sales_market',
  ],
  [
    /카드(?!론|대출)|토스\s?페이먼츠|이니시스|KCP|나이스\s?페이|NICE|다날|포트원|페이플|갤럭시아|카카오\s?페이|페이코/i,
    'biz_sales_card',
  ],
];

/** The category a deposit's own words name, if they do. */
export function incomeWords(words: string, scope: Scope): string | undefined {
  const table = scope === 'business' ? BUSINESS_WORDS : PERSONAL_WORDS;
  return table.find(([re]) => re.test(words))?.[1];
}

/**
 * Where money that came in is filed: my own rule, how this name was filed
 * before, what the line says it is (급여, 이자, 환급, a market's 정산), a guess
 * from similar names — else 기타 수입 · 기타 매출. Never a spending category,
 * never a transfer.
 */
export function incomeCategory(name: string, note: string, scope: Scope, ctx: MoveContext): string {
  const usable = (cat: string | null | undefined): cat is string => {
    if (!cat || isTransferCategory(cat)) return false;
    const own = ctx.customCategories.find((c) => c.id === cat);
    if ((CATEGORIES[cat]?.scope ?? own?.scope) !== scope) return false;
    return isIncomeCategory(cat) || own?.kind === 'income';
  };
  const rule = applyRules(
    name,
    ctx.rules.filter((r) => typeof r?.cat === 'string' && usable(r.cat)),
    scope,
    'income',
  );
  if (rule) return rule;
  const known = lookupMerchant(name, scope, ctx.history);
  if (known && known.votes.income.size > 0) {
    const cat = autoCategorize(name, scope, ctx.history, 'income');
    if (usable(cat)) return cat;
  }
  const said = incomeWords(`${name} ${note}`, scope);
  if (said) return said;
  const guess = autoCategorize(name, scope, ctx.history, 'income');
  return usable(guess) ? guess : fallbackCategory(scope, 'income');
}

/** Three days either side: a transfer set for the 5th leaves on the 7th after a weekend. */
const SCHEDULE_MS = 3 * 86_400_000;

/**
 * A 정기결제 that moves this sum between these accounts about now: the app posts
 * that transfer itself on its day, so the line about it adds nothing.
 */
export function isScheduledMove(
  recurring: readonly RecurringItem[] | undefined,
  move: { amount: number; at: number; from?: string; to?: string },
): boolean {
  return (recurring ?? []).some((r) => {
    if (!r.toAcc || r.cancelledAt || r.mode === 'none' || r.amount !== move.amount) return false;
    if (move.to && r.toAcc !== move.to) return false;
    if (move.from && r.acc && r.acc !== move.from) return false;
    const d = new Date(move.at);
    return [-1, 0, 1].some((off) => {
      const last = new Date(d.getFullYear(), d.getMonth() + off + 1, 0).getDate();
      const due = new Date(d.getFullYear(), d.getMonth() + off, Math.min(r.day, last), 12);
      return Math.abs(due.getTime() - move.at) <= SCHEDULE_MS + 43_200_000;
    });
  });
}

/**
 * Two rows about one move — it left one of my accounts, it arrived in another
 * — as the two legs of a transfer. Each keeps its own id and what else it
 * carries; the date is the one it left on.
 */
export function pairAsTransfer(
  out: Transaction,
  arrived: Transaction,
  from: Account,
  to: Account,
  seq: string,
): [Transaction, Transaction] {
  const [a, b] = buildTransferLegs({
    fromAcc: from,
    toAcc: to,
    amount: Math.abs(out.amount),
    date: out.date,
    seq,
  });
  return [
    { ...out, ...a, id: out.id, memo: out.memo ?? '' },
    { ...arrived, ...b, id: arrived.id, memo: out.memo ?? '' },
  ];
}
