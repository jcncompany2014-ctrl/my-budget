'use client';

import { useState } from 'react';
import { fmt, fmtShort } from '@/lib/format';

export type MonthPair = { label: string; inflow: number; outflow: number };

const won = (v: number) => `${v < 0 ? '−' : ''}${fmtShort(Math.abs(v))}`;

/**
 * Money in and money out side by side, month by month. The line on top names the
 * two colours and reads the picked month's amounts; a tap on a column picks another.
 */
export default function MonthPairs({
  rows,
  names,
  start,
  height = 104,
}: {
  rows: MonthPair[];
  /** What the two columns are: money in, money out. */
  names: readonly [string, string];
  /** The month read first; the last one unless told otherwise. */
  start?: number;
  height?: number;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const at = Math.min(picked ?? start ?? rows.length - 1, rows.length - 1);
  const max = Math.max(1, ...rows.flatMap((r) => [r.inflow, r.outflow]));
  const tall = (v: number) => (v > 0 ? Math.max(3, Math.round((v / max) * height)) : 0);
  const cur = rows[at];
  if (!cur) return null;
  return (
    <div>
      <div
        className="tnum mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1"
        style={{ fontSize: 'var(--text-sm)' }}
      >
        <span style={{ color: 'var(--color-text-1)', fontWeight: 600 }}>{cur.label}</span>
        <Named color="var(--color-primary)" name={names[0]} value={won(cur.inflow)} />
        <Named color="var(--color-gray-400)" name={names[1]} value={won(cur.outflow)} />
      </div>
      <div className="flex items-end">
        {rows.map((r, i) => {
          const on = i === at;
          return (
            <button
              key={r.label}
              type="button"
              aria-pressed={on}
              aria-label={`${r.label} ${names[0]} ${fmt(r.inflow)}원, ${names[1]} ${fmt(r.outflow)}원`}
              onClick={() => setPicked(i)}
              className="tap flex min-w-0 flex-1 flex-col items-center"
            >
              <span
                className="flex w-full items-end justify-center gap-[2px] px-[3px]"
                style={{ height, opacity: on ? 1 : 0.45 }}
              >
                <Bar h={tall(r.inflow)} color="var(--color-primary)" />
                <Bar h={tall(r.outflow)} color="var(--color-gray-400)" />
              </span>
              <span
                className="w-full pt-1.5 text-center"
                style={{
                  borderTop: '1px solid var(--color-divider)',
                  color: on ? 'var(--color-text-1)' : 'var(--color-text-3)',
                  fontSize: 'var(--text-xxs)',
                  fontWeight: on ? 700 : 500,
                }}
              >
                {/* Twelve months share the row: the number alone, the word is said above. */}
                {rows.length > 6 ? r.label.replace('월', '') : r.label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Named({ color, name, value }: { color: string; name: string; value: string }) {
  return (
    <span className="flex items-baseline gap-1.5" style={{ color: 'var(--color-text-3)' }}>
      <span
        aria-hidden
        className="print-exact h-2 w-2 shrink-0 self-center rounded-full"
        style={{ background: color }}
      />
      {name}
      <span style={{ color: 'var(--color-text-1)', fontWeight: 600 }}>{value}</span>
    </span>
  );
}

function Bar({ h, color }: { h: number; color: string }) {
  return (
    <span
      className="print-exact block flex-1 rounded-t"
      style={{ maxWidth: 14, height: h, background: color }}
    />
  );
}
