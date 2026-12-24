'use client';

import { localDayKey } from '@/lib/dates';
import { resetInboxSeen } from '@/lib/inbox-seen';
import { isHistoryOnly } from '@/lib/integrity';
import { DATA_FIXES, fitsShape, PERSISTED, type PersistedKey } from '@/lib/persisted-keys';
import { saveFile } from '@/lib/save-file';
import { KEYS } from '@/lib/storage-keys';
import { writeStorageText, writeStorageValue } from '@/lib/store-factory';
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
  /** When the 정기결제 / 대출 generators last ran (plain ISO text). */
  autoRecurringLast?: string | null;
  autoLoanLast?: string | null;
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

/** A key kept as plain text (`text` in lib/persisted-keys.ts): the text, or null. */
function readText(p: PersistedKey): string | null {
  if (typeof window === 'undefined' || !p.text) return null;
  const raw = window.localStorage.getItem(p.key);
  return raw !== null && p.text(raw) ? raw : null;
}

/** Everything the app keeps, as one backup file (see lib/persisted-keys.ts for the list). */
export function exportAll(): BackupFile {
  const out: Record<string, unknown> = { version: 6, exportedAt: new Date().toISOString() };
  for (const p of PERSISTED) {
    out[p.field] = p.text ? readText(p) : read<unknown>(p.key, emptyFor(p));
  }
  return out as BackupFile;
}

/** Resolves false when the share sheet was dismissed without saving. */
export function downloadBackup(): Promise<boolean> {
  const blob = new Blob([JSON.stringify(exportAll(), null, 2)], { type: 'application/json' });
  return saveFile(`가계부-백업-${localDayKey(new Date())}.json`, blob);
}

export type ImportResult = {
  transactions: number;
  /** Rows of the file left out: the screens could not show them (see isRow). */
  unreadable: number;
} & Record<string, number>;

/**
 * Notices are acknowledged (deleted from the server) once a backup holds their
 * rows, so what was recorded from card notices after a file was made may exist
 * nowhere but on this device. A restore keeps it: every notice this device
 * recorded that the file's auto-record log never saw — its row, and its log
 * entry (a 승인취소, a notice that could not be read). Where neither log knows
 * a notice (a file without a log, an entry long trimmed), its row is kept when
 * it arrived within two days before the file was made, or later.
 */
const LATE_WINDOW_MS = 2 * 86_400_000;

type LogEntry = { id?: unknown; at?: unknown; status?: unknown; txId?: unknown; undone?: unknown };

const entriesOf = (v: unknown): LogEntry[] =>
  Array.isArray(v) ? v.filter((e): e is LogEntry => !!e && typeof e === 'object') : [];

type FromDevice = {
  /** Notice rows the file never had: kept, their balance with them. */
  rows: Transaction[];
  /** Log entries the file never had — null when the file has no log to add them to. */
  log: LogEntry[] | null;
  /** Rows in the file that a 승인취소 on this device has taken out since. */
  cancelled: Set<string>;
};

/** `fileTx`: the file's rows, or null when it has none — this device's ledger then stays. */
function fromDevice(body: Record<string, unknown>, fileTx: Transaction[] | null): FromDevice {
  const deviceLog = entriesOf(read<unknown>(KEYS.inboxLog, []));
  const fileLog = Array.isArray(body.inboxLog) ? entriesOf(body.inboxLog) : null;
  const known = new Set(fileLog?.map((e) => e.id));
  const log = fileLog ? deviceLog.filter((e) => !known.has(e.id)) : null;
  if (!fileTx) return { rows: [], log, cancelled: new Set() };

  const inFile = new Set(fileTx.map((t) => t.id));
  const arrived = new Map(deviceLog.map((e) => [e.id, e.at]));
  const since =
    typeof body.exportedAt === 'string' ? Date.parse(body.exportedAt) - LATE_WINDOW_MS : NaN;
  const late = (noticeId: string, t: Transaction) => {
    // The file saw the notice: what it has (or not) stands.
    if (known.has(noticeId)) return false;
    if (fileLog && arrived.has(noticeId)) return true;
    const at = arrived.get(noticeId);
    return Date.parse(typeof at === 'string' ? at : t.date) >= since;
  };
  const rows = read<Transaction[]>(KEYS.transactions, []).filter(
    (t) =>
      t.source === 'notification' &&
      typeof t.id === 'string' &&
      t.id.startsWith('ntf-') &&
      !inFile.has(t.id) &&
      late(t.id.slice(4), t),
  );

  const cancelled = new Set<string>();
  for (const e of log ?? []) {
    if (e.status === 'cancelled' && !e.undone && typeof e.txId === 'string' && inFile.has(e.txId)) {
      cancelled.add(e.txId);
    }
  }
  return { rows, log, cancelled };
}

/**
 * The file's balances with what happened since on this device: kept rows moved
 * their account (unless history only); a cancelled charge's money came back —
 * a history-only row's too, as the import does it.
 */
function withDeltas(accounts: Account[], kept: Transaction[], gone: Transaction[]): Account[] {
  const delta = new Map<string, number>();
  const add = (acc: string, v: number) => delta.set(acc, (delta.get(acc) ?? 0) + v);
  for (const t of kept) if (!isHistoryOnly(t)) add(t.acc, t.amount);
  for (const t of gone) add(t.acc, -t.amount);
  if (delta.size === 0) return accounts;
  return accounts.map((a) =>
    a && delta.has(a.id)
      ? { ...a, balance: Math.round((a.balance + (delta.get(a.id) ?? 0)) * 100) / 100 }
      : a,
  );
}

/* ─── What a restore may write ───────────────────────────────────────── */

/** A row the screens can index: an id, an amount and a date. */
function isRow(v: unknown): boolean {
  if (!v || typeof v !== 'object') return false;
  const t = v as Record<string, unknown>;
  return (
    typeof t.id === 'string' &&
    t.id !== '' &&
    typeof t.amount === 'number' &&
    Number.isFinite(t.amount) &&
    typeof t.date === 'string' &&
    Number.isFinite(Date.parse(t.date))
  );
}

/** The rows a backup lists, or null when it lists none (the ledger then stays as it is). */
function rowsOf(parsed: unknown): unknown[] | null {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== 'object') return null;
  const rows = (parsed as { transactions?: unknown }).transactions;
  return Array.isArray(rows) ? rows : null;
}

/** How many rows of a backup a restore leaves out because the screens could not show them. */
export function unreadableRows(parsed: unknown): number {
  let n = 0;
  for (const t of rowsOf(parsed) ?? []) if (!isRow(t)) n++;
  return n;
}

/**
 * A ledger name the app knows. Another spelling ('Business') is read as the
 * one it means, anything else as 개인 — where the row shows and can be fixed,
 * instead of in no ledger at all.
 */
function withScope<T>(x: T): T {
  if (!x || typeof x !== 'object') return x;
  const scope = (x as { scope?: unknown }).scope;
  if (scope === undefined || scope === 'personal' || scope === 'business') return x;
  const s = typeof scope === 'string' ? scope.trim().toLowerCase() : '';
  return { ...x, scope: s === 'business' ? 'business' : 'personal' };
}

/**
 * Replace the stored data with a parsed backup. Only what the file contains is
 * written — a key it lacks keeps its value.
 *
 * A row the screens could not show (an old remote edit's date this browser
 * does not read, an amount stored as null) is left out and counted in
 * `unreadable`: one bad row must not keep the rest of a backup from coming
 * back. Throws — before anything is written — when the file is not a backup:
 * not an object, or rows of which not one can be read.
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

  const listed = rowsOf(body);
  const readable = listed?.filter(isRow) ?? null;
  if (listed && listed.length > 0 && readable?.length === 0) {
    throw new Error('잘못된 백업 파일이에요');
  }
  const fileTx = readable ? (readable.map(withScope) as Transaction[]) : null;
  const dev = fromDevice(body, fileTx);
  const gone = fileTx?.filter((t) => dev.cancelled.has(t.id)) ?? [];

  const result: ImportResult = {
    transactions: 0,
    unreadable: (listed?.length ?? 0) - (fileTx?.length ?? 0),
  };
  for (const p of PERSISTED) {
    let value = body[p.field];
    if (p.text) {
      // Plain text, the way the app reads it back — never JSON-quoted.
      if (typeof value === 'string' && p.text(value)) writeStorageText(p.key, value);
      continue;
    }
    if (!fitsShape(p.shape, value)) continue;
    if (p.key === KEYS.transactions && fileTx) {
      value = [...dev.rows, ...fileTx.filter((t) => !dev.cancelled.has(t.id))];
    } else if (Array.isArray(value)) {
      // Every list whose items name a ledger — accounts, 정기결제, 대출, 마이너스
      // 통장, 보류함 …: an item filed under another spelling would hand it on to
      // each row its generator posts.
      value = value.map(withScope);
      if (p.key === KEYS.accounts) {
        value = withDeltas(value as Account[], dev.rows, gone);
      } else if (p.key === KEYS.inboxLog && dev.log) {
        value = [...dev.log, ...(value as unknown[])];
      }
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

/** Wipe the ledger. The on-device copy made just before (performAutoBackup) stays, to undo it. */
export function clearAll() {
  if (typeof window === 'undefined') return;
  const keys = new Set<string>([
    ...(Object.values(KEYS) as string[]),
    ...PERSISTED.map((p) => p.key),
  ]);
  for (const k of keys) window.localStorage.removeItem(k);
  // Device-local state outside the registry
  for (const k of [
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
