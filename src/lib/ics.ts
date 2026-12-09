/**
 * A repeating calendar event for the monthly 돈 점검 (iCalendar, RFC 5545).
 *
 * In-app nudges don't reach the user during work hours — only the calendar
 * does — so the check is put there: every month on the 점검일, 19:00 Seoul
 * time, with an alert at the start and a link back to /check.
 */

export const CHECK_URL = 'https://my-budget-nine-orcin.vercel.app/check';
export const CHECK_TITLE = '돈 점검 2분';
export const ICS_FILENAME = 'money-check.ics';

/** TEXT value escaping: backslash, semicolon, comma, newline. */
export function icsEscape(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

const encoder = new TextEncoder();
const octets = (s: string) => encoder.encode(s).length;

/**
 * Content lines longer than 75 octets are folded: CRLF and one space, never
 * inside a multi-byte character (Hangul is three octets in UTF-8).
 */
export function foldLine(line: string): string {
  if (octets(line) <= 75) return line;
  const parts: string[] = [];
  let cur = '';
  let used = 0;
  // A continuation line starts with the space, which counts toward its 75.
  let room = 75;
  for (const ch of line) {
    const n = octets(ch);
    if (used + n > room) {
      parts.push(cur);
      cur = '';
      used = 0;
      room = 74;
    }
    cur += ch;
    used += n;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Korea keeps one offset all year (no daylight saving since 1988). */
const SEOUL_OFFSET_MS = 9 * 3_600_000;

function seoulParts(d: Date) {
  const s = new Date(d.getTime() + SEOUL_OFFSET_MS);
  return {
    year: s.getUTCFullYear(),
    month: s.getUTCMonth() + 1,
    day: s.getUTCDate(),
    hour: s.getUTCHours(),
  };
}

const utcStamp = (d: Date) =>
  `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;

/**
 * The event: monthly on `checkDay` (1–28) at 19:00 Asia/Seoul, starting at
 * the next such evening. Lines end in CRLF.
 */
export function moneyCheckIcs(opts: { checkDay: number; now?: Date }): string {
  const now = opts.now ?? new Date();
  const day = Math.min(28, Math.max(1, Math.round(opts.checkDay) || 1));
  const s = seoulParts(now);
  let { year, month } = s;
  if (s.day > day || (s.day === day && s.hour >= 19)) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  const date = `${year}${pad(month)}${pad(day)}`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//my-budget//money-check//KO',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Seoul',
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0900',
    'TZOFFSETTO:+0900',
    'TZNAME:KST',
    'END:STANDARD',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    // Stable, so adding the file again updates the same event.
    'UID:money-check-monthly@my-budget-nine-orcin.vercel.app',
    `DTSTAMP:${utcStamp(now)}`,
    `DTSTART;TZID=Asia/Seoul:${date}T190000`,
    `DTEND;TZID=Asia/Seoul:${date}T191000`,
    `RRULE:FREQ=MONTHLY;BYMONTHDAY=${day}`,
    `SUMMARY:${icsEscape(CHECK_TITLE)}`,
    `URL:${CHECK_URL}`,
    `DESCRIPTION:${icsEscape(CHECK_URL)}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${icsEscape(CHECK_TITLE)}`,
    'TRIGGER:PT0S',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}
