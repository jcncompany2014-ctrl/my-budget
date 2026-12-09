'use client';

import { isSpendable } from '@/lib/account-kinds';
import { hasBilling } from '@/lib/card-billing';
import { daysUntilKey, localDayKey } from '@/lib/dates';
import { fmtShort } from '@/lib/format';
import { holdsReady } from '@/lib/holds';
import { monthKeyOffset } from '@/lib/ledger-index';
import { checkFor, checkMonthKey, isDone, type MoneyCheck } from '@/lib/money-check';
import { isOwnerLoanDebt } from '@/lib/owner-ledger';
import type { Principles } from '@/lib/principles';
import { KEYS } from '@/lib/storage-keys';
import { createValueStore, readStorageValue } from '@/lib/store-factory';
import type { ChargedAfterCancel } from '@/lib/subscriptions';
import type { Account, Hold, Loan, RecurringItem } from '@/lib/types';

/**
 * 할 일 — the one next thing to do, for the home screen. Only what makes a
 * number on screen wrong or is time-boxed, in a fixed order of urgency; the
 * home row shows the first one that is not hidden.
 */

export type NextAction = { id: string; text: string; href: string };

export type NextActionInput = {
  holds: readonly Hold[];
  checks: readonly MoneyCheck[];
  principles: Principles;
  /** Every account, both ledgers. */
  accounts: readonly Account[];
  recurring: readonly RecurringItem[];
  loans: readonly Loan[];
  /** chargedAfterCancel(recurring, tx), computed by the caller. */
  afterCancel?: readonly ChargedAfterCancel[];
  now: Date;
};

/** A balance not confirmed against the bank for this long needs a look. */
export const STALE_BALANCE_DAYS = 35;
/** A 거치 기간 ending this soon is worth knowing about. */
export const GRACE_NOTICE_DAYS = 90;

/** 이/가 after a word: '넷플릭스가', '유튜브 프리미엄이'. */
function subjectParticle(word: string): '이' | '가' {
  const code = word.trim().slice(-1).charCodeAt(0) - 0xac00;
  if (Number.isNaN(code) || code < 0 || code > 11_171) return '가';
  return code % 28 === 0 ? '가' : '이';
}

/**
 * The days of the month last month's 돈 점검 is offered: the check day
 * (principles.checkDay, 1–28) and the six after it, within the month — days
 * 1–7 with the check on the 1st.
 */
export function checkWindow(checkDay: number, now: Date): { from: number; to: number } {
  const from = Math.min(28, Math.max(1, Math.round(checkDay) || 1));
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return { from, to: Math.min(from + 6, last) };
}

/** Whether a check marked as the twice-yearly review covers this month. */
function reviewDone(checks: readonly MoneyCheck[], ym: string, lastYm: string): boolean {
  return checks.some((c) => {
    if (c.review !== true) return false;
    if (c.id === ym || c.id === lastYm) return true;
    return typeof c.doneAt === 'string' && localDayKey(c.doneAt).slice(0, 7) === ym;
  });
}

const isStale = (checkedAt: string | undefined, now: Date) => {
  if (!checkedAt) return true;
  const at = Date.parse(checkedAt);
  return Number.isNaN(at) || now.getTime() - at >= STALE_BALANCE_DAYS * 86_400_000;
};

/** Every candidate, most urgent first. */
export function nextActions(input: NextActionInput): NextAction[] {
  const { now, accounts, loans } = input;
  const ym = monthKeyOffset(0, now);
  const lastYm = monthKeyOffset(-1, now);
  const date = now.getDate();
  const checkDays = checkWindow(input.principles.checkDay, now);
  const checkWeek = date >= checkDays.from && date <= checkDays.to;
  const out: NextAction[] = [];

  // 1. 큰 지출 룰: the 24 hours are up.
  const ready = holdsReady(input.holds, now.getTime());
  if (ready.length > 0) {
    const h = ready[0];
    const more = ready.length > 1 ? ` 외 ${ready.length - 1}건` : '';
    out.push({
      id: `hold:${h.id}`,
      text: `24시간 지났어요 · ${h.name} ${fmtShort(h.amount)}${more} — 결정하기`,
      href: '/holds',
    });
  }

  // 2. The week from the check day: last month's 돈 점검. The automatic record
  // written from the 8th (a skipped check) does not count: the check replaces it.
  if (checkWeek && !isDone(checkFor(input.checks, lastYm))) {
    out.push({
      id: `check:${lastYm}`,
      text: `${Number(lastYm.slice(5))}월 돈 점검 · 2분`,
      // Past the first week the check screen opens this month unless told otherwise.
      href: checkMonthKey(now) === lastYm ? '/check' : `/check?ym=${lastYm}`,
    });
  }

  // 3. The twice-yearly 보험 · 세금 · 고정비 review.
  const month = now.getMonth() + 1;
  if (input.principles.reviewMonths.includes(month) && !reviewDone(input.checks, ym, lastYm)) {
    out.push({
      id: `review:${ym}`,
      text: `${month <= 6 ? '상반기' : '하반기'} 점검 · 보험 · 세금 · 고정비`,
      href: '/check?review=1',
    });
  }

  // 4. A card that owes money but has no payment day: its bill is missing from 곧 빠져나갈 돈.
  for (const a of accounts) {
    if (a.type !== 'card' || !(a.balance < 0) || hasBilling(a)) continue;
    out.push({
      id: `card-billing:${a.id}`,
      text: `${a.name} 결제일이 없어요 · 카드값이 출금 예정에서 빠져요`,
      href: '/settings/accounts',
    });
  }

  // 5. A loan without its rate or payment day: interest and payments are not counted.
  for (const l of loans) {
    if (!(l.remaining > 0) || isOwnerLoanDebt(l)) continue;
    if (l.rate > 0 && l.paymentDay) continue;
    out.push({
      id: `loan-terms:${l.id}`,
      text: `${l.name} 조건이 비어 있어요`,
      href: '/settings/loans',
    });
  }

  // 6. A cancelled subscription that charged again.
  const flagged = new Set<string>();
  for (const { item } of input.afterCancel ?? []) {
    if (flagged.has(item.id)) continue;
    flagged.add(item.id);
    out.push({
      id: `after-cancel:${item.id}`,
      text: `해지한 ${item.name}${subjectParticle(item.name)} 또 결제됐어요`,
      href: '/subscriptions',
    });
  }

  // 7. A 거치 기간 ending soon: principal repayments start.
  for (const l of loans) {
    if (!l.graceUntil || !(l.remaining > 0)) continue;
    const d = daysUntilKey(l.graceUntil.slice(0, 10), now);
    if (Number.isNaN(d) || d < 0 || d > GRACE_NOTICE_DAYS) continue;
    out.push({
      id: `grace:${l.id}`,
      text: `${l.name} 원금 상환 ${d === 0 ? 'D-day' : `D-${d}`}`,
      href: '/settings/loans',
    });
  }

  // 8. Outside the check's week: balances nobody has confirmed for a while.
  if (!checkWeek) {
    const stale = accounts.filter(
      (a) => isSpendable(a, input.recurring) && isStale(a.checkedAt, now),
    ).length;
    if (stale > 0) out.push({ id: `balances:${ym}`, text: `잔액 확인 ${stale}개`, href: '/check' });
  }

  return out;
}

/* ─── Hidden for the month (this device only) ───────────────────────── */

/** Action id → the month ('YYYY-MM') it is hidden for. */
export type HiddenActions = Record<string, string>;

function normalizeHidden(data: unknown): HiddenActions | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const out: HiddenActions = {};
  for (const [k, v] of Object.entries(data)) if (typeof v === 'string') out[k] = v;
  return out;
}

export const useHiddenActions = createValueStore<HiddenActions>(
  KEYS.hiddenActions,
  {},
  { validate: normalizeHidden },
);

export function readHiddenActions(): HiddenActions {
  return normalizeHidden(readStorageValue<unknown>(KEYS.hiddenActions, null)) ?? {};
}

/** The actions not hidden for the month of `now`. */
export function visibleActions(
  actions: readonly NextAction[],
  hidden: Readonly<HiddenActions>,
  now: Date,
): NextAction[] {
  const ym = monthKeyOffset(0, now);
  return actions.filter((a) => hidden[a.id] !== ym);
}

/** Hide `id` for the rest of this month; entries from earlier months are dropped. */
export function hideAction(hidden: Readonly<HiddenActions>, id: string, now: Date): HiddenActions {
  const ym = monthKeyOffset(0, now);
  const out: HiddenActions = {};
  for (const [k, v] of Object.entries(hidden)) if (v === ym) out[k] = v;
  out[id] = ym;
  return out;
}

/** Undo a hide. */
export function unhideAction(hidden: Readonly<HiddenActions>, id: string): HiddenActions {
  const out: HiddenActions = { ...hidden };
  delete out[id];
  return out;
}
