/** Number formats Excel numbers itself that show a date or a time. */
const DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

/** Whether a cell of this format shows a date: "yyyy-mm-dd hh:mm", not "#,##0" or "0.00%". */
export function isDateFormat(id: number, code: string | undefined): boolean {
  if (code === undefined) return DATE_IDS.has(id);
  // Quoted words, [Red] and escaped characters are not the format itself.
  const bare = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
  return /[ymdhs]/i.test(bare) && !/[#0?]/.test(bare.replace(/s+\.0+/gi, ''));
}

const two = (n: number) => String(n).padStart(2, '0');

/** Excel's day count as "2026-12-25 14:23:00" — the wall clock the file shows. */
export function serialToText(serial: number, from1904 = false): string {
  const ms = Math.round((serial + (from1904 ? 1462 : 0) - 25569) * 86_400) * 1000;
  const d = new Date(ms);
  const time = `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
  // Under a day: a time alone ("거래시간").
  if (serial < 1) return time;
  const day = `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
  return time === '00:00:00' ? day : `${day} ${time}`;
}

/** A number cell as text, without the noise of binary fractions. */
export const numberText = (n: number) =>
  Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(15)));
