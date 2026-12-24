import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isDateFormat, serialToText } from '@/lib/files/dates';
import { hashes } from '@/lib/files/office-crypto';
import { readSheetFile } from '@/lib/files/sheet-file';

/**
 * Statement downloads as tables, whatever they really are. The files in
 * ./files were made by other programs (openpyxl, XlsxWriter; the locks and the
 * old `.xls` byte by byte, with OpenSSL), not by this app.
 */

const file = (name: string) => new Uint8Array(readFileSync(join(__dirname, 'files', name)));
const tables = async (b: Uint8Array, password?: string) => {
  const r = await readSheetFile(b, password);
  if (!r.ok) throw new Error(r.reason);
  return r.tables;
};
const text = (s: string) => new TextEncoder().encode(s);

const HEAD = [
  '거래일시',
  '적요',
  '보낸분/받는분',
  '송금메모',
  '출금액(원)',
  '입금액(원)',
  '잔액(원)',
];
const FIRST = ['2026-12-24 09:01:05', '체크카드', '이디야 종로점', '', '4500', '0', '1995500'];

describe('spreadsheets', () => {
  it.each(['bank-openpyxl.xlsx', 'bank-xlsxwriter.xlsx', 'bank-old.xls'])('%s', async (name) => {
    const [rows] = await tables(file(name));
    expect(rows[1][0]).toBe('계좌번호 : 123456-78-901234');
    expect(rows[3].slice(0, 7)).toEqual(HEAD);
    expect(rows[4].slice(0, 7)).toEqual(FIRST);
    expect(rows[5][2]).toBe('김영희 <회비> & 선물');
  });

  it('the old kind: strings cut over records, packed numbers, formula results', async () => {
    const [rows] = await tables(file('bank-old.xls'));
    expect(rows[7]).toEqual(['가나다라마바사'.repeat(20), '끝']);
    expect(rows[8]).toEqual(['700', '123.45']);
    expect(rows[9]).toEqual(['결과']);
  });

  it.each([
    'locked-sha512.xlsx',
    'locked-sha1.xlsx',
    'locked-standard.xlsx',
  ])('%s opens with its password only', async (name) => {
    expect(await readSheetFile(file(name))).toEqual({ ok: false, reason: 'locked' });
    expect(await readSheetFile(file(name), '111111')).toEqual({
      ok: false,
      reason: 'wrong-password',
    });
    const [rows] = await tables(file(name), '900101');
    expect(rows[4].slice(0, 7)).toEqual(FIRST);
  }, 20_000);
});

describe('text that calls itself a spreadsheet', () => {
  it('a web page, headings over two rows', async () => {
    const [rows] = await tables(
      text(`<html><head><style>td{mso-number-format:"\\@"}</style></head><body><table>
        <tr><th rowspan="2">거래일</th><th colspan=2>금액</th><th rowspan='2'>내용</th></tr>
        <tr><th>출금</th><th>입금</th></tr>
        <tr><td>2026.12.24<br>09:01</td><td align=right>4,500</td><td></td><td>A&amp;B&nbsp;카페</td></tr>
      </table></body></html>`),
    );
    expect(rows[1]).toEqual(['거래일', '출금', '입금', '내용']);
    expect(rows[2]).toEqual(['2026.12.24 09:01', '4,500', '', 'A&B 카페']);
  });

  it('XML of 2003, cells skipped by number', async () => {
    const [rows] = await tables(
      text(`<?xml version="1.0"?><Workbook xmlns:ss="x"><Worksheet ss:Name="a"><Table>
        <Row><Cell><Data ss:Type="String">일자</Data></Cell><Cell ss:Index="3"><Data ss:Type="String">금액</Data></Cell></Row>
        <Row><Cell><Data ss:Type="DateTime">2026-12-24T09:01:05.000</Data></Cell><Cell ss:Index="3"><Data ss:Type="Number">4500</Data></Cell></Row>
      </Table></Worksheet></Workbook>`),
    );
    expect(rows).toEqual([
      ['일자', '', '금액'],
      ['2026-12-24 09:01:05', '', '4500'],
    ]);
  });

  it('CSV: quotes, line breaks inside them, tabs, the Korean code page', async () => {
    expect((await tables(text('\ufeff일자,내용\r\n2026-12-24,"가, ""나""\n다"\r\n')))[0]).toEqual([
      ['일자', '내용'],
      ['2026-12-24', '가, "나"\n다'],
    ]);
    expect((await tables(text('일자\t내용\n1\t2')))[0][1]).toEqual(['1', '2']);
    // "일자,내용" in EUC-KR
    const kr = new Uint8Array([0xc0, 0xcf, 0xc0, 0xda, 0x2c, 0xb3, 0xbb, 0xbf, 0xeb]);
    expect((await tables(kr))[0][0]).toEqual(['일자', '내용']);
  });

  it('says why a file is no use', async () => {
    expect(await readSheetFile(text('%PDF-1.7'))).toEqual({ ok: false, reason: 'pdf' });
    expect(await readSheetFile(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).toEqual({
      ok: false,
      reason: 'unreadable',
    });
    const cut = file('bank-old.xls').slice(0, 1200);
    expect((await readSheetFile(cut)).ok).toBe(false);
  });
});

describe('the pieces', () => {
  it('hashes as the platform does, at every length around a block', () => {
    for (const n of [0, 1, 55, 56, 63, 64, 68, 111, 112, 127, 128, 200, 300]) {
      const data = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 0xff);
      for (const name of ['sha1', 'sha512'] as const) {
        expect(Buffer.from(hashes[name](data)).toString('hex')).toBe(
          createHash(name).update(data).digest('hex'),
        );
      }
    }
  });

  it('tells dates from amounts by the format', () => {
    expect(
      ['yyyy.mm.dd hh:mm:ss', 'm"월" d"일"', '[$-412]yyyy-mm-dd', 'h:mm;@'].every((f) =>
        isDateFormat(200, f),
      ),
    ).toBe(true);
    expect(
      ['#,##0', '#,##0"원"', '0.00%', '@', 'General', '[Red]-#,##0', '#,##0;[Red]-#,##0'].some(
        (f) => isDateFormat(200, f),
      ),
    ).toBe(false);
    expect(serialToText(46380)).toBe('2026-12-24');
    expect(serialToText(0.6)).toBe('14:24:00');
  });
});
