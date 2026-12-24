import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readSheetFile } from '@/lib/files/sheet-file';
import { readStatement, readWhen, readWon } from '@/lib/statement';

/** Bank and card lists, each company's own columns, as one kind of line. */

const NOW = new Date(2026, 11, 25, 15);
const table = (s: string) =>
  s
    .trim()
    .split('\n')
    .map((l) => l.split('|').map((c) => c.trim()));
const read = (s: string) => {
  const st = readStatement([table(s)], NOW);
  if (!st) throw new Error('no statement');
  return st;
};
const short = (s: string) =>
  read(s).lines.map((l) => [new Date(l.date).toLocaleString('sv').slice(5, 16), l.amount, l.name]);

const ROWS = [
  ['12-23 18:30', 50_000, '김영희'],
  ['12-24 09:01', -4_500, '이디야 종로점'],
];

describe('banks', () => {
  it.each([
    [
      '국민',
      `KB국민은행 거래내역|
       계좌번호|123456-78-901234
       거래일시|적요|보낸분/받는분|송금메모|출금액|입금액|잔액|거래점|구분
       2026.12.24 09:01:05|체크카드|이디야 종로점||4,500|0|1,995,500|KB|정상
       2026.12.23 18:30:00|전자금융|김영희||0|50,000|2,000,000|신한|정상`,
    ],
    [
      '신한',
      `거래일자|거래시간|적요|출금(원)|입금(원)|내용|잔액(원)|거래점
       2026-12-24|09:01:05|신한체크|4,500||이디야 종로점|1,995,500|
       2026-12-23|18:30:00|모바일||50,000|김영희|2,000,000|`,
    ],
    [
      '우리',
      `No.|거래일시|적요|기재내용|찾으신금액|맡기신금액|거래후 잔액|취급점|메모
       2|2026.12.24 09:01|체크카드|이디야 종로점|4,500|0|1,995,500||
       1|2026.12.23 18:30|타행이체|김영희|0|50,000|2,000,000||`,
    ],
    [
      '하나',
      `거래일시|적요|의뢰인/수취인|입금|출금|거래후잔액|구분|거래점|거래특이사항
       2026-12-24 09:01:05|체크|이디야 종로점|0|4,500|1,995,500|||
       2026-12-23 18:30:00|이체|김영희|50,000|0|2,000,000|||`,
    ],
    [
      '농협',
      `순번|거래일자|출금금액(원)|입금금액(원)|거래 후 잔액(원)|거래내용|거래기록사항|거래점|거래시간|이체메모
       1|2026/12/24|4,500원|0원|1,995,500원|체크카드|이디야 종로점|x|09:01:05|
       2|2026/12/23|0원|50,000원|2,000,000원|스마트당행|김영희|x|18:30:00|`,
    ],
    [
      '카카오뱅크',
      `카카오뱅크 거래내역|
       계좌번호|3333-01-1234567
       거래일시|구분|거래금액|거래 후 잔액|거래구분|내용|메모
       2026.12.24 09:01:05|출금|-4,500|1,995,500|체크카드결제|이디야 종로점|
       2026.12.23 18:30:00|입금|50,000|2,000,000|일반입금|김영희|`,
    ],
    [
      '토스뱅크',
      `거래 일시|적요|거래 유형|거래 기관|계좌번호|거래 금액|거래 후 잔액|메모
       2026.12.24 09:01:05|이디야 종로점|체크카드결제|||-4,500|1,995,500|
       2026.12.23 18:30:00|김영희|입금|신한은행|110-***-1|50,000|2,000,000|`,
    ],
    [
      '기업',
      `거래일시|출금|입금|거래후 잔액|거래내용|상대계좌번호|상대은행|메모|거래구분|상대계좌예금주명
       2026-12-24 09:01:05|4,500|0|1,995,500|이디야 종로점||||체크카드|
       2026-12-23 18:30:00|0|50,000|2,000,000|김영희|110|신한||인터넷|김영희`,
    ],
  ])('%s', (_bank, text) => {
    expect(short(text)).toEqual(ROWS);
    expect(read(text)).toMatchObject({ kind: 'bank', closing: 1_995_500, unread: 0 });
  });

  it('knows whose it is by the lines above', () => {
    expect(
      read(`KB국민은행 거래내역|
        계좌번호 : 123456-78-901234|조회기간 2026.12.01~2026.12.25
        거래일시|적요|출금액|입금액|잔액
        2026.12.24 09:01|이마트|4,500|0|1,000`),
    ).toMatchObject({ issuer: 'KB국민은행', number: '123456-78-901234', closing: 1_000 });
  });

  it('a file with 구분 but no sign', () => {
    expect(
      short(`거래일|구분|금액|내용
        20261224|출금|4500|이디야
        20261224|입금|700|이자`),
    ).toEqual([
      ['12-24 12:00', -4_500, '이디야'],
      ['12-24 12:00', 700, '이자'],
    ]);
  });

  it('totals, blanks and footnotes are no lines; a money row without a day is told', () => {
    const s = read(`거래일시|적요|출금액|입금액|잔액
      2026.12.24 09:01|이마트|4,500|0|1,000
      |||
      합계||4,500|0|
      확인필요|모름|3,000||
      * 본 자료는 참고용입니다|||`);
    expect(s.lines).toHaveLength(1);
    expect(s.unread).toBe(1);
  });

  it('balances that do not follow from the amounts set nothing', () => {
    const s = read(`거래일시|적요|출금액|입금액|잔액
      2026.12.24 09:01|a|4,500|0|1,000
      2026.12.23 09:01|b|4,500|0|77,000
      2026.12.22 09:01|c|4,500|0|3,000`);
    expect(s.closing).toBeUndefined();
  });

  it('two lines in one minute: the balance the last of them leaves', () => {
    const s = read(`거래일시|적요|출금액|입금액|잔액
      2026.12.24 09:01|세금|1,000|0|8,000
      2026.12.24 09:01|수수료|1,000|0|9,000
      2026.12.23 09:01|입금|0|10,000|10,000`);
    // Printed in either order, 8,000 is what is left.
    expect(s.closing).toBe(8_000);
  });
});

describe('cards', () => {
  it('spending is money out, 취소 money back, 할부 its months', () => {
    const s = read(`삼성카드 이용내역|
      카드번호|본인가족구분|승인일자|승인시각|가맹점명|승인금액(원)|일시불할부구분|할부개월|승인번호|취소여부
      1234-****-****-5678|본인|2026.12.20|10:11:12|쿠팡(주)|30,000|일시불|-|1|-
      1234-****-****-5678|본인|2026.12.21|10:11:12|하이마트|1,200,000|할부|12|2|-
      1234-****-****-5678|본인|2026.12.22|10:11:12|쿠팡(주)|30,000|일시불|-|1|취소`);
    expect(s).toMatchObject({ kind: 'card', issuer: '삼성카드', number: '1234-****-****-5678' });
    expect(s.lines.map((l) => [l.amount, l.name, l.installment])).toEqual([
      [-30_000, '쿠팡', undefined],
      [-1_200_000, '하이마트', 12],
      [30_000, '쿠팡', undefined],
    ]);
    expect(s.closing).toBeUndefined();
  });

  it('a part taken back is what is left; a charge in dollars only is told, not guessed', () => {
    const s = read(`이용일|이용하신곳|이용금액|취소금액|해외이용금액
      2026-12-20|무신사|50,000|20,000|
      2026-12-21|OPENAI|-||USD 20.00`);
    expect(s.lines.map((l) => l.amount)).toEqual([-30_000]);
    expect(s.unread).toBe(1);
  });
});

describe('cells', () => {
  it.each([
    ['4,500원', 4_500],
    ['-4,500', -4_500],
    ['(4,500)', -4_500],
    ['₩ 1,000', 1_000],
    ['4500.00', 4_500],
    ['', undefined],
    ['일시불', undefined],
  ])('%s', (s, n) => expect(readWon(s)).toBe(n));

  it.each([
    ['2026.12.24 09:01:05', '', '2026-12-24 09:01:05'],
    ['20261224', '090105', '2026-12-24 09:01:05'],
    ['20261224090105', '', '2026-12-24 09:01:05'],
    ['26/12/24', '오후 1:05', '2026-12-24 13:05:00'],
    ['2026년 12월 24일', '', '2026-12-24 12:00:00'],
    ['12.30', '', '2025-12-30 12:00:00'],
    ['2026-02-30', '', undefined],
    ['1,234', '', undefined],
  ])('%s %s', (d, t, want) => expect(readWhen(d, t, NOW)?.date.toLocaleString('sv')).toBe(want));
});

it('reads the real files too', async () => {
  for (const name of ['bank-openpyxl.xlsx', 'bank-xlsxwriter.xlsx', 'bank-old.xls']) {
    const f = await readSheetFile(new Uint8Array(readFileSync(join(__dirname, 'files', name))));
    const s = f.ok ? readStatement(f.tables, NOW) : undefined;
    expect(s).toMatchObject({ kind: 'bank', number: '123456-78-901234', closing: 1_995_500 });
    expect(s?.lines.map((l) => [l.amount, l.name])).toEqual([
      [50_000, '김영희 <회비> & 선물'],
      [-4_500, '이디야 종로점'],
    ]);
  }
});

it('a table that is no statement is not one', () => {
  expect(readStatement([table('이름|전화\nA|B')], NOW)).toBeUndefined();
});
