import { fallbackCategory } from '@/lib/auto-categorize';
import { correctionRow } from '@/lib/balance-check';
import { issuerOf } from '@/lib/card-notification';
import { isTransferCategory } from '@/lib/categories';
import { localDayKey } from '@/lib/dates';
import { isPersonalSpending, refundedCategory } from '@/lib/flow';
import { isExpense } from '@/lib/format';
import { issuerKeywords, resolveCategory, tailMatch } from '@/lib/inbox-import';
import { isHistoryOnly } from '@/lib/integrity';
import { interestCategory, principalCategory } from '@/lib/loans';
import {
  incomeCategory,
  isBorrowed,
  isMyName,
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
import type { Statement, StatementLine } from '@/lib/statement';
import type { Account, Loan, Transaction } from '@/lib/types';

/**
 * A statement against the ledger: which of its lines are written down already,
 * which are not, and what a new one is — spending, income, or money that only
 * moved between my accounts. Every line answers to one row at most and every
 * row to one line, so the same coffee twice a day stays two. Pure: the caller
 * supplies the ledger and writes what comes out.
 */

export type PlanContext = MoveContext & {
  history: Transaction[];
  accounts: Account[];
  loans?: readonly Loan[];
  /** My own name, as the bank prints it. */
  me?: string;
};

type Edit = [id: string, patch: Partial<Transaction>];

export type PlanItem = {
  line: StatementLine;
  /** `known`: in the ledger. `void`: a charge and its 취소, neither recorded. */
  kind: 'new' | 'known' | 'void';
  /** New: its own row, then the other side of a transfer. */
  rows: Transaction[];
  /** What it puts right on rows that are there: an amount, an account, a lone side of a transfer. */
  edits: Edit[];
  remove: string[];
  fixes?: 'amount' | 'account';
  /** Known: the row it is. */
  tx?: Transaction;
  /** The account of mine on the other side. */
  other?: Account;
};

export type StatementPlan = {
  account: Account;
  items: PlanItem[];
  /** Rows on the account, inside the statement's days, that it does not have. */
  only: Transaction[];
  /** What the bank says is left after the last line, and the live rows that came after it. */
  closing?: { balance: number; later: number };
  /** Rows after this instant move a balance; what is older was in it when it was confirmed. */
  since: ReadonlyMap<string, number>;
};

const DAY = 86_400_000;
const MINUTE = 60_000;
/** A 정기결제 posted on its day, a card bill, a hand-typed date: this many days from the bank's. */
const NEAR_DAYS = 5;
/** A 취소 comes back up to this long after the charge. */
const VOID_DAYS = 60;
const LOAN_TOLERANCE = 0.1;
const LOAN_WORDS = /대출|원리금|캐피탈|할부금|상환/;
const CANCEL_WORDS = /취소|환불|반환/;
const CASH_WORDS = /ATM|현금\s?(?:인출|출금|지급)|CD\s?(?:출금|지급|공동망)/i;
/** Rows the app wrote itself on their day. */
const POSTED = /^(?:recur|loan|cardpay|loc|payroll)-/;

/** One thing that happened, as the ledger has it: a row, or the pieces of one. */
type Unit = {
  rows: Transaction[];
  acc: string;
  amount: number;
  at: number;
  day: number;
  name: string;
  posted: boolean;
  /** Its time came from a notice, to the minute. */
  exact: boolean;
  taken: boolean;
};

const dayNumber = (ms: number) => {
  const d = new Date(ms);
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
};

function unitsOf(history: readonly Transaction[], from: number, to: number): Unit[] {
  const units = new Map<string, Unit>();
  for (const t of history) {
    if (t.cat === 'adjust' || isSettleGap(t) || !t.acc) continue;
    const at = Date.parse(t.date);
    if (!(at >= from && at <= to)) continue;
    // A split row's pieces, and a loan payment's interest and principal, left the bank as one sum.
    const base = t.id.replace(/(?:-s[0-9a-z]{7,})+$/, '');
    const key = `${t.acc}|${base.startsWith('loan-') ? base.replace(/-p$/, '') : base}`;
    const u = units.get(key);
    if (u) {
      u.rows.push(t);
      u.amount += t.amount;
      continue;
    }
    units.set(key, {
      rows: [t],
      acc: t.acc,
      amount: t.amount,
      at,
      day: dayNumber(at),
      name: t.merchant,
      posted: POSTED.test(t.id),
      exact: t.source === 'notification',
      taken: false,
    });
  }
  return [...units.values()];
}

function byAmountOf(units: readonly Unit[]): Map<number, Unit[]> {
  const map = new Map<number, Unit[]>();
  for (const u of units) {
    const list = map.get(u.amount);
    if (list) list.push(u);
    else map.set(u.amount, [u]);
  }
  return map;
}

const alikeName = (a: string, b: string) => sameMerchant(a, b) || sameBrand(a, b);

/** The one of `accounts` whose rows the statement repeats: two at least, and twice any other's. */
function accountByRows(
  lines: readonly StatementLine[],
  accounts: readonly Account[],
  history: readonly Transaction[],
): Account | undefined {
  const keyOf = (date: string, amount: number) =>
    `${dayNumber(Date.parse(date))}:${Math.round(amount)}`;
  const lineKeys = new Set(lines.map((l) => keyOf(l.date, l.amount)));
  const hits = new Map(accounts.map((a) => [a.id, new Set<string>()]));
  for (const t of history) {
    const key = keyOf(t.date, t.amount);
    if (lineKeys.has(key)) hits.get(t.acc)?.add(key);
  }
  const [best, second] = [...hits].sort((a, b) => b[1].size - a[1].size);
  if (!best || best[1].size < 2 || best[1].size < 2 * (second?.[1].size ?? 0)) return undefined;
  return accounts.find((a) => a.id === best[0]);
}

/** The account a statement is about: by its number, the only one at that company, or its rows. */
export function statementAccount(
  st: Pick<Statement, 'kind' | 'issuer' | 'number'> & { lines?: readonly StatementLine[] },
  accounts: readonly Account[],
  history: readonly Transaction[] = [],
): Account | undefined {
  const pool = accounts.filter((a) => a.type === (st.kind === 'card' ? 'card' : 'bank'));
  const words = st.issuer ? issuerKeywords(st.issuer) : [];
  const there = pool.filter((a) =>
    words.some((w) => (a.bank ?? '').includes(w) || (a.name ?? '').includes(w)),
  );
  const number = st.number;
  if (number) {
    const hits = (there.length > 0 ? there : pool).filter((a) =>
      [a.last4, ...(a.cards ?? []).map((c) => c.last4)].some((n) => !!n && tailMatch(n, number)),
    );
    if (hits.length === 1) return hits[0];
  }
  if (there.length === 1) return there[0];
  if (!st.issuer && pool.length === 1) return pool[0];
  return accountByRows(st.lines ?? [], there.length > 0 ? there : pool, history);
}

export function planStatement(
  st: Statement,
  account: Account,
  ctx: PlanContext,
  now: Date = new Date(),
): StatementPlan {
  const { lines } = st;
  const scope = account.scope;
  const at = lines.map((l) => Date.parse(l.date));
  const days = at.map(dayNumber);
  const first = at[0];
  const last = at[at.length - 1];
  const units = unitsOf(ctx.history, first - (VOID_DAYS + 1) * DAY, last + (NEAR_DAYS + 1) * DAY);
  const here = units.filter((u) => u.acc === account.id);
  const elsewhere = byAmountOf(units.filter((u) => u.acc !== account.id));
  const items: Array<PlanItem | undefined> = lines.map(() => undefined);
  const open = () => lines.filter((_, i) => !items[i]);

  const know = (i: number, u: Unit, more: Partial<PlanItem> = {}) => {
    u.taken = true;
    items[i] = {
      line: lines[i],
      kind: 'known',
      rows: [],
      edits: [],
      remove: [],
      tx: u.rows[0],
      ...more,
    };
  };

  // ── The same sum on this account ──────────────────────────────────────────
  const byAmount = byAmountOf(here);
  type Test = (i: number, u: Unit) => boolean;
  const near = (i: number, u: Unit) => Math.abs(days[i] - u.day);
  const alike = (i: number, u: Unit) => alikeName(lines[i].name, u.name);
  /** Both sides know the minute, and it is not the same one. */
  const apart = (i: number, u: Unit) =>
    lines[i].timed && u.exact && Math.abs(at[i] - u.at) > 180 * MINUTE;
  const tests: Test[] = [
    (i, u) => lines[i].timed && Math.abs(at[i] - u.at) <= 10 * MINUTE,
    (i, u) => near(i, u) === 0 && alike(i, u),
    (i, u) => near(i, u) === 0 && !apart(i, u),
    (i, u) => near(i, u) <= 1 && !apart(i, u),
    (i, u) => near(i, u) <= NEAR_DAYS && (u.posted || (alike(i, u) && !apart(i, u))),
  ];
  for (const test of tests) {
    for (const l of open()) {
      const best = (byAmount.get(l.amount) ?? [])
        .filter((u) => !u.taken && test(l.n, u))
        .sort((a, b) => Math.abs(a.at - at[l.n]) - Math.abs(b.at - at[l.n]))[0];
      if (best) know(l.n, best);
    }
  }

  // ── A row the app posted, or converted from dollars, that the bank charged otherwise ──
  const cards = ctx.accounts.filter((a) => a.type === 'card');
  /** The card of mine a bank line pays the bill of: "신한카드", never "신한체크". */
  const cardPaid = (l: StatementLine): Account | undefined => {
    if (l.amount >= 0 || /체크/.test(l.name)) return undefined;
    const issuer = issuerOf(l.name, 'card');
    if (!issuer) return undefined;
    const words = issuerKeywords(issuer);
    const hits = cards.filter((a) => words.some((w) => `${a.bank} ${a.name}`.includes(w)));
    const mine = hits.filter((a) => a.billingAccountId === account.id || a.scope === scope);
    return mine.length === 1 ? mine[0] : hits.length === 1 ? hits[0] : undefined;
  };
  const loanNames = new Map((ctx.loans ?? []).map((l) => [l.id, `${l.name} ${l.lender ?? ''}`]));
  const sameThing = (l: StatementLine, u: Unit): boolean => {
    const row = u.rows[0];
    const off = Math.abs(Math.abs(l.amount) - Math.abs(u.amount));
    if (row.id.startsWith('cardpay-')) return cardPaid(l)?.id === row.transferTo;
    if (row.id.startsWith('loan-')) {
      if (off > Math.max(1_000, Math.abs(u.amount) * LOAN_TOLERANCE)) return false;
      const names = [...loanNames].find(([id]) => row.id.includes(id))?.[1] ?? '';
      return (
        LOAN_WORDS.test(`${l.name} ${l.note}`) ||
        names.split(' ').some((w) => w.length > 1 && sameMerchant(w, l.name))
      );
    }
    if (row.transferPairId || u.rows.length > 1) return false;
    if (!u.posted && !row.fxCurrency) return false;
    const money = { krw: u.amount, fxAmount: row.fxAmount, fxCurrency: row.fxCurrency };
    if (!postedAmountMatches({ ...money, variable: isVariableBill(row) }, { krw: l.amount })) {
      return false;
    }
    return sameCharge(row, { merchant: l.name, cat: resolveCategory(l.name, scope, ctx) });
  };
  for (const u of here) {
    if (u.taken || (!u.posted && !u.rows[0].fxCurrency)) continue;
    const hit = open()
      .filter(
        (l) =>
          Math.sign(l.amount) === Math.sign(u.amount) &&
          near(l.n, u) <= NEAR_DAYS &&
          sameThing(l, u),
      )
      .sort((a, b) => near(a.n, u) - near(b.n, u))[0];
    if (!hit) continue;
    const { edits, remove } = repriced(u, hit.amount);
    know(hit.n, u, { edits, remove, fixes: 'amount' });
  }

  // ── A charge and its 취소 ─────────────────────────────────────────────────
  const cancels = (l: StatementLine) =>
    l.amount > 0 && (st.kind === 'card' || CANCEL_WORDS.test(`${l.name} ${l.note}`));
  const bareName = (s: string) => s.replace(CANCEL_WORDS, '');
  const voided = (l: StatementLine): PlanItem => ({
    line: l,
    kind: 'void',
    rows: [],
    edits: [],
    remove: [],
  });
  for (const l of open()) {
    if (!cancels(l)) continue;
    const charge = open()
      .filter(
        (c) =>
          c.amount === -l.amount &&
          c.n < l.n + (l.timed ? 0 : lines.length) &&
          Math.abs(days[l.n] - days[c.n]) <= VOID_DAYS &&
          alikeName(bareName(l.name), c.name),
      )
      .sort((a, b) => b.n - a.n)[0];
    if (!charge) continue;
    items[l.n] = voided(l);
    items[charge.n] = voided(charge);
  }

  // ── Written down, on another account ──────────────────────────────────────
  for (const l of open()) {
    const u = (elsewhere.get(l.amount) ?? [])
      .filter((x) => {
        const row = x.rows[0];
        if (x.taken || x.posted) return false;
        if (x.rows.length > 1 || row.transferPairId || isTransferCategory(row.cat)) return false;
        const its = ctx.accounts.find((a) => a.id === x.acc);
        if (its?.scope !== scope || its.type === 'receivable' || its.type === 'investment') {
          return false;
        }
        return near(l.n, x) <= 1 && !apart(l.n, x) && alike(l.n, x);
      })
      .sort((a, b) => Math.abs(a.at - at[l.n]) - Math.abs(b.at - at[l.n]))[0];
    if (u) {
      know(l.n, u, {
        edits: [[u.rows[0].id, { acc: account.id }]],
        fixes: 'account',
        other: ctx.accounts.find((a) => a.id === u.acc),
      });
    }
  }

  // ── New ───────────────────────────────────────────────────────────────────
  let accounts = ctx.accounts;
  // Most shops never were: their lines need no look through the whole ledger.
  const nameKey = (name: string) => name.trim().toLowerCase();
  const everReimbursed = new Set(
    ctx.history.filter((t) => t.reimburse !== undefined).map((t) => nameKey(t.merchant)),
  );
  const stamp = now.getTime().toString(36);
  for (const l of open()) items[l.n] = newItem(l);

  function newItem(l: StatementLine): PlanItem {
    const words = `${l.name} ${l.note}`;
    const seq = `${stamp}-${l.n}`;
    const row = (cat: string): Transaction => ({
      id: `st-${seq}`,
      date: l.date,
      amount: l.amount,
      cat,
      merchant: l.name,
      acc: account.id,
      scope,
      ...(st.kind === 'bank' ? { noticeSender: 'bank' as const } : {}),
      ...(l.installment && l.amount < 0 ? { installment: { months: l.installment } } : {}),
    });
    const fresh = (rows: Transaction[], more: Partial<PlanItem> = {}): PlanItem => ({
      line: l,
      kind: 'new',
      rows,
      edits: [],
      remove: [],
      ...more,
    });
    const transfer = (to: Account, memo?: string): PlanItem => {
      const own = { ...row(moveCategory(scope)), ...(memo ? { memo } : {}) };
      const theirs: Transaction = {
        ...own,
        id: `${own.id}-x`,
        amount: -l.amount,
        acc: to.id,
        scope: to.scope,
      };
      const [a, b] =
        l.amount < 0
          ? pairAsTransfer(own, theirs, account, to, seq)
          : pairAsTransfer(theirs, own, to, account, seq);
      return fresh(l.amount < 0 ? [a, b] : [b, a], { other: to });
    };

    if (st.kind === 'bank') {
      const paid = cardPaid(l);
      if (paid) return transfer(paid);
      // A card company paying *in* is a shop's 정산, not my card.
      const mine = myAccountsNamed(l.name, account, accounts).filter((a) => a.type !== 'card');
      const own = mine.length > 0 || isMyName(l.name, ctx.me);
      // Its other side, recorded alone by the other bank's notice or statement.
      const twin = (elsewhere.get(-l.amount) ?? [])
        .filter((u) => {
          const t = u.rows[0];
          if (u.taken || u.rows.length > 1 || u.posted || t.transferPairId || t.reimburse)
            return false;
          if (near(l.n, u) > 1 || apart(l.n, u)) return false;
          const its = accounts.find((a) => a.id === u.acc);
          if (!its || its.type === 'receivable') return false;
          if (mine.length > 0 && !mine.includes(its)) return false;
          const says =
            isMyName(t.merchant, ctx.me) || myAccountsNamed(t.merchant, its, [account]).length > 0;
          return own ? says || isTransferCategory(t.cat) || mine.length > 0 : says;
        })
        .sort((a, b) => Math.abs(a.at - at[l.n]) - Math.abs(b.at - at[l.n]))[0];
      const twinAcc = twin && accounts.find((a) => a.id === twin.acc);
      if (twin && twinAcc) {
        twin.taken = true;
        const [a, b] =
          l.amount < 0
            ? pairAsTransfer(row(''), twin.rows[0], account, twinAcc, seq)
            : pairAsTransfer(twin.rows[0], row(''), twinAcc, account, seq);
        const [ownLeg, their] = l.amount < 0 ? [a, b] : [b, a];
        const { cat, merchant, transferPairId, transferTo, transferCrossMode } = their;
        return fresh([ownLeg], {
          other: twinAcc,
          edits: [[their.id, { cat, merchant, transferPairId, transferTo, transferCrossMode }]],
        });
      }
      if (own) return mine.length === 1 ? transfer(mine[0]) : fresh([row(moveCategory(scope))]);
      if (l.amount < 0 && CASH_WORDS.test(words)) {
        const cash = accounts.filter((a) => a.type === 'cash' && a.scope === scope);
        if (cash.length === 1) return transfer(cash[0]);
      }
      const friend = l.amount > 0 ? owedBy(l.name, l.amount, scope, accounts) : undefined;
      if (friend) {
        accounts = accounts.map((a) =>
          a.id === friend.id ? { ...a, balance: a.balance - l.amount } : a,
        );
        return transfer(friend, '빌려준 돈 상환');
      }
    }

    if (l.amount < 0) {
      let cat = resolveCategory(l.name, scope, ctx);
      if (cat === fallbackCategory(scope, 'expense') && LOAN_WORDS.test(words)) {
        cat = /원금|상환/.test(words) ? principalCategory(scope) : interestCategory(scope);
      }
      const t = row(cat);
      if (
        everReimbursed.has(nameKey(t.merchant)) &&
        canReimburse(t, accounts) &&
        usuallyReimbursed(t.merchant, ctx.history)
      ) {
        Object.assign(t, toBusinessPatch(t, ctx.history, ctx.rules));
      }
      return fresh([t]);
    }
    if (cancels(l)) {
      // The charge it gives back is in the ledger, or in this file as one that is.
      const name = bareName(l.name);
      const charge = here.find(
        (u) =>
          u.amount <= -l.amount &&
          u.day <= days[l.n] &&
          days[l.n] - u.day <= VOID_DAYS &&
          isExpense(u.rows[0]) &&
          alikeName(name, u.name),
      );
      if (!charge && st.kind === 'card' && CANCEL_WORDS.test(l.note)) return voided(l);
      const cat = charge?.rows[0].cat;
      if (cat && scope === 'personal' && isPersonalSpending(cat)) return fresh([row(cat)]);
      if (scope === 'personal') {
        const known = refundedCategory(
          { merchant: name, amount: l.amount, date: l.date },
          ctx.history,
        );
        if (known) return fresh([row(known)]);
      }
      return fresh([row(incomeCategory(l.name, `${l.note} 환급`, scope, ctx))]);
    }
    const cat = isBorrowed(words)
      ? moveCategory(scope)
      : incomeCategory(l.name, l.note, scope, ctx);
    return fresh([row(cat)]);
  }

  // ── What only the ledger has ──────────────────────────────────────────────
  const timed = lines[lines.length - 1].timed;
  const isLater = (u: Unit) => (timed ? u.at > last : u.day >= days[days.length - 1]);
  const live = (rows: readonly Transaction[]) =>
    rows.reduce((s, t) => s + (isHistoryOnly(t) ? 0 : t.amount), 0);
  const left = here.filter((u) => !u.taken);
  const only = left
    .filter((u) => !isLater(u) && (lines[0].timed ? u.at >= first : u.day > days[0]))
    // A usage list never shows the bill being paid.
    .filter((u) => st.kind === 'bank' || !isTransferCategory(u.rows[0].cat))
    .flatMap((u) => u.rows);
  let later = 0;
  if (st.closing !== undefined) {
    for (const t of ctx.history) {
      // A 잔액 보정 says nothing about what came after the last line.
      if (t.acc !== account.id || isHistoryOnly(t) || t.cat === 'adjust') continue;
      // Beyond the days the lines were matched in, every row came after.
      const ms = Date.parse(t.date);
      if (ms > last + (NEAR_DAYS + 1) * DAY) later += t.amount;
    }
    later += live(left.filter(isLater).flatMap((u) => u.rows));
  }

  return {
    account,
    items: items as PlanItem[],
    only: only.sort((a, b) => b.date.localeCompare(a.date)),
    closing:
      st.closing === undefined || Date.parse(account.checkedAt ?? '') > last + DAY
        ? undefined
        : { balance: st.closing, later },
    since: balanceSince(ctx.accounts, ctx.history),
  };
}

/** Bring a posted row to what the bank charged: a loan's interest as posted, the rest principal. */
function repriced(u: Unit, amount: number): { edits: Edit[]; remove: string[] } {
  const row = u.rows.find((t) => !t.id.endsWith('-p')) ?? u.rows[0];
  const principal = u.rows.find((t) => t !== row && t.id.endsWith('-p'));
  if (!principal) return { edits: [[row.id, { amount }]], remove: [] };
  const part = Math.min(-row.amount, -amount);
  const rest = -amount - part;
  const edits: Edit[] = part === -row.amount ? [] : [[row.id, { amount: -part }]];
  if (rest <= 0) return { edits, remove: [principal.id] };
  return { edits: [...edits, [principal.id, { amount: -rest }]], remove: [] };
}

/**
 * For each account the instant its balance has been followed from: when it was
 * last confirmed, else its first row that moved it. An older line was already
 * in the figure typed in, so writing it down must not move it again.
 */
function balanceSince(
  accounts: readonly Account[],
  history: readonly Transaction[],
): Map<string, number> {
  const firstLive = new Map<string, number>();
  for (const t of history) {
    if (isHistoryOnly(t)) continue;
    const ms = Date.parse(t.date);
    const prev = firstLive.get(t.acc);
    if (prev === undefined || ms < prev) firstLive.set(t.acc, ms);
  }
  return new Map(
    accounts.map((a) => {
      const checked = Date.parse(a.checkedAt ?? '');
      if (checked > 0) return [a.id, checked];
      // What a friend owes goes down with every repayment.
      if (a.type === 'receivable') return [a.id, 0];
      return [a.id, firstLive.get(a.id) ?? Number.POSITIVE_INFINITY];
    }),
  );
}

export type Choices = {
  /** Lines left out, by `line.n`. */
  skip: ReadonlySet<number>;
  /** Categories chosen by hand, by `line.n`. */
  cats: ReadonlyMap<number, string>;
  /** Rows of `only` to take out. */
  drop: ReadonlySet<string>;
  /** Bring the account to the bank's own balance. */
  balance: boolean;
};

export type StatementWrite = {
  add: Transaction[];
  edits: Edit[];
  remove: string[];
  /** What the account's balance becomes, and how much of it is a 잔액 보정. */
  balance: { from: number; to: number; correction: number };
  /** The bank's figure stands for the account up to here. */
  checkedAt?: string;
};

/**
 * What to write for a plan and the choices made on it. A new row moves the
 * balance only if the balance does not have it yet: with the bank's own figure
 * at hand that is told by the arithmetic, else by when the balance was last
 * confirmed.
 */
export function settleStatement(
  plan: StatementPlan,
  choices: Choices,
  history: readonly Transaction[],
  now: Date = new Date(),
): StatementWrite {
  const { account } = plan;
  const chosen = plan.items.filter(
    (it) => !choices.skip.has(it.line.n) && (it.kind === 'new' || it.fixes),
  );
  const edits = chosen.flatMap((it) => it.edits);
  const remove = [...chosen.flatMap((it) => it.remove), ...choices.drop];

  const byId = new Map(history.map((t) => [t.id, t]));
  let base = account.balance;
  const gone = new Set(remove);
  const now_ = new Map<string, Transaction>();
  for (const [id, patch] of edits) {
    const t = now_.get(id) ?? byId.get(id);
    if (t) now_.set(id, { ...t, ...patch });
  }
  for (const id of new Set([...gone, ...now_.keys()])) {
    const before = byId.get(id);
    if (!before || isHistoryOnly(before)) continue;
    if (before.acc === account.id) base -= before.amount;
    const after = gone.has(id) ? undefined : now_.get(id);
    if (after?.acc === account.id) base += after.amount;
  }

  const since = (acc: string) => plan.since.get(acc) ?? 0;
  const moves = (t: Transaction) => Date.parse(t.date) > since(t.acc);
  const own = chosen.filter((it) => it.kind === 'new').map((it) => it.rows[0]);
  let live = new Set(own.filter(moves).map((t) => t.id));
  const sum = (ids: ReadonlySet<string>) =>
    own.reduce((s, t) => s + (ids.has(t.id) ? t.amount : 0), 0);

  const target =
    choices.balance && plan.closing ? plan.closing.balance + plan.closing.later : undefined;
  if (target !== undefined) {
    // The newest rows that make up exactly what is missing are the ones it lacks.
    const missing = Math.round(target - base);
    let run = 0;
    for (let k = own.length; k >= 0; k--) {
      if (k < own.length) run += own[k].amount;
      if (Math.round(run) === missing) {
        live = new Set(own.slice(k).map((t) => t.id));
        break;
      }
    }
  }

  const history_ = (t: Transaction): Transaction => ({ ...t, id: `imp-${t.id}` });
  const add = chosen.flatMap((it) => {
    if (it.kind !== 'new') return [];
    const picked = choices.cats.get(it.line.n);
    return it.rows.map((t, i) => {
      const row = i === 0 && picked && !t.transferPairId ? { ...t, cat: picked } : t;
      return (i === 0 ? live.has(t.id) : moves(t)) ? row : history_(row);
    });
  });

  const reached = base + sum(live);
  const fix =
    target === undefined ? null : correctionRow({ ...account, balance: reached }, target, now);
  if (fix) add.push(fix);
  return {
    add: add.sort((a, b) => b.date.localeCompare(a.date)),
    edits,
    remove,
    balance: {
      from: account.balance,
      to: reached + (fix?.amount ?? 0),
      correction: fix?.amount ?? 0,
    },
    ...(target === undefined ? {} : { checkedAt: plan.items[plan.items.length - 1].line.date }),
  };
}

/** The days a statement covers, for a heading: ["2026-12-01", "2026-12-25"]. */
export const planDays = (plan: StatementPlan): [string, string] => [
  localDayKey(plan.items[0].line.date),
  localDayKey(plan.items[plan.items.length - 1].line.date),
];
