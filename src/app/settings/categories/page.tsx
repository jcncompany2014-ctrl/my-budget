'use client';

import { useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import { useMode } from '@/components/ModeProvider';
import TopBar from '@/components/TopBar';
import Segmented from '@/components/ui/Segmented';
import { expenseCategoriesByScope, incomeCategoriesByScope } from '@/lib/categories';

/**
 * The built-in categories of the current ledger, to look up. They are fixed:
 * budgets, reports and the business P&L are all built on them, so new ones
 * are not made here (old custom ones stay on the rows that use them).
 */
export default function CategoriesPage() {
  const { mode } = useMode();
  const [tab, setTab] = useState<'expense' | 'income'>('expense');

  const list = useMemo(
    () => (tab === 'expense' ? expenseCategoriesByScope(mode) : incomeCategoriesByScope(mode)),
    [tab, mode],
  );

  return (
    <>
      <TopBar title="카테고리" back />

      <section className="px-5 pb-3 pt-1">
        <Segmented<'expense' | 'income'>
          options={[
            ['expense', mode === 'business' ? '비용' : '지출'],
            ['income', mode === 'business' ? '매출' : '수입'],
          ]}
          value={tab}
          onChange={setTab}
        />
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
                  fontWeight: 500,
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
