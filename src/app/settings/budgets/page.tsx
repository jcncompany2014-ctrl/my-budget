'use client';

import { Ellipsis } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import { useMode } from '@/components/ModeProvider';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import Sheet from '@/components/ui/Sheet';
import {
  budgetLines,
  budgetTotal,
  isThinMonth,
  OLD_PLAN,
  parseYm,
  REST_KEY,
  REST_NAME,
  useBudgets,
  useMonthBudget,
  writeBudgets,
} from '@/lib/budgets';
import { expenseCategoriesByScope } from '@/lib/categories';
import { fmt, fmtShort, isSpendingCategory } from '@/lib/format';
import { monthKeyOffset } from '@/lib/ledger-index';

type Row = { key: string; name: string };

const OLD_PLAN_TOTAL = Object.values(OLD_PLAN).reduce((s, v) => s + v, 0);

export default function BudgetsSettingsPage() {
  const router = useRouter();
  const toast = useToast();
  const { mode } = useMode();
  const { budgets, ready } = useBudgets();
  const [editing, setEditing] = useState<Row | null>(null);

  // Last month's spending per line, as a reference when setting a limit.
  const lastYm = monthKeyOffset(-1);
  const last = useMonthBudget(mode, lastYm);
  const [ly, lm] = parseYm(lastYm);
  // Rows on fewer than half its days (card capture was off): the reference reads low.
  const lastThin = isThinMonth(last.days, new Date(ly, lm + 1, 0).getDate());
  const lastRest = useMemo(() => {
    if (mode !== 'personal') return 0;
    // What 그 외 전부 would have used: everything without a line of its own, less fixed charges.
    const withRest = { ...last.budgets, [REST_KEY]: { limit: 1 } };
    return (
      budgetLines(withRest, last.byCat, mode, last.fixedByCat).find((l) => l.key === REST_KEY)
        ?.used ?? 0
    );
  }, [mode, last.budgets, last.byCat, last.fixedByCat]);
  const lastSpent = (key: string) => (key === REST_KEY ? lastRest : (last.byCat.get(key) ?? 0));

  const rows = useMemo<Row[]>(() => {
    const cats = expenseCategoriesByScope(mode)
      .filter((c) => isSpendingCategory(c.id))
      .map((c) => ({ key: c.id, name: c.name }));
    return mode === 'personal' ? [...cats, { key: REST_KEY, name: REST_NAME }] : cats;
  }, [mode]);

  if (!ready) return null;

  const total = budgetTotal(budgets);
  const empty = Object.keys(budgets).length === 0;

  const save = (key: string, limit: number) => {
    const undo = writeBudgets({ [key]: limit > 0 ? limit : null });
    setEditing(null);
    toast.show(limit > 0 ? '예산을 바꿨어요' : '예산을 뺐어요', {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => writeBudgets(undo) },
    });
  };

  const fillOldPlan = () => {
    const undo = writeBudgets(OLD_PLAN);
    toast.show('예전 예산을 넣었어요', {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => writeBudgets(undo) },
    });
  };

  return (
    <>
      <TopBar
        title={mode === 'business' ? '사업 예산 설정' : '예산 설정'}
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

      {mode === 'personal' && empty && (
        <section className="px-5 pb-3 pt-1">
          <button
            type="button"
            onClick={fillOldPlan}
            className="tap flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-3.5 text-left"
            style={{ background: 'var(--color-primary-soft)' }}
          >
            <span className="min-w-0">
              <span
                className="block"
                style={{
                  color: 'var(--color-primary)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 800,
                }}
              >
                예전 예산 넣기
              </span>
              <span
                className="tnum block truncate"
                style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)' }}
              >
                식비 50 · 데이트 50 · 통신 10 · 그 외 20
              </span>
            </span>
            <span
              className="tnum shrink-0"
              style={{ color: 'var(--color-primary)', fontSize: 'var(--text-sm)', fontWeight: 800 }}
            >
              {fmtShort(OLD_PLAN_TOTAL)}원
            </span>
          </button>
        </section>
      )}

      <section className="px-5 pb-10 pt-1">
        <div className="mb-2 flex items-baseline justify-between px-1">
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 700 }}>
            한 달 한도
            {lastThin && (
              <span style={{ color: '#B45309', fontWeight: 600 }}> · 지난달은 기록이 적어요</span>
            )}
          </p>
          <p
            className="tnum"
            style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 700 }}
          >
            합계 {fmt(total)}원
          </p>
        </div>
        <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
          {rows.map((r, i) => {
            const limit = budgets[r.key]?.limit ?? 0;
            const spent = lastSpent(r.key);
            return (
              <button
                key={r.key}
                type="button"
                onClick={() => setEditing(r)}
                className="tap flex w-full items-center gap-3 px-4 py-3 text-left"
                style={{
                  borderBottom: i < rows.length - 1 ? '1px solid var(--color-divider)' : 'none',
                }}
              >
                {r.key === REST_KEY ? (
                  <RestIcon size={36} />
                ) : (
                  <CategoryIcon catId={r.key} size={36} />
                )}
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate"
                    style={{
                      color: 'var(--color-text-1)',
                      fontSize: 'var(--text-sm)',
                      fontWeight: 600,
                    }}
                  >
                    {r.name}
                  </p>
                  <p
                    className="tnum truncate"
                    style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                  >
                    {r.key === REST_KEY ? '예산 없는 항목 전부 · ' : ''}
                    지난달 {spent > 0 ? `${fmtShort(spent)}원` : '0원'}
                  </p>
                </div>
                <p
                  className="tnum shrink-0"
                  style={{
                    color: limit > 0 ? 'var(--color-text-1)' : 'var(--color-text-4)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 700,
                  }}
                >
                  {limit > 0 ? `${fmt(limit)}원` : '—'}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {editing && (
        <BudgetEditor
          row={editing}
          current={budgets[editing.key]?.limit ?? 0}
          lastSpent={lastSpent(editing.key)}
          onSave={(v) => save(editing.key, v)}
          onCancel={() => setEditing(null)}
        />
      )}
    </>
  );
}

function RestIcon({ size }: { size: number }) {
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-full"
      style={{
        width: size,
        height: size,
        background: 'var(--color-gray-100)',
        color: 'var(--color-text-2)',
      }}
    >
      <Ellipsis size={size * 0.52} strokeWidth={2.2} />
    </div>
  );
}

function BudgetEditor({
  row,
  current,
  lastSpent,
  onSave,
  onCancel,
}: {
  row: Row;
  current: number;
  lastSpent: number;
  onSave: (v: number) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(current ? String(current) : '');
  const n = Math.max(0, Math.round(Number(value) || 0));
  const dirty = n !== current;

  return (
    <Sheet open onClose={onCancel} keep={dirty}>
      <div className="mb-4 flex items-center gap-3">
        {row.key === REST_KEY ? <RestIcon size={44} /> : <CategoryIcon catId={row.key} size={44} />}
        <div className="min-w-0">
          <p
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 700 }}
          >
            {row.name}
          </p>
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}>
            {row.key === REST_KEY ? '예산 없는 항목 전부 · 한 달 한도' : '한 달 한도'}
          </p>
        </div>
      </div>

      <input
        type="number"
        inputMode="numeric"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        // biome-ignore lint/a11y/noAutofocus: the sheet opens for this one field
        autoFocus
        placeholder="0"
        className="tnum h-14 w-full rounded-xl px-4 outline-none"
        style={{
          background: 'var(--color-gray-100)',
          color: 'var(--color-text-1)',
          fontSize: 20,
          fontWeight: 700,
        }}
      />
      <div
        className="tnum mt-2 flex items-center justify-between px-1"
        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
      >
        <span>{n > 0 ? `${fmtShort(n)}원` : '없음'}</span>
        {lastSpent > 0 && (
          <button
            type="button"
            onClick={() => setValue(String(Math.ceil(lastSpent / 10_000) * 10_000))}
            className="tap rounded-full px-2.5 py-1"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-2)',
              fontWeight: 700,
            }}
          >
            지난달 {fmtShort(lastSpent)}원
          </button>
        )}
      </div>

      <div className="mt-4 flex gap-2">
        {current > 0 && (
          <button
            type="button"
            onClick={() => onSave(0)}
            className="tap h-12 rounded-xl px-4"
            style={{
              background: 'var(--color-danger-soft)',
              color: 'var(--color-danger)',
              fontSize: 'var(--text-sm)',
              fontWeight: 700,
            }}
          >
            빼기
          </button>
        )}
        <button
          type="button"
          onClick={onCancel}
          className="tap h-12 flex-1 rounded-xl"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-sm)',
            fontWeight: 700,
          }}
        >
          취소
        </button>
        <button
          type="button"
          onClick={() => onSave(n)}
          disabled={!dirty}
          className="tap h-12 flex-1 rounded-xl"
          style={{
            background: dirty ? 'var(--color-primary)' : 'var(--color-gray-200)',
            color: dirty ? '#fff' : 'var(--color-text-4)',
            fontSize: 'var(--text-sm)',
            fontWeight: 700,
          }}
        >
          저장
        </button>
      </div>
    </Sheet>
  );
}
