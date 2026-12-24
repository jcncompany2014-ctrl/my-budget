import { fmt } from '@/lib/format';
import { DEBT_ONLY_CAT } from '@/lib/reimburse';
import type { Transaction } from '@/lib/types';

/**
 * 정산 차액 — what a 대납 정산 paid over or under the rows it settled.
 *
 * The money of a 정산 has moved; the rows it paid for can still change. A
 * settled purchase is refunded (승인취소), deleted or corrected, or the 정산
 * itself turns out to have been another sum. The difference stays a claim
 * between me and the business: one open row beside that 정산 — plus, I owe the
 * business back; minus, it still owes me — that the next 정산 nets off. The
 * row moves no balance (`opening`) and is in nobody's spending.
 */
const PREFIX = 'gap-';

export const isSettleGap = (t: Pick<Transaction, 'id'>) => t.id.startsWith(PREFIX);

/** `gap-{pair}`, or `gap-{pair}-{n}` once an earlier one was itself settled. */
const isGapOf = (t: Transaction, pair: string) =>
  t.id === PREFIX + pair || t.id.startsWith(`${PREFIX}${pair}-`);

/** The pair ids of the 정산s touched when `rows` join, leave or change. */
export function settlementsOf(
  ledger: readonly Transaction[],
  rows: readonly Transaction[],
): Set<string> {
  const pairs = new Set<string>();
  const ids = new Set<string>();
  for (const t of rows) {
    if (t.transferPairId?.startsWith('settle-')) pairs.add(t.transferPairId);
    else if (t.reimburse !== undefined) ids.add(t.id);
  }
  if (ids.size > 0) {
    for (const t of ledger) {
      if (t.settles?.some((id) => ids.has(id)) && t.transferPairId) pairs.add(t.transferPairId);
    }
  }
  return pairs;
}

/** The ledger with the 정산 차액 of each of `pairs` brought up to date. */
export function withSettleGaps(
  ledger: Transaction[],
  pairs: ReadonlySet<string>,
  now: Date = new Date(),
): Transaction[] {
  if (pairs.size === 0) return ledger;
  let out = ledger;
  for (const pair of pairs) {
    const leg = out.find((t) => t.transferPairId === pair && t.settles);
    let paid = 0;
    if (leg) {
      const listed = new Set(leg.settles);
      paid = -leg.amount;
      for (const t of out) if (listed.has(t.id) && t.reimburse === 'done') paid += t.amount;
    }
    // Part of the difference may have been settled since; the rest is what is open.
    const mine = out.filter((t) => isGapOf(t, pair));
    const closed = mine.filter((t) => t.reimburse === 'done');
    const open = mine.find((t) => t.reimburse === 'due');
    const amount = Math.round(paid - closed.reduce((s, t) => s + t.amount, 0));
    if ((open?.amount ?? 0) === amount) continue;
    const rest = open ? out.filter((t) => t !== open) : out;
    const acc = leg?.transferTo ?? mine[0]?.acc;
    if (amount === 0 || !acc) {
      out = rest;
      continue;
    }
    out = [
      {
        id: open?.id ?? `${PREFIX}${pair}${closed.length > 0 ? `-${closed.length}` : ''}`,
        date: open?.date ?? now.toISOString(),
        amount,
        cat: DEBT_ONLY_CAT,
        merchant: '대납 정산 차액',
        memo:
          amount > 0
            ? `정산한 금액보다 ${fmt(amount)}원 덜 썼어요`
            : `정산이 ${fmt(amount)}원 모자랐어요`,
        acc,
        scope: 'business',
        reimburse: 'due',
        opening: true,
      },
      ...rest,
    ];
  }
  return out;
}
