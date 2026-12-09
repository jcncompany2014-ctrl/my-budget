import { isSpendable } from '@/lib/account-kinds';
import { budgetsFor, budgetTotal } from '@/lib/budgets';
import { averageMonthlySpend, type LedgerIndex } from '@/lib/ledger-index';
import type { Principles } from '@/lib/principles';
import type { Account, Budget, RecurringItem } from '@/lib/types';

/**
 * 비상금 — one definition for home (돈의 골격) and the monthly 돈 점검.
 *
 * 바로 쓸 돈 is personal bank and cash money that is not locked away, less
 * what the personal cards owe (their bills are paid from it). A month of
 * spending is the average of recent months recorded well enough to trust
 * (averageMonthlySpend); when none was, the user's own plan stands in — the
 * spending cap, else the personal budgets with '그 외 전부' — and the figure
 * is an estimate (추정). With neither, or without a spendable account, there
 * is no figure ('—').
 */

export type EmergencyFund = {
  /** Personal accounts counted in 바로 쓸 돈: bank or cash, not locked. */
  accounts: number;
  /** 바로 쓸 돈: their balances less what personal cards owe. */
  spendable: number;
  /** A month of spending; null when neither the ledger nor a plan says. */
  monthly: number | null;
  /** `monthly` is the plan, not recorded months. */
  estimated: boolean;
  /** The recorded months the average rests on (none when estimated). */
  measured: string[];
  /** Months `spendable` lasts at `monthly`, rounded down to 0.1; null when unknown. */
  months: number | null;
};

/** Months to one decimal, rounded down — a runway is never overstated — and never below 0. */
export const floorMonths = (m: number): number =>
  Number.isFinite(m) && m > 0 ? Math.floor(m * 10 + 1e-9) / 10 : 0;

/** What the plan says a month costs: the spending cap, else the personal budgets' total. */
export function plannedMonthlySpend(
  principles: Pick<Principles, 'spendCap'>,
  budgets: Readonly<Record<string, Budget>>,
): number {
  if (principles.spendCap > 0) return principles.spendCap;
  return budgetTotal(budgetsFor(budgets, 'personal'));
}

const finite = (n: number) => (Number.isFinite(n) ? n : 0);

export function emergencyFund(input: {
  /** ledgerIndex of the store's full array. */
  idx: LedgerIndex;
  /** Every account; only personal ones count. */
  accounts: readonly Account[];
  recurring: readonly RecurringItem[];
  /** The budgets record (any ledger's keys; only the personal ones count). */
  budgets: Readonly<Record<string, Budget>>;
  principles: Pick<Principles, 'spendCap'>;
  /** The months before this day's month are averaged. */
  today: Date;
}): EmergencyFund {
  const { idx, recurring, budgets, principles, today } = input;
  let accounts = 0;
  let cash = 0;
  let cardOwed = 0;
  for (const a of input.accounts) {
    if ((a.scope ?? 'personal') !== 'personal') continue;
    if (isSpendable(a, recurring)) {
      accounts += 1;
      cash += finite(a.balance);
    } else if (a.type === 'card' && a.balance < 0) {
      cardOwed -= a.balance;
    }
  }
  const spendable = cash - cardOwed;

  const found = averageMonthlySpend(idx, 'personal', { today });
  const average = found && found.avg > 0 ? found : null;
  const plan = plannedMonthlySpend(principles, budgets);
  const monthly = average ? average.avg : plan > 0 ? plan : null;
  return {
    accounts,
    spendable,
    monthly,
    estimated: !average && monthly !== null,
    measured: average ? average.months : [],
    months: accounts > 0 && monthly !== null ? floorMonths(spendable / monthly) : null,
  };
}
