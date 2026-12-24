import { isDateFormat, numberText, serialToText } from './dates';

/** A `.xls` that is encrypted (Excel 97's own password): it has to be opened on a computer. */
export class LockedBook extends Error {}

type Rec = { type: number; start: number; end: number };

/**
 * An old Excel book (BIFF8, and the older byte-string kind) as rows of text,
 * one table per sheet. Only what a statement needs: strings, numbers, dates,
 * formula results and vertically merged headings.
 */
export function readBiff(book: Uint8Array): string[][][] {
  const v = new DataView(book.buffer, book.byteOffset, book.byteLength);
  const recs: Rec[] = [];
  for (let p = 0; p + 4 <= book.length; ) {
    const type = v.getUint16(p, true);
    const end = p + 4 + v.getUint16(p + 2, true);
    if (end > book.length) break;
    recs.push({ type, start: p + 4, end });
    p = end;
  }
  if (recs[0]?.type !== 0x0809) throw new Error('not a workbook');
  const wide = v.getUint16(recs[0].start, true) >= 0x0600;
  const bytesToText = new TextDecoder('euc-kr');

  const chars = (p: number, n: number, high: boolean): string => {
    let s = '';
    for (let i = 0; i < n; i++)
      s += String.fromCharCode(high ? v.getUint16(p + i * 2, true) : book[p + i]);
    return s;
  };
  /** A string with a two-byte length: length, flags, characters. */
  const text = (p: number, end: number): string => {
    const n = v.getUint16(p, true);
    if (!wide) return bytesToText.decode(book.subarray(p + 2, Math.min(end, p + 2 + n)));
    const flags = book[p + 2];
    const head = p + 3 + (flags & 8 ? 2 : 0) + (flags & 4 ? 4 : 0);
    return chars(head, n, (flags & 1) === 1);
  };

  const strings: string[] = [];
  const formats = new Map<number, string>();
  const styles: number[] = [];
  let from1904 = false;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (r.type === 0x002f) throw new LockedBook();
    if (r.type === 0x0022) from1904 = v.getUint16(r.start, true) === 1;
    else if (r.type === 0x041e) {
      const id = v.getUint16(r.start, true);
      if (wide) formats.set(id, text(r.start + 2, r.end));
      else
        formats.set(
          id,
          bytesToText.decode(book.subarray(r.start + 3, r.start + 3 + book[r.start + 2])),
        );
    } else if (r.type === 0x00e0) styles.push(v.getUint16(r.start + 2, true));
    else if (r.type === 0x00fc) {
      const parts = [r];
      while (recs[i + 1]?.type === 0x003c) parts.push(recs[++i]);
      readStrings(parts);
    }
  }

  /** The shared strings, which run on over CONTINUE records — even inside one word. */
  function readStrings(parts: Rec[]) {
    let part = 0;
    let p = parts[0].start + 8;
    const total = v.getUint32(parts[0].start + 4, true);
    const room = () => parts[part].end - p;
    const next = () => {
      part++;
      if (part >= parts.length) return false;
      p = parts[part].start;
      return true;
    };
    const skip = (n: number) => {
      let left = n;
      while (left > room()) {
        left -= room();
        if (!next()) return;
      }
      p += left;
    };
    for (let k = 0; k < total; k++) {
      if (room() <= 0 && !next()) return;
      let n = v.getUint16(p, true);
      const flags = book[p + 2];
      p += 3;
      let high = (flags & 1) === 1;
      let runs = 0;
      let ext = 0;
      if (flags & 8) {
        runs = v.getUint16(p, true);
        p += 2;
      }
      if (flags & 4) {
        ext = v.getUint32(p, true);
        p += 4;
      }
      let s = '';
      while (n > 0) {
        const size = high ? 2 : 1;
        const fit = Math.min(n, Math.floor(room() / size));
        s += chars(p, fit, high);
        p += fit * size;
        n -= fit;
        if (n > 0) {
          if (!next()) break;
          // The rest of a cut word says again how wide its characters are.
          high = (book[p] & 1) === 1;
          p += 1;
        }
      }
      strings.push(s);
      if (runs || ext) skip(runs * 4 + ext);
    }
  }

  const shown = (n: number, style: number): string => {
    const id = styles[style] ?? 0;
    return isDateFormat(id, formats.get(id)) ? serialToText(n, from1904) : numberText(n);
  };
  const rk = (raw: number): number => {
    let n: number;
    if (raw & 2) n = raw >> 2;
    else {
      const b = new DataView(new ArrayBuffer(8));
      b.setUint32(4, raw & 0xfffffffc, true);
      n = b.getFloat64(0, true);
    }
    return raw & 1 ? n / 100 : n;
  };

  const sheets: string[][][] = [];
  let rows: string[][] | null = null;
  let depth = 0;
  let waiting: [number, number] | null = null;
  const put = (row: number, col: number, s: string) => {
    if (!rows || row > 65535 || col > 255) return;
    while (rows.length <= row) rows.push([]);
    const line = rows[row];
    while (line.length < col) line.push('');
    line[col] = s;
  };
  for (const r of recs) {
    const p = r.start;
    if (r.type === 0x0809) {
      depth++;
      // Sheets only — not a chart inside one.
      if (depth === 1 && v.getUint16(p + 2, true) === 0x0010) {
        rows = [];
        sheets.push(rows);
      }
      continue;
    }
    if (r.type === 0x000a) {
      depth = Math.max(0, depth - 1);
      if (depth === 0) rows = null;
      continue;
    }
    if (!rows || depth !== 1) continue;
    switch (r.type) {
      case 0x00fd:
        put(
          v.getUint16(p, true),
          v.getUint16(p + 2, true),
          strings[v.getUint32(p + 6, true)] ?? '',
        );
        break;
      case 0x0204:
      case 0x00d6:
        put(v.getUint16(p, true), v.getUint16(p + 2, true), text(p + 6, r.end));
        break;
      case 0x0203:
        put(
          v.getUint16(p, true),
          v.getUint16(p + 2, true),
          shown(v.getFloat64(p + 6, true), v.getUint16(p + 4, true)),
        );
        break;
      case 0x027e:
        put(
          v.getUint16(p, true),
          v.getUint16(p + 2, true),
          shown(rk(v.getInt32(p + 6, true)), v.getUint16(p + 4, true)),
        );
        break;
      case 0x00bd: {
        const row = v.getUint16(p, true);
        const first = v.getUint16(p + 2, true);
        for (let q = p + 4, c = first; q + 6 <= r.end - 2; q += 6, c++) {
          put(row, c, shown(rk(v.getInt32(q + 2, true)), v.getUint16(q, true)));
        }
        break;
      }
      case 0x0006: {
        const row = v.getUint16(p, true);
        const col = v.getUint16(p + 2, true);
        if (v.getUint16(p + 12, true) === 0xffff) {
          if (book[p + 6] === 0) waiting = [row, col];
        } else put(row, col, shown(v.getFloat64(p + 6, true), v.getUint16(p + 4, true)));
        break;
      }
      case 0x0207:
        if (waiting) put(waiting[0], waiting[1], text(p, r.end));
        waiting = null;
        break;
      case 0x00e5: {
        const n = v.getUint16(p, true);
        for (let k = 0; k < n && p + 10 + k * 8 <= r.end; k++) {
          const q = p + 2 + k * 8;
          fillDown(rows, v.getUint16(q, true), v.getUint16(q + 2, true), v.getUint16(q + 4, true));
        }
        break;
      }
    }
  }
  return sheets;
}

/** A heading merged over several rows reads the same in each of them. */
export function fillDown(rows: string[][], top: number, bottom: number, col: number) {
  const s = rows[top]?.[col];
  if (!s) return;
  for (let r = top + 1; r <= Math.min(bottom, top + 5, rows.length - 1); r++) {
    const line = rows[r];
    while (line.length <= col) line.push('');
    if (!line[col]) line[col] = s;
  }
}
