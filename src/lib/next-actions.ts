'use client';

import { checkableAccounts } from '@/lib/balance-check';
import { hasBilling } from '@/lib/card-billing';
import { daysUntilKey } from '@/lib/dates';
import { fmtShort } from '@/lib/format';
import { holdLeftMs, holdsReady, linkCharges, markPaidEarly } from '@/lib/holds';
import { monthKeyOffset } from '@/lib/ledger-index';
import {
  checkFor,
  checkMonthKey,
  checkWindow,
  isDone,
  type MoneyCheck,
  reviewDone,
} from '@/lib/money-check';
import { isOwnerLoanDebt } from '@/lib/owner-ledger';
import type { Principles } from '@/lib/principles';
import { KEYS } from '@/lib/storage-keys';
import { createValueStore, readStorageValue } from '@/lib/store-factory';
import type { ChargedAfterCancel } from '@/lib/subscriptions';
import type { Account, Hold, Loan, RecurringItem, Transaction } from '@/lib/types';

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

/** The check week (lib/money-check.ts), where it was first defined. */
export { checkWindow };

const isStale = (checkedAt: string | undefined, now: Date) => {
  if (!checkedAt) return true;
  const at = Date.parse(checkedAt);
  return Number.isNaN(at) || now.getTime() - at >= STALE_BALANCE_DAYS * 86_400_000;
};

/** The longest a browser timer can wait: a longer delay fires at once. */
export const MAX_TIMER_MS = 2_147_483_647;

/** Still to be decided, and no card charge took it: it can become a 할 일. */
const waiting = (h: Hold) => !h.decision && !h.paidEarly && !h.txId;

/**
 * The holds as 보류함 reads them: a card charge that already paid for one
 * (before its 24 hours were up, or after) is linked to it, so a hold the card
 * paid is no 할 일. `holds` itself when none is waiting — no pass over the rows.
 */
export function holdsForActions(holds: Hold[], tx: readonly Transaction[]): Hold[] {
  if (!holds.some(waiting)) return holds;
  return linkCharges(markPaidEarly(holds, tx), tx);
}

/**
 * How long until home looks at the holds again: the next waiting hold's 24
 * hours running out, plus a second — never past what a timer can wait, so a
 * hold dated in the future (a clock off, a sync) does not fire at once and
 * loop. Null when no hold is waiting.
 */
export function holdWakeMs(holds: readonly Hold[], now: number): number | null {
  let next = Number.POSITIVE_INFINITY;
  for (const h of holds) {
    if (!waiting(h)) continue;
    const left = holdLeftMs(h, now);
    if (left > 0 && left < next) next = left;
  }
  return Number.isFinite(next) ? Math.min(next + 1_000, MAX_TIMER_MS) : null;
}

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

  // Last month's check screen: a plain /check opens it in the first week
  // whatever the check day; past that the link names the month.
  const lastCheck = checkMonthKey(now) === lastYm ? '/check' : `/check?ym=${lastYm}`;

  // 2. The week from the check day: last month's 돈 점검. The automatic record
  // written from the 8th (a skipped check) does not count: the check replaces
  // it. Neither does one saved before the month was over (isDone).
  if (checkWeek && !isDone(checkFor(input.checks, lastYm))) {
    out.push({
      id: `check:${lastYm}`,
      text: `${Number(lastYm.slice(5))}월 돈 점검 · 2분`,
      href: lastCheck,
    });
  }

  // 3. The twice-yearly 보험 · 세금 · 고정비 review. It opens on last month's
  // check — a month that is over — and is kept there (withReview), so it
  // never asks to close the month still running.
  const month = now.getMonth() + 1;
  if (input.principles.reviewMonths.includes(month) && !reviewDone(input.checks, now)) {
    out.push({
      id: `review:${ym}`,
      text: `${month <= 6 ? '상반기' : '하반기'} 점검 · 보험 · 세금 · 고정비`,
      href: lastCheck === '/check' ? '/check?review=1' : `${lastCheck}&review=1`,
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

  // 5. A loan without its rate or payment day: interest and payments are not
  // counted. A 0% rate (가족 무이자) is a rate: the editor starts at 4%.
  for (const l of loans) {
    if (!(l.remaining > 0) || isOwnerLoanDebt(l)) continue;
    if (Number.isFinite(l.rate) && l.rate >= 0 && l.paymentDay) continue;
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

  // 8. Outside the check's week: balances nobody has confirmed for a while —
  // counted over the accounts /check lists, so confirming them there clears it.
  if (!checkWeek) {
    const stale = checkableAccounts(accounts, input.recurring).filter((a) =>
      isStale(a.checkedAt, now),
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
