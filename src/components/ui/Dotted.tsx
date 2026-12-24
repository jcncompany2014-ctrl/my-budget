import type { ReactNode } from 'react';

const GAP = '0.85em';

/**
 * Facts joined by ' · ': a line that does not fit breaks between two facts,
 * never inside one, and no dot is left hanging at either end of a line. Each
 * fact carries its dot in front; the one that opens a line is clipped.
 */
export default function Dotted({ text, facts }: { text?: string; facts?: readonly ReactNode[] }) {
  const list = facts ?? (text ?? '').split(' · ');
  if (list.length < 2) return list[0] ?? null;
  return (
    <span className="block overflow-hidden">
      <span className="flex flex-wrap" style={{ marginLeft: `-${GAP}` }}>
        {list.map((fact, i) => (
          // The same facts in the same order on every render.
          <span key={i}>
            <span className="inline-block text-center" style={{ width: GAP }}>
              {i > 0 ? '·' : ''}
            </span>
            {fact}
          </span>
        ))}
      </span>
    </span>
  );
}
