'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import { useMode } from '@/components/ModeProvider';
import TopBar from '@/components/TopBar';
import { expenseCategoriesByScope, incomeCategoriesByScope } from '@/lib/categories';

/**
 * The built-in categories of the current ledger, to look up. They are fixed:
 * budgets, reports and the business P&L are all built on them, so new ones
 * are not made here (old custom ones stay on the rows that use them).
 */
export default function CategoriesPage() {
  const router = useRouter();
  const { mode } = useMode();
  const [tab, setTab] = useState<'expense' | 'income'>('expense');

  const list = useMemo(
    () => (tab === 'expense' ? expenseCategoriesByScope(mode) : incomeCategoriesByScope(mode)),
    [tab, mode],
  );

  return (
    <>
      <TopBar
        title="카테고리"
        right={
          <button
            type="button"
            onClick={() => router.back()}
            className="tap rounded-full px-3 py-2"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
          >
            완료
          </button>
        }
      />

      <section className="px-5 pb-3 pt-1">
        <div className="flex rounded-full p-[3px]" style={{ background: 'var(--color-gray-100)' }}>
          {(['expense', 'income'] as const).map((k) => {
            const sel = tab === k;
            return (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className="tap flex-1 rounded-full py-2"
                style={{
                  background: sel ? 'var(--color-card)' : 'transparent',
                  color: sel ? 'var(--color-text-1)' : 'var(--color-text-3)',
                  boxShadow: sel ? '0 1px 2px rgba(0,0,0,0.06)' : 'none',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 700,
                }}
              >
                {mode === 'business'
                  ? k === 'expense'
                    ? '비용'
                    : '매출'
                  : k === 'expense'
                    ? '지출'
                    : '수입'}
              </button>
            );
          })}
        </div>
      </section>

      <section className="px-5 pb-10 pt-1">
        <div className="grid grid-cols-4 gap-2">
          {list.map((c) => (
            <div
              key={c.id}
              className="flex flex-col items-center gap-1.5 rounded-2xl px-1 py-3"
              style={{ background: 'var(--color-card)' }}
            >
              <CategoryIcon catId={c.id} size={32} />
              <span
                className="w-full truncate text-center"
                style={{
                  color: 'var(--color-text-2)',
                  fontSize: 'var(--text-xxs)',
                  fontWeight: 600,
                }}
              >
                {c.name}
              </span>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
