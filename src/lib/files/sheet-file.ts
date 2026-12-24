import { LockedBook, readBiff } from './biff';
import { UnknownLock, unlockOffice, WrongPassword } from './office-crypto';
import { isOle, readOle } from './ole';
import { decodeText, readDelimited, readHtmlTables, readSpreadsheetXml } from './text-table';
import { readXlsx } from './xlsx';

/**
 * `locked`: needs its password. `wrong-password`: that was not it. `sealed`: a
 * kind of lock that only a computer opens. `pdf` · `unreadable`: not a table.
 */
export type SheetProblem = 'locked' | 'wrong-password' | 'sealed' | 'pdf' | 'unreadable';
export type SheetFile = { ok: true; tables: string[][][] } | { ok: false; reason: SheetProblem };

/**
 * A bank's or card company's download as tables of text, whatever it really is:
 * `.xlsx` (locked or not), the old `.xls`, a web page or XML named `.xls`, CSV
 * in UTF-8 or the Korean code page. Told by its bytes — the names lie.
 */
export async function readSheetFile(bytes: Uint8Array, password?: string): Promise<SheetFile> {
  try {
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) return { ok: true, tables: await readXlsx(bytes) };
    if (isOle(bytes)) {
      const streams = readOle(bytes);
      const info = streams.get('EncryptionInfo');
      const pack = streams.get('EncryptedPackage');
      if (info && pack) {
        if (!password) return { ok: false, reason: 'locked' };
        return { ok: true, tables: await readXlsx(await unlockOffice(info, pack, password)) };
      }
      const book = streams.get('Workbook') ?? streams.get('Book');
      return book ? { ok: true, tables: readBiff(book) } : { ok: false, reason: 'unreadable' };
    }
    if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
      return { ok: false, reason: 'pdf' };
    }
    const text = decodeText(bytes);
    // First: the XML kind calls its rows a <Table> too.
    if (/<Worksheet\b/i.test(text)) return { ok: true, tables: readSpreadsheetXml(text) };
    if (/<table\b/i.test(text)) return { ok: true, tables: readHtmlTables(text) };
    if (text.includes('\u0000')) return { ok: false, reason: 'unreadable' };
    return { ok: true, tables: [readDelimited(text)] };
  } catch (e) {
    if (e instanceof WrongPassword) return { ok: false, reason: 'wrong-password' };
    if (e instanceof UnknownLock || e instanceof LockedBook) return { ok: false, reason: 'sealed' };
    return { ok: false, reason: 'unreadable' };
  }
}
