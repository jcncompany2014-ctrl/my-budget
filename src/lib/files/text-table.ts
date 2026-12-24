import { unescapeMarkup } from './xlsx';

/** Bytes as text: by their mark, else UTF-8 when they are valid UTF-8, else the Korean code page. */
export function decodeText(b: Uint8Array): string {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('euc-kr').decode(b);
  }
}

/** What a cell shows: tags out, spaces settled. */
const cellText = (html: string) =>
  unescapeMarkup(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ''))
    .replace(/[\s\u00a0]+/g, ' ')
    .trim();

/** Banks' `.xls` that is really a web page: every table in it, as rows of text. */
export function readHtmlTables(html: string): string[][][] {
  const body = html.replace(/<(script|style)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, '');
  // Tables inside a table's cells come apart at their own tags.
  const chunks = body.split(/<table\b[^>]*>/i).slice(1);
  return chunks
    .map((chunk) => {
      const rows: string[][] = [];
      // Cells of an earlier row that reach down into this one, by column.
      const down = new Map<number, { text: string; left: number }>();
      for (const tr of chunk
        .split(/<\/table>/i)[0]
        .split(/<tr\b[^>]*>/i)
        .slice(1)) {
        const row: string[] = [];
        const reach = () => {
          for (let d = down.get(row.length); d; d = down.get(row.length)) {
            if (--d.left <= 0) down.delete(row.length);
            row.push(d.text);
          }
        };
        for (const td of tr.matchAll(
          /<t[dh]\b([^>]*)>([\s\S]*?)(?=<t[dh]\b|<\/t[dh]>|<\/tr>|$)/gi,
        )) {
          reach();
          const text = cellText(td[2]);
          const span = (name: string) =>
            Math.min(
              50,
              Number(new RegExp(`${name}\\s*=\\s*["']?(\\d+)`, 'i').exec(td[1])?.[1] ?? 1),
            );
          const tall = span('rowspan');
          for (let k = 0; k < span('colspan'); k++) {
            if (tall > 1) down.set(row.length, { text, left: tall - 1 });
            row.push(k === 0 ? text : '');
          }
        }
        reach();
        rows.push(row);
      }
      return rows;
    })
    .filter((rows) => rows.length > 0);
}

/** "XML Spreadsheet 2003": a `.xls` that is one XML text. */
export function readSpreadsheetXml(xml: string): string[][][] {
  return xml
    .split(/<Worksheet\b/i)
    .slice(1)
    .map((sheet) =>
      [...sheet.matchAll(/<Row\b[^>]*?(?:\/>|>([\s\S]*?)<\/Row>)/gi)].map((r) => {
        const row: string[] = [];
        for (const c of (r[1] ?? '').matchAll(/<Cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Cell>)/gi)) {
          const index = Number(/ss:Index="(\d+)"/i.exec(c[1])?.[1] ?? 0);
          while (index && row.length < index - 1) row.push('');
          const data = /<Data\b[^>]*>([\s\S]*?)<\/Data>/i.exec(c[2] ?? '')?.[1] ?? '';
          row.push(
            cellText(data).replace(/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)(?:\.\d+)?$/, '$1 $2'),
          );
        }
        return row;
      }),
    );
}

/** Comma-, tab-, semicolon- or bar-separated text, quotes and line breaks inside them kept. */
export function readDelimited(text: string): string[][] {
  const body = text.replace(/^\ufeff/, '');
  const head = body
    .split(/\r\n?|\n/, 40)
    .join('\n')
    .replace(/"[^"]*"/g, '');
  let sep = ',';
  let most = 0;
  for (const c of [',', '\t', ';', '|']) {
    const n = head.split(c).length;
    if (n > most) [most, sep] = [n, c];
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (body[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell.trim() === '') {
      cell = '';
      quoted = true;
    } else if (c === sep) {
      row.push(cell.trim());
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && body[i + 1] === '\n') i++;
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell.trim());
    rows.push(row);
  }
  return rows;
}
