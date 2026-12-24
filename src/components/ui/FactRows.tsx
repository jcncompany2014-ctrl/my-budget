export type Fact = { key: string; label: string; value: string; sub?: string };

/** Figures to read down, one per line: the name (and what it rests on) at the left, the figure at the right. */
export default function FactRows({ rows }: { rows: readonly Fact[] }) {
  return (
    <dl>
      {rows.map((r) => (
        <div key={r.key} className="flex items-baseline justify-between gap-3 py-1.5">
          <dt style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>
            {r.label}
            {r.sub && (
              <span
                className="tnum ml-1.5"
                style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
              >
                {r.sub}
              </span>
            )}
          </dt>
          <dd
            className="tnum shrink-0"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 600 }}
          >
            {r.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
