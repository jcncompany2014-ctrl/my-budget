'use client';

import type { ForecastPoint } from '@/lib/biz-forecast';
import { mmdd } from '@/lib/biz-forecast';
import { fmtShort } from '@/lib/format';

const W = 320;
const H = 132;
const PAD_X = 6;
const PAD_TOP = 14;
const PAD_BOTTOM = 18;

/**
 * Business cash day by day as a step line, with the 여유비 as a dashed line
 * and zero when the balance goes under it. Static: no timers, no hover state.
 */
export default function ForecastChart({
  points,
  buffer,
  mark,
}: {
  points: ForecastPoint[];
  buffer: number;
  /** A day to mark (the first dip). */
  mark?: string;
}) {
  if (points.length < 2) return null;
  const values = points.map((p) => p.balance);
  const max = Math.max(...values, buffer, 0);
  const min = Math.min(...values, 0);
  const range = max - min || 1;
  const n = points.length - 1;
  const x = (i: number) => PAD_X + (i / n) * (W - PAD_X * 2);
  const y = (v: number) => PAD_TOP + ((max - v) / range) * (H - PAD_TOP - PAD_BOTTOM);

  let line = `M${x(0)},${y(values[0])}`;
  for (let i = 1; i <= n; i++) line += ` H${x(i)} V${y(values[i])}`;
  const area = `${line} V${y(min)} H${x(0)} Z`;
  const markAt = mark ? points.findIndex((p) => p.date === mark) : -1;
  const ticks = [0, Math.round(n / 3), Math.round((2 * n) / 3), n];
  const below = values[0] < buffer;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width="100%"
      height={H}
      role="img"
      aria-label="60일 사업 통장 잔액"
      style={{ display: 'block' }}
    >
      <path d={area} fill="var(--color-primary)" opacity={0.1} />
      {min < 0 && (
        <line
          x1={PAD_X}
          x2={W - PAD_X}
          y1={y(0)}
          y2={y(0)}
          stroke="var(--color-danger)"
          strokeWidth={1}
          opacity={0.6}
        />
      )}
      {buffer > 0 && (
        <>
          <line
            x1={PAD_X}
            x2={W - PAD_X}
            y1={y(buffer)}
            y2={y(buffer)}
            stroke={below ? 'var(--color-danger)' : 'var(--color-text-3)'}
            strokeWidth={1}
            strokeDasharray="4 3"
          />
          <text
            x={W - PAD_X}
            y={y(buffer) - 3}
            textAnchor="end"
            fontSize={11}
            fontWeight={600}
            fill="var(--color-text-3)"
          >
            여유비 {fmtShort(buffer)}
          </text>
        </>
      )}
      <path
        d={line}
        fill="none"
        stroke="var(--color-primary)"
        strokeWidth={2}
        strokeLinejoin="round"
      />
      {markAt >= 0 && (
        <circle
          cx={x(markAt)}
          cy={y(values[markAt])}
          r={4}
          fill="var(--color-danger)"
          stroke="var(--color-card)"
          strokeWidth={1.5}
        />
      )}
      {ticks.map((i) => (
        <text
          key={i}
          x={x(i)}
          y={H - 4}
          textAnchor={i === 0 ? 'start' : i === n ? 'end' : 'middle'}
          fontSize={11}
          fontWeight={500}
          fill="var(--color-text-3)"
        >
          {mmdd(points[i].date)}
        </text>
      ))}
    </svg>
  );
}
