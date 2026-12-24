export type BarRow = { key: string; label: string; value: string; share: number; note?: string };

/** Amounts to compare: a line of words, then a bar. One hue — the length is the amount. */
export default function BarList({ rows }: { rows: BarRow[] }) {
  return (
    <div className="flex flex-col gap-3.5">
      {rows.map((r) => (
        <div key={r.key}>
          <p
            className="flex items-baseline justify-between gap-3"
            style={{ fontSize: 'var(--text-sm)' }}
          >
            <span
              className="min-w-0 truncate"
              style={{ color: 'var(--color-text-2)', fontWeight: 500 }}
            >
              {r.label}
            </span>
            <span
              className="tnum shrink-0"
              style={{ color: 'var(--color-text-1)', fontWeight: 600 }}
            >
              {r.value}
              {r.note && (
                <span className="ml-1.5" style={{ color: 'var(--color-text-3)', fontWeight: 500 }}>
                  {r.note}
                </span>
              )}
            </span>
          </p>
          <span
            className="mt-1.5 block h-1.5 overflow-hidden rounded-full"
            style={{ background: 'var(--color-gray-150)' }}
          >
            <span
              className="print-exact block h-full rounded-full"
              style={{
                width: `${Math.max(0, Math.min(1, r.share)) * 100}%`,
                background: 'var(--color-primary)',
              }}
            />
          </span>
        </div>
      ))}
    </div>
  );
}
