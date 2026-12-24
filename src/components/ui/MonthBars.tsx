import { fmt, fmtShort } from '@/lib/format';

/** One amount per month as columns: the last one in full colour, its peak labelled. */
export default function MonthBars({
  rows,
  height = 96,
}: {
  rows: { label: string; value: number }[];
  height?: number;
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const peak = rows.reduce((best, r, i) => (r.value > rows[best].value ? i : best), 0);
  return (
    <div className="flex items-end gap-2">
      {rows.map((r, i) => {
        const now = i === rows.length - 1;
        return (
          <div
            key={r.label}
            role="img"
            aria-label={`${r.label} ${fmt(r.value)}원`}
            title={`${r.label} ${fmt(r.value)}원`}
            className="flex min-w-0 flex-1 flex-col items-center"
          >
            <span
              className="tnum whitespace-nowrap"
              style={{
                color: now ? 'var(--color-text-1)' : 'var(--color-text-3)',
                fontSize: 'var(--text-xxs)',
                fontWeight: 600,
                visibility: r.value > 0 && (now || i === peak) ? 'visible' : 'hidden',
              }}
            >
              {fmtShort(r.value)}
            </span>
            <span className="mt-1 flex w-full items-end justify-center" style={{ height }}>
              <span
                className="block w-full rounded-t"
                style={{
                  maxWidth: 28,
                  height: r.value > 0 ? Math.max(3, Math.round((r.value / max) * height)) : 2,
                  background: now && r.value > 0 ? 'var(--color-primary)' : 'var(--color-gray-200)',
                }}
              />
            </span>
            <span
              className="mt-1.5"
              style={{
                color: now ? 'var(--color-text-1)' : 'var(--color-text-3)',
                fontSize: 'var(--text-xxs)',
                fontWeight: now ? 600 : 500,
              }}
            >
              {r.label}
            </span>
          </div>
        );
      })}
    </div>
  );
}
