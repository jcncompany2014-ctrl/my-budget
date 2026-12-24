import { issuerOf } from '@/lib/card-notification';
import { localDayKey } from '@/lib/dates';

/**
 * A bank's transaction list or a card company's usage list, read from the rows
 * of a table. No two companies print the same columns, so they are found by
 * what their headings say, below whatever the file opens with.
 */

export type StatementLine = {
  /** Its place in the file, first line first. */
  n: number;
  /** ISO. Noon when the file prints no time. */
  date: string;
  /** Whether the file printed the time. */
  timed: boolean;
  /** Won, signed: money out is negative. */
  amount: number;
  /** Who or where: the person, the shop. Never empty. */
  name: string;
  /** How: 체크카드, 오픈뱅킹, 급여 … and the memo — words that say what it was. */
  note: string;
  /** The account's balance after it, when printed. */
  balance?: number;
  /** Card: billed in this many parts. */
  installment?: number;
};

export type Statement = {
  kind: 'bank' | 'card';
  /** Oldest first. */
  lines: StatementLine[];
  /** The bank or card company the file names. */
  issuer?: string;
  /** The account or card number the file prints, as printed. */
  number?: string;
  /** The balance after the newest line, when the file prints balances that add up. */
  closing?: number;
  /** Rows that looked like a transaction but had no date or amount to read. */
  unread: number;
};

type Col =
  | 'date'
  | 'time'
  | 'out'
  | 'in'
  | 'amount'
  | 'type'
  | 'balance'
  | 'who'
  | 'shop'
  | 'text'
  | 'note'
  | 'memo'
  | 'status'
  | 'cancelled'
  | 'months'
  | 'number'
  | 'fx';

/** Headings, spaces and "(원)" taken out. The first that fits names the column. */
const HEADINGS: Array<[Col, RegExp]> = [
  ['fx', /외화|해외.*금액|금액.*(?:USD|\$|달러)|환율|현지/i],
  ['balance', /잔액|잔고|남은금액/],
  ['cancelled', /^취소금액/],
  [
    'date',
    /^(?:거래|이용|승인|매출|사용|결제|입출금)?(?:일시|일자|날짜|일)$|^(?:거래|이용|승인)년월일$|^date$/i,
  ],
  ['time', /^(?:거래|이용|승인|사용)?(?:시간|시각)$|^time$/i],
  ['out', /^(?:출금|지급|찾으신|보낸|인출|나간)(?:금액|액|돈)?$|^출금액.*|^withdrawal/i],
  ['in', /^(?:입금|맡기신|받은|들어온)(?:금액|액|돈)?$|^입금액.*|^deposit/i],
  ['status', /상태|취소여부|취소구분|정상취소|매입구분|승인구분|취소일/],
  [
    'amount',
    /^(?:거래|이용|승인|매출|사용|결제|국내이용|국내승인|이체|총이용|청구|원화)?(?:금액|액)$|^이용금액.*|^amount$/i,
  ],
  ['months', /할부(?:개월|기간|횟수|구분)?|개월|일시불/],
  ['type', /^(?:거래|입출금|입\/출금|이용|출입금|입지)?(?:구분|유형|종류)$|^type$/i],
  [
    'who',
    /보낸분|받는분|의뢰인|수취인|예금주|입금자|송금인|상대(?:방|계좌(?:예금주)?)?(?:명|이름|성명)|거래처|거래상대|기재내용|기록사항/,
  ],
  ['shop', /가맹점|이용하신곳|이용처|사용처|상호|이용내용|merchant/i],
  ['number', /^(?:이용)?카드(?:번호|명)?$|카드번호|^이용카드|^계좌번호$/],
  ['text', /^(?:거래)?(?:내용|내역)$|description/i],
  ['note', /^적요(?:내용)?$|^거래적요|거래방법|^(?:거래)?채널/],
  ['memo', /메모|비고|특이사항|통장표시/],
];

const squeeze = (s: string) => s.replace(/\s+/g, '').replace(/\((?:원|₩|KRW|won)\)|\[원\]/gi, '');

function colOf(heading: string): Col | undefined {
  const h = squeeze(heading);
  if (!h || h.length > 24) return undefined;
  return HEADINGS.find(([, re]) => re.test(h))?.[0];
}

type Cols = Map<Col, number>;

function columnsOf(row: readonly string[]): Cols {
  const cols: Cols = new Map();
  row.forEach((cell, i) => {
    let c = colOf(cell ?? '');
    // "구분" (입금/출금) and then "거래구분" (체크카드결제): the second says how.
    if (c === 'type' && cols.has('type')) c = 'note';
    // "일시불/할부" beside "할부개월": the months are in the second.
    if (c === 'months' && /개월|기간|횟수/.test(cell)) cols.set(c, i);
    else if (c && !cols.has(c)) cols.set(c, i);
  });
  return cols;
}

const usable = (c: Cols) => c.has('date') && (c.has('amount') || c.has('out') || c.has('in'));

/** "-4,500원", "(4,500)", "+50,000", "₩4,500" → won. Undefined for a blank or a word. */
export function readWon(cell: string | undefined): number | undefined {
  const s = (cell ?? '').replace(/[\s,₩원]|KRW/gi, '').replace(/[−–△▲]/g, '-');
  const m = /^\(?([+-]?)(\d+(?:\.\d+)?)\)?(-?)$/.exec(s);
  if (!m) return undefined;
  const n = Math.round(Number(m[2]));
  return m[1] === '-' || m[3] === '-' || /^\(.*\)$/.test(s) ? -n : n;
}

/** "2026.12.24 09:01:05", "20261224", "26/12/24", "12월 24일", "12.24" with the time apart. */
export function readWhen(
  day: string | undefined,
  time: string | undefined,
  now: Date,
): { date: Date; timed: boolean } | undefined {
  const s = (day ?? '').trim();
  let y = 0;
  let mo = 0;
  let d = 0;
  let rest = '';
  let m = /^(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*[.일]?([\s\S]*)$/.exec(s);
  if (!m) m = /^(\d{4})(\d{2})(\d{2})(?!\d)([\s\S]*)$/.exec(s);
  if (!m) m = /^(\d{4})(\d{2})(\d{2})(\d{4,6})$/.exec(s);
  if (!m) m = /^(\d{2})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})(?!\d)([\s\S]*)$/.exec(s);
  if (m) {
    y = Number(m[1]) < 100 ? 2000 + Number(m[1]) : Number(m[1]);
    mo = Number(m[2]);
    d = Number(m[3]);
    rest = m[4];
  } else {
    const short = /^(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*일?(?![\d.])([\s\S]*)$/.exec(s);
    if (!short) return undefined;
    mo = Number(short[1]);
    d = Number(short[2]);
    rest = short[3];
    // No year printed: the last such day that has come.
    y = now.getFullYear();
    if (new Date(y, mo - 1, d).getTime() > now.getTime() + 86_400_000) y--;
  }
  const clock =
    /(오전|오후|AM|PM)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/i.exec(`${rest} ${time ?? ''}`) ??
    /()(\d{2})(\d{2})(\d{2})?\s*$/.exec((time ?? '').trim() || rest.trim());
  let h = clock ? Number(clock[2]) : 12;
  if (clock && /오후|PM/i.test(clock[1] ?? '') && h < 12) h += 12;
  if (clock && /오전|AM/i.test(clock[1] ?? '') && h === 12) h = 0;
  const min = clock ? Number(clock[3]) : 0;
  const sec = clock ? Number(clock[4] ?? 0) : 0;
  if (h > 23 || min > 59 || sec > 59) return undefined;
  const date = new Date(y, mo - 1, d, h, min, sec);
  if (y < 1990 || y > 2100 || date.getMonth() !== mo - 1 || date.getDate() !== d) return undefined;
  return { date, timed: !!clock };
}

const NUMBER_RE =
  /(?<![\d.*-])[\d*]{2,7}(?:-[\d*]{2,8}){1,4}(?![\d-])|(?<![\d.,*-])\d{10,16}(?![\d,.-])/;

/** The account or card number in the lines above the table ("계좌번호 : 123456-78-901234"). */
function numberAbove(rows: readonly string[][]): string | undefined {
  for (const row of rows) {
    for (let i = 0; i < row.length; i++) {
      if (!/계좌|카드\s?번호/.test(row[i])) continue;
      const m = NUMBER_RE.exec(
        `${row[i]} ${row.slice(i + 1, i + 4).join(' ')}`.replace(
          /(?<![\d-])\d{4}[.-]\d{2}[.-]\d{2}(?![\d-])/g,
          '',
        ),
      );
      if (m) return m[0];
    }
  }
  return undefined;
}

const CANCELLED = /취소|환불|거절|실패/;
const OUT_WORD = /출금|지급|보낸|보냄|결제|이체출금|^출$|송금|withdraw/i;
const IN_WORD = /입금|받은|받음|이자|^입$|환급|deposit/i;
const TOTAL_ROW = /^(?:합\s*계|소\s*계|총\s*계|누\s*계|총\s*합계|이월)/;

const clean = (s: string | undefined) =>
  (s ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-:·]+|[\s\-:·]+$/g, '')
    .trim();
const plainName = (s: string) =>
  s
    .replace(/^(?:\(주\)|㈜|주식회사\s?)/, '')
    .replace(/\s?(?:\(주\)|㈜)$/, '')
    .slice(0, 40)
    .trim();

/** Every line of a table under its heading row; undefined when it has none a statement would. */
export function readStatement(
  tables: readonly string[][][],
  now: Date = new Date(),
): Statement | undefined {
  let best: { rows: string[][]; head: number; cols: Cols } | undefined;
  for (const rows of tables) {
    for (let i = 0; i < Math.min(rows.length, 60); i++) {
      const cols = columnsOf(rows[i]);
      if (!usable(cols)) continue;
      // The fullest heading row; on a tie the table with more in it.
      const better =
        !best ||
        cols.size > best.cols.size ||
        (cols.size === best.cols.size && rows !== best.rows && rows.length > best.rows.length);
      if (better) best = { rows, head: i, cols };
    }
  }
  if (!best) return undefined;
  const { rows, head, cols } = best;
  const cell = (row: readonly string[], c: Col) => {
    const i = cols.get(c);
    return i === undefined ? undefined : row[i];
  };

  const isCard = cols.has('shop') || (!cols.has('balance') && cols.has('months'));
  const lines: StatementLine[] = [];
  let unread = 0;
  for (let i = head + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row.some((c) => c?.trim())) continue;
    if (row.some((c) => TOTAL_ROW.test((c ?? '').trim()))) continue;
    const when = readWhen(cell(row, 'date'), cell(row, 'time'), now);
    if (!when) {
      // A second heading line, a footnote: only a row with money in it is a loss.
      if (['amount', 'out', 'in'].some((c) => readWon(cell(row, c as Col)))) unread++;
      continue;
    }
    const type = clean(cell(row, 'type'));
    const status = clean(cell(row, 'status'));
    const out = readWon(cell(row, 'out')) ?? 0;
    const inn = readWon(cell(row, 'in')) ?? 0;
    let amount = 0;
    if (out || inn) amount = Math.abs(inn) - Math.abs(out);
    else {
      const raw = readWon(cell(row, 'amount'));
      if (raw === undefined) {
        // A foreign charge the file prints no won for, or a line of zeros.
        if (cell(row, 'amount')?.trim() || cell(row, 'fx')?.trim()) unread++;
        continue;
      }
      if (isCard) {
        // A card lists what was spent; a minus or 취소 is money back.
        const back = raw < 0 || CANCELLED.test(status) || CANCELLED.test(type);
        amount = back ? Math.abs(raw) : -raw;
      } else {
        const said = `${type} ${clean(cell(row, 'note'))}`;
        const signed = raw < 0 || (cell(row, 'amount') ?? '').trim().startsWith('+');
        amount = signed ? raw : OUT_WORD.test(said) && !IN_WORD.test(type) ? -raw : raw;
      }
    }
    if (isCard) {
      // 취소금액 beside the charge: what is left of it, nothing when all of it went back.
      const undone = Math.abs(readWon(cell(row, 'cancelled')) ?? 0);
      if (undone && amount < 0) amount = Math.min(0, amount + undone);
    }
    if (amount === 0) continue;
    const bits = (['who', 'shop', 'text', 'note', 'memo', 'type'] as const).map((c) =>
      clean(cell(row, c)),
    );
    const name =
      plainName(bits.find((b) => /[가-힣A-Za-z]/.test(b)) ?? '') || (amount < 0 ? '출금' : '입금');
    const months = Number(/(\d{1,2})/.exec(cell(row, 'months') ?? '')?.[1] ?? 0);
    const balance = readWon(cell(row, 'balance'));
    lines.push({
      n: lines.length,
      date: when.date.toISOString(),
      timed: when.timed,
      amount,
      name,
      note: [...new Set(bits.filter((b) => b && plainName(b) !== name))].join(' '),
      ...(balance === undefined ? {} : { balance }),
      ...(isCard && months >= 2 && months <= 60 ? { installment: months } : {}),
    });
  }
  if (lines.length === 0) return undefined;

  // Oldest first, whichever way the file runs; one minute's lines keep the file's order.
  const newestFirst = lines[0].date > lines[lines.length - 1].date;
  if (newestFirst) lines.reverse();
  const ordered = lines
    .map((l, i) => ({ l, i }))
    .sort((a, b) => (a.l.date < b.l.date ? -1 : a.l.date > b.l.date ? 1 : a.i - b.i))
    .map(({ l }, n) => ({ ...l, n }));

  const above = rows.slice(0, head);
  const words = above.flat().join(' ');
  const cardCell = isCard ? cell(rows[head + 1] ?? [], 'number') : undefined;
  return {
    kind: isCard ? 'card' : 'bank',
    lines: ordered,
    issuer: issuerOf(words, isCard ? 'card' : 'bank'),
    number: numberAbove(above) ?? (cardCell && NUMBER_RE.exec(cardCell)?.[0]),
    closing: closingBalance(ordered),
    unread,
  };
}

/**
 * The balance after the last line — only when the balances follow from the
 * amounts, so a column read the wrong way round never sets an account. Lines
 * of one minute may be printed in either order.
 */
function closingBalance(lines: readonly StatementLine[]): number | undefined {
  const last = lines[lines.length - 1];
  if (!isCardless(lines)) return undefined;
  let linked = 0;
  let broken = 0;
  for (let i = 1; i < lines.length; i++) {
    const [a, b] = [lines[i - 1], lines[i]];
    if ((a.balance as number) + b.amount === b.balance) linked++;
    else broken++;
  }
  if (lines.length > 1 && linked === 0) return undefined;
  if (broken > lines.length * 0.2) return undefined;
  if (lines.length === 1) return last.balance;
  // Of the newest minute's lines, the one no other follows.
  const tail = lines.filter((l) => l.date === last.date);
  if (tail.length === 1) return last.balance;
  const followed = new Set(tail.map((l) => (l.balance as number) - l.amount));
  const ends = tail.filter((l) => !followed.has(l.balance as number));
  return ends.length === 1 ? ends[0].balance : last.balance;
}

const isCardless = (lines: readonly StatementLine[]) => lines.every((l) => l.balance !== undefined);

/** First and last day of a statement, 'YYYY-MM-DD'. */
export function statementDays(s: Pick<Statement, 'lines'>): { from: string; to: string } {
  return {
    from: localDayKey(s.lines[0].date),
    to: localDayKey(s.lines[s.lines.length - 1].date),
  };
}
