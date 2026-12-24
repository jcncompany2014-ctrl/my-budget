import { timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { pushStore, seoulDay } from '@/lib/server/push-store';
import { sendPush, vapidKeys } from '@/lib/server/web-push';

/**
 * GET /api/push/send ← the morning run (vercel.json: 09:00 in Seoul). Sends
 * each phone what its plan says for today. The run may be started twice for
 * one day; the second finds the day already sent.
 */

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** Vercel calls with `Authorization: Bearer <CRON_SECRET>`; without the secret nobody can. */
function allowed(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const want = Buffer.from(`Bearer ${secret}`);
  const got = Buffer.from(req.headers.get('authorization') ?? '');
  return want.length === got.length && timingSafeEqual(want, got);
}

/** From this many days without the app opened, a notice says which day it knows. */
const STALE_DAYS = 3;

/** ' · 12/20 기록 기준' once the plan is old: money has moved that the app never saw. */
function asOf(planDay: string | undefined, today: string): string | null {
  if (!planDay || Date.parse(today) - Date.parse(planDay) < STALE_DAYS * 86_400_000) return null;
  const [, month, day] = planDay.split('-').map(Number);
  return `${month}/${day} 기록 기준`;
}

export async function GET(req: NextRequest) {
  if (!allowed(req)) return json({ error: 'unauthorized' }, 401);
  const store = pushStore();
  const keys = vapidKeys();
  if (!store || !keys) return json({ error: 'not-configured' }, 503);

  const today = seoulDay(new Date());
  let sent = 0;
  let failed = 0;
  for (const box of await store.boxes()) {
    try {
      const record = await store.read(box);
      if (!record || record.sentDay === today) continue;
      const alert = record.plan.find((a) => a.day === today);
      if (!alert) continue;
      const message = JSON.stringify({
        title: alert.title,
        body: [alert.body, asOf(record.planDay, today)].filter(Boolean).join(' · ') || undefined,
        href: alert.href,
        tag: today,
      });
      const results = await Promise.all(
        record.devices.map((d) => sendPush(d, message, keys, `day-${today}`)),
      );
      const ok = results.filter((r) => r === 'sent').length;
      sent += ok;
      failed += results.filter((r) => r === 'failed').length;
      const devices = record.devices.filter((_, i) => results[i] !== 'gone');
      if (devices.length === 0) await store.remove(box);
      // Not marked while nothing got through: a second run may still deliver it.
      else if (ok > 0 || devices.length < record.devices.length) {
        await store.write(box, {
          ...record,
          devices,
          sentDay: ok > 0 ? today : record.sentDay,
        });
      }
    } catch {
      failed += 1;
    }
  }
  console.info(`push run ${today} sent=${sent} failed=${failed}`);
  return json({ ok: true, sent, failed });
}
