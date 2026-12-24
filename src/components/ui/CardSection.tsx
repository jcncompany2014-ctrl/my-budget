import type { ReactNode } from 'react';
import CardTitle from './CardTitle';

/** A card with its heading inside it, on the page's margins. `rows`: the children are full-width rows. */
export default function CardSection({
  title,
  right,
  rows = false,
  last = false,
  children,
}: {
  title: ReactNode;
  right?: ReactNode;
  rows?: boolean;
  /** The last card of a screen leaves room under it. */
  last?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={`px-5 ${last ? 'pb-10' : 'pb-3'}`}>
      <div
        className={`overflow-hidden rounded-2xl pt-5 ${rows ? 'pb-2' : 'px-5 pb-5'}`}
        style={{ background: 'var(--color-card)' }}
      >
        <CardTitle className={rows ? 'mb-1 px-5' : 'mb-4'} right={right}>
          {title}
        </CardTitle>
        {children}
      </div>
    </section>
  );
}
