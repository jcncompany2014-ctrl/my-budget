import { fmt, fmtShort } from '@/lib/format';

const signed = (v: number, text: string) => `${v < 0 ? '−' : ''}${text}`;

/**
 * One amount per month as columns: the last one in full colour, its peak labelled.
 * A month below zero hangs under the line in red.
 */
export default function MonthBars({
  rows,
  height = 96,
}: {
  rows: { label: string; value: number }[];
  height?: number;
}) {
  const top = Math.max(0, ...rows.map((r) => r.value));
  const bottom = Math.max(0, ...rows.map((r) => -r.value));
  const range = top + bottom || 1;
  const above = Math.round((top / range) * height);
  const below = height - above;
  const peak = rows.reduce((best, r, i) => (r.value > rows[best].value ? i : best), 0);
  return (
    <div className="flex items-end gap-2">
      {rows.map((r, i) => {
        const now = i === rows.length - 1;
        const long = Math.max(3, Math.round((Math.abs(r.value) / range) * height));
        const amount = signed(r.value, `${fmt(r.value)}원`);
        return (
          <div
            key={r.label}
            role="img"
            aria-label={`${r.label} ${amount}`}
            title={`${r.label} ${amount}`}
            className="flex min-w-0 flex-1 flex-col items-center"
          >
            <span
              className="tnum whitespace-nowrap"
              style={{
                color:
                  r.value < 0
                    ? 'var(--color-danger-ink)'
                    : now
                      ? 'var(--color-text-1)'
                      : 'var(--color-text-3)',
                fontSize: 'var(--text-xxs)',
                fontWeight: 600,
                visibility: r.value !== 0 && (now || i === peak) ? 'visible' : 'hidden',
              }}
            >
              {signed(r.value, fmtShort(Math.abs(r.value)))}
            </span>
            <span className="mt-1 flex w-full items-end justify-center" style={{ height: above }}>
              <span
                className="print-exact block w-full rounded-t"
                style={{
                  maxWidth: 28,
                  height: r.value > 0 ? long : r.value === 0 ? 2 : 0,
                  background: now && r.value > 0 ? 'var(--color-primary)' : 'var(--color-gray-200)',
                }}
              />
            </span>
            {below > 0 && (
              <span className="flex w-full items-start justify-center" style={{ height: below }}>
                <span
                  className="print-exact block w-full rounded-b"
                  style={{
                    maxWidth: 28,
                    height: r.value < 0 ? long : 0,
                    background: 'var(--color-danger)',
                    opacity: now ? 1 : 0.45,
                  }}
                />
              </span>
            )}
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
