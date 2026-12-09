'use client';

import { localDayKey } from '@/lib/dates';
import { resetInboxSeen } from '@/lib/inbox-seen';
import { isHistoryOnly } from '@/lib/integrity';
import { DATA_FIXES, fitsShape, PERSISTED, type PersistedKey } from '@/lib/persisted-keys';
import { saveFile } from '@/lib/save-file';
import { KEYS } from '@/lib/storage-keys';
import { writeStorageValue } from '@/lib/store-factory';
import type {
  Account,
  Budget,
  BusinessLocation,
  Challenge,
  CustomCategory,
  Employee,
  Favorite,
  Investment,
  LineOfCredit,
  Loan,
  RecurringItem,
  SavingsGoal,
  Transaction,
  Vendor,
} from '@/lib/types';

/** State of the server backup (lib/server-backup.ts) — device-local, never part of a backup. */
export const SERVER_BACKUP_KEY = 'asset/server-backup/v1';

export type BackupFile = {
  version: 6;
  exportedAt: string;
  profile?: { name: string };
  businessProfile?: unknown;
  transactions: Transaction[];
  accounts: Account[];
  budgets: Record<string, Budget>;
  goals: SavingsGoal[];
  recurring: RecurringItem[];
  loans?: Loan[];
  creditLines?: LineOfCredit[];
  vendors?: Vendor[];
  employees?: Employee[];
  locations?: BusinessLocation[];
  investments?: Investment[];
  favorites?: Favorite[];
  challenges?: Challenge[];
  customCategories?: CustomCategory[];
  categoryRules?: unknown[];
  // v6 — settings previously excluded from backup
  activeLocation?: string | null;
  yearlyGoals?: unknown;
  events?: unknown[];
  mode?: unknown;
  language?: unknown;
  currency?: unknown;
  taxpayerType?: unknown;
  /** Card-notification inbox key — restoring it keeps the iPhone Shortcut working. */
  inboxKey?: string | null;
  /** Daily net worth per ledger — cannot be rebuilt from transactions. */
  netWorthHistory?: unknown;
  /** Auto-record history — holds the cards still waiting to be matched to an account. */
  inboxLog?: unknown[];
  holds?: unknown[];
  moneyChecks?: unknown[];
  principles?: unknown;
  cardIgnore?: unknown[];
  inboxPaused?: unknown;
  dataFixes?: unknown[];
};

function read<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  const raw = window.localStorage.getItem(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** What an absent key exports as — the required fields of BackupFile get an empty value. */
function emptyFor(p: PersistedKey): unknown {
  if (p.shape === 'array') return [];
  if (p.field === 'budgets') return {};
  if (p.field === 'profile') return { name: '' };
  return null;
}

/** Everything the app keeps, as one backup file (see lib/persisted-keys.ts for the list). */
export function exportAll(): BackupFile {
  const out: Record<string, unknown> = { version: 6, exportedAt: new Date().toISOString() };
  for (const p of PERSISTED) out[p.field] = read<unknown>(p.key, emptyFor(p));
  return out as BackupFile;
}

/** Resolves false when the share sheet was dismissed without saving. */
export function downloadBackup(): Promise<boolean> {
  const blob = new Blob([JSON.stringify(exportAll(), null, 2)], { type: 'application/json' });
  return saveFile(`가계부-백업-${localDayKey(new Date())}.json`, blob);
}

export type ImportResult = { transactions: number } & Record<string, number>;

/**
 * Notices are acknowledged (deleted from the server) once a backup holds their
 * rows, so a row recorded from a card notice after a file was made may exist
 * nowhere but on this device. A restore keeps those rows: payments recorded
 * from notices, absent from the file, dated within two days before the file
 * was made or later.
 */
const LATE_WINDOW_MS = 2 * 86_400_000;

function lateNotificationRows(fileTx: Transaction[], exportedAt: unknown): Transaction[] {
  if (typeof exportedAt !== 'string') return [];
  const since = Date.parse(exportedAt) - LATE_WINDOW_MS;
  if (!Number.isFinite(since)) return [];
  const inFile = new Set(fileTx.map((t) => t.id));
  return read<Transaction[]>(KEYS.transactions, []).filter(
    (t) =>
      t.source === 'notification' &&
      t.id.startsWith('ntf-') &&
      !inFile.has(t.id) &&
      Date.parse(t.date) >= since,
  );
}

/** The file's balances don't include the kept rows: apply them. */
function withRows(accounts: Account[], rows: Transaction[]): Account[] {
  const delta = new Map<string, number>();
  for (const t of rows) {
    if (isHistoryOnly(t)) continue;
    delta.set(t.acc, (delta.get(t.acc) ?? 0) + t.amount);
  }
  if (delta.size === 0) return accounts;
  return accounts.map((a) =>
    delta.has(a.id)
      ? { ...a, balance: Math.round((a.balance + (delta.get(a.id) ?? 0)) * 100) / 100 }
      : a,
  );
}

/** The file's auto-record log plus this device's entries for the kept rows. */
function withLog(fileLog: unknown[], kept: Transaction[]): unknown[] {
  if (kept.length === 0) return fileLog;
  const keptIds = new Set(kept.map((t) => t.id));
  const inFile = new Set(
    fileLog.map((e) => (e && typeof e === 'object' ? (e as { id?: unknown }).id : undefined)),
  );
  const mine = read<unknown[]>(KEYS.inboxLog, []).filter((e) => {
    if (!e || typeof e !== 'object') return false;
    const entry = e as { id?: unknown; txId?: unknown };
    return typeof entry.txId === 'string' && keptIds.has(entry.txId) && !inFile.has(entry.id);
  });
  return [...mine, ...fileLog];
}

/**
 * Replace the stored data with a parsed backup. Throws when it is not one.
 * Only what the file contains is written — a key it lacks keeps its value.
 */
export function applyBackup(parsed: unknown): ImportResult {
  let body: Record<string, unknown>;
  if (Array.isArray(parsed)) {
    body = { transactions: parsed };
  } else if (parsed && typeof parsed === 'object') {
    body = parsed as Record<string, unknown>;
  } else {
    throw new Error('잘못된 백업 파일이에요');
  }

  const fileTx = Array.isArray(body.transactions) ? (body.transactions as Transaction[]) : null;
  const late = fileTx ? lateNotificationRows(fileTx, body.exportedAt) : [];

  const result: ImportResult = { transactions: 0 };
  for (const p of PERSISTED) {
    let value = body[p.field];
    if (!fitsShape(p.shape, value)) continue;
    if (p.key === KEYS.transactions && late.length > 0) {
      value = [...late, ...(value as Transaction[])];
    } else if (p.key === KEYS.accounts && late.length > 0) {
      value = withRows(value as Account[], late);
    } else if (p.key === KEYS.inboxLog) {
      value = withLog(value as unknown[], late);
    }
    writeStorageValue(p.key, value);
    if (Array.isArray(value)) result[p.field] = value.length;
    else if (p.field === 'budgets') result.budgets = Object.keys(value as object).length;
  }
  // A file that doesn't say which one-off fixes its data has been through gets
  // them all again (each is guarded and does nothing where it doesn't apply).
  if (!fitsShape('array', body.dataFixes) && typeof window !== 'undefined') {
    window.localStorage.removeItem(DATA_FIXES);
  }
  resetInboxSeen();
  return result;
}

export function importBackup(file: File): Promise<ImportResult> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('파일을 읽지 못했어요'));
    reader.onload = () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(reader.result as string);
      } catch {
        reject(new Error('JSON 파싱 실패'));
        return;
      }
      try {
        resolve(applyBackup(parsed));
      } catch (e) {
        reject(e instanceof Error ? e : new Error('복원 실패'));
      }
    };
    reader.readAsText(file);
  });
}

export function clearAll() {
  if (typeof window === 'undefined') return;
  const keys = new Set<string>([
    ...(Object.values(KEYS) as string[]),
    ...PERSISTED.map((p) => p.key),
  ]);
  for (const k of keys) window.localStorage.removeItem(k);
  // Device-local state outside the registry
  for (const k of [
    'asset/auto-backup/v1',
    'asset/auto-backup-meta/v1',
    'asset/auto-payroll-last/v1',
    'asset/auto-recurring-last/v1',
    'asset/auto-loan-last/v1',
    'asset/auto-credit-line-last/v1',
    'asset/smart-dismissed/v1',
    SERVER_BACKUP_KEY,
    'asset/install-hint-dismissed',
    'asset/audit-log/v1', // legacy
  ]) {
    window.localStorage.removeItem(k);
  }
}
