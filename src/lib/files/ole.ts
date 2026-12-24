/**
 * The container old Office files come in (OLE2 / Compound File): a small file
 * system. An old `.xls` keeps its book in the stream `Workbook`; a password-
 * protected `.xlsx` keeps `EncryptionInfo` and `EncryptedPackage`.
 */

const END = 0xfffffffe;

export function isOle(b: Uint8Array): boolean {
  return b.length > 512 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
}

/** Every stream in the container by name. Throws on a damaged file. */
export function readOle(bytes: Uint8Array): Map<string, Uint8Array> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sector = 1 << v.getUint16(30, true);
  const mini = 1 << v.getUint16(32, true);
  const cutoff = v.getUint32(56, true);
  const at = (n: number) => (n + 1) * sector;
  const count = Math.ceil(bytes.length / sector);

  // The table of tables: 109 entries in the header, the rest chained.
  const tables: number[] = [];
  for (let i = 0; i < 109; i++) tables.push(v.getUint32(76 + i * 4, true));
  let more = v.getUint32(68, true);
  for (let guard = 0; more < END && guard < count; guard++) {
    const base = at(more);
    for (let i = 0; i < sector / 4 - 1; i++) tables.push(v.getUint32(base + i * 4, true));
    more = v.getUint32(base + sector - 4, true);
  }
  const fat: number[] = [];
  for (const t of tables) {
    if (t >= END) continue;
    const base = at(t);
    for (let i = 0; i < sector / 4 && base + i * 4 + 4 <= bytes.length; i++) {
      fat.push(v.getUint32(base + i * 4, true));
    }
  }
  const follow = (start: number, next: readonly number[], limit: number): number[] => {
    const out: number[] = [];
    for (let s = start; s < END && out.length <= limit; s = next[s] ?? END) out.push(s);
    return out;
  };
  const join = (parts: Uint8Array[], size: number): Uint8Array => {
    const out = new Uint8Array(size);
    let pos = 0;
    for (const p of parts) {
      if (pos >= size) break;
      out.set(p.subarray(0, size - pos), pos);
      pos += p.length;
    }
    return out;
  };
  const big = (start: number, size?: number) => {
    const chain = follow(start, fat, count);
    return join(
      chain.map((s) => bytes.subarray(at(s), at(s) + sector)),
      size ?? chain.length * sector,
    );
  };

  const dir = big(v.getUint32(48, true));
  const d = new DataView(dir.buffer);
  type Entry = { name: string; type: number; start: number; size: number };
  const entries: Entry[] = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const len = d.getUint16(o + 64, true);
    const type = dir[o + 66];
    if (type === 0 || len < 2) continue;
    let name = '';
    for (let i = 0; i < Math.min(len, 64) - 2; i += 2) {
      name += String.fromCharCode(d.getUint16(o + i, true));
    }
    entries.push({
      name,
      type,
      start: d.getUint32(o + 116, true),
      size: d.getUint32(o + 120, true),
    });
  }

  // Streams under the cutoff live in the root entry's own stream, in small sectors.
  const root = entries.find((e) => e.type === 5);
  const small = root ? big(root.start, root.size) : new Uint8Array();
  const smallNext: number[] = [];
  const smallFat = v.getUint32(60, true);
  if (smallFat < END) {
    const table = big(smallFat);
    const t = new DataView(table.buffer);
    for (let i = 0; i + 4 <= table.length; i += 4) smallNext.push(t.getUint32(i, true));
  }

  const out = new Map<string, Uint8Array>();
  for (const e of entries) {
    if (e.type !== 2) continue;
    if (e.size >= cutoff) out.set(e.name, big(e.start, e.size));
    else {
      const chain = follow(e.start, smallNext, smallNext.length);
      out.set(
        e.name,
        join(
          chain.map((s) => small.subarray(s * mini, (s + 1) * mini)),
          e.size,
        ),
      );
    }
  }
  return out;
}
