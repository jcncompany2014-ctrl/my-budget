'use client';

import type { BusinessProfile } from '@/lib/business-profile';
import { allTransactions, commitGenerated } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue, writeStorageValue } from '@/lib/store-factory';
import type { Account, Employee, Transaction } from '@/lib/types';

/** The profile without its payroll cursor — written only when there was one to drop. */
function dropCursor(profile: BusinessProfile) {
  if (!profile.payrollPostedThrough) return;
  const off = { ...profile };
  delete off.payrollPostedThrough;
  writeStorageValue(KEYS.businessProfile, off);
}

/**
 * Posts each active employee's pay on the payroll day, out of the business
 * main account.
 *
 * `payrollPostedThrough` on the profile is the cursor. The first run after auto
 * payroll is switched on only stamps it — switching the option on used to post
 * the last three months of wages in one go. Switching it off drops the cursor.
 * An employee is not paid for a payday before their start date.
 *
 * With nobody active there is nothing to do: the ledger and the accounts are
 * not read. (A cursor left from earlier is dropped then, so the first employee
 * added later starts from that day instead of being paid for past months.)
 */
export function ensureAutoPayroll() {
  if (typeof window === 'undefined') return;

  const active = readStorageValue<Employee[]>(KEYS.employees, []).filter((e) => e?.active);
  const profile = readStorageValue<BusinessProfile | null>(KEYS.businessProfile, null);
  if (!profile) return;
  if (!profile.autoPayroll || active.length === 0) {
    dropCursor(profile);
    return;
  }

  const now = new Date();
  const stamp = now.toISOString();
  if (!profile.payrollPostedThrough) {
    writeStorageValue(KEYS.businessProfile, { ...profile, payrollPostedThrough: stamp });
    return;
  }
  const settled = new Date(profile.payrollPostedThrough).getTime();

  const paydays: Date[] = [];
  for (let i = 2; i >= 0; i--) {
    const m = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const lastDay = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
    const day = Math.min(Math.max(1, profile.payrollDay || 25), lastDay);
    const payday = new Date(m.getFullYear(), m.getMonth(), day, 9, 0, 0);
    if (payday <= now && payday.getTime() > settled) paydays.push(payday);
  }
  if (paydays.length === 0) return;

  const accounts = readStorageValue<Account[]>(KEYS.accounts, []);
  const biz = accounts.filter((a) => a.scope === 'business');
  const acc =
    biz.find((a) => a.main) ??
    biz.find((a) => a.type !== 'card' && a.type !== 'receivable') ??
    biz[0];

  const toAdd: Transaction[] = [];
  if (acc) {
    const due: { id: string; payday: Date; e: Employee }[] = [];
    for (const payday of paydays) {
      const endOfPayday = new Date(payday);
      endOfPayday.setHours(23, 59, 59, 999);
      for (const e of active) {
        // Not hired yet on that payday (an unreadable date does not block pay).
        if (new Date(e.startDate).getTime() > endOfPayday.getTime()) continue;
        due.push({ id: `payroll-${payday.getFullYear()}-${payday.getMonth()}-${e.id}`, payday, e });
      }
    }
    const wanted = new Set(due.map((d) => d.id));
    const existing = new Set<string>();
    if (wanted.size > 0) {
      for (const t of allTransactions()) if (wanted.has(t.id)) existing.add(t.id);
    }
    for (const { id, payday, e } of due) {
      if (existing.has(id)) continue;
      toAdd.push({
        id,
        date: payday.toISOString(),
        amount: -Math.round(e.baseSalary * (1 + (profile.socialInsuranceRate ?? 10) / 100)),
        cat: 'biz_payroll',
        merchant: e.name,
        memo: `${payday.getMonth() + 1}월 인건비 (자동) · 4대보험 포함`,
        acc: acc.id,
        scope: 'business',
        recurring: true,
      });
    }
  }

  // Rows (and their balances) first, then the cursor.
  commitGenerated(toAdd);
  // The paydays have passed whether or not anyone was paid.
  writeStorageValue(KEYS.businessProfile, { ...profile, payrollPostedThrough: stamp });
}
