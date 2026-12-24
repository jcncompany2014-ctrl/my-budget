/**
 * Local-calendar day keys ('YYYY-MM-DD').
 *
 * Never derive a day key with `toISOString().slice(0, 10)` — that's the UTC
 * date, which in Korea (UTC+9) is YESTERDAY for anything before 09:00. That
 * mismatch put 오전 transactions on the wrong day and made the edit form move
 * a transaction back a day every time it was saved.
 */
export function localDayKey(input: Date | string = new Date()): string {
  if (typeof input !== 'string') return keyOf(input);
  const hit = dayKeys.get(input);
  if (hit !== undefined) return hit;
  const key = keyOf(new Date(input));
  if (dayKeys.size >= MAX_DAY_KEYS) dayKeys.clear();
  dayKeys.set(input, key);
  return key;
}

const keyOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Every screen asks for the day of every row on every render, and parsing a
// timestamp is the slow part. A row's timestamp string never changes, so the
// answer is kept — until the device's time zone does.
const dayKeys = new Map<string, string>();
const MAX_DAY_KEYS = 30_000;
if (typeof document !== 'undefined') {
  let offset = new Date().getTimezoneOffset();
  document.addEventListener('visibilitychange', () => {
    const now = new Date().getTimezoneOffset();
    if (now !== offset) {
      offset = now;
      dayKeys.clear();
    }
  });
}

/** Today's local day key. */
export const todayKey = () => localDayKey(new Date());

/**
 * '12월 24일 (목)' for a day key or a timestamp. Written by hand: asking the
 * browser's locale formatter builds a new one per call, once per day in a list.
 */
export function dayTitle(input: string): string {
  const [y, m, d] = (input.length === 10 ? input : localDayKey(input)).split('-').map(Number);
  return `${m}월 ${d}일 (${'일월화수목금토'[new Date(y, m - 1, d).getDay()]})`;
}

/** A row's date, short enough for the account after it to fit: '어제', '12/22', '25/12/22'. */
export function rowDate(iso: string): string {
  const key = localDayKey(iso);
  if (key === dayKeyOffset(-1)) return '어제';
  return slashDay(key);
}

/** Around New Year the month alone says which year is meant. */
const YEAR_UNSAID_DAYS = 100;

/** A day in a line of facts: '12/22' this year or a few months away, '25/12/22' otherwise. */
export function slashDay(day: string, today: Date = new Date()): string {
  const [y, m, d] = day.split('-').map(Number);
  if (!(y && m && d)) return day;
  const near =
    y === today.getFullYear() ||
    Math.abs(new Date(y, m - 1, d).getTime() - today.getTime()) < YEAR_UNSAID_DAYS * 86_400_000;
  return near ? `${m}/${d}` : `${String(y).slice(2)}/${m}/${d}`;
}

/** '2031년 4월' for a Date or a 'YYYY-MM…' key. */
export function monthWord(input: Date | string): string {
  const [y, m] =
    typeof input === 'string'
      ? input.split('-').map(Number)
      : [input.getFullYear(), input.getMonth() + 1];
  return `${y}년 ${m}월`;
}

/** Local 'HH:MM' for an ISO timestamp or Date. */
export function localTimeHHMM(input: Date | string): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Parse a 'YYYY-MM-DD' key as LOCAL midnight.
 * `new Date('2026-11-08')` is UTC midnight per spec — 09:00 in Korea — which
 * silently drops the first 9 hours of a start date.
 */
export function parseLocalDay(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  if (!y || !m || !d) return new Date(Number.NaN);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

/** Whole local calendar days from today until `key` (0 = today, negative = past). */
export function daysUntilKey(key: string, from: Date = new Date()): number {
  const target = parseLocalDay(key);
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  return Math.round((target.getTime() - start.getTime()) / 86400000);
}

/** Local day key N days from today (negative = past). */
export function dayKeyOffset(days: number, from: Date = new Date()): string {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  return localDayKey(d);
}
