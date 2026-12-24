'use client';

import { haptics } from '@/lib/haptics';
import type { Scope } from '@/lib/types';
import { useMode } from './ModeProvider';

const LEDGERS: [Scope, string][] = [
  ['personal', '개인'],
  ['business', '사업'],
];

/** The two ledgers as the home screen's title: the open one in ink, the other one tap away. */
export default function ModeToggle() {
  const { mode, setMode } = useMode();
  return (
    <div className="flex items-center gap-1">
      {LEDGERS.map(([k, label]) => {
        const active = mode === k;
        return (
          <button
            key={k}
            type="button"
            onClick={() => {
              if (!active) haptics.light();
              setMode(k);
            }}
            aria-pressed={active}
            className="tap flex h-11 items-center px-1.5"
            style={{
              color: active ? 'var(--color-text-1)' : 'var(--color-text-3)',
              fontSize: 'var(--text-xl)',
              fontWeight: 700,
              letterSpacing: '-0.02em',
            }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
