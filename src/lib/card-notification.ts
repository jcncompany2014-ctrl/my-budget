/**
 * Korean card / pay-app payment notification parser (SMS or push text).
 *
 * Issuers word their alerts differently and change them without notice, so
 * instead of one template per card company this peels off every token it can
 * recognize — card name + digits, masked holder name, amount, installment,
 * date/time, running totals, status words — and treats what's left as the
 * merchant. Shared by the /api/inbox route (to answer the Shortcut) and the
 * client-side importer, so it must stay free of browser/React imports.
 */

export type CardNotice = {
  /** `deposit`: the bank saying money came into its account ("입금 50,000원 홍길동"). */
  kind: 'approval' | 'cancel' | 'deposit';
  /** Positive amount in `currency` units (KRW = whole won). */
  amount: number;
  currency: string;
  merchant: string;
  /** Canonical issuer, e.g. '신한카드' — or the bank, for a bank's own notice. */
  issuer?: string;
  /**
   * Card digits as printed — may contain '*' for masked positions (NH: 1*2*).
   * For a bank's own notice: the last digits of the account number it prints.
   */
  last4?: string;
  /** The text calls it a 체크 card: the money leaves a bank account. */
  debit?: boolean;
  /**
   * 'bank': the bank's own notice about its account ("[KB] … 123***456 출금
   * 12,500") — no card in it, so never a credit card's charge.
   */
  sender?: 'bank';
  /** Bank notices: the account number as printed, masked ("123***456"). */
  account?: string;
  /** Months; undefined = 일시불. */
  installment?: number;
  /** Transaction time printed in the text (local time). */
  date?: Date;
  overseas: boolean;
  /** Original foreign charge when the text also shows the won amount. */
  fx?: { amount: number; currency: string };
};

/** A card company announcing the coming bill ("12/01 결제예정금액 2,337,650원") — not a payment. */
export type CardBill = {
  issuer?: string;
  last4?: string;
  /** Won. */
  amount: number;
  /** Payment day, 'YYYY-MM-DD' — the year inferred from when the notice arrived. */
  due: string;
};

/**
 * Why a text is not a payment: a refused approval, an advertisement, a card
 * bill announcement, another bill or statement notice, a transfer (a bank's own
 * notice of money in or out of its account is read, see `deposit`), an amount
 * with nothing saying it was paid, or no amount at all.
 */
export type SkipReason =
  | 'declined'
  | 'ad'
  | 'bill'
  | 'notice'
  | 'transfer'
  | 'not-transaction'
  | 'no-amount';

export type ParseResult =
  | { ok: true; notice: CardNotice }
  | { ok: false; reason: 'bill'; bill: CardBill }
  | { ok: false; reason: Exclude<SkipReason, 'bill'> };

const DECLINED =
  /승인\s?거절|거절|승인\s?실패|결제\s?실패|한도\s?초과|잔액\s?부족|비밀번호\s?(?:오류|불일치)/;
const AD = /\(광고\)|\[광고\]/;
const NOT_TX =
  /결제\s?예정|청구\s?(?:금액|예정)|명세서|이용\s?대금|납부\s?(?:금액|예정|안내|하실)|출금\s?예정|결제\s?하실|결제일(?![시자])|\d{1,2}월\s?(?:이용|사용|결제)\s?금액|혜택|이벤트|쿠폰/;
/** Wording of a bill announced ahead of its payment day ("결제예정금액", "결제일 12/01"). */
const BILL_RE =
  /결제\s?예정|청구\s?(?:금액|예정)|결제\s?하실|납부\s?(?:예정|하실|금액)|이용\s?대금|출금\s?예정|결제일(?![시자])/;
/** Wording only an actual payment alert uses — overrides a stray 혜택/이벤트 footer. */
const STRONG_TX = /승인|결제했|결제\s?완료|결제되었|사용했|사용하셨/;
const TRANSFER = /이체|송금|보냈어요|받았어요|입금/;
/** Talk about a deposit rather than one that arrived ("입금 예정", "입금 부탁드려요"). */
const DEPOSIT_TALK =
  /입금\s?(?:예정|안내|요청|요망|바랍|부탁|해\s?주|하세요|하실|계좌|확인|대기|기한|취소|불가|한도)/;
const TX_HINT = /승인|결제|사용|이용|출금|구매|지출|paid|payment|purchase/i;
const CANCEL = /취소|환불/;
/** A word that is itself a cancellation status ("출금취소", "환불됐어요"), not part of a name. */
const CANCEL_WORD =
  /^(?:해외|국내|국외|체크|신용|부분|전체|출금|카드)?(?:승인|결제|사용|이용|매출|구매|거래)?(?:취소|환불)(?:완료|승인|처리|접수|요청|금액|내역|알림|안내|건|분|됨|된|돼요|됐어요|됐습니다|되었어요|되었습니다|했어요|했습니다|하였습니다|합니다|됩니다)?[.!]*$/;

/**
 * Whether the notice is a 승인취소 / 환불: a cancel word anywhere but in the
 * shop's name — "환불원정대" or "취소불가호텔" is an approval at that shop. When
 * the name can't be found as printed, any cancel word counts.
 */
function isCancel(s: string, merchant: string | undefined): boolean {
  const at = merchant ? s.indexOf(merchant) : -1;
  if (!merchant || at < 0) return CANCEL.test(s);
  if (CANCEL.test(`${s.slice(0, at)}\n${s.slice(at + merchant.length)}`)) return true;
  return merchant.split(' ').some((w) => CANCEL_WORD.test(w));
}

const NUM = String.raw`\d{1,3}(?:,\d{3})+|\d+`;
const DEC = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?`;
const KRW_RE = new RegExp(String.raw`(?:₩|KRW)\s?(${NUM})|(${NUM})\s?(?:원|KRW)`, 'g');
const COMMA_NUM_RE = /\d{1,3}(?:,\d{3})+(?![\d.])/g;
const FX_CODE = 'USD|JPY|EUR|GBP|CNY|RMB|HKD|SGD|AUD|CAD|CHF|THB|VND|PHP|TWD|MYR|IDR|NZD';
const FX_PRE_RE = new RegExp(String.raw`(${FX_CODE}|US\$|\$|€|£|¥)\s?(${DEC})`, 'g');
const FX_POST_RE = new RegExp(String.raw`(${DEC})\s?(${FX_CODE}|달러|엔|유로|위안|파운드)`, 'g');
const MONEY_RE = new RegExp(
  String.raw`(?:₩|KRW)\s?\d|\d\s?(?:원|KRW)|\d{1,3}(?:,\d{3})+|(?:${FX_CODE}|US\$|\$|€|£|¥)\s?\d|\d\s?(?:${FX_CODE})`,
);
const FX_ALIAS: Record<string, string> = {
  US$: 'USD',
  $: 'USD',
  '€': 'EUR',
  '£': 'GBP',
  '¥': 'JPY',
  RMB: 'CNY',
  달러: 'USD',
  엔: 'JPY',
  유로: 'EUR',
  위안: 'CNY',
  파운드: 'GBP',
};
/** Words right before a number that make it a running total, not the charge. */
const TOTAL_CONTEXT =
  /(?:누적|잔액|잔여|한도|가능|예정|합계|포인트|적립|할인|캐시백|청구|총)\s?(?:금액)?\s?:?\s?$/;

/** Card-issuer words — only trusted when followed by 카드/체크 or card digits. */
const ISSUER_WORDS: Array<[string, string]> = [
  ['KB\\s?국민', 'KB국민카드'],
  ['국민', 'KB국민카드'],
  ['신한', '신한카드'],
  ['삼성', '삼성카드'],
  ['현대', '현대카드'],
  ['롯데', '롯데카드'],
  ['하나', '하나카드'],
  ['우리', '우리카드'],
  ['NH\\s?농협', 'NH농협카드'],
  ['NH', 'NH농협카드'],
  ['농협', 'NH농협카드'],
  ['BC', 'BC카드'],
  ['비씨', 'BC카드'],
  ['씨티', '씨티카드'],
  ['시티', '씨티카드'],
  ['IBK\\s?기업', 'IBK기업은행'],
  ['IBK', 'IBK기업은행'],
  ['SC\\s?제일', 'SC제일은행'],
  ['수협', '수협카드'],
  ['광주', '광주카드'],
  ['전북', '전북카드'],
  ['BNK\\s?경남', 'BNK경남은행'],
  ['BNK\\s?부산', 'BNK부산은행'],
  ['iM', 'iM뱅크'],
  ['DGB', 'iM뱅크'],
  ['제주', '제주카드'],
  ['우체국', '우체국'],
  ['MG\\s?새마을', 'MG새마을금고'],
  ['신협', '신협'],
  ['KB', 'KB국민카드'],
];
// Without 카드/체크 the digits must hug the word ("삼성1234", "우리(1234)") so
// "현대 2026" or "롯데마트" never reads as a card.
const ISSUER_RE = new RegExp(
  String.raw`(${ISSUER_WORDS.map(([w]) => w).join('|')})(?:(\s?(?:체크|신용)\s?(?:카드)?|\s?카드)\s?)?(?:\(\s?([\d*]{4})\s?\)|([\d*]{4})(?!\d))?`,
  'g',
);
/**
 * Names that identify the source on their own (pay apps, internet banks, card
 * apps). In a card SMS the same names show up as the *merchant* when paying
 * through that PG ("…14:23 네이버페이"), so they only count as the source when
 * no card issuer was found or when they lead the text (a push title).
 */
const BRANDS: Array<[RegExp, string]> = [
  [/카카오\s?뱅크(?![가-힣A-Za-z])/, '카카오뱅크'],
  [/토스\s?뱅크(?![가-힣A-Za-z])/, '토스뱅크'],
  [/(?:케이|K)\s?뱅크(?![가-힣A-Za-z])/, '케이뱅크'],
  [/카카오\s?페이(?![가-힣A-Za-z])/, '카카오페이'],
  [/(?:네이버\s?페이|N\s?Pay)(?![가-힣A-Za-z])/i, '네이버페이'],
  [/토스\s?페이(?![가-힣A-Za-z])/, '토스페이'],
  [/(?:페이코|PAYCO)(?![가-힣A-Za-z])/i, '페이코'],
  [/(?:애플\s?페이|Apple\s?Pay)(?![가-힣A-Za-z])/i, 'Apple Pay'],
  [/(?:삼성\s?페이|Samsung\s?Pay)(?![가-힣A-Za-z])/i, '삼성페이'],
  [/(?:신한\s?SOL\s?페이|SOL\s?페이|신한\s?SOL)(?![가-힣A-Za-z])/i, '신한카드'],
  [/KB\s?Pay(?![가-힣A-Za-z])/i, 'KB국민카드'],
  [/하나\s?(?:Pay|페이)(?![가-힣A-Za-z])/i, '하나카드'],
  [/우리\s?WON(?:\s?카드)?(?![가-힣A-Za-z])/i, '우리카드'],
  [/(?:NH\s?pay|올원\s?페이)(?![가-힣A-Za-z])/i, 'NH농협카드'],
];

/** Pay apps and wallets: they announce a payment but are not the card it was charged to. */
const PAY_BRANDS = new Set([
  '카카오페이',
  '네이버페이',
  '토스페이',
  '페이코',
  'Apple Pay',
  '삼성페이',
]);

const ISSUER_NAME_RE = new RegExp(ISSUER_WORDS.map(([w]) => w).join('|'), 'i');

/** Whether a name someone gave an account already says whose card it is ("현대카드", "국민 체크"). */
export function namesIssuer(text: string): boolean {
  return ISSUER_NAME_RE.test(text) || BRANDS.some(([re]) => re.test(text));
}

const BANK_NAMES =
  /(국민|신한|우리|하나|농협|기업|카카오|토스|케이|K|제일|수협|씨티|대구|iM|부산|경남|광주|전북|제주)\s?(?:은행|뱅크)|우체국|새마을\s?금고|신협/i;

/** The bank or card company a statement file names in its opening lines. */
export function issuerOf(text: string, kind: 'card' | 'bank'): string | undefined {
  if (kind === 'card') {
    for (const m of text.matchAll(ISSUER_RE)) {
      if (m[2]) return ISSUER_WORDS.find(([w]) => new RegExp(`^${w}$`).test(m[1]))?.[1];
    }
    return undefined;
  }
  const said = BANK_NAMES.exec(text)?.[0].replace(/\s/g, '');
  if (!said) return undefined;
  return BANK_TAGS.find(([re]) => re.test(said))?.[1];
}

/** What kind of sender an issuer name is — a card company, a bank, or a pay app. */
export function issuerKind(issuer: string): 'card' | 'bank' | 'pay' {
  if (PAY_BRANDS.has(issuer)) return 'pay';
  return issuer.endsWith('카드') ? 'card' : 'bank';
}

/**
 * A bank's own SMS opens with its name in brackets — "[KB]11/17 16:04 123***456
 * 출금 …", "[신한은행]", "[NH농협]". The whole tag must be the bank's name.
 */
const BANK_TAGS: Array<[RegExp, string]> = [
  [/^(?:KB\s?국민\s?은행|KB\s?국민|KB|국민\s?은행|국민)$/i, 'KB국민은행'],
  [/^(?:신한\s?은행|신한)$/, '신한은행'],
  [/^(?:우리\s?은행|우리)$/, '우리은행'],
  [/^(?:하나\s?은행|하나)$/, '하나은행'],
  [/^(?:NH\s?농협\s?은행|NH\s?농협|NH|농협\s?은행|농협)$/i, 'NH농협은행'],
  [/^(?:IBK\s?기업\s?은행|IBK\s?기업|IBK|기업\s?은행|기업)$/i, 'IBK기업은행'],
  [/^(?:카카오\s?뱅크|카뱅)$/, '카카오뱅크'],
  [/^토스\s?뱅크$/, '토스뱅크'],
  [/^(?:케이|K)\s?뱅크$/i, '케이뱅크'],
  [/^(?:SC\s?제일\s?은행|SC\s?제일)$/i, 'SC제일은행'],
  [/^(?:Sh\s?수협\s?은행|수협\s?은행|수협)$/i, 'Sh수협은행'],
  [/^(?:한국\s?씨티\s?은행|씨티\s?은행|씨티)$/, '한국씨티은행'],
  [/^(?:iM\s?뱅크|DGB\s?대구\s?은행|대구\s?은행|DGB)$/i, 'iM뱅크'],
  [/^(?:BNK\s?)?부산\s?은행$/i, 'BNK부산은행'],
  [/^(?:BNK\s?)?경남\s?은행$/i, 'BNK경남은행'],
  [/^광주\s?은행$/, '광주은행'],
  [/^전북\s?은행$/, '전북은행'],
  [/^제주\s?은행$/, '제주은행'],
  [/^우체국$/, '우체국'],
  [/^(?:MG\s?새마을\s?금고|새마을\s?금고)$/i, 'MG새마을금고'],
  [/^신협$/, '신협'],
];
const LEADING_TAG_RE = /^\[([^\]\n]{1,14})\]/;
/** Banks that open without brackets: "신한12/25 14:23 110-***-…", "농협 입금50,000원", "하나,12/25,14:23". */
const LEADING_WORD_RE =
  /^([가-힣A-Za-z]{2,8})(?=[\s,]*(?:\d{1,2}[/.월-]|(?:입금|출금)|\*|\d{3}[\d*-]))/;
/** A masked account number as banks print it: "123***456", "110-***-123456", "***1234". */
const ACCOUNT_RE = /\d[\d-]*\*{2,}[\d*-]*\d|\*{2,}\d{3,}/;
/** After a bank's name, one star is enough: "우리 12/25 14:23 *123456". */
const ACCOUNT_LOOSE_RE = /(?<![\d*])\*\d{4,}/;
const BANK_MOVE = /(?<!대)출금|입금|이체/;
/** Money out of the account — not the 출금 inside "대출금". */
const DEBIT = /(?<!대)출금/;
/** A sum under 1,000 has no comma and often no 원: "입금 500 잔액 1,500". */
const BANK_SUM_RE = /(?:입금|출금)\s?(\d{1,3})(?![\d,*./:-])/;
const CARD_WORD = /카드|체크/;

/** The bank a text opens with, if it does: its "[…]" tag, or its bare name before a date or a number. */
function leadingBankTag(s: string): { bank: string; end: number } | undefined {
  const m = s.match(LEADING_TAG_RE) ?? s.match(LEADING_WORD_RE);
  if (!m) return undefined;
  const name = m[1].trim();
  const bank = BANK_TAGS.find(([re]) => re.test(name))?.[1];
  return bank ? { bank, end: m[0].length } : undefined;
}

/** The digits after the masked part of an account number ("110-***-123456" → "123456"). */
export function accountTail(printed: string): string {
  return printed.slice(printed.lastIndexOf('*') + 1).replace(/\D/g, '');
}

const HOLDER_RE = /(^|[\s(])([가-힣][*＊][가-힣*]?|[가-힣]{2}[*＊])(\s?님)?(?=$|[\s()])/gm;
const PAREN_DIGITS_RE = /\(\s?([\d*]{4})\s?\)/;
const INSTALLMENT_RE = /\(?\s?(일시불|(\d{1,2})\s?개월(?:\s?할부)?|할부\s?(\d{1,2})\s?개월)\s?\)?/;
const DT_RE =
  /(?:(\d{4})[./-])?(\d{1,2})[./-](\d{1,2})\.?\s*(?:\([월화수목금토일]\)\s*)?(?:(오전|오후)\s?)?(\d{1,2}):(\d{2})(?::\d{2})?/;
const DT_KO_RE =
  /(\d{1,2})월\s?(\d{1,2})일\s*(?:\([월화수목금토일]\)\s*)?(?:(오전|오후)\s?)?(\d{1,2})[:시]\s?(\d{2})분?/;
const TIME_RE = /(?:(오전|오후)\s?)?(\d{1,2}):(\d{2})(?::\d{2})?/;

const STOP_TOKEN = new RegExp(
  [
    '^(?:',
    '(?:해외|국내|국외|체크|신용)?(?:승인|결제|사용|이용|매출|구매)(?:취소|완료|승인|알림|내역|금액|일시)?',
    '|취소(?:승인|완료)?|환불|완료|일시불|할부|누적|총누적|잔액|체크카드|신용카드|체크|신용|카드',
    '|국내|해외|국외|일반|님|원|지출|알림|안내|금액',
    '|(?:스마트폰?|인터넷|모바일|대체|전자금융|타행|당행|오픈뱅킹|펌뱅킹|FBS|ATM|CD|창구|현금)?(?:이체)?(?:출금|입금|이체)(?:취소)?',
    '|자동이체(?:출금)?',
    '|가맹점|가맹점명|사용처|결제처|일시|거래|내역',
    '|결제(?:했어요|했습니다|되었습니다|됐어요)|사용(?:했어요|하셨습니다|되었습니다)',
    '|승인(?:되었습니다|됐어요)|[을를이가은는의에]',
    ')$',
  ].join(''),
  'i',
);
/** Leftover lines that read like a sentence or footer, never a store name. */
const NON_MERCHANT =
  /(?:하기|보기|하세요|세요|해요|어요|아요|니다|확인|바로가기|자세히)$|혜택|이벤트|포인트|적립|쿠폰|안내|문의|고객센터|www\.|https?:/;

const MARK_TIME = '\u0001';
const MARK_AMOUNT = '\u0002';

type Span = { start: number; end: number; mark?: string };

function normalize(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/\[(?:Web발신|웹발신|국외발신|국제발신|해외발신)\]/gi, '\n')
    .replace(/[ \t ]+/g, ' ')
    .trim();
}

/** Whether a text talks about an amount of money at all (an OTP or a login notice does not). */
export function mentionsMoney(raw: string): boolean {
  return MONEY_RE.test(normalize(raw));
}

function toNumber(s: string): number {
  return Number(s.replace(/,/g, ''));
}

/**
 * Whether "<number><unit>" at `idx` is an amount rather than the tail of a
 * time or date followed by a name: in "14:23 원할머니보쌈" the minutes are not
 * 23원, and in "11/08 엔제리너스" the day is not 8엔. A unit glued to its number
 * may carry a particle ("5,600원을", "1,200엔입니다").
 */
function unitBelongs(s: string, idx: number, match: string, number: string): boolean {
  const prev = s[idx - 1] ?? '';
  if (/[\d:]/.test(prev)) return false;
  if (/[./-]/.test(prev) && /\d/.test(s[idx - 2] ?? '')) return false;
  const gap = /\s/.test(match[number.length] ?? '');
  return !(gap && /[가-힣]/.test(s[idx + match.length] ?? ''));
}

/** Replace spans with line breaks (or a marker line) so the leftovers split apart. */
function blank(s: string, spans: Span[]): string {
  const sorted = [...spans].sort((a, b) => b.start - a.start);
  let out = s;
  let lastStart = Number.POSITIVE_INFINITY;
  for (const sp of sorted) {
    if (sp.end > lastStart) continue; // overlaps a later span that already won
    out = `${out.slice(0, sp.start)}${sp.mark ? `\n${sp.mark}\n` : '\n'}${out.slice(sp.end)}`;
    lastStart = sp.start;
  }
  return out;
}

function resolveDate(
  p: { year?: number; month?: number; day?: number; ampm?: string; hour: number; minute: number },
  now: Date,
): Date | undefined {
  let h = p.hour;
  if (p.ampm === '오후' && h < 12) h += 12;
  if (p.ampm === '오전' && h === 12) h = 0;
  if (h > 23 || p.minute > 59) return undefined;
  if (p.month !== undefined && p.day !== undefined) {
    if (p.month < 1 || p.month > 12 || p.day < 1 || p.day > 31) return undefined;
    const y = p.year ?? now.getFullYear();
    let d = new Date(y, p.month - 1, p.day, h, p.minute);
    // "12/31 23:50" read on Jan 1 belongs to last year.
    if (p.year === undefined && d.getTime() - now.getTime() > 2 * 86_400_000) {
      d = new Date(y - 1, p.month - 1, p.day, h, p.minute);
    }
    return d;
  }
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, p.minute);
  // Time-only "23:58" read just after midnight → yesterday.
  if (d.getTime() - now.getTime() > 10 * 60_000) return new Date(d.getTime() - 86_400_000);
  return d;
}

function findDate(s: string, now: Date): { date: Date; start: number; end: number } | null {
  const dt = s.match(DT_RE);
  if (dt?.index !== undefined) {
    const date = resolveDate(
      {
        year: dt[1] ? Number(dt[1]) : undefined,
        month: Number(dt[2]),
        day: Number(dt[3]),
        ampm: dt[4],
        hour: Number(dt[5]),
        minute: Number(dt[6]),
      },
      now,
    );
    if (date) return { date, start: dt.index, end: dt.index + dt[0].length };
  }
  const ko = s.match(DT_KO_RE);
  if (ko?.index !== undefined) {
    const date = resolveDate(
      {
        month: Number(ko[1]),
        day: Number(ko[2]),
        ampm: ko[3],
        hour: Number(ko[4]),
        minute: Number(ko[5]),
      },
      now,
    );
    if (date) return { date, start: ko.index, end: ko.index + ko[0].length };
  }
  const tm = s.match(TIME_RE);
  if (tm?.index !== undefined) {
    const date = resolveDate({ ampm: tm[1], hour: Number(tm[2]), minute: Number(tm[3]) }, now);
    if (date) return { date, start: tm.index, end: tm.index + tm[0].length };
  }
  return null;
}

function cleanSegment(seg: string): string {
  const tokens = seg
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t && !STOP_TOKEN.test(t.replace(/[:：]$/, '').replace(/^[[(]|[\])]$/g, '')));
  return tokens
    .join(' ')
    .replace(/^(?:\(주\)|㈜|주식회사)\s?/, '')
    .replace(/\s?(?:\(주\)|㈜)$/, '')
    .replace(/(?:에서의|에서)$/, '')
    .replace(/^[\s\-–—:·•|/[\](){}<>]+|[\s\-–—:·•|/[\](){}<>]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function isMerchantLike(s: string): boolean {
  return (
    /[가-힣A-Za-z]/.test(s) &&
    s.replace(/[^가-힣A-Za-z0-9]/g, '').length >= 2 &&
    !NON_MERCHANT.test(s)
  );
}

type CardFound = {
  issuer?: string;
  last4?: string;
  /** "체크" right by the issuer word. */
  debit: boolean;
  span?: Span;
};

/** The first card issuer named with 카드/체크 or its digits ("신한카드(1234)", "삼성1234"). */
function findCardIssuer(s: string): CardFound {
  for (const m of s.matchAll(ISSUER_RE)) {
    const [, word, cardWord, pDigits, bareDigits] = m;
    const digits = pDigits ?? bareDigits;
    if (!cardWord && !digits) continue; // "삼성서울병원", "롯데마트" …
    const idx = m.index ?? 0;
    const prev = s[idx - 1];
    if (prev && /[A-Za-z가-힣]/.test(prev)) continue; // must start a word
    return {
      issuer: ISSUER_WORDS.find(([w]) => new RegExp(`^${w}$`).test(word))?.[1],
      last4: digits,
      debit: !!cardWord && /체크/.test(cardWord),
      span: { start: idx, end: idx + m[0].length },
    };
  }
  return { debit: false };
}

/** Year for a printed month/day: the one that puts it nearest just after the notice arrived. */
function dueYear(month: number, day: number, now: Date): number {
  const target = now.getTime() + 15 * 86_400_000;
  let best = now.getFullYear();
  let gap = Number.POSITIVE_INFINITY;
  for (const y of [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1]) {
    const g = Math.abs(new Date(y, month - 1, day).getTime() - target);
    if (g < gap) {
      gap = g;
      best = y;
    }
  }
  return best;
}

const DUE_CTX =
  /결제일|결제\s?예정|결제\s?하실|납부일|납부\s?예정|출금일|출금\s?예정|청구일|이체\s?예정/;
const DATE_FULL_RE = /(?<![\d.])(\d{4}|\d{2})[./-](\d{1,2})[./-](\d{1,2})(?![\d%])/g;
// Not a rate ("연 1.5%") and not part of a longer number.
const DATE_MD_RE = /(?<![\d./-])(\d{1,2})[./](\d{1,2})(?![\d./%])/g;
const DATE_KO_RE = /(\d{1,2})월\s?(\d{1,2})일/g;

/**
 * The payment day a bill notice names: a date next to 결제일 / 결제예정 / 출금예정
 * wins, a date "기준" (as of) never counts, otherwise the latest one.
 */
function billDue(s: string, now: Date): string | undefined {
  const found: Array<{ date: Date; keyed: boolean; start: number; end: number }> = [];
  const add = (start: number, end: number, y: number | undefined, mo: number, d: number) => {
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return;
    if (found.some((f) => start < f.end && end > f.start)) return;
    const after = s.slice(end, end + 10);
    if (/^\s?(?:\([월화수목금토일]\)\s?)?(?:기준|현재)/.test(after)) return;
    const year = y ?? dueYear(mo, d, now);
    const date = new Date(year, mo - 1, d);
    if (date.getMonth() !== mo - 1) return; // 2/31
    const keyed = DUE_CTX.test(s.slice(Math.max(0, start - 10), start)) || DUE_CTX.test(after);
    found.push({ date, keyed, start, end });
  };
  for (const m of s.matchAll(DATE_FULL_RE)) {
    const idx = m.index ?? 0;
    const y = Number(m[1]);
    add(idx, idx + m[0].length, y < 100 ? 2000 + y : y, Number(m[2]), Number(m[3]));
  }
  for (const m of s.matchAll(DATE_MD_RE)) {
    const idx = m.index ?? 0;
    add(idx, idx + m[0].length, undefined, Number(m[1]), Number(m[2]));
  }
  for (const m of s.matchAll(DATE_KO_RE)) {
    const idx = m.index ?? 0;
    add(idx, idx + m[0].length, undefined, Number(m[1]), Number(m[2]));
  }
  if (found.length === 0) return undefined;
  const pick =
    found.find((f) => f.keyed) ??
    found.reduce((a, b) => (b.date.getTime() > a.date.getTime() ? b : a));
  const d = pick.date;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Words before an amount that make it something other than the bill itself. */
const NOT_BILL_AMOUNT = /한도|잔액|잔여|포인트|적립|할인|캐시백|최소|가능|혜택|이자|수수료/;
const BILL_AMOUNT = /결제\s?예정|청구|결제\s?하실|결제\s?금액|납부|이용\s?대금|합계|총|출금\s?예정/;

/** The bill's total: the amount the bill wording names, else the largest one. */
function billAmount(s: string): number | undefined {
  let keyed: number | undefined;
  let largest = 0;
  const consider = (idx: number, value: number) => {
    const before = s.slice(Math.max(0, idx - 12), idx);
    if (!(value > 0) || NOT_BILL_AMOUNT.test(before)) return;
    if (keyed === undefined && BILL_AMOUNT.test(before)) keyed = value;
    if (value > largest) largest = value;
  };
  for (const m of s.matchAll(KRW_RE)) {
    const idx = m.index ?? 0;
    if (m[2] !== undefined && !unitBelongs(s, idx, m[0], m[2])) continue;
    consider(idx, toNumber(m[1] ?? m[2]));
  }
  if (keyed === undefined && largest === 0) {
    for (const m of s.matchAll(COMMA_NUM_RE)) consider(m.index ?? 0, toNumber(m[0]));
  }
  return keyed ?? (largest > 0 ? largest : undefined);
}

/** A card company's bill announcement, when the text is one: the card, the total and its day. */
function readBill(s: string, now: Date): CardBill | null {
  let { issuer, last4 } = findCardIssuer(s);
  if (!issuer) {
    for (const [re, name] of BRANDS) {
      if (re.test(s) && issuerKind(name) === 'card') {
        issuer = name;
        break;
      }
    }
  }
  // A bank's "출금예정" for a loan or a saving, a phone bill: not a card's bill.
  if (!CARD_WORD.test(s) && (!issuer || issuerKind(issuer) !== 'card')) return null;
  if (issuer && issuerKind(issuer) === 'pay') return null;
  const amount = billAmount(s);
  const due = billDue(s, now);
  if (!amount || !due) return null;
  if (!last4) last4 = s.match(PAREN_DIGITS_RE)?.[1];
  return { issuer, last4, amount, due };
}

export function parseCardNotification(raw: string, now: Date = new Date()): ParseResult {
  const s = normalize(raw);
  if (!s) return { ok: false, reason: 'no-amount' };
  if (DECLINED.test(s)) return { ok: false, reason: 'declined' };
  if (AD.test(s)) return { ok: false, reason: 'ad' };

  // The bank telling of its own account, by its name or a masked account number.
  const tag = leadingBankTag(s);
  const acct = s.match(ACCOUNT_RE) ?? (tag ? s.match(ACCOUNT_LOOSE_RE) : null);
  const ownBank = tag !== undefined || acct !== null;
  const deposit =
    ownBank &&
    /입금/.test(s) &&
    !DEBIT.test(s) &&
    !/승인/.test(s) &&
    !DEPOSIT_TALK.test(s) &&
    (acct !== null || !NOT_TX.test(s));

  if (!deposit && NOT_TX.test(s) && !STRONG_TX.test(s)) {
    const bill = BILL_RE.test(s) ? readBill(s, now) : null;
    return bill ? { ok: false, reason: 'bill', bill } : { ok: false, reason: 'notice' };
  }
  // "출금 50,000 KT 자동이체": money that left the account, however it was sent.
  const debited = acct !== null && DEBIT.test(s);
  if (!deposit && !debited && TRANSFER.test(s) && !/승인|결제|사용/.test(s)) {
    return { ok: false, reason: 'transfer' };
  }

  // A bank's own notice about its account: no card in it, so it is never a credit card's.
  const bankOnly = deposit || (ownBank && BANK_MOVE.test(s) && !CARD_WORD.test(s));
  // The bank saying a card company took its bill ("[KB] … 123***456 출금 1,234,567
  // 현대카드"): money moving to the card, already counted purchase by purchase.
  if (tag && acct && !deposit && DEBIT.test(s) && /카드/.test(s) && !/체크|승인/.test(s)) {
    return { ok: false, reason: 'transfer' };
  }

  const spans: Span[] = [];

  // ── Amounts: the charge gets a marker; running totals are only blanked ──
  let krw: number | undefined;
  for (const m of s.matchAll(KRW_RE)) {
    const idx = m.index ?? 0;
    if (m[2] !== undefined && !unitBelongs(s, idx, m[0], m[2])) continue;
    const ctx = s.slice(Math.max(0, idx - 10), idx).match(TOTAL_CONTEXT);
    if (ctx) {
      spans.push({ start: idx - ctx[0].length, end: idx + m[0].length });
      continue;
    }
    if (krw === undefined) {
      krw = toNumber(m[1] ?? m[2]);
      spans.push({ start: idx, end: idx + m[0].length, mark: MARK_AMOUNT });
    } else {
      spans.push({ start: idx, end: idx + m[0].length });
    }
  }
  let fx: { amount: number; currency: string } | undefined;
  for (const re of [FX_PRE_RE, FX_POST_RE]) {
    for (const m of s.matchAll(re)) {
      const idx = m.index ?? 0;
      if (TOTAL_CONTEXT.test(s.slice(Math.max(0, idx - 10), idx))) continue;
      const [code, value] = re === FX_PRE_RE ? [m[1], m[2]] : [m[2], m[1]];
      if (re === FX_POST_RE && /[가-힣]/.test(code) && !unitBelongs(s, idx, m[0], value)) continue;
      const first = !fx;
      if (first) fx = { amount: toNumber(value), currency: FX_ALIAS[code] ?? code.toUpperCase() };
      spans.push({
        start: idx,
        end: idx + m[0].length,
        mark: first && krw === undefined ? MARK_AMOUNT : undefined,
      });
    }
  }
  if (krw === undefined && !fx) {
    // Bank-style alerts print "출금 12,500" without 원.
    for (const m of s.matchAll(COMMA_NUM_RE)) {
      const idx = m.index ?? 0;
      const ctx = s.slice(Math.max(0, idx - 10), idx).match(TOTAL_CONTEXT);
      if (ctx) {
        spans.push({ start: idx - ctx[0].length, end: idx + m[0].length });
        continue;
      }
      const first = krw === undefined;
      if (first) krw = toNumber(m[0]);
      spans.push({ start: idx, end: idx + m[0].length, mark: first ? MARK_AMOUNT : undefined });
    }
  }
  if (bankOnly && krw === undefined && !fx) {
    const m = s.match(BANK_SUM_RE);
    if (m?.index !== undefined) {
      krw = toNumber(m[1]);
      const end = m.index + m[0].length;
      spans.push({ start: end - m[1].length, end, mark: MARK_AMOUNT });
    }
  }
  if ((krw === undefined || krw <= 0) && (!fx || fx.amount <= 0)) {
    return { ok: false, reason: 'no-amount' };
  }
  // 1원 인증: an app proving the account is mine, not money.
  if (deposit && krw === 1) return { ok: false, reason: 'notice' };

  // ── Issuer + card digits ──
  let issuer: string | undefined;
  let last4: string | undefined;
  let account: string | undefined;
  // "신한체크(1234)" says so itself; a shop called "체크인제주호텔" does not.
  let debit = /체크\s?(?:카드|승인|결제|출금)/.test(s);
  if (bankOnly) {
    // The bank is the sender and the account its number names is where the money left.
    issuer = tag?.bank;
    debit = !deposit;
    if (tag) spans.push({ start: 0, end: tag.end });
    if (acct?.index !== undefined) {
      account = acct[0];
      last4 = accountTail(acct[0]).slice(-4) || undefined;
      spans.push({ start: acct.index, end: acct.index + acct[0].length });
    }
    for (const [re, name] of BRANDS) {
      const m = s.match(re);
      if (m?.index === undefined) continue;
      // In a deposit another bank or a pay app is who sent it ("네이버페이 정산"), not the account.
      if (deposit && issuer && name !== issuer) continue;
      if (!issuer && issuerKind(name) === 'bank') issuer = name;
      spans.push({ start: m.index, end: m.index + m[0].length });
    }
  } else {
    const card = findCardIssuer(s);
    if (card.span) {
      issuer = card.issuer;
      last4 = card.last4;
      if (card.debit) debit = true;
      spans.push(card.span);
    }
    const cardIssuer = issuer !== undefined;
    for (const [re, name] of BRANDS) {
      const m = s.match(re);
      if (m?.index === undefined || (cardIssuer && m.index > 2)) continue;
      if (!cardIssuer) issuer ??= name;
      spans.push({ start: m.index, end: m.index + m[0].length });
    }
    // "[KB] … 체크카드 …": the bank's own 체크 notice — the money left that bank.
    if (!issuer && tag) {
      issuer = tag.bank;
      spans.push({ start: 0, end: tag.end });
    }
    if (!last4) {
      const m = s.match(PAREN_DIGITS_RE) ?? s.match(/(?:승인|취소)\s?([\d*]{4})(?!\d)/);
      if (m?.index !== undefined) {
        last4 = m[1];
        const offset = m[0].indexOf(m[1]);
        spans.push({
          start: m.index + (m[0].startsWith('(') ? 0 : offset),
          end: m.index + m[0].length,
        });
      }
    }
  }

  // ── Masked holder name, installment ──
  for (const m of s.matchAll(HOLDER_RE)) {
    const idx = (m.index ?? 0) + m[1].length;
    spans.push({ start: idx, end: idx + m[2].length + (m[3]?.length ?? 0) });
  }
  let installment: number | undefined;
  const inst = s.match(INSTALLMENT_RE);
  if (inst?.index !== undefined) {
    const months = Number(inst[2] ?? inst[3] ?? 0);
    if (months > 1) installment = months;
    spans.push({ start: inst.index, end: inst.index + inst[0].length });
  }

  // ── Date / time — its position also anchors the merchant search ──
  const when = findDate(s, now);
  if (when) spans.push({ start: when.start, end: when.end, mark: MARK_TIME });

  // ── Merchant: whatever survived. With a timestamp (SMS formats) it's the
  //    first piece after it; otherwise (push formats) the piece nearest the
  //    amount, ties going to the one after it. ──
  const cands: Array<{ text: string; idx: number }> = [];
  let idx = 0;
  let timeIdx = -1;
  let amountIdx = -1;
  for (const line of blank(s, spans).split('\n')) {
    if (line === MARK_TIME) {
      timeIdx = idx++;
      continue;
    }
    if (line === MARK_AMOUNT) {
      amountIdx = idx++;
      continue;
    }
    for (const piece of line.split(/\s*[|·,]\s*|\s+[-–—]\s+/)) {
      const cleaned = cleanSegment(piece);
      if (isMerchantLike(cleaned)) cands.push({ text: cleaned.slice(0, 40), idx });
      idx++;
    }
  }
  let picked: string | undefined;
  if (timeIdx >= 0) {
    picked =
      cands.find((c) => c.idx > timeIdx)?.text ?? cands.filter((c) => c.idx < timeIdx).pop()?.text;
  } else {
    const anchor = amountIdx >= 0 ? amountIdx : idx;
    let best = Number.POSITIVE_INFINITY;
    for (const c of cands) {
      const d = Math.abs(c.idx - anchor) + (c.idx < anchor ? 0.5 : 0);
      if (d < best) {
        best = d;
        picked = c.text;
      }
    }
  }
  const merchant =
    picked ??
    (bankOnly
      ? `${issuer ?? '은행'} ${deposit ? '입금' : '출금'}`
      : issuer
        ? `${issuer} 결제`
        : '카드 결제');

  const hinted = TX_HINT.test(s) || issuer !== undefined || /₩|KRW/.test(s) || fx !== undefined;
  if (!hinted) return { ok: false, reason: 'not-transaction' };

  const useKrw = krw !== undefined && krw > 0;
  return {
    ok: true,
    notice: {
      kind: deposit ? 'deposit' : isCancel(s, picked) ? 'cancel' : 'approval',
      amount: useKrw ? (krw as number) : (fx as { amount: number }).amount,
      currency: useKrw ? 'KRW' : (fx as { currency: string }).currency,
      merchant,
      issuer,
      last4,
      debit: debit || undefined,
      sender: bankOnly ? 'bank' : undefined,
      account,
      installment,
      date: when?.date,
      overseas: fx !== undefined || /해외|국외/.test(s),
      fx: useKrw ? fx : undefined,
    },
  };
}

/** "12,500원 · GS25 역삼점" — used in the Shortcut reply and the import log. */
export function noticeSummary(n: CardNotice): string {
  const amount =
    n.currency === 'KRW'
      ? `${n.amount.toLocaleString('ko-KR')}원`
      : `${n.currency} ${n.amount.toLocaleString('en-US', {
          minimumFractionDigits: Number.isInteger(n.amount) ? 0 : 2,
          maximumFractionDigits: 2,
        })}`;
  const what = n.kind === 'cancel' ? '취소 ' : n.kind === 'deposit' ? '입금 ' : '';
  return `${what}${amount} · ${n.merchant}`;
}

/** "현대카드 12/01 결제예정 2,337,650원" — the import log and the Shortcut reply. */
export function billSummary(b: CardBill): string {
  return `${b.issuer ?? '카드'} ${b.due.slice(5, 7)}/${b.due.slice(8, 10)} 결제예정 ${b.amount.toLocaleString('ko-KR')}원`;
}
