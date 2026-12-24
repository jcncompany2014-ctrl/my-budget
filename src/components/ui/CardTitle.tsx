import type { ReactNode } from 'react';

/** The heading of a card: one size everywhere, with an optional quiet note on the right. */
export default function CardTitle({
  children,
  right,
  className = 'mb-3',
}: {
  children: ReactNode;
  right?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex items-baseline justify-between gap-3 ${className}`}>
      <h2
        className="min-w-0"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}
      >
        {children}
      </h2>
      {right && (
        <span
          className="tnum shrink-0"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
        >
          {right}
        </span>
      )}
    </div>
  );
}
