import type { ReactNode } from 'react';

/** One of a few views of the same screen. The track is see-through grey: right on the page and on a card. */
export default function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  size = 'md',
  fit = false,
}: {
  options: readonly (readonly [T, ReactNode])[];
  value: T;
  onChange: (v: T) => void;
  size?: 'sm' | 'md';
  /** As wide as its words, rather than the full row. */
  fit?: boolean;
}) {
  const sm = size === 'sm';
  return (
    <div
      className={`flex rounded-full p-[3px] ${fit ? 'shrink-0' : ''}`}
      style={{ background: 'color-mix(in srgb, var(--color-text-1) 6%, transparent)' }}
    >
      {options.map(([k, label]) => {
        const sel = k === value;
        return (
          <button
            key={k}
            type="button"
            aria-pressed={sel}
            onClick={() => {
              if (!sel) onChange(k);
            }}
            className={`tap whitespace-nowrap rounded-full ${fit ? '' : 'flex-1'} ${sm ? 'px-3 py-1' : 'px-4 py-2'}`}
            style={{
              background: sel ? 'var(--color-thumb)' : 'transparent',
              color: sel ? 'var(--color-text-1)' : 'var(--color-text-3)',
              boxShadow: sel ? '0 1px 2px rgba(0,0,0,0.08)' : 'none',
              fontSize: sm ? 'var(--text-xs)' : 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
