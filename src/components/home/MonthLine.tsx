import Link from 'next/link';
import { fmt, fmtShort } from '@/lib/format';
import type { SkeletonFooter } from '@/lib/money-skeleton';

const won = (n: number) => (Math.abs(n) >= 10_000 ? fmtShort(Math.abs(n)) : `${fmt(n)}원`);

/** This month's money in and out — the monthly money report in one row. */
export default function MonthLine({ footer }: { footer: SkeletonFooter }) {
  const month = Number(footer.ym.slice(5));
  const net = footer.netChange;
  const cells: { label: string; value: string; bad?: boolean }[] = [
    { label: `${month}월 들어온 돈`, value: won(footer.inflow) },
    { label: '쓴 돈', value: won(footer.expense) },
    { label: '저축', value: won(footer.saving) },
  ];
  if (net !== null)
    cells.push({ label: '순자산', value: `${net < 0 ? '−' : '+'}${won(net)}`, bad: net < 0 });
  return (
    <Link
      href={`/reports/closing?ym=${footer.ym}`}
      className="tap tnum mt-2.5 flex justify-between gap-2 pt-4"
      style={{ borderTop: '1px solid var(--color-divider)' }}
    >
      {cells.map((c) => (
        <span key={c.label} className="block min-w-0">
          <span
            className="block"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 500 }}
          >
            {c.label}
          </span>
          <span
            className="mt-0.5 block"
            style={{
              color: c.bad ? 'var(--color-danger-ink)' : 'var(--color-text-1)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            {c.value}
          </span>
        </span>
      ))}
    </Link>
  );
}
