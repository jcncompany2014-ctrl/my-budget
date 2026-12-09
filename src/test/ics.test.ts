import { describe, expect, it } from 'vitest';
import { CHECK_URL, foldLine, ICS_FILENAME, icsEscape, moneyCheckIcs } from '@/lib/ics';

const dtstart = (ics: string) =>
  ics.split('\r\n').find((l) => l.startsWith('DTSTART;TZID=Asia/Seoul:'));

describe('moneyCheckIcs', () => {
  it('is a monthly 19:00 Seoul event on the check day, with CRLF line endings', () => {
    const ics = moneyCheckIcs({ checkDay: 1, now: new Date('2026-12-09T03:00:00Z') });
    expect(ics.endsWith('\r\n')).toBe(true);
    // No bare LF or CR anywhere: every line break is CRLF.
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    const lines = ics.split('\r\n');
    expect(lines[0]).toBe('BEGIN:VCALENDAR');
    expect(lines[lines.length - 2]).toBe('END:VCALENDAR');
    expect(lines).toContain('VERSION:2.0');
    expect(lines).toContain('DTSTART;TZID=Asia/Seoul:20270101T190000');
    expect(lines).toContain('DTEND;TZID=Asia/Seoul:20270101T191000');
    expect(lines).toContain('RRULE:FREQ=MONTHLY;BYMONTHDAY=1');
    expect(lines).toContain('SUMMARY:돈 점검 2분');
    expect(lines).toContain(`URL:${CHECK_URL}`);
    expect(lines).toContain('DTSTAMP:20261209T030000Z');
    expect(lines).toContain('TZID:Asia/Seoul');
    expect(lines).toContain('TRIGGER:PT0S');
    for (const c of ['VCALENDAR', 'VTIMEZONE', 'STANDARD', 'VEVENT', 'VALARM']) {
      expect(lines.filter((l) => l === `BEGIN:${c}`)).toHaveLength(1);
      expect(lines.filter((l) => l === `END:${c}`)).toHaveLength(1);
    }
    expect(CHECK_URL).toBe('https://my-budget-nine-orcin.vercel.app/check');
    expect(ICS_FILENAME).toBe('money-check.ics');
  });

  it('starts this month while the evening is ahead, next month once it has passed (Seoul time)', () => {
    expect(dtstart(moneyCheckIcs({ checkDay: 15, now: new Date('2026-12-09T03:00:00Z') }))).toBe(
      'DTSTART;TZID=Asia/Seoul:20261215T190000',
    );
    // 18:00 in Seoul on the day: still today.
    expect(dtstart(moneyCheckIcs({ checkDay: 15, now: new Date('2026-12-15T09:00:00Z') }))).toBe(
      'DTSTART;TZID=Asia/Seoul:20261215T190000',
    );
    // 19:30 in Seoul: next month.
    expect(dtstart(moneyCheckIcs({ checkDay: 15, now: new Date('2026-12-15T10:30:00Z') }))).toBe(
      'DTSTART;TZID=Asia/Seoul:20270115T190000',
    );
    // 16:00 UTC on Dec 31 is already Jan 1 in Seoul.
    expect(dtstart(moneyCheckIcs({ checkDay: 1, now: new Date('2026-12-31T16:00:00Z') }))).toBe(
      'DTSTART;TZID=Asia/Seoul:20270101T190000',
    );
  });

  it('keeps the day within 1–28 so every month has it', () => {
    expect(moneyCheckIcs({ checkDay: 31, now: new Date('2026-12-09T03:00:00Z') })).toContain(
      'RRULE:FREQ=MONTHLY;BYMONTHDAY=28',
    );
    expect(moneyCheckIcs({ checkDay: 0, now: new Date('2026-12-09T03:00:00Z') })).toContain(
      'RRULE:FREQ=MONTHLY;BYMONTHDAY=1',
    );
  });
});

describe('icsEscape', () => {
  it('escapes backslash, semicolon, comma and newlines', () => {
    expect(icsEscape('a,b;c\\d\ne\r\nf')).toBe('a\\,b\\;c\\\\d\\ne\\nf');
  });
});

describe('foldLine', () => {
  it('folds past 75 octets, never inside a character, and unfolds back', () => {
    const long = `DESCRIPTION:${'돈 점검 '.repeat(20)}`;
    const parts = foldLine(long).split('\r\n');
    expect(parts.length).toBeGreaterThan(1);
    const enc = new TextEncoder();
    for (const p of parts) expect(enc.encode(p).length).toBeLessThanOrEqual(75);
    for (const p of parts.slice(1)) expect(p.startsWith(' ')).toBe(true);
    expect(parts.map((p, i) => (i === 0 ? p : p.slice(1))).join('')).toBe(long);
    expect(foldLine('SUMMARY:x')).toBe('SUMMARY:x');
  });
});
