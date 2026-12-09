import Link from 'next/link';
import { fmt, fmtShort } from '@/lib/format';
import type { SkeletonFooter } from '@/lib/money-skeleton';

const won = (n: number) => (Math.abs(n) >= 10_000 ? fmtShort(Math.abs(n)) : `${fmt(n)}원`);

/** This month's money in and out — the monthly money report in one line. */
export default function MonthLine({ footer }: { footer: SkeletonFooter }) {
  const month = Number(footer.ym.slice(5));
  const net = footer.netChange;
  const strong = { color: 'var(--color-text-1)', fontWeight: 800 } as const;
  return (
    <Link
      href={`/reports/closing?ym=${footer.ym}`}
      className="tap tnum mt-1.5 block rounded-xl px-3 py-2.5"
      style={{
        background: 'var(--color-gray-50)',
        color: 'var(--color-text-3)',
        fontSize: 'var(--text-xs)',
        fontWeight: 600,
        lineHeight: 1.55,
      }}
    >
      <span style={{ color: 'var(--color-text-2)', fontWeight: 800 }}>{month}월</span> · 들어온 돈{' '}
      <span style={strong}>{won(footer.inflow)}</span>(보수 포함) · 쓴 돈{' '}
      <span style={strong}>{won(footer.expense)}</span> · 저축{' '}
      <span style={strong}>{won(footer.saving)}</span>
      {net !== null && (
        <>
          {' '}
          · 순자산{' '}
          <span
            style={{
              ...strong,
              color: net < 0 ? 'var(--color-danger)' : 'var(--color-text-1)',
            }}
          >
            {net < 0 ? '−' : '+'}
            {won(net)}
          </span>
        </>
      )}
    </Link>
  );
}
