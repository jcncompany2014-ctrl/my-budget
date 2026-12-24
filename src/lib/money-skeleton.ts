import { isLocked, isSpendable } from '@/lib/account-kinds';
import {
  type BudgetLine,
  budgetLines,
  budgetTotal,
  budgetUsed,
  fixedOn,
  isThinMonth,
  monthBudgetLines,
  REST_KEY,
} from '@/lib/budgets';
import { dailyAllowance, fixedCosts } from '@/lib/daily-allowance';
import { localDayKey, parseLocalDay } from '@/lib/dates';
import { emergencyFund, floorMonths } from '@/lib/emergency';
import { flowOf } from '@/lib/flow';
import { fmtShort, pctOf } from '@/lib/format';
import {
  dayAgg,
  type LedgerIndex,
  ledgerIndex,
  monthAgg,
  monthKeyOffset,
} from '@/lib/ledger-index';
import { computeMonthlyPayment } from '@/lib/loans';
import type { NetWorthHistory } from '@/lib/net-worth-history';
import {
  isFriendReceivable,
  isOwnerLoanDebt,
  isOwnerLoanReceivable,
  ownerOwed,
} from '@/lib/owner-ledger';
import { pledgeKeyword } from '@/lib/pledge';
import type { Principles } from '@/lib/principles';
import { ageLabel, lentSince } from '@/lib/receivables';
import { chargeKRW, isActiveAt, monthlyKRW, occurrenceIn, runsInMonth } from '@/lib/recurring';
import { isDue } from '@/lib/reimburse';
import { monthRange, type SearchView } from '@/lib/search-view';
import type { Account, Budget, Loan, RecurringItem, Scope, Transaction } from '@/lib/types';

/**
 * 돈의 골격 — the user's own money rules, each measured against the ledger:
 * 비상금 · 자동 저축 · 투자 계좌 · 사업이 갚을 돈 · 빚 · 빌려준 돈 · 다짐, and the
 * month's money in and out. A figure that rests on a guess says so ('추정');
 * one that can't be computed shows '—' and why.
 *
 * Everything over rows comes from the cached ledger index plus one cached pass
 * (scanLedger), so a quote tick or a re-render costs no ledger scan.
 */

export type SkeletonTone = 'ok' | 'warn' | 'muted';

export type SkeletonRow = {
  id: 'emergency' | 'autosave' | 'invest' | 'owner' | 'debt' | 'receivable' | 'vow';
  label: string;
  value: string;
  sub?: string;
  /** ok: the rule holds · warn: it doesn't, or a number is off · muted: plain information. */
  tone: SkeletonTone;
  href: string;
  /** The figure rests on an estimate, not on recorded months. */
  estimate?: boolean;
  /** 0–1 toward the rule's goal, for the rules that have one: 비상금 (its floor), 자동 저축, 투자 계좌. */
  progress?: number;
  /** Open the search screen on these rows (presetSearch) before following `href`. */
  search?: Pick<SearchView, 'query' | 'datePreset' | 'dateFrom' | 'dateTo'>;
};

export type SkeletonFooter = {
  /** 'YYYY-MM' */
  ym: string;
  /** Money in, 대표 보수 included (isPersonalInflow). */
  inflow: number;
  expense: number;
  saving: number;
  /** Net worth now against the last value recorded last month; null when either is missing. */
  netChange: number | null;
};

export type Skeleton = { rows: SkeletonRow[]; footer: SkeletonFooter };

export type SkeletonInput = {
  /** Every row, both ledgers — the store's own array (the caches key on it). */
  tx: readonly Transaction[];
  /** Every account, both ledgers. */
  accounts: readonly Account[];
  recurring: readonly RecurringItem[];
  loans: readonly Loan[];
  /** What an investment account is worth now (computeNetWorth's accountValue). */
  investmentValueOf: (a: Account) => number;
  principles: Principles;
  today: Date;
  /** Budgets record — with the spending cap, the plan when no month was recorded well enough. */
  budgets?: Readonly<Record<string, Budget>>;
  netWorthHistory?: NetWorthHistory;
  /** Live USD→KRW for dollar-priced 정기결제. */
  usdKrw?: number | null;
};

const NORANUSAN = /노란\s*우산/;

const nf = new Intl.NumberFormat('ko-KR');

/** Won in 만, without the unit: 770,000 → '77', 10,000,000 → '1,000', 75,000 → '7.5'. */
export function inMan(won: number): string {
  const v = won / 10_000;
  if (Math.abs(v) >= 100) return nf.format(Math.round(v));
  return String(Math.round(v * 10) / 10 || 0);
}

const manPair = (a: number, b: number) => `${inMan(a)}/${inMan(b)}만`;

const pad2 = (n: number) => String(n).padStart(2, '0');

const toDay = (s: string | undefined): Date | null => {
  if (!s) return null;
  const d = /^\d{4}-\d{2}-\d{2}/.test(s) ? parseLocalDay(s.slice(0, 10)) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};

/* ─── The one pass over rows ─────────────────────────────────────────── */

export type LedgerScan = {
  /** 사업 대납 the business has not paid back (reimburse.isDue rows). */
  reimburseDue: number;
  /**
   * This month's personal payments at betting or crypto merchants (lib/pledge.ts),
   * with every shop keyword matched, the most frequent first.
   */
  vow: { count: number; amount: number; keywords: string[] };
  /** Today's personal spending per category, splits expanded. */
  todayByCat: Map<string, number>;
  /** This month's personal rows, in ledger order (rowsOfMonth(tx, 'personal', ym)). */
  monthRows: Transaction[];
  /** The first transfer into each account (ISO) — when money lent to a friend went out. */
  firstIn: Map<string, string>;
};

const scans = new WeakMap<readonly Transaction[], { day: string; scan: LedgerScan }>();

/**
 * What home needs from individual rows that the ledger index does not keep,
 * in a single pass. Cached per transactions array and day, like ledgerIndex.
 */
export function scanLedger(tx: readonly Transaction[], today: Date): LedgerScan {
  const day = localDayKey(today);
  const hit = scans.get(tx);
  if (hit && hit.day === day) return hit.scan;
  const ym = day.slice(0, 7);
  let reimburseDue = 0;
  let count = 0;
  let amount = 0;
  const keywords = new Map<string, number>();
  const todayByCat = new Map<string, number>();
  const monthRows: Transaction[] = [];
  const firstIn = new Map<string, string>();
  for (const t of tx) {
    if (isDue(t)) reimburseDue -= t.amount;
    // As receivables.ts dates a loan: transfers only, a 잔액 보정 is not lending.
    if (t.transferPairId && t.amount > 0) {
      const at = firstIn.get(t.acc);
      if (at === undefined || t.date < at) firstIn.set(t.acc, t.date);
    }
    if ((t.scope ?? 'personal') !== 'personal') continue;
    const key = localDayKey(t.date);
    if (key.slice(0, 7) !== ym) continue;
    monthRows.push(t);
    if (key === day) {
      for (const p of flowOf(t).parts) {
        todayByCat.set(p.cat, (todayByCat.get(p.cat) ?? 0) + p.amount);
      }
    }
    const kw = pledgeKeyword(t);
    if (kw) {
      count += 1;
      amount -= t.amount;
      keywords.set(kw, (keywords.get(kw) ?? 0) + 1);
    }
  }
  const scan: LedgerScan = {
    reimburseDue,
    // Most frequent first; equals in the order they were first seen.
    vow: {
      count,
      amount,
      keywords: [...keywords.entries()].sort((a, b) => b[1] - a[1]).map(([kw]) => kw),
    },
    todayByCat,
    monthRows,
    firstIn,
  };
  scans.set(tx, { day, scan });
  return scan;
}

/* ─── 이번 달 예산 (home) ─────────────────────────────────────────────── */

export type HomeBudget = {
  /** Today's personal spending, every category. */
  spentToday: number;
  /** Null without a personal budget. */
  budget: {
    /** Every line of the month (monthBudgetLines); the card shows the top few. */
    lines: BudgetLine[];
    used: number;
    limit: number;
    allowance: ReturnType<typeof dailyAllowance>;
    /** Days with a row of the days gone by, when too few to trust (isThinMonth). */
    thin: { recorded: number; elapsed: number } | null;
  } | null;
};

/**
 * The home budget card: this month's budget lines — the same ones 예산 and the
 * 돈 점검 show — and "오늘 쓸 수 있는 돈" from them. Today's share of the lines
 * is counted by the same rule as the month's, so what was used before today is
 * the month less today. From the ledger index and the shared row pass.
 */
export function homeBudget(input: {
  /** Every row, both ledgers — the store's own array (the caches key on it). */
  tx: readonly Transaction[];
  /** The personal budgets (budgetsFor(…, 'personal')). */
  budgets: Readonly<Record<string, Budget>>;
  /** Both ledgers' 정기결제. */
  recurring: readonly RecurringItem[];
  today: Date;
  usdKrw?: number | null;
}): HomeBudget {
  const { tx, budgets, recurring, today, usdKrw } = input;
  const idx = ledgerIndex(tx);
  const day = localDayKey(today);
  const spentToday = Math.max(0, dayAgg(idx, 'personal', day).expense);
  if (Object.keys(budgets).length === 0) return { spentToday, budget: null };
  const ym = day.slice(0, 7);
  const scan = scanLedger(tx, today);
  const month = monthAgg(idx, 'personal', ym);
  const { lines, fixed } = monthBudgetLines({
    budgets,
    scope: 'personal',
    ym,
    byCat: month.byCat,
    rows: scan.monthRows,
    items: recurring,
    usdKrw,
  });
  if (lines.length === 0) return { spentToday, budget: null };
  const used = budgetUsed(lines);
  const limit = budgetTotal(lines);
  const usedToday = budgetUsed(
    budgetLines(budgets, scan.todayByCat, 'personal', fixedOn(fixed, day)),
  );
  const own = new Set(lines.filter((l) => l.key !== REST_KEY).map((l) => l.key));
  const costs = fixedCosts({ items: recurring, own, paid: fixed.paid, today, usdKrw });
  const allowance = dailyAllowance({
    budgetTotal: limit,
    spentBeforeToday: used - usedToday,
    spentToday: usedToday,
    reserved: costs.reserved,
    chargedToday: costs.chargedToday,
    now: today,
  });
  const elapsed = today.getDate();
  return {
    spentToday,
    budget: {
      lines,
      used,
      limit,
      allowance,
      thin: isThinMonth(month.days, elapsed) ? { recorded: month.days, elapsed } : null,
    },
  };
}

/* ─── Rows ───────────────────────────────────────────────────────────── */

type Ctx = {
  input: SkeletonInput;
  idx: LedgerIndex;
  scan: LedgerScan;
  personal: Account[];
  byId: Map<string, Account>;
  /** The account a 정기결제 leaves: its own, else its ledger's main one (as the generator posts). */
  sourceOf: (r: RecurringItem) => Account | undefined;
  startOfToday: Date;
};

/** A 정기결제 that moves money into savings: 적금 · 청약 · 공제 (locked), a personal investment account, 노란우산. */
function isAutoSaving(r: RecurringItem, ctx: Ctx): boolean {
  if (!r.toAcc) return false;
  const to = ctx.byId.get(r.toAcc);
  if (NORANUSAN.test(`${r.name} ${to?.name ?? ''} ${to?.bank ?? ''}`)) return true;
  if (!to) return false;
  if (isLocked(to, ctx.input.recurring)) return true;
  return r.scope === 'personal' && to.type === 'investment';
}

/**
 * Months of spending the money I can spend today would last — the same
 * figure the 돈 점검 shows (lib/emergency.ts), with fixed commitments on top.
 */
function emergencyRow(ctx: Ctx): SkeletonRow {
  const { principles, recurring, loans, budgets, today, usdKrw } = ctx.input;
  const base = { id: 'emergency', label: '비상금', href: '/wallet' } as const;
  const fund = emergencyFund({
    idx: ctx.idx,
    accounts: ctx.input.accounts,
    recurring,
    budgets: budgets ?? {},
    principles,
    today,
  });
  if (fund.accounts === 0) {
    return { ...base, value: '—', sub: '바로 쓸 계좌가 없어요', tone: 'muted' };
  }
  const { spendable, monthly, months } = fund;
  const { floor, target } = principles.emergency;
  const parts = [`목표 ${floor} → ${target}개월`, `바로 쓸 돈 ${fmtShort(spendable)}`];
  if (monthly === null || months === null) {
    parts.push('한 달 지출 기록·예산 없음');
    return { ...base, value: '—', sub: parts.join(' · '), tone: 'muted' };
  }

  // Fixed commitments on top: savings transfers out of this cash, and loan
  // instalments unless the recorded months already carry them as spending.
  let saving = 0;
  for (const r of recurring) {
    if ((r.mode ?? 'post') === 'none' || !isActiveAt(r, today) || !isAutoSaving(r, ctx)) continue;
    const from = ctx.sourceOf(r);
    if (from && from.scope === 'personal' && isSpendable(from, recurring)) {
      saving += monthlyKRW(r, usdKrw);
    }
  }
  let loanPay = 0;
  const loansRecorded = fund.measured.some((ym) => {
    const byCat = monthAgg(ctx.idx, 'personal', ym).byCat;
    return (byCat.get('loan_payment') ?? 0) + (byCat.get('loan_principal') ?? 0) > 0;
  });
  if (!loansRecorded) {
    for (const l of loans) {
      if (l.scope !== 'personal' || !(l.remaining > 0) || isOwnerLoanDebt(l)) continue;
      loanPay += l.monthlyPayment ?? computeMonthlyPayment(l.principal, l.rate, l.termMonths);
    }
  }

  if (saving + loanPay > 0) {
    const withFixed = floorMonths(spendable / (monthly + saving + loanPay));
    // Named for what is added on top of a month's spending.
    const added = saving > 0 && loanPay > 0 ? '저축·대출' : saving > 0 ? '저축 이체' : '대출';
    if (withFixed !== months) parts.push(`${added} 포함 ${withFixed.toFixed(1)}개월`);
  }
  if (fund.estimated) parts.push(`월 ${fmtShort(monthly)} 추정`);
  return {
    ...base,
    value: `${months.toFixed(1)}개월치`,
    sub: parts.join(' · '),
    tone: months < floor ? 'warn' : months >= target ? 'ok' : 'muted',
    // Toward the floor first; once that holds, toward the target.
    progress: share(months, months < floor ? floor : target),
    ...(fund.estimated ? { estimate: true } : {}),
  };
}

/** `have` of `goal`, kept inside 0–1 for a bar. */
const share = (have: number, goal: number) =>
  goal > 0 ? Math.max(0, Math.min(1, have / goal)) : 0;

/** This month's automatic savings: expected against what has been posted. */
function autoSavingRow(ctx: Ctx): SkeletonRow {
  const { recurring, today, usdKrw } = ctx.input;
  const base = { id: 'autosave', label: '자동 저축', href: '/settings/recurring' } as const;
  const y = today.getFullYear();
  const m = today.getMonth();
  let expected = 0;
  let posted = 0;
  let pending: Date | null = null;
  for (const r of recurring) {
    if ((r.mode ?? 'post') === 'none' || !runsInMonth(r, m) || !isAutoSaving(r, ctx)) continue;
    const occ = occurrenceIn(r.day, y, m);
    if (!isActiveAt(r, occ)) continue;
    const amt = chargeKRW(r, usdKrw);
    expected += amt;
    if (r.postedThrough && Date.parse(r.postedThrough) >= occ.getTime()) posted += amt;
    else if (!pending || occ < pending) pending = occ;
  }
  if (expected <= 0) return { ...base, value: '—', sub: '정기 저축이 없어요', tone: 'muted' };
  const head = `${m + 1}월 ${manPair(posted, expected)}`;
  const progress = share(posted, expected);
  if (!pending) return { ...base, value: `${head} ✓`, tone: 'ok', progress };
  const late = pending < ctx.startOfToday;
  return {
    ...base,
    value: `${head} · ${pending.getDate()}일 ${late ? '미반영' : '예정'}`,
    tone: late ? 'warn' : 'muted',
    progress,
  };
}

/** Personal investment accounts against the 투자 계좌 target. */
function investRow(ctx: Ctx): SkeletonRow {
  const { investmentValueOf, principles } = ctx.input;
  const base = { id: 'invest', label: '투자 계좌', href: '/wallet' } as const;
  const all = ctx.personal.filter((a) => a.type === 'investment');
  if (all.length === 0) {
    return { ...base, value: '—', sub: '투자 계좌가 없어요', tone: 'muted' };
  }
  // An account with a target of its own is measured against that one, on 자산.
  const following = all.filter((a) => !a.target);
  const accounts = following.length > 0 ? following : all;
  const value = accounts.reduce((s, a) => s + investmentValueOf(a), 0);
  const target = principles.investTarget;
  if (!(target > 0)) return { ...base, value: fmtShort(value), tone: 'muted' };
  const pct = pctOf(value, target);
  return {
    ...base,
    value: `${manPair(value, target)} · ${pct}%`,
    tone: value >= target ? 'ok' : 'muted',
    progress: share(value, target),
  };
}

/** What the business owes me: 대납 not paid back, and money lent to it. */
function ownerRow(ctx: Ctx): SkeletonRow | null {
  const { accounts, today } = ctx.input;
  // ownerOwed's own definition of the loans; the 대납 part comes from the shared pass.
  const lent = ownerOwed([], accounts).loans;
  const due = ctx.scan.reimburseDue;
  const total = lent + due;
  if (total === 0) return null;
  const parts: string[] = [];
  if (due !== 0) parts.push(`${due > 0 ? '대납' : '더 받은 정산'} ${fmtShort(Math.abs(due))}`);
  if (lent > 0) {
    // The earliest repayment date promised, if any: still ahead, or gone by.
    const promised = accounts
      .filter((a) => isOwnerLoanReceivable(a) && a.balance > 0 && a.promisedAt)
      .map((a) => (a.promisedAt as string).slice(0, 10))
      .sort()[0];
    const when = !promised
      ? ''
      : promised < localDayKey(today)
        ? ' · 약속일 지남'
        : ` · ${Number(promised.slice(5, 7))}/${Number(promised.slice(8, 10))} 약속`;
    parts.push(`대여금 ${fmtShort(lent)}${when}`);
  }
  return {
    id: 'owner',
    label: total > 0 ? '사업이 갚을 돈' : '사업에 돌려줄 돈',
    value: fmtShort(Math.abs(total)),
    sub: parts.join(' · '),
    tone: 'muted',
    href: '/reimburse',
  };
}

const payoffMonth = (l: Loan): string | null => {
  let d = toDay(l.dueDate);
  if (!d) {
    const start = toDay(l.startDate);
    if (start && l.termMonths > 0)
      d = new Date(start.getFullYear(), start.getMonth() + l.termMonths, 1);
  }
  return d ? `${d.getFullYear()}.${pad2(d.getMonth() + 1)}` : null;
};

/** Personal loans: what is left and when it is paid off. */
function debtRow(ctx: Ctx): SkeletonRow | null {
  const loans = ctx.input.loans
    .filter((l) => l.scope === 'personal' && l.remaining > 0 && !isOwnerLoanDebt(l))
    .sort((a, b) => b.remaining - a.remaining);
  if (loans.length === 0) return null;
  const total = loans.reduce((s, l) => s + l.remaining, 0);
  const first = loans[0];
  const payoff = payoffMonth(first);
  const sub =
    `${first.name}${payoff ? ` · ${payoff} 완납` : ''}` +
    (loans.length > 1 ? ` · 외 ${loans.length - 1}건` : '');
  return {
    id: 'debt',
    label: '빚',
    value: fmtShort(total),
    sub,
    tone: 'muted',
    href: '/settings/loans',
  };
}

/**
 * Money lent to friends: how much, to how many, and how long the oldest has
 * been out — dated as /receivables dates it (lentAt, else the first transfer in).
 */
function receivableRow(ctx: Ctx): SkeletonRow | null {
  const { today } = ctx.input;
  const lent = ctx.personal.filter((a) => isFriendReceivable(a) && a.balance > 0);
  if (lent.length === 0) return null;
  const total = lent.reduce((s, a) => s + a.balance, 0);
  const parts: string[] = [];
  let oldest: string | null = null;
  for (const a of lent) {
    const since = lentSince(a, ctx.scan.firstIn.get(a.id));
    if (since && (oldest === null || since < oldest)) oldest = since;
  }
  const age = oldest ? ageLabel(oldest, today) : null;
  if (age) parts.push(`가장 오래된 돈 ${age}`);
  const todayKey = localDayKey(today);
  const overdue = lent.filter((a) => a.promisedAt && a.promisedAt.slice(0, 10) < todayKey).length;
  if (overdue > 0) parts.push(`약속일 지남 ${overdue}명`);
  return {
    id: 'receivable',
    // Friends only — 자산's 받을 돈 also holds what the business owes.
    label: '빌려준 돈',
    value: `${fmtShort(total)} · ${lent.length}명`,
    ...(parts.length > 0 ? { sub: parts.join(' · ') } : {}),
    tone: 'muted',
    href: '/receivables',
  };
}

/** 베팅 · 코인 this month — shown only when there was any; it opens the search on all of them. */
function vowRow(ctx: Ctx): SkeletonRow | null {
  const { count, amount, keywords } = ctx.scan.vow;
  if (count < 1 || keywords.length === 0) return null;
  return {
    id: 'vow',
    label: '다짐',
    value: `${count}건 · ${fmtShort(amount)}`,
    sub: '이번 달 베팅 · 코인',
    tone: 'muted',
    href: '/search',
    // '|': the search finds a row with any of the keywords.
    search: { query: keywords.join('|'), ...monthRange(0, ctx.input.today) },
  };
}

/** Net worth now (the latest value recorded this month) against the last one recorded last month. */
function netChange(history: NetWorthHistory | undefined, today: Date): number | null {
  const series = history?.personal;
  if (!series) return null;
  const ym = monthKeyOffset(0, today);
  const prevFirst = `${monthKeyOffset(-1, today)}-01`;
  const first = `${ym}-01`;
  let prevDay = '';
  let prev = 0;
  let curDay = '';
  let cur = 0;
  for (const [day, v] of Object.entries(series)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (day >= prevFirst && day < first) {
      if (day > prevDay) {
        prevDay = day;
        prev = v;
      }
    } else if (day.startsWith(ym) && day > curDay) {
      curDay = day;
      cur = v;
    }
  }
  return prevDay && curDay ? cur - prev : null;
}

export function computeSkeleton(input: SkeletonInput): Skeleton {
  const { tx, accounts, today } = input;
  const idx = ledgerIndex(tx);
  const scan = scanLedger(tx, today);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const main = (scope: Scope) =>
    accounts.find((a) => a.scope === scope && a.main) ?? accounts.find((a) => a.scope === scope);
  const ctx: Ctx = {
    input,
    idx,
    scan,
    personal: accounts.filter((a) => (a.scope ?? 'personal') === 'personal'),
    byId,
    sourceOf: (r) => (r.acc ? byId.get(r.acc) : undefined) ?? main(r.scope),
    startOfToday: new Date(today.getFullYear(), today.getMonth(), today.getDate()),
  };

  const rows: SkeletonRow[] = [emergencyRow(ctx), autoSavingRow(ctx), investRow(ctx)];
  for (const row of [ownerRow(ctx), debtRow(ctx), receivableRow(ctx), vowRow(ctx)]) {
    if (row) rows.push(row);
  }

  const ym = monthKeyOffset(0, today);
  const m = monthAgg(idx, 'personal', ym);
  return {
    rows,
    footer: {
      ym,
      inflow: m.inflow,
      expense: m.expense,
      saving: m.saving,
      netChange: netChange(input.netWorthHistory, today),
    },
  };
}
