import type { NextRequest } from 'next/server';
import { type AlertDay, cleanPlan } from '@/lib/alert-day';
import { boxIdForKey, isValidInboxKey } from '@/lib/server/inbox-store';
import { type PushStore, pushStore, seoulDay } from '@/lib/server/push-store';
import { isPushTarget, sendPush, type VapidKeys, vapidKeys } from '@/lib/server/web-push';

/**
 * Morning notifications, filed under the same secret as the inbox and the
 * backups (`x-inbox-key`, never in the URL).
 *
 *   PUT    /api/push  { device, target, plan, hello? }  ← this phone, and what to say on which day.
 *                                                         `hello` is sent at once: the switch was just turned on
 *   DELETE /api/push?device=ID                          ← stop notifying this phone
 */

export const dynamic = 'force-dynamic';

const MAX_BYTES = 64 * 1024;
const MAX_DEVICES = 4;
const DEVICE = /^[a-z0-9]{6,16}$/;

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function note(method: string, box: string, outcome: string) {
  console.info(`push ${method} ${box.slice(0, 6)} ${outcome}`);
}

type Opened =
  | { ok: false; error: Response }
  | { ok: true; store: PushStore; keys: VapidKeys; box: string };

async function open(req: NextRequest): Promise<Opened> {
  const key = req.headers.get('x-inbox-key') ?? '';
  if (!isValidInboxKey(key)) return { ok: false, error: json({ error: 'bad-key' }, 401) };
  const store = pushStore();
  const keys = vapidKeys();
  if (!store || !keys) return { ok: false, error: json({ error: 'not-configured' }, 503) };
  return { ok: true, store, keys, box: await boxIdForKey(key) };
}

export async function PUT(req: NextRequest) {
  const o = await open(req);
  if (!o.ok) return o.error;
  const text = await req.text();
  if (text.length > MAX_BYTES) return json({ error: 'too-large' }, 413);
  let body: { device?: unknown; target?: unknown; plan?: unknown; hello?: unknown } | null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const device = typeof body?.device === 'string' ? body.device : '';
  const plan = cleanPlan(body?.plan);
  const target = body?.target;
  if (!DEVICE.test(device) || !plan || !isPushTarget(target)) {
    return json({ error: 'bad-request' }, 400);
  }
  const mine = { device, endpoint: target.endpoint, p256dh: target.p256dh, auth: target.auth };

  const [hello] = cleanPlan(body?.hello ? [body.hello] : []) ?? [];
  if (hello) {
    const result = await sendPush(mine, messageOf(hello), o.keys, 'hello');
    if (result !== 'sent') {
      note('PUT', o.box, `hello-${result}`);
      return json({ error: 'not-delivered' }, 502);
    }
  }
  try {
    const old = await o.store.read(o.box);
    const others = (old?.devices ?? []).filter(
      (d) => d.device !== device && d.endpoint !== mine.endpoint,
    );
    await o.store.write(o.box, {
      v: 1,
      devices: [mine, ...others].slice(0, MAX_DEVICES),
      plan,
      planDay: seoulDay(new Date()),
      sentDay: old?.sentDay,
    });
  } catch {
    note('PUT', o.box, 'store-failed');
    return json({ error: 'store-failed' }, 502);
  }
  note('PUT', o.box, `saved days=${plan.length}`);
  return json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const o = await open(req);
  if (!o.ok) return o.error;
  const device = req.nextUrl.searchParams.get('device') ?? '';
  if (!DEVICE.test(device)) return json({ error: 'bad-request' }, 400);
  try {
    const old = await o.store.read(o.box);
    const left = (old?.devices ?? []).filter((d) => d.device !== device);
    if (old && left.length > 0) await o.store.write(o.box, { ...old, devices: left });
    else if (old) await o.store.remove(o.box);
  } catch {
    note('DELETE', o.box, 'store-failed');
    return json({ error: 'store-failed' }, 502);
  }
  note('DELETE', o.box, 'ok');
  return json({ ok: true });
}

const messageOf = (a: AlertDay) =>
  JSON.stringify({ title: a.title, body: a.body, href: a.href, tag: a.day });
