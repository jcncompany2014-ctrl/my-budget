'use client';

import { applyBackup, type ImportResult } from '@/lib/backup';
import { AUTO_BACKUP_KEY as KEY, AUTO_BACKUP_META_KEY as META_KEY } from '@/lib/safe-storage';
import { backupDocument, serverBackupActive } from '@/lib/server-backup';

const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function shouldAutoBackup(): boolean {
  if (typeof window === 'undefined') return false;
  const meta = window.localStorage.getItem(META_KEY);
  if (!meta) return true;
  try {
    const at = new Date(meta).getTime();
    return Date.now() - at > ONE_WEEK_MS;
  } catch {
    return true;
  }
}

/** A second copy of everything, inside the same ~5 MB — spliced from the stored strings, not re-serialised. */
export function performAutoBackup(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(KEY, backupDocument({ withInboxKey: true }).text);
    window.localStorage.setItem(META_KEY, new Date().toISOString());
    return true;
  } catch {
    return false; // no room for a second copy
  }
}

export function lastAutoBackupAt(): Date | null {
  if (typeof window === 'undefined') return null;
  // A date without its copy is no restore point.
  if (!window.localStorage.getItem(KEY)) return null;
  const meta = window.localStorage.getItem(META_KEY);
  if (!meta) return null;
  try {
    return new Date(meta);
  } catch {
    return null;
  }
}

/**
 * Restore the local copy through the same path as a backup file (late notices
 * kept, queue re-read). What was restored — or 'none' when there is no copy,
 * 'unreadable' when the copy cannot be read, 'failed' when it could not be
 * written back.
 */
export function restoreLastAutoBackup(): ImportResult | 'none' | 'unreadable' | 'failed' {
  if (typeof window === 'undefined') return 'none';
  const raw = window.localStorage.getItem(KEY);
  if (!raw) return 'none';
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 'unreadable';
  }
  if (!parsed || typeof parsed !== 'object') return 'unreadable';
  try {
    return applyBackup(parsed);
  } catch {
    return 'failed';
  }
}

/**
 * Run on app start. Saves a local snapshot if none in the last week — unless a
 * server backup was saved within the last three days: that copy is newer and
 * kept elsewhere, and the local one only halves the storage quota, so once it
 * is a week old it is removed instead (and comes back once the server backup
 * lapses). Until then it stays: it may be the copy made just before a version
 * changed the data (lib/data-fixes.ts).
 */
export function ensureAutoBackup() {
  if (typeof window === 'undefined') return;
  if (serverBackupActive()) {
    if (!shouldAutoBackup()) return;
    window.localStorage.removeItem(KEY);
    window.localStorage.removeItem(META_KEY);
    return;
  }
  if (shouldAutoBackup()) {
    performAutoBackup();
  }
}
