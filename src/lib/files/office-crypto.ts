/**
 * Opening a password-protected `.xlsx` (KakaoBank and others lock statements
 * with the birth date). The file says how its key is made from the password;
 * everything happens on the device, and the password is never kept.
 */

export class WrongPassword extends Error {}
export class UnknownLock extends Error {}

type Bytes = Uint8Array<ArrayBuffer>;
type Hash = (data: Uint8Array) => Bytes;

const cat = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const le32 = (n: number) => new Uint8Array([n, n >>> 8, n >>> 16, n >>> 24]);
const same = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** The message with its end mark and length, ready to hash in blocks. */
function padded(data: Uint8Array, block: number): Bytes {
  const tail = block === 64 ? 8 : 16;
  const size = Math.ceil((data.length + 1 + tail) / block) * block;
  const out = new Uint8Array(size);
  out.set(data);
  out[data.length] = 0x80;
  new DataView(out.buffer).setUint32(size - 4, data.length * 8);
  return out;
}

// The hashes are written out: the key takes 100,000 of them in a row, and one
// promise each (crypto.subtle) is several times slower than the hash itself.
const W1 = new Int32Array(80);
const sha1: Hash = (data) => {
  const m = new DataView(padded(data, 64).buffer);
  const h = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476, 0xc3d2e1f0 | 0];
  for (let o = 0; o < m.byteLength; o += 64) {
    for (let i = 0; i < 16; i++) W1[i] = m.getInt32(o + i * 4);
    for (let i = 16; i < 80; i++) {
      const x = W1[i - 3] ^ W1[i - 8] ^ W1[i - 14] ^ W1[i - 16];
      W1[i] = (x << 1) | (x >>> 31);
    }
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      const f =
        i < 20
          ? ((b & c) | (~b & d)) + 0x5a827999
          : i < 40
            ? (b ^ c ^ d) + 0x6ed9eba1
            : i < 60
              ? ((b & c) | (b & d) | (c & d)) + 0x8f1bbcdc
              : (b ^ c ^ d) + 0xca62c1d6;
      const t = (((a << 5) | (a >>> 27)) + f + e + W1[i]) | 0;
      e = d;
      d = c;
      c = (b << 30) | (b >>> 2);
      b = a;
      a = t;
    }
    h[0] = (h[0] + a) | 0;
    h[1] = (h[1] + b) | 0;
    h[2] = (h[2] + c) | 0;
    h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0;
  }
  const out = new Uint8Array(20);
  const v = new DataView(out.buffer);
  for (let i = 0; i < 5; i++) v.setInt32(i * 4, h[i]);
  return out;
};

/** SHA-512's constants, from the primes they are defined by: the fractions of their roots. */
function rootBits(prime: number, cube: boolean): bigint {
  // floor(root(prime) × 2^64), whose low 64 bits are the fraction.
  const n = BigInt(prime) << (cube ? BigInt(192) : BigInt(128));
  let lo = BigInt(0);
  let hi = BigInt(1) << BigInt(70);
  while (lo < hi) {
    const mid = (lo + hi + BigInt(1)) >> BigInt(1);
    if ((cube ? mid * mid * mid : mid * mid) <= n) lo = mid;
    else hi = mid - BigInt(1);
  }
  return lo & BigInt('0xffffffffffffffff');
}
type Tables = { k: Int32Array; init: Int32Array };
let tables512: Tables | undefined;
function sha512Tables(): Tables {
  if (tables512) return tables512;
  const primes: number[] = [];
  for (let n = 2; primes.length < 80; n++) if (primes.every((p) => n % p !== 0)) primes.push(n);
  const split = (list: bigint[]) =>
    Int32Array.from(
      list.flatMap((x) => [Number(x >> BigInt(32)) | 0, Number(x & BigInt('0xffffffff')) | 0]),
    );
  tables512 = {
    k: split(primes.map((p) => rootBits(p, true))),
    init: split(primes.slice(0, 8).map((p) => rootBits(p, false))),
  };
  return tables512;
}

const W5 = new Int32Array(160);
const sha512: Hash = (data) => {
  const { k, init } = sha512Tables();
  const m = new DataView(padded(data, 128).buffer);
  const h = Int32Array.from(init);
  const s = new Int32Array(16);
  for (let o = 0; o < m.byteLength; o += 128) {
    for (let i = 0; i < 32; i++) W5[i] = m.getInt32(o + i * 4);
    for (let i = 32; i < 160; i += 2) {
      const ah = W5[i - 30];
      const al = W5[i - 29];
      const bh = W5[i - 4];
      const bl = W5[i - 3];
      const g0h = ((ah >>> 1) | (al << 31)) ^ ((ah >>> 8) | (al << 24)) ^ (ah >>> 7);
      const g0l = ((al >>> 1) | (ah << 31)) ^ ((al >>> 8) | (ah << 24)) ^ ((al >>> 7) | (ah << 25));
      const g1h = ((bh >>> 19) | (bl << 13)) ^ ((bl >>> 29) | (bh << 3)) ^ (bh >>> 6);
      const g1l =
        ((bl >>> 19) | (bh << 13)) ^ ((bh >>> 29) | (bl << 3)) ^ ((bl >>> 6) | (bh << 26));
      const lo = (g0l >>> 0) + (g1l >>> 0) + (W5[i - 13] >>> 0) + (W5[i - 31] >>> 0);
      W5[i + 1] = lo | 0;
      W5[i] = (g0h + g1h + W5[i - 14] + W5[i - 32] + Math.floor(lo / 4294967296)) | 0;
    }
    s.set(h);
    for (let i = 0; i < 160; i += 2) {
      const eh = s[8];
      const el = s[9];
      const s1h =
        ((eh >>> 14) | (el << 18)) ^ ((eh >>> 18) | (el << 14)) ^ ((el >>> 9) | (eh << 23));
      const s1l =
        ((el >>> 14) | (eh << 18)) ^ ((el >>> 18) | (eh << 14)) ^ ((eh >>> 9) | (el << 23));
      const ch = (eh & s[10]) ^ (~eh & s[12]);
      const cl = (el & s[11]) ^ (~el & s[13]);
      const lo1 = (s[15] >>> 0) + (s1l >>> 0) + (cl >>> 0) + (k[i + 1] >>> 0) + (W5[i + 1] >>> 0);
      const hi1 = (s[14] + s1h + ch + k[i] + W5[i] + Math.floor(lo1 / 4294967296)) | 0;
      const ah = s[0];
      const al = s[1];
      const s0h = ((ah >>> 28) | (al << 4)) ^ ((al >>> 2) | (ah << 30)) ^ ((al >>> 7) | (ah << 25));
      const s0l = ((al >>> 28) | (ah << 4)) ^ ((ah >>> 2) | (al << 30)) ^ ((ah >>> 7) | (al << 25));
      const mh = (ah & s[2]) ^ (ah & s[4]) ^ (s[2] & s[4]);
      const ml = (al & s[3]) ^ (al & s[5]) ^ (s[3] & s[5]);
      const lo2 = (s0l >>> 0) + (ml >>> 0);
      const hi2 = (s0h + mh + Math.floor(lo2 / 4294967296)) | 0;
      const dl = (s[7] >>> 0) + (lo1 >>> 0);
      const dh = (s[6] + hi1 + Math.floor(dl / 4294967296)) | 0;
      const nl = (lo1 >>> 0) + (lo2 >>> 0);
      const nh = (hi1 + hi2 + Math.floor(nl / 4294967296)) | 0;
      s.copyWithin(2, 0, 14);
      s[8] = dh;
      s[9] = dl | 0;
      s[0] = nh;
      s[1] = nl | 0;
    }
    for (let i = 0; i < 16; i += 2) {
      const lo = (h[i + 1] >>> 0) + (s[i + 1] >>> 0);
      h[i + 1] = lo | 0;
      h[i] = (h[i] + s[i] + Math.floor(lo / 4294967296)) | 0;
    }
  }
  const out = new Uint8Array(64);
  const v = new DataView(out.buffer);
  for (let i = 0; i < 16; i++) v.setInt32(i * 4, h[i]);
  return out;
};

/** For the tests: the hashes against the platform's own. */
export const hashes = { sha1, sha512 };

function hashOf(name: string): Hash {
  const n = name.toUpperCase().replace(/-/g, '');
  if (n === 'SHA512') return sha512;
  if (n === 'SHA1') return sha1;
  throw new UnknownLock(name);
}

const pause = () => new Promise<void>((done) => setTimeout(done, 0));

/** hash(i + hash(…)) `spins` times, letting the screen breathe in between. */
async function stretch(
  hash: Hash,
  salt: Uint8Array,
  password: string,
  spins: number,
): Promise<Bytes> {
  const words = new Uint8Array(password.length * 2);
  for (let i = 0; i < password.length; i++) {
    words[i * 2] = password.charCodeAt(i) & 0xff;
    words[i * 2 + 1] = password.charCodeAt(i) >> 8;
  }
  let h = hash(cat(salt, words));
  const buf = new Uint8Array(4 + h.length);
  for (let i = 0; i < spins; i++) {
    buf[0] = i;
    buf[1] = i >>> 8;
    buf[2] = i >>> 16;
    buf[3] = i >>> 24;
    buf.set(h, 4);
    h = hash(buf);
    if (i % 2_000 === 1_999) await pause();
  }
  return h;
}

/**
 * AES-CBC without padding. The browser insists on a padded end, so one block
 * that decrypts to a whole block of padding is put behind the data first.
 */
async function decryptCbc(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Bytes> {
  const k = await crypto.subtle.importKey('raw', key as Bytes, 'AES-CBC', false, [
    'encrypt',
    'decrypt',
  ]);
  const last = data.length >= 16 ? data.subarray(data.length - 16) : iv;
  const pad = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-CBC', iv: last as Bytes }, k, new Uint8Array(0)),
  );
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-CBC', iv: iv as Bytes }, k, cat(data, pad)),
  );
}

/** AES-ECB by way of CBC: what CBC mixed in from the block before is taken out again. */
async function decryptEcb(key: Uint8Array, data: Uint8Array): Promise<Bytes> {
  const out = await decryptCbc(key, new Uint8Array(16), data);
  for (let i = 16; i < out.length; i++) out[i] ^= data[i - 16];
  return out;
}

const sized = (h: Uint8Array, n: number): Bytes => {
  const out = new Uint8Array(n).fill(0x36);
  out.set(h.subarray(0, n));
  return out;
};
const base64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
/** Blocks need whole 16 bytes; a package may carry a stray tail. */
const whole = (b: Uint8Array) => b.subarray(0, b.length - (b.length % 16));

const VERIFY_INPUT = new Uint8Array([0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79]);
const VERIFY_VALUE = new Uint8Array([0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e]);
const KEY_VALUE = new Uint8Array([0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6]);
const SEGMENT = 4096;

async function openAgile(xml: string, pack: Uint8Array, password: string): Promise<Bytes> {
  const tag = (name: string) => new RegExp(`<(?:\\w+:)?${name}\\b([^>]*)>`).exec(xml)?.[1] ?? '';
  const read = (from: string) => (name: string) =>
    new RegExp(`\\s${name}="([^"]*)"`).exec(from)?.[1] ?? '';
  const data = read(tag('keyData'));
  const own = read(tag('encryptedKey'));
  if (!own('encryptedKeyValue') || !/AES/i.test(own('cipherAlgorithm'))) throw new UnknownLock();
  if (!/CBC/i.test(own('cipherChaining'))) throw new UnknownLock();

  const hash = hashOf(own('hashAlgorithm'));
  const salt = base64(own('saltValue'));
  const bytes = Number(own('keyBits')) / 8;
  const base = await stretch(hash, salt, password, Number(own('spinCount')));
  const open = (block: Uint8Array, value: string) =>
    decryptCbc(sized(hash(cat(base, block)), bytes), sized(salt, 16), base64(value));

  const input = await open(VERIFY_INPUT, own('encryptedVerifierHashInput'));
  const wanted = await open(VERIFY_VALUE, own('encryptedVerifierHashValue'));
  const got = hash(input.subarray(0, Number(own('saltSize')) || 16));
  if (!same(got, wanted.subarray(0, got.length))) throw new WrongPassword();

  const key = (await open(KEY_VALUE, own('encryptedKeyValue'))).subarray(0, bytes);
  const dataHash = hashOf(data('hashAlgorithm'));
  const dataSalt = base64(data('saltValue'));
  const body = pack.subarray(8);
  const parts: Uint8Array[] = [];
  for (let i = 0; i * SEGMENT < body.length; i++) {
    const seg = whole(body.subarray(i * SEGMENT, (i + 1) * SEGMENT));
    if (seg.length > 0)
      parts.push(await decryptCbc(key, sized(dataHash(cat(dataSalt, le32(i))), 16), seg));
  }
  return cat(...parts);
}

async function openStandard(info: Uint8Array, pack: Uint8Array, password: string): Promise<Bytes> {
  const v = new DataView(info.buffer, info.byteOffset, info.byteLength);
  const head = 12;
  const headSize = v.getUint32(8, true);
  const bytes = v.getUint32(head + 16, true) / 8;
  // 0x660E … 0x6610: AES with a 128-, 192- or 256-bit key.
  const cipher = v.getUint32(head + 8, true);
  if (cipher < 0x660e || cipher > 0x6610) throw new UnknownLock();
  const at = head + headSize;
  const salt = info.subarray(at + 4, at + 20);
  const verifier = info.subarray(at + 20, at + 36);
  const verifierHash = info.subarray(at + 40, at + 72);
  const base = await stretch(sha1, salt, password, 50_000);
  const last = sha1(cat(base, le32(0)));
  const mix = (fill: number) => {
    const b = new Uint8Array(64).fill(fill);
    for (let i = 0; i < last.length; i++) b[i] ^= last[i];
    return sha1(b);
  };
  const key = cat(mix(0x36), mix(0x5c)).subarray(0, bytes);
  const got = sha1(await decryptEcb(key, verifier));
  if (!same(got, (await decryptEcb(key, verifierHash)).subarray(0, 20))) throw new WrongPassword();
  return decryptEcb(key, whole(pack.subarray(8)));
}

/** The file inside a locked one. Throws WrongPassword, or UnknownLock for a kind it cannot open. */
export async function unlockOffice(
  info: Uint8Array,
  pack: Uint8Array,
  password: string,
): Promise<Uint8Array> {
  const v = new DataView(info.buffer, info.byteOffset, info.byteLength);
  const [major, minor] = [v.getUint16(0, true), v.getUint16(2, true)];
  const size = new DataView(pack.buffer, pack.byteOffset, pack.byteLength).getUint32(0, true);
  let plain: Bytes;
  if (major === 4 && minor === 4) {
    plain = await openAgile(new TextDecoder().decode(info.subarray(8)), pack, password);
  } else if (minor === 2 && major >= 2 && major <= 4) {
    plain = await openStandard(info, pack, password);
  } else throw new UnknownLock();
  return plain.subarray(0, Math.min(size, plain.length));
}
