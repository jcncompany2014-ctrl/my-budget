import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  type KeyObject,
  randomBytes,
  sign,
} from 'node:crypto';

/**
 * Web Push with Node's own crypto: the message is encrypted for one browser
 * (RFC 8291 over the aes128gcm coding of RFC 8188), so the push service that
 * carries it cannot read it, and the request is signed with this app's key
 * pair (VAPID, RFC 8292).
 */

export type PushTarget = {
  endpoint: string;
  /** The browser's public key (65 bytes) and shared secret (16 bytes), base64url. */
  p256dh: string;
  auth: string;
};

export type VapidKeys = {
  /** base64url: the 65-byte public point and the 32-byte private number. */
  publicKey: string;
  privateKey: string;
  /** A URL (or mailto:) the push service may contact. */
  subject: string;
};

const RECORD_SIZE = 4096;
/** What one record holds: the record less its tag, the padding mark and the 86-byte header. */
const MAX_PLAINTEXT = RECORD_SIZE - 16 - 1 - 86;

/** The push services of the browsers there are; nothing else is ever called. */
const HOSTS = [
  /^web\.push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];

const raw = (s: string) => Buffer.from(s, 'base64url');

export function isPushTarget(t: unknown): t is PushTarget {
  const s = t as Partial<PushTarget> | null;
  if (!s || typeof s !== 'object') return false;
  if (typeof s.endpoint !== 'string' || s.endpoint.length > 1024) return false;
  if (typeof s.p256dh !== 'string' || typeof s.auth !== 'string') return false;
  let url: URL;
  try {
    url = new URL(s.endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '') return false;
  if (!HOSTS.some((h) => h.test(url.hostname))) return false;
  const point = raw(s.p256dh);
  return point.length === 65 && point[0] === 4 && raw(s.auth).length === 16;
}

const hkdf = (ikm: Buffer, salt: Buffer, info: Buffer, length: number) =>
  Buffer.from(hkdfSync('sha256', ikm, salt, info, length));

/**
 * The encrypted body for one browser. `fixed` sets the values that are random
 * in real use, for checking against the example in RFC 8291.
 */
export function encryptFor(
  target: Pick<PushTarget, 'p256dh' | 'auth'>,
  message: string,
  fixed?: { privateKey: string; salt: string },
): Buffer {
  const plain = Buffer.from(message, 'utf8');
  if (plain.length > MAX_PLAINTEXT) throw new Error('push message too long');
  const theirs = raw(target.p256dh);
  const mine = createECDH('prime256v1');
  if (fixed) mine.setPrivateKey(raw(fixed.privateKey));
  else mine.generateKeys();
  const ours = mine.getPublicKey();
  const salt = fixed ? raw(fixed.salt) : randomBytes(16);

  const ikm = hkdf(
    mine.computeSecret(theirs),
    raw(target.auth),
    Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]),
    32,
  );
  const key = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  // 0x02: the last (here the only) record.
  const body = Buffer.concat([
    cipher.update(plain),
    cipher.update(Buffer.from([2])),
    cipher.final(),
  ]);

  const size = Buffer.alloc(4);
  size.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([salt, size, Buffer.from([ours.length]), ours, body, cipher.getAuthTag()]);
}

function signingKey(keys: VapidKeys): KeyObject {
  const point = raw(keys.publicKey);
  return createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: point.subarray(1, 33).toString('base64url'),
      y: point.subarray(33, 65).toString('base64url'),
      d: keys.privateKey,
    },
  });
}

/** The Authorization header for `endpoint`: a token its push service accepts for 12 hours. */
export function vapidHeader(endpoint: string, keys: VapidKeys, now = Date.now()): string {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const claims = {
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 3600,
    sub: keys.subject,
  };
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part(claims)}`;
  const signature = sign('sha256', Buffer.from(unsigned), {
    key: signingKey(keys),
    dsaEncoding: 'ieee-p1363',
  });
  return `vapid t=${unsigned}.${signature.toString('base64url')}, k=${keys.publicKey}`;
}

/** `gone`: the browser dropped the subscription — forget it. */
export type PushResult = 'sent' | 'gone' | 'failed';

export async function sendPush(
  target: PushTarget,
  message: string,
  keys: VapidKeys,
  /** Messages with the same topic replace one another while they wait. */
  topic: string,
): Promise<PushResult> {
  try {
    const r = await fetch(target.endpoint, {
      method: 'POST',
      headers: {
        Authorization: vapidHeader(target.endpoint, keys),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        // A morning notice is worth nothing the next day.
        TTL: String(12 * 3600),
        Urgency: 'normal',
        Topic: topic,
      },
      body: new Uint8Array(encryptFor(target, message)),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (r.ok) return 'sent';
    return r.status === 404 || r.status === 410 ? 'gone' : 'failed';
  } catch {
    return 'failed';
  }
}

/** A private key that is not this public key's signs tokens every push service turns down. */
function isPair(publicKey: string, privateKey: string): boolean {
  try {
    const ec = createECDH('prime256v1');
    ec.setPrivateKey(raw(privateKey));
    return ec.getPublicKey().equals(raw(publicKey));
  } catch {
    return false;
  }
}

/** This deployment's key pair, or null while notifications are not set up. */
export function vapidKeys(): VapidKeys | null {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return null;
  if (raw(privateKey).length !== 32 || !isPair(publicKey, privateKey)) return null;
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return { publicKey, privateKey, subject: `https://${host || 'localhost'}` };
}
