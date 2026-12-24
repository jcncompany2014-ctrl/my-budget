import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE, PUT } from '@/app/api/push/route';
import { GET as RUN } from '@/app/api/push/send/route';
import { cleanPlan, isAppPath } from '@/lib/alert-day';
import { boxIdForKey } from '@/lib/server/inbox-store';
import { pushStore } from '@/lib/server/push-store';
import { encryptFor, isPushTarget, vapidHeader, vapidKeys } from '@/lib/server/web-push';

const raw = (s: string) => Buffer.from(s, 'base64url');
/** Node drops a key's leading zero bytes, one key in 256. */
const whole = (key: Buffer) => Buffer.concat([Buffer.alloc(32 - key.length), key]);

/** A browser's side of a subscription. */
function browser(endpoint = 'https://web.push.apple.com/abc') {
  const ec = createECDH('prime256v1');
  ec.generateKeys();
  const auth = Buffer.from('0123456789abcdef');
  return {
    target: {
      endpoint,
      p256dh: ec.getPublicKey().toString('base64url'),
      auth: auth.toString('base64url'),
    },
    /** What the browser reads out of a message. */
    open(body: Buffer): string {
      const salt = body.subarray(0, 16);
      const theirs = body.subarray(21, 86);
      const sealed = body.subarray(86);
      const h = (ikm: Buffer, s: Buffer, info: Buffer, n: number) =>
        Buffer.from(hkdfSync('sha256', ikm, s, info, n));
      const ikm = h(
        ec.computeSecret(theirs),
        auth,
        Buffer.concat([Buffer.from('WebPush: info\0'), ec.getPublicKey(), theirs]),
        32,
      );
      const d = createDecipheriv(
        'aes-128-gcm',
        h(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16),
        h(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12),
      );
      d.setAuthTag(sealed.subarray(-16));
      const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
      expect(plain.at(-1)).toBe(2);
      return plain.subarray(0, -1).toString('utf8');
    },
  };
}

describe('web push encryption', () => {
  it('matches the example in RFC 8291', () => {
    const body = encryptFor(
      {
        p256dh:
          'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
      },
      raw('V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24').toString('utf8'),
      {
        privateKey: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
        salt: 'DGv6ra1nlYgDCS1FRnbzlw',
      },
    );
    expect(body.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    );
  });

  it('a Korean message comes back as written', () => {
    const b = browser();
    expect(b.open(encryptFor(b.target, '내일 134만원 나가요'))).toBe('내일 134만원 나가요');
  });

  it('refuses a message that does not fit', () => {
    expect(() => encryptFor(browser().target, 'x'.repeat(4000))).toThrow();
  });

  it('signs a token the push service can check', () => {
    const ec = createECDH('prime256v1');
    ec.generateKeys();
    const point = ec.getPublicKey();
    const keys = {
      publicKey: point.toString('base64url'),
      privateKey: whole(ec.getPrivateKey()).toString('base64url'),
      subject: 'https://example.com',
    };
    const now = Date.UTC(2026, 11, 25);
    const header = vapidHeader('https://web.push.apple.com/abc', keys, now);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
    if (!m) throw new Error(header);
    expect(m[4]).toBe(keys.publicKey);
    expect(JSON.parse(raw(m[1]).toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(JSON.parse(raw(m[2]).toString())).toEqual({
      aud: 'https://web.push.apple.com',
      exp: now / 1000 + 12 * 3600,
      sub: 'https://example.com',
    });
    const key = createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url'),
      },
    });
    const ok = verify(
      'sha256',
      Buffer.from(`${m[1]}.${m[2]}`),
      { key, dsaEncoding: 'ieee-p1363' },
      raw(m[3]),
    );
    expect(ok).toBe(true);
  });

  it('only ever calls a browser maker’s push service', () => {
    const t = browser().target;
    expect(isPushTarget(t)).toBe(true);
    expect(isPushTarget({ ...t, endpoint: 'https://fcm.googleapis.com/fcm/send/x' })).toBe(true);
    for (const endpoint of [
      'http://web.push.apple.com/abc',
      'https://web.push.apple.com.example.com/abc',
      'https://web.push.apple.com:8443/abc',
      'https://169.254.169.254/latest',
      'https://localhost/x',
      'nonsense',
    ]) {
      expect(isPushTarget({ ...t, endpoint })).toBe(false);
    }
    expect(isPushTarget({ ...t, auth: 'AAAA' })).toBe(false);
    expect(isPushTarget({ ...t, p256dh: 'AAAA' })).toBe(false);
    expect(isPushTarget(null)).toBe(false);
  });
});

describe('cleanPlan', () => {
  it('keeps the known fields, one entry a day', () => {
    expect(
      cleanPlan([
        { day: '2026-12-26', title: 'a', href: '/', extra: 1 },
        { day: '2026-12-26', title: 'b', href: '/holds', body: 'x' },
      ]),
    ).toEqual([{ day: '2026-12-26', title: 'b', href: '/holds', body: 'x' }]);
    expect(cleanPlan([])).toEqual([]);
  });

  it('refuses anything else', () => {
    expect(cleanPlan('no')).toBeNull();
    expect(cleanPlan([{ day: '12/26', title: 'a', href: '/' }])).toBeNull();
    expect(cleanPlan([{ day: '2026-12-26', title: '', href: '/' }])).toBeNull();
    expect(cleanPlan([{ day: '2026-12-26', title: 'a', href: 'https://x.y' }])).toBeNull();
    expect(cleanPlan(new Array(63).fill({ day: '2026-12-26', title: 'a', href: '/' }))).toBeNull();
    expect(isAppPath('//evil.example')).toBe(false);
    expect(isAppPath('/\\evil.example')).toBe(false);
  });
});

describe('/api/push and the morning run', () => {
  const KEY = 'PushKey_0123456789abcdefghijklmnop';
  const SECRET = 'a-secret-of-at-least-16';
  const fetched = vi.fn();
  let phone: ReturnType<typeof browser>;

  const plan = [
    { day: '2026-12-26', title: '내일 50만원 나가요', body: '월세 50만', href: '/' },
    { day: '2026-12-28', title: '노트북, 살지 정할 때예요', href: '/holds' },
  ];
  const put = (body: unknown, key = KEY) =>
    PUT(
      new NextRequest('http://localhost/api/push', {
        method: 'PUT',
        headers: { 'x-inbox-key': key },
        body: JSON.stringify(body),
      }),
    );
  const run = (auth = `Bearer ${SECRET}`) =>
    RUN(new NextRequest('http://localhost/api/push/send', { headers: { authorization: auth } }));
  const at = (iso: string) => vi.setSystemTime(new Date(iso));
  const stored = async () => pushStore()?.read(await boxIdForKey(KEY));

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    at('2026-12-26T00:00:20Z'); // 09:00 in Seoul
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const ec = createECDH('prime256v1');
    ec.generateKeys();
    vi.stubEnv('NEXT_PUBLIC_VAPID_PUBLIC_KEY', ec.getPublicKey().toString('base64url'));
    vi.stubEnv(
      'VAPID_PRIVATE_KEY',
      Buffer.concat([Buffer.alloc(32), ec.getPrivateKey()])
        .subarray(-32)
        .toString('base64url'),
    );
    vi.stubEnv('CRON_SECRET', SECRET);
    fetched.mockReset().mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal('fetch', fetched);
    phone = browser();
    await pushStore()?.remove(await boxIdForKey(KEY));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const save = (extra = {}) => put({ device: 'phone01', target: phone.target, plan, ...extra });
  const lastMessage = () => JSON.parse(phone.open(Buffer.from(fetched.mock.lastCall?.[1].body)));

  it('sends the day’s notice once, however often the run starts', async () => {
    expect((await save()).status).toBe(200);
    expect(fetched).not.toHaveBeenCalled();
    expect(await (await run()).json()).toEqual({ ok: true, sent: 1, failed: 0 });
    expect(fetched.mock.lastCall?.[0]).toBe(phone.target.endpoint);
    expect(lastMessage()).toEqual({
      title: '내일 50만원 나가요',
      body: '월세 50만',
      href: '/',
      tag: '2026-12-26',
    });
    await run();
    // A new plan the same day does not send it again either.
    await save();
    await run();
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('goes by the day in Seoul and is quiet when nothing is planned', async () => {
    await save();
    at('2026-12-27T00:00:00Z');
    expect((await (await run()).json()).sent).toBe(0);
    at('2026-12-27T15:30:00Z'); // 28일 00:30 in Seoul
    expect((await (await run()).json()).sent).toBe(1);
  });

  it('says which day it knows once the app has not been opened for three days', async () => {
    at('2026-12-26T00:00:20Z');
    await save();
    at('2026-12-28T00:00:20Z');
    await run();
    expect(lastMessage().body).toBeUndefined();
    at('2026-12-25T00:00:20Z');
    await pushStore()?.remove(await boxIdForKey(KEY));
    await save();
    at('2026-12-28T00:00:20Z');
    await run();
    expect(lastMessage().body).toBe('12/25 기록 기준');
    // After what the notice says of itself.
    at('2026-12-20T00:00:20Z');
    await save();
    at('2026-12-26T00:00:20Z');
    await run();
    expect(lastMessage().body).toBe('월세 50만 · 12/20 기록 기준');
  });

  it('a notice that did not get through is tried again by a second run', async () => {
    await save();
    fetched.mockResolvedValueOnce(new Response(null, { status: 500 }));
    expect(await (await run()).json()).toEqual({ ok: true, sent: 0, failed: 1 });
    expect((await (await run()).json()).sent).toBe(1);
  });

  it('forgets a phone that dropped its subscription', async () => {
    await save();
    fetched.mockResolvedValueOnce(new Response(null, { status: 410 }));
    await run();
    expect(await stored()).toBeNull();
  });

  it('the switch is seen to work at once, and a failure is reported', async () => {
    const hello = { day: '2026-12-26', title: '알림이 켜졌어요', href: '/' };
    expect((await save({ hello })).status).toBe(200);
    expect(lastMessage().title).toBe('알림이 켜졌어요');
    await pushStore()?.remove(await boxIdForKey(KEY));
    fetched.mockRejectedValueOnce(new Error('down'));
    expect((await save({ hello })).status).toBe(502);
    expect(await stored()).toBeNull();
  });

  it('keeps one entry per phone, and removes only the phone that left', async () => {
    await save();
    await save({ target: browser('https://web.push.apple.com/new').target });
    await save({ device: 'tablet1', target: browser('https://web.push.apple.com/tab').target });
    expect((await stored())?.devices.map((d) => d.device)).toEqual(['tablet1', 'phone01']);
    const del = (device: string) =>
      DELETE(
        new NextRequest(`http://localhost/api/push?device=${device}`, {
          method: 'DELETE',
          headers: { 'x-inbox-key': KEY },
        }),
      );
    await del('phone01');
    expect((await stored())?.devices.map((d) => d.device)).toEqual(['tablet1']);
    await del('tablet1');
    expect(await stored()).toBeNull();
  });

  it("a key that is not the public key's pair counts as not set up", async () => {
    const other = createECDH('prime256v1');
    other.generateKeys();
    expect(vapidKeys()).not.toBeNull();
    vi.stubEnv('VAPID_PRIVATE_KEY', whole(other.getPrivateKey()).toString('base64url'));
    expect(vapidKeys()).toBeNull();
  });

  it('refuses strangers, bad bodies and an unconfigured server', async () => {
    expect((await run('Bearer nope')).status).toBe(401);
    expect((await run('')).status).toBe(401);
    expect((await put({}, 'short')).status).toBe(401);
    expect((await save({ target: { ...phone.target, endpoint: 'https://a.b/c' } })).status).toBe(
      400,
    );
    expect((await save({ device: '../x' })).status).toBe(400);
    expect((await save({ plan: 'x' })).status).toBe(400);
    vi.stubEnv('CRON_SECRET', '');
    expect((await run('Bearer ')).status).toBe(401);
    vi.stubEnv('VAPID_PRIVATE_KEY', '');
    expect((await save()).status).toBe(503);
  });
});
