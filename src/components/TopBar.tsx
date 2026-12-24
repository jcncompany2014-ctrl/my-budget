'use client';

import { ChevronLeft } from 'lucide-react';
import { useRouter } from 'next/navigation';

type Props = {
  title?: string;
  /** A screen opened from another one: ‹ on the left, a smaller title. Without it, a tab's own screen. */
  back?: boolean | (() => void);
  left?: React.ReactNode;
  right?: React.ReactNode;
};

/** The one screen header: big title on the tabs, ‹ and a title everywhere else. */
export default function TopBar({ title, back, left, right }: Props) {
  const router = useRouter();
  const sub = back || !!left;
  return (
    <header
      className={`sticky top-0 z-30 flex h-14 items-center print:static ${sub ? 'pl-2' : 'pl-5'} pr-3`}
      style={{ background: 'var(--color-bg)' }}
    >
      {back && (
        <button
          type="button"
          onClick={() => {
            if (typeof back === 'function') back();
            // Opened straight onto this screen (a reload, a link): nothing to go back to.
            else if (window.history.length > 1) router.back();
            else router.push('/');
          }}
          aria-label="뒤로"
          className="tap flex h-11 w-10 shrink-0 items-center justify-center print:hidden"
          style={{ color: 'var(--color-text-1)' }}
        >
          <ChevronLeft size={26} strokeWidth={2.2} aria-hidden />
        </button>
      )}
      {left && <div className="flex items-center gap-1">{left}</div>}
      <h1
        className="min-w-0 flex-1 truncate"
        style={{
          color: 'var(--color-text-1)',
          fontSize: sub ? 'var(--text-lg)' : 'var(--text-xl)',
          fontWeight: 700,
          letterSpacing: '-0.02em',
        }}
      >
        {title}
      </h1>
      <div className="flex shrink-0 items-center gap-1">{right}</div>
    </header>
  );
}
