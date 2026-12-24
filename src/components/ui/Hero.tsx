import type { ReactNode } from 'react';

type Stat = { label: string; value: string };

type Props = {
  /** What the figure is. */
  label: ReactNode;
  /** The figure, already formatted, without its unit. */
  value: string;
  unit?: string;
  /** Red only when the figure itself is bad news; green only when it is money coming back. */
  tone?: 'ink' | 'danger' | 'good';
  /** A word beside the label: '추정', '저축률 32%'. */
  tag?: ReactNode;
  sub?: ReactNode;
  stats?: Stat[];
  leading?: ReactNode;
  children?: ReactNode;
};

const TONE = {
  ink: 'var(--color-text-1)',
  danger: 'var(--color-danger-ink)',
  good: 'var(--color-primary-ink)',
} as const;

/** The one figure a screen is about, on a plain card: label, number, what it means, at most a few parts. */
export default function Hero({
  label,
  value,
  unit = '원',
  tone = 'ink',
  tag,
  sub,
  stats,
  leading,
  children,
}: Props) {
  return (
    <section className="px-5 pb-3 pt-1">
      <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
        <div className="flex min-h-6 items-center justify-between gap-3">
          <span
            className="flex min-w-0 items-center gap-2.5"
            style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
          >
            {leading}
            <span className="min-w-0">{label}</span>
          </span>
          {tag && (
            <span
              className="tnum shrink-0 rounded-full px-2.5 py-1"
              style={{
                background: 'var(--color-gray-100)',
                color: 'var(--color-text-2)',
                fontSize: 'var(--text-xxs)',
                fontWeight: 600,
              }}
            >
              {tag}
            </span>
          )}
        </div>
        <p
          className="tnum mt-1 flex flex-wrap items-baseline"
          style={{
            color: TONE[tone],
            // Nine digits still fit on one line of the narrowest phone.
            fontSize: value.length > 10 ? 'var(--text-2xl)' : 34,
            fontWeight: 700,
            letterSpacing: '-0.03em',
            lineHeight: 1.2,
          }}
        >
          {value}
          {unit && (
            <span className="ml-0.5" style={{ fontSize: 'var(--text-lg)', letterSpacing: 0 }}>
              {unit}
            </span>
          )}
        </p>
        {sub && (
          <p
            className="tnum mt-1.5"
            style={{
              color: 'var(--color-text-3)',
              fontSize: 'var(--text-xs)',
              fontWeight: 500,
              lineHeight: 1.45,
            }}
          >
            {sub}
          </p>
        )}
        {stats && stats.length > 0 && (
          <div
            className="mt-4 grid gap-3 pt-4"
            style={{
              borderTop: '1px solid var(--color-divider)',
              gridTemplateColumns: `repeat(${stats.length}, minmax(0, 1fr))`,
            }}
          >
            {stats.map((s) => (
              <div key={s.label} className="min-w-0">
                <p
                  style={{
                    color: 'var(--color-text-3)',
                    fontSize: 'var(--text-xs)',
                    fontWeight: 500,
                  }}
                >
                  {s.label}
                </p>
                <p
                  className="tnum mt-0.5 truncate"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-base)',
                    fontWeight: 600,
                  }}
                >
                  {s.value}
                </p>
              </div>
            ))}
          </div>
        )}
        {children}
      </div>
    </section>
  );
}
