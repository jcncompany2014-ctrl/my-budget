import {
  type Direction,
  fallbackCategory,
  guessCategory,
  lookupMerchant,
} from '@/lib/auto-categorize';
import { CATEGORIES, isIncomeCategory } from '@/lib/categories';
import { applyRules, type CategoryRule } from '@/lib/category-rules';
import { isSpendingCategory } from '@/lib/format';
import type { Scope, Transaction } from '@/lib/types';

/** What one typed line says, before any category is chosen. */
export type QuickText = {
  amount: number;
  /** Everything that was not the amount, a date word or a keyword. May be ''. */
  merchant: string;
  date: Date;
  /** The line itself said it is money coming in (수입 · 입금 · 받음 · +금액). */
  income: boolean;
};

const INCOME_WORDS = new Set(['수입', '입금', '받음', '환불', '환급']);
/** Words a pasted notice puts before a figure that is not the payment: "잔액 12,000원", "누적 35만". */
const BALANCE_WORD = /^(?:사용|이용)?(?:잔액|누적|한도|잔여|가능)+(?:금액)?[:：]?$/;
const BALANCE_GLUED = /^(?:사용|이용)?(?:잔액|누적|한도|잔여|가능)+(?:금액)?[:：]?(?=[+\-₩\d])/;
const EXPENSE_WORDS = new Set(['지출', '결제']);
const DAY_WORDS = new Map([
  ['오늘', 0],
  ['어제', 1],
  ['그제', 2],
  ['그저께', 2],
  ['엊그제', 2],
]);

/** 억, then a 만 group that may hold 천 and 백 ("2천5백만"), then 천 · 백 · the rest. */
const SPELLED =
  /^(?:(\d+(?:\.\d+)?)억)?(?:(?=\d)(?:(\d+(?:\.\d+)?)천)?(?:(\d+(?:\.\d+)?)백)?(\d+(?:\.\d+)?)?만)?(?:(\d+(?:\.\d+)?)천)?(?:(\d+(?:\.\d+)?)백)?(\d+)?$/;

/** "2천5백" → 2,500: a number below 만, in 천, 백 and ones. */
const belowMan = (thousands?: string, hundreds?: string, ones?: string) =>
  Number(thousands ?? 0) * 1_000 + Number(hundreds ?? 0) * 100 + Number(ones ?? 0);

/**
 * One token as an amount: "4500", "12,000원", "5천", "2천5백", "1만5천", "3.5만",
 * "1억2000만", "5천만", "2천5백만", "1억5천만", "3백만". After 억 with no 만
 * written, a 천 or 백 counts 만, as it is said: "1억5천" is 1억5천만.
 * `unit` tells a spelled-out amount from a bare number, which could be part of a name.
 */
function readAmount(token: string): { value: number; unit: boolean } | null {
  let s = token.replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  const won = s.endsWith('원');
  if (won) s = s.slice(0, -1);
  if (!s) return null;
  if (/^\d+$/.test(s)) return { value: Number(s), unit: won };
  const m = SPELLED.exec(s);
  if (!m) return null;
  const [, eok, manK, manH, manN, k, h, n] = m;
  const man = manK !== undefined || manH !== undefined || manN !== undefined;
  if (eok === undefined && !man && k === undefined && h === undefined) return null;
  const spoken = eok !== undefined && !man && (k !== undefined || h !== undefined);
  const value = Math.round(
    Number(eok ?? 0) * 100_000_000 +
      (spoken
        ? belowMan(k, h, n) * 10_000
        : belowMan(manK, manH, manN) * 10_000 + belowMan(k, h, n)),
  );
  return value > 0 ? { value, unit: true } : null;
}

/**
 * A day of this month (or month/day) that has not happened yet means the
 * previous one — for a day alone, the last month that has it ('31일' on 12월 1일
 * is 10월 31일: 11월 has no 31st).
 */
function pastDate(now: Date, month: number | null, day: number): Date | null {
  const y = now.getFullYear();
  const m = month === null ? now.getMonth() : month - 1;
  if (m < 0 || m > 11 || day < 1 || day > 31) return null;
  const at = (year: number, mon: number) => {
    const d = new Date(now);
    d.setFullYear(year, mon, day);
    // setFullYear rolls 31 → next month when the month is shorter.
    return d.getDate() === day ? d : null;
  };
  const d = at(y, m);
  if (d && d.getTime() <= now.getTime()) return d;
  if (month !== null) return at(y - 1, m);
  // A month without that day is passed over: on 3월 1일, '30일' is 1월 30일.
  for (let back = 1; back <= 3; back++) {
    const earlier = at(y, m - back);
    if (earlier) return earlier;
  }
  return null;
}

/**
 * Reads a line such as "어제 스타벅스 5천원", "GS25 3,500", "12일 관리비 15만",
 * "월급 300만 입금". Only the amount token is taken out of the name, so
 * "GS25", "11번가", "원할머니보쌈" and "만두" survive intact.
 */
export function parseQuickText(raw: string, now: Date = new Date()): QuickText | null {
  let tokens = raw.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  // "5 천원", "3 만", "4500 원" — a unit typed after a space belongs to the number.
  const merged: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const next = tokens[i + 1];
    if (next && /^[+\-₩]?[\d,.]+$/.test(tokens[i]) && /^(?:[억만천]원?|원)$/.test(next)) {
      merged.push(tokens[i] + next);
      i++;
    } else merged.push(tokens[i]);
  }
  tokens = merged;

  let date = new Date(now);
  let income = false;
  const rest: string[] = [];
  let incomeWord = '';

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    // "잔액 12,000원", "누적35만" — a balance or a running total, not what was paid.
    if (BALANCE_WORD.test(t) && isAmountToken(tokens[i + 1])) {
      i++;
      continue;
    }
    const glued = BALANCE_GLUED.exec(t);
    if (glued && isAmountToken(t.slice(glued[0].length))) continue;
    const daysAgo = DAY_WORDS.get(t);
    if (daysAgo !== undefined) {
      date = new Date(now);
      date.setDate(date.getDate() - daysAgo);
      continue;
    }
    // Numeric dates only lead the line — "3일 여행" in the middle is a name.
    if (i === 0 && tokens.length > 1) {
      const md = t.match(/^(\d{1,2})[/월](\d{1,2})일?$/);
      const monthOnly = t.match(/^(\d{1,2})월$/);
      const nextDay = tokens[1]?.match(/^(\d{1,2})일$/);
      const dayOnly = t.match(/^(\d{1,2})일$/);
      let parsed: Date | null = null;
      let used = 0;
      if (md) {
        parsed = pastDate(now, Number(md[1]), Number(md[2]));
        used = 1;
      } else if (monthOnly && nextDay && tokens.length > 2) {
        parsed = pastDate(now, Number(monthOnly[1]), Number(nextDay[1]));
        used = 2;
      } else if (dayOnly) {
        parsed = pastDate(now, null, Number(dayOnly[1]));
        used = 1;
      }
      if (parsed) {
        date = parsed;
        i += used - 1;
        continue;
      }
    }
    if (INCOME_WORDS.has(t)) {
      income = true;
      incomeWord = t;
      continue;
    }
    if (EXPENSE_WORDS.has(t)) continue;
    rest.push(t);
  }

  // "1만 5천", "15만 3천원", "1억 2000만", "1억 5천" (1억5천만) — one amount spaced
  // at 만 or 억: the smaller part joins it, and "1만 8천 500" goes on at 천. Done after
  // the balance words are dropped, so "사용가능 50만 3천원" stays a balance and a payment.
  let joinedAt = -1;
  for (let i = 0; i + 1 < rest.length; i++) {
    const head = rest[i];
    const unit = /[억만]$/.test(head)
      ? head.slice(-1)
      : i === joinedAt && /천$/.test(head)
        ? '천'
        : '';
    if (!unit || !readAmount(head.replace(/^[+\-₩]+/, ''))?.unit) continue;
    const tail = rest[i + 1];
    if (/^[+-]/.test(tail)) continue;
    const t = readAmount(tail.replace(/^₩/, ''));
    const cap = unit === '억' ? 100_000_000 : unit === '만' ? 10_000 : 1_000;
    if (!t || t.value >= cap || (!t.unit && t.value < 100)) continue;
    const joined = head + tail;
    if (!readAmount(joined.replace(/^[+\-₩]+/, ''))) continue;
    rest.splice(i, 2, joined);
    joinedAt = i;
    i--; // "1억 2000만 5천" keeps joining
  }

  // Pick the amount: the first spelled-out one ("5천", "3,500원") beats a bare
  // number; among bare numbers the largest ("아이폰 15 1500000").
  let pick = -1;
  let amount = 0;
  let signed = '';
  let spelled = false;
  rest.forEach((t, i) => {
    const sign = /^[+-]/.test(t) ? t[0] : '';
    const a = readAmount(t.replace(/^[+\-₩]+/, ''));
    if (!a) return;
    if (!a.unit && !sign && a.value < 10) return;
    const better = a.unit || sign ? !spelled : !spelled && a.value > amount;
    if (!better) return;
    pick = i;
    amount = a.value;
    signed = sign;
    spelled = a.unit || !!sign;
  });

  // "스타벅스5천원", "CU1500" — the amount glued to the name. A two-digit tail
  // without a unit is a name ("GS25", "이마트24"). Never cut inside a number or
  // just after one of its units: "2천5백만" is not "2천" and 5백만.
  let glued = '';
  if (pick === -1) {
    outer: for (let i = rest.length - 1; i >= 0; i--) {
      const t = rest[i];
      for (let cut = 1; cut < t.length; cut++) {
        if (/[\d.,]/.test(t[cut - 1]) || /\d[\d.,]*[억만천백원]+$/.test(t.slice(0, cut))) continue;
        const a = readAmount(t.slice(cut));
        if (!a || (!a.unit && a.value < 100)) continue;
        pick = i;
        amount = a.value;
        glued = t.slice(0, cut);
        break outer;
      }
    }
  }

  if (pick === -1 || amount <= 0) return null;
  if (signed === '+') income = true;

  const name = rest
    .map((t, i) => (i === pick ? glued : t))
    .filter(Boolean)
    .join(' ');

  return { amount, merchant: name || incomeWord, date, income };
}

const isAmountToken = (s?: string) => !!s && readAmount(s.replace(/^[+\-₩]+/, '')) !== null;

/**
 * "보류 에어팟 35만" — a purchase to write down and decide in 24 hours, not a
 * payment. Null when the line doesn't start with 보류 or names no amount.
 */
export function parseHoldText(
  raw: string,
  now: Date = new Date(),
): { name: string; amount: number } | null {
  const m = /^\s*보류(?:\s+|[:：]\s*)([\s\S]+)$/.exec(raw);
  if (!m) return null;
  const q = parseQuickText(m[1], now);
  return q ? { name: q.merchant, amount: q.amount } : null;
}

export type QuickResolved = { cat: string; type: Direction; merchant: string };

/** Whether a typed line may be filed under `cat`: a built-in category of this ledger and side, not a transfer. */
export function quickFits(cat: string, scope: Scope, type: Direction): boolean {
  return (
    CATEGORIES[cat]?.scope === scope &&
    isSpendingCategory(cat) &&
    isIncomeCategory(cat) === (type === 'income')
  );
}

/**
 * The category for a line once its ledger and side are known: the user's own
 * rules first, then how this merchant was filed before, then the built-in
 * guesses, else 기타.
 */
export function quickCategory(
  merchant: string,
  scope: Scope,
  type: Direction,
  history: readonly Transaction[],
  rules: readonly CategoryRule[],
): string {
  return (
    guessCategory(merchant, scope, history, rules, type, (c) => quickFits(c, scope, type)) ??
    fallbackCategory(scope, type)
  );
}

/**
 * Category and direction for a parsed line. Money at a name that mostly came
 * in is income; a name never seen goes by the line's own words, then by the
 * user's rules for it — money in only when a rule says so and none says what
 * it costs.
 */
export function resolveQuick(
  q: QuickText,
  scope: Scope,
  history: readonly Transaction[],
  rules: readonly CategoryRule[],
): QuickResolved {
  const name = q.merchant.trim();
  // Which way money at this name moved — its own rows, not a scan of the ledger.
  let rows = 0;
  let cameIn = 0;
  const seen = name ? lookupMerchant(name, scope, history) : undefined;
  for (const i of seen?.rows ?? []) {
    const t = history[i];
    if (t.transferPairId) continue;
    rows++;
    if (t.amount > 0) cameIn++;
  }
  let income = q.income;
  if (!income && rows > 0) income = cameIn * 2 > rows;
  else if (!income && name) {
    const ruleIn = applyRules(name, rules, scope, 'income');
    income =
      !!ruleIn && isIncomeCategory(ruleIn) && applyRules(name, rules, scope, 'expense') === null;
  }
  const type: Direction = income ? 'income' : 'expense';
  const cat = quickCategory(name, scope, type, history, rules);

  return { cat, type, merchant: q.merchant || CATEGORIES[cat]?.name || '거래' };
}
