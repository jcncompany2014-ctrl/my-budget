import { Inbox, type LucideIcon } from 'lucide-react';
import Link from 'next/link';

type Props = {
  /** Lucide icon component (preferred), always grey: an empty screen stays quiet. */
  icon?: LucideIcon;
  /** Legacy emoji fallback when no icon is supplied. */
  emoji?: string;
  title: string;
  hint?: string;
  cta?: { href?: string; label: string; onClick?: () => void };
  /** When true, renders without the surrounding card (use inside another card). */
  inline?: boolean;
};

export default function EmptyState({ icon: Icon, emoji, title, hint, cta, inline }: Props) {
  const content = (
    <div className={`flex flex-col items-center gap-2 text-center ${inline ? 'py-6' : 'py-12'}`}>
      <div
        aria-hidden
        className="mb-1 flex h-14 w-14 items-center justify-center rounded-full"
        style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-3)' }}
      >
        {Icon ? (
          <Icon size={26} strokeWidth={2} />
        ) : emoji ? (
          <span style={{ fontSize: 28, lineHeight: 1 }}>{emoji}</span>
        ) : (
          <Inbox size={26} strokeWidth={2} />
        )}
      </div>
      <p style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 600 }}>
        {title}
      </p>
      {hint && (
        <p
          className="max-w-[280px] leading-snug"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
        >
          {hint}
        </p>
      )}
      {cta &&
        (cta.href ? (
          <Link
            href={cta.href}
            className="tap mt-3 inline-flex h-11 items-center rounded-full px-5"
            style={{
              background: 'var(--color-primary-soft)',
              color: 'var(--color-primary-ink)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            {cta.label}
          </Link>
        ) : (
          <button
            type="button"
            onClick={cta.onClick}
            className="tap mt-3 inline-flex h-11 items-center rounded-full px-5"
            style={{
              background: 'var(--color-primary-soft)',
              color: 'var(--color-primary-ink)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            {cta.label}
          </button>
        ))}
    </div>
  );
  if (inline) return content;
  return (
    <div className="rounded-2xl px-6" style={{ background: 'var(--color-card)' }}>
      {content}
    </div>
  );
}
