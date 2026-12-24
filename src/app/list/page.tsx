'use client';

import { Inbox } from 'lucide-react';
import { useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import { useMode } from '@/components/ModeProvider';
import Money from '@/components/Money';
import { SkeletonHome } from '@/components/Skeleton';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import TxRow from '@/components/TxRow';
import EmptyState from '@/components/ui/EmptyState';
import Sheet from '@/components/ui/Sheet';
import { CATEGORIES, expenseCategoriesByScope } from '@/lib/categories';
import { dayTitle, localDayKey } from '@/lib/dates';
import { flowOf } from '@/lib/flow';
import { fmt } from '@/lib/format';
import { ledgerIndex, monthAgg } from '@/lib/ledger-index';
import {
  patchTransactions,
  removeTransactions,
  updateTransactions,
  useAllTransactions,
  useTransactions,
} from '@/lib/storage';
import { foldTransfers } from '@/lib/transfer-rows';
import type { Transaction } from '@/lib/types';

const fmtMonth = (d: Date) => `${d.getFullYear()}년 ${d.getMonth() + 1}월`;

type Filter = 'all' | 'expense' | 'income' | 'transfer';
// Which month, filter and search the list was on. The page remounts every time
// a row is opened and closed; this keeps the user's place across that.
const view: { offset: number; filter: Filter; query: string } = {
  offset: 0,
  filter: 'all',
  query: '',
};
const SEARCH_LIMIT = 200;

// Local day, not the ISO (UTC) slice — a 02:00 KST purchase belongs to that day, not the one before.
const dayKey = (iso: string) => localDayKey(iso);

export default function ListPage() {
  const { tx, ready } = useTransactions();
  const { tx: allTx, restore } = useAllTransactions();
  const { mode } = useMode();
  const toast = useToast();
  const [offset, setOffsetState] = useState(view.offset);
  const [filter, setFilterState] = useState<Filter>(view.filter);
  const [query, setQueryState] = useState(view.query);
  const setOffset = (fn: (o: number) => number) => {
    view.offset = fn(view.offset);
    setOffsetState(view.offset);
  };
  const setFilter = (f: Filter) => {
    view.filter = f;
    setFilterState(f);
  };
  const setQuery = (q: string) => {
    view.query = q;
    setQueryState(q);
  };
  const [bulkMode, setBulkMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkCatPicker, setBulkCatPicker] = useState(false);

  const month = useMemo(() => {
    const d = new Date();
    d.setMonth(d.getMonth() + offset, 1);
    return d;
  }, [offset]);

  const inMonth = useMemo(() => {
    const ym = localDayKey(month).slice(0, 7);
    return tx.filter((t) => dayKey(t.date).startsWith(ym));
  }, [tx, month]);

  const searching = query.trim() !== '';
  const monthTx = useMemo(() => {
    const q = query.trim().toLowerCase();
    // A search looks through every month, not only the one on screen.
    const base = q
      ? tx
          .filter(
            (t) => t.merchant.toLowerCase().includes(q) || (t.memo ?? '').toLowerCase().includes(q),
          )
          .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
          .slice(0, SEARCH_LIMIT)
      : inMonth;
    return base.filter((t) => {
      if (filter === 'expense') return t.amount < 0 && !t.transferPairId;
      if (filter === 'income') return t.amount > 0 && !t.transferPairId;
      if (filter === 'transfer') return !!t.transferPairId;
      return true;
    });
  }, [tx, inMonth, filter, query]);

  // The month's totals, whatever filter or search is applied below them.
  const { expense, inflow: income } = monthAgg(
    ledgerIndex(allTx),
    mode,
    localDayKey(month).slice(0, 7),
  );

  // Future-dated rows (a planned payment) must be reachable too.
  const maxOffset = useMemo(() => {
    const now = new Date();
    let last = localDayKey(now);
    for (const t of tx) {
      const k = dayKey(t.date);
      if (k > last) last = k;
    }
    const [y, m] = last.split('-').map(Number);
    return (y - now.getFullYear()) * 12 + m - 1 - now.getMonth();
  }, [tx]);

  // A move between two of my accounts reads as one row, not one out and one in.
  const { groupedByDay, into } = useMemo(() => {
    const map = new Map<string, Transaction[]>();
    const folded = foldTransfers(monthTx);
    [...folded.rows]
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .forEach((t) => {
        const k = dayKey(t.date);
        if (!map.has(k)) map.set(k, []);
        map.get(k)?.push(t);
      });
    return { groupedByDay: Array.from(map.entries()), into: folded.into };
  }, [monthTx]);

  const cats =
    mode === 'business'
      ? expenseCategoriesByScope('business')
      : expenseCategoriesByScope('personal');

  const toggleSelected = (id: string) => {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const exitBulk = () => {
    setBulkMode(false);
    setSelected(new Set());
    setBulkCatPicker(false);
  };

  const bulkChangeCategory = (catId: string) => {
    // The picker offers spending categories: money in and transfer legs keep theirs.
    const fit = tx.filter((t) => selected.has(t.id) && t.amount < 0 && !t.transferPairId);
    exitBulk();
    if (fit.length === 0) {
      toast.show('지출만 바꿀 수 있어요', 'info');
      return;
    }
    const skipped = selected.size - fit.length;
    const before = fit.map((t): [string, Partial<Transaction>] => [t.id, { cat: t.cat }]);
    patchTransactions(
      fit.map((t) => t.id),
      { cat: catId },
    );
    toast.show(`${fit.length}건 카테고리 변경 완료${skipped > 0 ? ` · ${skipped}건 제외` : ''}`, {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => updateTransactions(before) },
    });
  };

  const bulkDelete = () => {
    const allRemoved = removeTransactions([...selected]);
    const count = selected.size;
    toast.show(`${count}건 삭제 완료`, {
      variant: 'info',
      durationMs: 5000,
      action: {
        label: '되돌리기',
        // restore() also re-applies the amounts to account balances.
        onClick: () => restore(allRemoved),
      },
    });
    exitBulk();
  };

  if (!ready) {
    return <SkeletonHome />;
  }

  return (
    <>
      <TopBar
        title={bulkMode ? `${selected.size}건 선택` : '내역'}
        right={
          bulkMode ? (
            <button
              type="button"
              onClick={exitBulk}
              className="tap rounded-full px-3 py-2"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
            >
              취소
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setBulkMode(true)}
              className="tap rounded-full px-3 py-2"
              style={{
                color: 'var(--color-primary-ink)',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              선택
            </button>
          )
        }
      />

      {/* Month switcher */}
      <section className="flex items-center justify-between px-5 pb-2 pt-1">
        <button
          type="button"
          onClick={() => setOffset((o) => o - 1)}
          className="tap flex h-10 w-10 items-center justify-center rounded-full"
          aria-label="이전 달"
        >
          <svg viewBox="0 0 24 24" width={20} height={20} fill="none">
            <path
              d="M15 6l-6 6 6 6"
              stroke="var(--color-text-2)"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <p style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 600 }}>
          {fmtMonth(month)}
        </p>
        <button
          type="button"
          onClick={() => setOffset((o) => Math.min(maxOffset, o + 1))}
          disabled={offset >= maxOffset}
          className="tap flex h-10 w-10 items-center justify-center rounded-full disabled:opacity-30"
          aria-label="다음 달"
        >
          <svg viewBox="0 0 24 24" width={20} height={20} fill="none">
            <path
              d="M9 6l6 6-6 6"
              stroke="var(--color-text-2)"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </section>

      {/* Summary */}
      <section className="px-5 pb-2 pt-1">
        <div
          className="grid grid-cols-2 gap-3 rounded-2xl p-5"
          style={{ background: 'var(--color-card)' }}
        >
          {(
            [
              [mode === 'personal' ? '쓴 돈' : '비용', expense],
              [mode === 'personal' ? '들어온 돈' : '매출', income],
            ] as const
          ).map(([name, value]) => (
            <div key={name} className="min-w-0">
              <p
                style={{
                  color: 'var(--color-text-2)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 500,
                }}
              >
                {name}
              </p>
              <Money
                value={value}
                sign="never"
                className="mt-0.5 block truncate"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-lg)',
                  fontWeight: 700,
                }}
              />
            </div>
          ))}
        </div>
      </section>

      {/* Filter pills */}
      <section className="flex gap-2 px-5 py-2">
        {(
          [
            ['all', '전체'],
            ['expense', mode === 'business' ? '비용' : '지출'],
            ['income', mode === 'business' ? '매출' : '수입'],
            ['transfer', '이체'],
          ] as const
        ).map(([k, label]) => {
          const active = filter === k;
          return (
            <button
              key={k}
              type="button"
              onClick={() => setFilter(k)}
              className="tap rounded-full px-3.5 py-2"
              style={{
                background: active ? 'var(--color-primary-soft)' : 'var(--color-card)',
                color: active ? 'var(--color-primary-ink)' : 'var(--color-text-2)',
                boxShadow: active ? 'inset 0 0 0 1.5px var(--color-primary)' : 'none',
                fontSize: 'var(--text-xs)',
                fontWeight: 600,
              }}
            >
              {label}
            </button>
          );
        })}
      </section>

      {/* Search */}
      <section className="px-5 pb-3 pt-1">
        <div
          className="flex items-center gap-2 rounded-xl px-3"
          style={{ background: 'var(--color-card)', height: 44 }}
        >
          <svg viewBox="0 0 24 24" width={18} height={18} fill="none">
            <circle cx={11} cy={11} r={7} stroke="var(--color-text-3)" strokeWidth={1.8} />
            <path
              d="M16 16l4 4"
              stroke="var(--color-text-3)"
              strokeWidth={1.8}
              strokeLinecap="round"
            />
          </svg>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="소비처, 메모 검색"
            className="flex-1 bg-transparent outline-none"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)' }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="tap -mr-1.5 flex h-9 w-9 items-center justify-center"
              aria-label="검색어 지우기"
            >
              <span
                className="flex h-5 w-5 items-center justify-center rounded-full"
                style={{ background: 'var(--color-gray-300)' }}
              >
                <svg viewBox="0 0 24 24" width={12} height={12} fill="none">
                  <path
                    d="M6 6l12 12M18 6l-12 12"
                    stroke="white"
                    strokeWidth={3}
                    strokeLinecap="round"
                  />
                </svg>
              </span>
            </button>
          )}
        </div>
      </section>

      {/* Day groups */}
      <section className="space-y-3 px-5 pb-24">
        {groupedByDay.length === 0 && <EmptyState icon={Inbox} title="내역이 없어요" />}
        {groupedByDay.map(([day, items]) => {
          const total = Math.max(
            0,
            items.reduce((s, t) => s + flowOf(t).spend, 0),
          );
          return (
            <div key={day}>
              <div className="mb-1.5 flex items-center justify-between px-1">
                <span
                  style={{
                    color: 'var(--color-text-2)',
                    fontSize: 'var(--text-xxs)',
                    fontWeight: 600,
                  }}
                >
                  {dayTitle(day)}
                </span>
                {Math.round(total) > 0 && (
                  <span
                    className="tnum"
                    style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                  >
                    −{fmt(total)}원
                  </span>
                )}
              </div>
              <div
                className="overflow-hidden rounded-2xl"
                style={{ background: 'var(--color-card)' }}
              >
                {items.map((t, i) =>
                  bulkMode ? (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => toggleSelected(t.id)}
                      className="tap flex w-full items-center gap-3 px-4 py-3 text-left"
                      style={{
                        borderBottom:
                          i < items.length - 1 ? '1px solid var(--color-divider)' : 'none',
                        background: selected.has(t.id)
                          ? 'var(--color-primary-soft)'
                          : 'transparent',
                      }}
                    >
                      <div
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded border-2"
                        style={{
                          borderColor: selected.has(t.id)
                            ? 'var(--color-primary)'
                            : 'var(--color-gray-300)',
                          background: selected.has(t.id) ? 'var(--color-primary)' : 'transparent',
                        }}
                      >
                        {selected.has(t.id) && (
                          <svg viewBox="0 0 24 24" width={14} height={14} fill="none">
                            <path
                              d="M5 12l5 5L20 7"
                              stroke="#fff"
                              strokeWidth={3}
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        )}
                      </div>
                      <MerchantAvatar merchant={t.merchant} catId={t.cat} size={36} />
                      <div className="min-w-0 flex-1">
                        <p
                          className="truncate"
                          style={{
                            color: 'var(--color-text-1)',
                            fontSize: 'var(--text-sm)',
                            fontWeight: 500,
                          }}
                        >
                          {t.merchant}
                        </p>
                        <p
                          className="truncate"
                          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                        >
                          {CATEGORIES[t.cat]?.name ?? '기타'}
                        </p>
                      </div>
                      <Money
                        value={t.amount}
                        sign={into.has(t.id) ? 'never' : 'auto'}
                        style={{
                          color: t.amount > 0 ? 'var(--color-primary-ink)' : 'var(--color-text-1)',
                          fontSize: 'var(--text-sm)',
                          fontWeight: 600,
                        }}
                      />
                    </button>
                  ) : (
                    <TxRow
                      key={t.id}
                      tx={t}
                      into={into.get(t.id)}
                      showTime
                      // Search results span months and years; the day header alone would mislead.
                      showDate={searching}
                    />
                  ),
                )}
              </div>
            </div>
          );
        })}
      </section>

      {/* Bulk action bar */}
      {bulkMode && selected.size > 0 && (
        <div
          className="fixed bottom-0 left-0 right-0 z-[60]"
          style={{
            background: 'var(--color-card)',
            borderTop: '1px solid var(--color-divider)',
            paddingBottom: 'env(safe-area-inset-bottom)',
          }}
        >
          <div className="mx-auto flex max-w-[440px] gap-2 p-3">
            <button
              type="button"
              onClick={() => setBulkCatPicker(true)}
              className="tap h-12 flex-1 rounded-xl"
              style={{
                background: 'var(--color-primary)',
                color: '#fff',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              카테고리 변경
            </button>
            <button
              type="button"
              onClick={bulkDelete}
              className="tap h-12 flex-1 rounded-xl"
              style={{
                background: 'var(--color-danger-soft)',
                color: 'var(--color-danger-ink)',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              {selected.size}건 삭제
            </button>
          </div>
        </div>
      )}

      {bulkCatPicker && (
        <Sheet open onClose={() => setBulkCatPicker(false)}>
          <h3
            className="mb-3"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 600 }}
          >
            카테고리 선택
          </h3>
          <div className="grid grid-cols-4 gap-2">
            {cats.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => bulkChangeCategory(c.id)}
                className="tap flex flex-col items-center gap-1.5 rounded-2xl px-1 py-3"
                style={{ background: 'var(--color-gray-100)' }}
              >
                <CategoryIcon catId={c.id} size={28} />
                <span
                  style={{
                    color: 'var(--color-text-2)',
                    fontSize: 'var(--text-xxs)',
                    fontWeight: 500,
                  }}
                >
                  {c.name}
                </span>
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setBulkCatPicker(false)}
            className="tap mt-3 h-12 w-full rounded-xl"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            취소
          </button>
        </Sheet>
      )}
    </>
  );
}
