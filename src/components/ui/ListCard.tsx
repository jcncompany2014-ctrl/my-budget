import type { ReactNode } from 'react';

/** One card for a list of full-width rows, on the page's margins. With a heading, use CardSection. */
export default function ListCard({ children }: { children: ReactNode }) {
  return (
    <section className="px-5 pb-3 pt-1">
      <div className="overflow-hidden rounded-2xl py-2" style={{ background: 'var(--color-card)' }}>
        {children}
      </div>
    </section>
  );
}
