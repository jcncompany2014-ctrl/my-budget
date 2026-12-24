import { fillDown } from './biff';
import { isDateFormat, numberText, serialToText } from './dates';

/** Unpacks one deflated entry with the browser's own decompressor. */
async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

type Entry = { method: number; packed: number; size: number; offset: number };

/** The files inside a zip, read from its directory at the end. */
export function zipEntries(b: Uint8Array): Map<string, Entry> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = b.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a zip');
  const out = new Map<string, Entry>();
  const names = new TextDecoder();
  let p = v.getUint32(end + 16, true);
  for (let i = v.getUint16(end + 10, true); i > 0; i--) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const name = v.getUint16(p + 28, true);
    out.set(
      names
        .decode(b.subarray(p + 46, p + 46 + name))
        .replace(/\\/g, '/')
        .replace(/^\//, ''),
      {
        method: v.getUint16(p + 10, true),
        packed: v.getUint32(p + 20, true),
        size: v.getUint32(p + 24, true),
        offset: v.getUint32(p + 42, true),
      },
    );
    p += 46 + name + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}

/** More than any statement unpacks to: a file built to fill the memory stops here. */
const MAX_PART = 120 * 1024 * 1024;

async function part(b: Uint8Array, e: Entry | undefined): Promise<string> {
  if (!e || e.size > MAX_PART) return '';
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true);
  const raw = b.subarray(start, start + e.packed);
  const xml = new TextDecoder().decode(e.method === 0 ? raw : await inflate(raw));
  // Some makers prefix every tag ("<x:c>"): the names alone matter here.
  return /<\/?[a-z]\w*:(?:c|si|row|sheet|xf)\b/i.test(xml.slice(0, 5000))
    ? xml.replace(/<(\/?)[A-Za-z]\w*:/g, '<$1')
    : xml;
}

const NAMED: Record<string, string> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** "&amp;", "&#44032;", "&#xAC00;" as the characters they stand for. */
export function unescapeMarkup(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (all, hex, dec, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? all;
    const code = hex ? Number.parseInt(hex, 16) : Number(dec);
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
  });
}

const attr = (tag: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1];

/** The words of a rich string: its runs joined, the reading aid (rPh) left out. */
function words(xml: string): string {
  let s = '';
  for (const m of xml
    .replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
    .matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
    s += m[1];
  }
  return unescapeMarkup(s);
}

/** "BC12" → [11, 54]. */
function cellAt(ref: string): [number, number] | null {
  const m = /^([A-Z]{1,3})(\d+)$/.exec(ref);
  if (!m) return null;
  let col = 0;
  for (const c of m[1]) col = col * 26 + c.charCodeAt(0) - 64;
  return [Number(m[2]) - 1, col - 1];
}

/** An `.xlsx` as rows of text, one table per sheet, in the book's order. */
export async function readXlsx(b: Uint8Array): Promise<string[][][]> {
  const files = zipEntries(b);
  const get = (name: string) => part(b, files.get(name));
  const [book, rels, sharedXml, styleXml] = await Promise.all([
    get('xl/workbook.xml'),
    get('xl/_rels/workbook.xml.rels'),
    get('xl/sharedStrings.xml'),
    get('xl/styles.xml'),
  ]);

  const targets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b([^>]*)>/g)) {
    const id = attr(m[1], 'Id');
    const to = attr(m[1], 'Target');
    if (id && to) targets.set(id, to.startsWith('/') ? to.slice(1) : `xl/${to}`);
  }
  const listed = [...book.matchAll(/<sheet\b([^>]*)>/g)]
    .map((m) =>
      targets.get(/\br?:?id="([^"]+)"/i.exec(m[1].replace(/sheetId="[^"]*"/, ''))?.[1] ?? ''),
    )
    .filter((p): p is string => !!p && files.has(p));
  const paths =
    listed.length > 0
      ? listed
      : [...files.keys()].filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n));

  const shared = [...sharedXml.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) =>
    words(m[1] ?? ''),
  );
  const codes = new Map<number, string>();
  for (const m of styleXml.matchAll(/<numFmt\b([^>]*)>/g)) {
    codes.set(Number(attr(m[1], 'numFmtId')), unescapeMarkup(attr(m[1], 'formatCode') ?? ''));
  }
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styleXml)?.[1] ?? '';
  const dated = [...xfs.matchAll(/<xf\b([^>]*)>/g)].map((m) => {
    const id = Number(attr(m[1], 'numFmtId') ?? 0);
    return isDateFormat(id, codes.get(id));
  });
  const from1904 = /<workbookPr\b[^>]*date1904="(?:1|true)"/.test(book);

  const sheets: string[][][] = [];
  for (const path of paths) {
    const xml = await get(path);
    const rows: string[][] = [];
    let row = -1;
    for (const r of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      row = Number(attr(r[1], 'r') ?? row + 2) - 1;
      if (!(row >= 0) || row > 200_000) continue;
      while (rows.length <= row) rows.push([]);
      const line = rows[row];
      let col = -1;
      for (const c of (r[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        col = cellAt(attr(c[1], 'r') ?? '')?.[1] ?? col + 1;
        if (col > 255) continue;
        const kind = attr(c[1], 't');
        const inner = c[2] ?? '';
        const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        let s = '';
        if (kind === 's') s = shared[Number(raw)] ?? '';
        else if (kind === 'inlineStr') s = words(inner);
        else if (kind === 'str' || kind === 'd') s = unescapeMarkup(raw ?? '');
        else if (raw !== undefined && kind !== 'e' && kind !== 'b') {
          const n = Number(raw);
          if (Number.isFinite(n)) {
            s = dated[Number(attr(c[1], 's') ?? 0)] ? serialToText(n, from1904) : numberText(n);
          }
        }
        while (line.length < col) line.push('');
        line[col] = s;
      }
    }
    for (const m of xml.matchAll(/<mergeCell\b[^>]*ref="([A-Z]+\d+):([A-Z]+\d+)"/g)) {
      const [a, z] = [cellAt(m[1]), cellAt(m[2])];
      if (a && z && z[0] > a[0]) fillDown(rows, a[0], z[0], a[1]);
    }
    sheets.push(rows);
  }
  return sheets;
}
