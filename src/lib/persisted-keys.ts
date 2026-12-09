import { KEYS } from '@/lib/storage-keys';

/**
 * Every localStorage key that holds the user's data, and where it travels.
 *
 * Backup files, the server backup, the local auto-backup copy and the cloud
 * mirror used to keep their own hand-written key lists, and the lists drifted
 * apart (a key added to one was missing from another). They are all derived
 * from this one table now — a new store is added here once.
 *
 *  - `field`  — its name in a backup file.
 *  - `shape`  — what a valid value looks like; a restore skips anything else.
 *  - `server` — a change to it is worth a new server backup. Device
 *               preferences (mode, language …) still travel inside every
 *               backup, they just don't trigger one.
 *  - `mirror` — uploaded to the cloud mirror, and the collection name a
 *               remote edit may use for it (`list` for id'd arrays, `value`
 *               for whole values). `true` = mirrored, not remotely editable.
 *  - `text`   — stored as plain text, not JSON (it travels as a string and is
 *               written back as one); says which texts are valid.
 */
export type Shape = 'array' | 'object' | 'value' | 'string';

export type PersistedKey = {
  key: string;
  field: string;
  shape: Shape;
  server: boolean;
  mirror?: true | { list: string } | { value: string };
  text?: (v: string) => boolean;
};

const isStamp = (v: string) => Number.isFinite(Date.parse(v));

/** One-off data fixes already applied (lib/data-fixes.ts) — restored with the data they changed. */
export const DATA_FIXES = 'asset/data-fixes/v1';

export const PERSISTED: readonly PersistedKey[] = [
  { key: KEYS.transactions, field: 'transactions', shape: 'array', server: true, mirror: true },
  {
    key: KEYS.accounts,
    field: 'accounts',
    shape: 'array',
    server: true,
    mirror: { list: 'accounts' },
  },
  {
    key: KEYS.budgets,
    field: 'budgets',
    shape: 'object',
    server: true,
    mirror: { value: 'budgets' },
  },
  { key: KEYS.goals, field: 'goals', shape: 'array', server: true, mirror: { list: 'goals' } },
  {
    key: KEYS.recurring,
    field: 'recurring',
    shape: 'array',
    server: true,
    mirror: { list: 'recurring' },
  },
  { key: KEYS.loans, field: 'loans', shape: 'array', server: true, mirror: { list: 'loans' } },
  {
    key: KEYS.creditLines,
    field: 'creditLines',
    shape: 'array',
    server: true,
    mirror: { list: 'creditLines' },
  },
  {
    key: KEYS.vendors,
    field: 'vendors',
    shape: 'array',
    server: true,
    mirror: { list: 'vendors' },
  },
  {
    key: KEYS.employees,
    field: 'employees',
    shape: 'array',
    server: true,
    mirror: { list: 'employees' },
  },
  {
    key: KEYS.locations,
    field: 'locations',
    shape: 'array',
    server: true,
    mirror: { list: 'locations' },
  },
  {
    key: KEYS.investments,
    field: 'investments',
    shape: 'array',
    server: true,
    mirror: { list: 'investments' },
  },
  {
    key: KEYS.favorites,
    field: 'favorites',
    shape: 'array',
    server: true,
    mirror: { list: 'favorites' },
  },
  {
    key: KEYS.challenges,
    field: 'challenges',
    shape: 'array',
    server: true,
    mirror: { list: 'challenges' },
  },
  {
    key: KEYS.customCategories,
    field: 'customCategories',
    shape: 'array',
    server: true,
    mirror: { list: 'customCategories' },
  },
  { key: KEYS.categoryRules, field: 'categoryRules', shape: 'array', server: true, mirror: true },
  { key: KEYS.holds, field: 'holds', shape: 'array', server: true, mirror: { list: 'holds' } },
  {
    key: KEYS.moneyChecks,
    field: 'moneyChecks',
    shape: 'array',
    server: true,
    mirror: { list: 'moneyChecks' },
  },
  {
    key: KEYS.principles,
    field: 'principles',
    shape: 'object',
    server: true,
    mirror: { value: 'principles' },
  },
  {
    key: KEYS.profile,
    field: 'profile',
    shape: 'object',
    server: true,
    mirror: { value: 'profile' },
  },
  {
    key: KEYS.businessProfile,
    field: 'businessProfile',
    shape: 'object',
    server: true,
    mirror: { value: 'businessProfile' },
  },
  {
    key: KEYS.taxpayerType,
    field: 'taxpayerType',
    shape: 'value',
    server: true,
    mirror: { value: 'taxpayerType' },
  },
  {
    key: KEYS.yearlyGoals,
    field: 'yearlyGoals',
    shape: 'value',
    server: true,
    mirror: { value: 'yearlyGoals' },
  },
  { key: KEYS.events, field: 'events', shape: 'array', server: true, mirror: true },
  {
    key: KEYS.netWorthHistory,
    field: 'netWorthHistory',
    shape: 'object',
    server: true,
    mirror: true,
  },
  { key: KEYS.inboxLog, field: 'inboxLog', shape: 'array', server: true },
  { key: KEYS.cardIgnore, field: 'cardIgnore', shape: 'array', server: true },
  { key: KEYS.inboxPaused, field: 'inboxPaused', shape: 'value', server: true },
  /**
   * Auto-record address. In file backups only: the server backup is filed
   * under it and never carries it, and it is never mirrored.
   */
  { key: KEYS.inboxKey, field: 'inboxKey', shape: 'string', server: false },
  { key: KEYS.activeLocation, field: 'activeLocation', shape: 'value', server: false },
  {
    key: KEYS.mode,
    field: 'mode',
    shape: 'string',
    server: false,
    text: (v) => v === 'personal' || v === 'business',
  },
  { key: KEYS.language, field: 'language', shape: 'value', server: false },
  { key: KEYS.currency, field: 'currency', shape: 'value', server: false },
  { key: DATA_FIXES, field: 'dataFixes', shape: 'array', server: false },
  /**
   * When the 정기결제 and 대출 generators last ran — what an item saved without
   * its own cursor counts from. Restored with the items, so a re-added app
   * does not post the last three months again.
   */
  {
    key: KEYS.autoRecurringLast,
    field: 'autoRecurringLast',
    shape: 'string',
    server: false,
    text: isStamp,
  },
  { key: KEYS.autoLoanLast, field: 'autoLoanLast', shape: 'string', server: false, text: isStamp },
];

/** Keys whose change is worth a new server backup. */
export const SERVER_WATCHED: readonly string[] = PERSISTED.filter((p) => p.server).map(
  (p) => p.key,
);

/** Keys uploaded to the cloud mirror. */
export const MIRRORED: readonly string[] = PERSISTED.filter((p) => p.mirror).map((p) => p.key);

/** Collections a remote edit may address by name. */
export const REMOTE_LISTS: Record<string, string> = Object.fromEntries(
  PERSISTED.flatMap((p) =>
    p.mirror && typeof p.mirror === 'object' && 'list' in p.mirror ? [[p.mirror.list, p.key]] : [],
  ),
);

/** Whole values a remote `set` may replace by name. */
export const REMOTE_VALUES: Record<string, string> = Object.fromEntries(
  PERSISTED.flatMap((p) =>
    p.mirror && typeof p.mirror === 'object' && 'value' in p.mirror
      ? [[p.mirror.value, p.key]]
      : [],
  ),
);

/** Whether a value has the shape a restore may write for this key. */
export function fitsShape(shape: Shape, v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (shape === 'array') return Array.isArray(v);
  if (shape === 'object') return typeof v === 'object' && !Array.isArray(v);
  if (shape === 'string') return typeof v === 'string';
  return true;
}
