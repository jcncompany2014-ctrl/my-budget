'use client';

import { CATEGORIES } from '@/lib/categories';
import { localDayKey, localTimeHHMM } from '@/lib/dates';
import { saveFile } from '@/lib/save-file';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue } from '@/lib/store-factory';
import type { CustomCategory, Transaction } from '@/lib/types';

const HEADERS = ['일자', '시간', '구분', '카테고리', '소비처/거래처', '메모', '금액', '계좌'];

const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;

/**
 * One row per transaction. Dates are written as YYYY-MM-DD / HH:MM (not the
 * locale form "2026. 11. 14.") so the file sorts in a spreadsheet and reads
 * back in through CSV import unchanged. Categories and accounts go by name —
 * my own categories too; a row of a deleted account says so instead of an id.
 */
export function transactionsToCSV(
  txs: Transaction[],
  accountsById: Record<string, { name: string }>,
  customCategories: readonly CustomCategory[] = readStorageValue<CustomCategory[]>(
    KEYS.customCategories,
    [],
  ),
): string {
  const custom = new Map(
    (Array.isArray(customCategories) ? customCategories : []).map((c) => [c.id, c.name]),
  );
  const rows = [HEADERS.join(',')];
  for (const t of txs) {
    const type = t.transferPairId ? '이체' : t.amount > 0 ? '수입' : '지출';
    rows.push(
      [
        localDayKey(t.date),
        localTimeHHMM(t.date),
        type,
        quote(CATEGORIES[t.cat]?.name ?? custom.get(t.cat) ?? t.cat),
        quote(t.merchant || ''),
        quote(t.memo || ''),
        Math.round(t.amount),
        quote(accountsById[t.acc]?.name ?? '삭제된 계좌'),
      ].join(','),
    );
  }
  return rows.join('\n');
}

/** Resolves false when the share sheet was dismissed. The BOM keeps Excel from garbling Hangul. */
export function downloadCSV(filename: string, content: string): Promise<boolean> {
  return saveFile(filename, new Blob(['﻿' + content], { type: 'text/csv;charset=utf-8;' }));
}
