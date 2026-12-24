/**
 * Single source of truth for all localStorage keys.
 * Keep versions per-key so individual schemas can migrate independently.
 */
export const KEYS = {
  transactions: 'asset/transactions/v2',
  accounts: 'asset/accounts/v2',
  budgets: 'asset/budgets/v1',
  goals: 'asset/goals/v1',
  recurring: 'asset/recurring/v1',
  loans: 'asset/loans/v1',
  creditLines: 'asset/credit-lines/v1',
  vendors: 'asset/vendors/v1',
  employees: 'asset/employees/v1',
  locations: 'asset/locations/v1',
  activeLocation: 'asset/active-location/v1',
  investments: 'asset/investments/v1',
  favorites: 'asset/favorites/v1',
  challenges: 'asset/challenges/v1',
  customCategories: 'asset/custom-cats/v1',
  yearlyGoals: 'asset/yearly-goals/v1',
  events: 'asset/events/v1',
  profile: 'asset/profile/v1',
  businessProfile: 'asset/business-profile/v1',
  theme: 'asset/theme/v1',
  mode: 'asset/mode/v1',
  language: 'asset/language/v1',
  currency: 'asset/currency/v1',
  taxpayerType: 'asset/taxpayer-type/v1',
  netWorthHistory: 'asset/networth-history/v1',
  categoryRules: 'asset/category-rules/v1',
  // 큰 지출 룰 (lib/holds.ts), monthly 돈 점검 (lib/money-check.ts), my own money rules (lib/principles.ts)
  holds: 'asset/holds/v1',
  moneyChecks: 'asset/money-checks/v1',
  principles: 'asset/principles/v1',
  // Device-local: next actions hidden for the month (lib/next-actions.ts)
  hiddenActions: 'asset/hidden-actions/v1',
  // Device-local: morning notifications on this phone (lib/push.ts)
  push: 'asset/push/v1',
  // Card-notification auto-record (iPhone Shortcut → /api/inbox)
  inboxKey: 'asset/inbox-key/v1',
  inboxLog: 'asset/inbox-log/v1',
  inboxSeen: 'asset/inbox-seen/v1',
  inboxStatus: 'asset/inbox-status/v1',
  /** Cards whose notices should never ask which account they are (CardAsk → 무시). */
  cardIgnore: 'asset/card-ignore/v1',
  /** Auto-record paused: the address is kept (and the server backup with it), the queue is not pulled. */
  inboxPaused: 'asset/inbox-paused/v1',
  /** Addresses replaced by 주소 재발급, still read for what the Shortcut sends there. Device-local, never backed up. */
  inboxRetired: 'asset/inbox-retired/v1',
  // Generators' last run, plain text (lib/auto-recurring.ts, lib/auto-loan-payment.ts)
  autoRecurringLast: 'asset/auto-recurring-last/v1',
  autoLoanLast: 'asset/auto-loan-last/v1',
  // Cloud mirror + remote edits (lib/cloud-sync.ts)
  syncKey: 'asset/sync-key/v1',
  syncOff: 'asset/sync-off/v1',
  syncStatus: 'asset/sync-status/v1',
  syncPushed: 'asset/sync-pushed/v1',
  syncAcks: 'asset/sync-acks/v1',
  syncLog: 'asset/sync-log/v1',
} as const;

export type StorageKey = (typeof KEYS)[keyof typeof KEYS];

/** Approximate localStorage usage in bytes (UTF-16, so ×2). */
export function localStorageBytes(): number {
  if (typeof window === 'undefined') return 0;
  let total = 0;
  for (let i = 0; i < window.localStorage.length; i++) {
    const k = window.localStorage.key(i);
    if (!k) continue;
    const v = window.localStorage.getItem(k) ?? '';
    total += (k.length + v.length) * 2;
  }
  return total;
}

export const STORAGE_LIMIT_BYTES = 5 * 1024 * 1024;
