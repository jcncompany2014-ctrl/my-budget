'use client';

import { allAccounts } from '@/lib/accounts';
import type { AlertDay } from '@/lib/alert-day';
import { alertPlan } from '@/lib/alert-plan';
import { todayKey } from '@/lib/dates';
import { generationOf } from '@/lib/dirty';
import { readHolds } from '@/lib/holds';
import { readMoneyChecks } from '@/lib/money-check';
import { holdsForActions } from '@/lib/next-actions';
import { readPrinciples } from '@/lib/principles';
import { fxRateToKRW } from '@/lib/quotes';
import { deviceId } from '@/lib/server-backup';
import { allTransactions } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { createValueStore, readStorageValue, writeStorageValue } from '@/lib/store-factory';
import { readTaxpayerType } from '@/lib/taxpayer';
import type { Employee, Loan, RecurringItem } from '@/lib/types';

/**
 * Morning notifications on this phone. The switch subscribes the browser and
 * uploads the days worked out by lib/alert-plan.ts; from then on every change
 * that moves a day replaces them, on the same beat as the server backup.
 */

const PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? '';

export type PushState = {
  on?: boolean;
  /** The address the phone is filed under — not the one in use any more after a change. */
  key?: string;
  /** What the server holds, as text: nothing is sent while it still says the same. */
  sent?: string;
  /** The next notice, for the settings row. */
  next?: AlertDay | null;
};

export const usePushState = createValueStore<PushState>(KEYS.push, {});
const read = () => readStorageValue<PushState>(KEYS.push, {});
const write = (st: PushState) => writeStorageValue(KEYS.push, st);
const inboxKey = () => readStorageValue<string | null>(KEYS.inboxKey, null);

/** Set up on the server, and a browser that can: on iPhone only the app on the Home Screen. */
export const pushAvailable = (): boolean =>
  !!PUBLIC_KEY &&
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  'PushManager' in window &&
  'Notification' in window;

/** What a notice is worked out from. */
const SOURCES = [
  KEYS.accounts,
  KEYS.transactions,
  KEYS.recurring,
  KEYS.loans,
  KEYS.holds,
  KEYS.moneyChecks,
  KEYS.principles,
  KEYS.taxpayerType,
  KEYS.employees,
  KEYS.inboxKey,
  KEYS.push,
] as const;

export function currentPlan(now = new Date()): AlertDay[] {
  const tx = allTransactions();
  return alertPlan({
    accounts: allAccounts(),
    tx,
    recurring: readStorageValue<RecurringItem[]>(KEYS.recurring, []),
    loans: readStorageValue<Loan[]>(KEYS.loans, []),
    holds: holdsForActions(readHolds(), tx),
    checks: readMoneyChecks(),
    principles: readPrinciples(),
    taxpayer: readTaxpayerType(),
    hasEmployees: readStorageValue<Employee[]>(KEYS.employees, []).some((e) => e.active),
    usdKrw: fxRateToKRW('USD'),
    now,
  });
}

/** The day is part of it: opening the app is what makes the plan current, changed or not. */
const sentText = (endpoint: string, plan: AlertDay[]) =>
  JSON.stringify([endpoint, todayKey(), plan]);

const targetOf = (sub: PushSubscription) => {
  const j = sub.toJSON();
  return { endpoint: sub.endpoint, p256dh: j.keys?.p256dh ?? '', auth: j.keys?.auth ?? '' };
};

const put = (key: string, body: unknown) =>
  fetch('/api/push', {
    method: 'PUT',
    headers: { 'x-inbox-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    // Goes out even as the app is being left.
    keepalive: true,
  });

const forget = (key: string) =>
  fetch(`/api/push?device=${deviceId(key)}`, {
    method: 'DELETE',
    headers: { 'x-inbox-key': key },
    keepalive: true,
  }).catch(() => null);

async function subscription(create: boolean): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return null;
  const had = await reg.pushManager.getSubscription();
  if (had || !create) return had;
  return reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: PUBLIC_KEY,
  });
}

export type PushTurnOn = 'on' | 'denied' | 'failed';

/** Ask, subscribe and file this phone. The first notice comes at once, so it is seen to work. */
export async function turnPushOn(): Promise<PushTurnOn> {
  const key = inboxKey();
  if (!key || !pushAvailable()) return 'failed';
  try {
    // First thing after the tap: Safari only asks while handling it.
    if ((await Notification.requestPermission()) !== 'granted') return 'denied';
    const sub = await subscription(true);
    if (!sub) return 'failed';
    const plan = currentPlan();
    const next = plan[0] ?? null;
    const target = targetOf(sub);
    const hello: AlertDay = { day: todayKey(), title: '알림이 켜졌어요', href: '/' };
    const r = await put(key, { device: deviceId(key), target, plan, hello });
    if (!r.ok) {
      // Dropped, so that the next try starts from a fresh one.
      await sub.unsubscribe().catch(() => false);
      return 'failed';
    }
    write({ on: true, key, sent: sentText(target.endpoint, plan), next });
    return 'on';
  } catch {
    return 'failed';
  }
}

export async function turnPushOff(): Promise<void> {
  const { key } = read();
  write({});
  if (key) await forget(key);
  try {
    await (await subscription(false))?.unsubscribe();
  } catch {
    // The server no longer sends to it either way.
  }
}

// What the last pass looked at; nothing is worked out again until it moves.
let seen = '';
let busy = false;

/** Keep what the server holds in step with the ledger. Cheap when nothing changed. */
export async function syncPush(): Promise<void> {
  const st = read();
  if (!st.on || busy || !pushAvailable()) return;
  const mark = `${todayKey()}:${generationOf(SOURCES)}`;
  if (mark === seen) return;
  busy = true;
  try {
    const key = inboxKey();
    const sub = Notification.permission === 'granted' ? await subscription(true) : null;
    // Switched off in the phone's settings, or auto-record is gone: say so on the row.
    if (!key || !sub) {
      write({});
      if (st.key) await forget(st.key);
      return;
    }
    const target = targetOf(sub);
    const plan = currentPlan();
    const text = sentText(target.endpoint, plan);
    if (text !== st.sent || key !== st.key) {
      const r = await put(key, { device: deviceId(key), target, plan });
      if (!r.ok) {
        // Refused: asked again once something changes, or on the next launch.
        seen = mark;
        return;
      }
      if (st.key && st.key !== key) await forget(st.key);
      write({ on: true, key, sent: text, next: plan[0] ?? null });
    }
    // Its own write moved the counter too.
    seen = `${todayKey()}:${generationOf(SOURCES)}`;
  } catch {
    // Offline: tried again on the next beat.
  } finally {
    busy = false;
  }
}
