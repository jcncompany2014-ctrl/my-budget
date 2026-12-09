'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import { useMode } from '@/components/ModeProvider';
import { SkeletonHome } from '@/components/Skeleton';
import TopBar from '@/components/TopBar';
import TxRow from '@/components/TxRow';
import { useAllAccounts } from '@/lib/accounts';
import { localDayKey, todayKey } from '@/lib/dates';
import { fmt, fmtShort, isIncome, isPersonalInflow } from '@/lib/format';
import { type Scheduled, scheduledByDay } from '@/lib/insights';
import { type DayAgg, dayAgg, ledgerIndex, monthAgg } from '@/lib/ledger-index';
import { useLoans } from '@/lib/loans';
import { fxRateToKRW } from '@/lib/quotes';
import { useAllRecurring } from '@/lib/recurring';
import { useAllTransactions } from '@/lib/storage';
import type { Transaction } from '@/lib/types';

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** How far ahead the calendar goes: next month, where 예정 still means something. */
const MAX_AHEAD = 1;

// Month and day in view. The page remounts when a row is opened and closed;
// this keeps the user's place across that. `undefined` = not chosen yet.
// `base` is the month the place was kept in.
const view: { base: string; offset: number; day: string | null | undefined } = {
  base: '',
  offset: 0,
  day: undefined,
};

/** The kept place — unless it was kept in another month: then this month, and today. */
function keptView(today: string) {
  const ym = today.slice(0, 7);
  if (view.base !== ym) {
    view.base = ym;
    view.offset = 0;
    view.day = undefined;
  }
  return view;
}

/** A day's totals and rows; `inflow` is money in as the month's totals count it. */
type DayEntry = { agg: DayAgg; rows: Transaction[]; inflow: number };

export default function CalendarPage() {
  const router = useRouter();
  const { mode } = useMode();
  const { tx: allTx, ready } = useAllTransactions();
  const { items: recurring } = useAllRecurring();
  const { items: loans } = useLoans();
  const { accounts } = useAllAccounts();
  // A string, not a Date: the memos below follow the day, not every render.
  const today = todayKey();
  const [offset, setOffsetState] = useState(() => keptView(today).offset);
  // Today is open by default so the day's transactions show without a tap.
  const [selectedDay, setSelectedDayState] = useState<string | null>(() => {
    const kept = keptView(today);
    return kept.day !== undefined ? kept.day : today;
  });
  const setOffset = (fn: (o: number) => number) => {
    view.offset = fn(view.offset);
    setOffsetState(view.offset);
  };
  const setSelectedDay = (day: string | null) => {
    view.day = day;
    setSelectedDayState(day);
  };

  const month = useMemo(() => {
    const d = new Date();
    d.setMonth(d.getMonth() + offset, 1);
    d.setHours(0, 0, 0, 0);
    return d;
  }, [offset, today]);
  const ym = localDayKey(month).slice(0, 7);

  const cells = useMemo(() => {
    const startWeekday = month.getDay();
    const lastDay = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    const rows: { day: number | null; key: string | null }[][] = [];
    let row: { day: number | null; key: string | null }[] = [];
    for (let i = 0; i < startWeekday; i++) row.push({ day: null, key: null });
    for (let d = 1; d <= lastDay; d++) {
      row.push({ day: d, key: localDayKey(new Date(month.getFullYear(), month.getMonth(), d)) });
      if (row.length === 7) {
        rows.push(row);
        row = [];
      }
    }
    while (row.length > 0 && row.length < 7) row.push({ day: null, key: null });
    if (row.length > 0) rows.push(row);
    return rows;
  }, [month]);

  // One pass per ledger change: each day's totals (ledger index), its rows and
  // its money in — personal counts 대표 보수, as home and 결산 do (monthAgg.inflow).
  const idx = useMemo(() => ledgerIndex(allTx), [allTx]);
  const byDay = useMemo(() => {
    const moneyIn = mode === 'personal' ? isPersonalInflow : isIncome;
    const map = new Map<string, DayEntry>();
    for (const t of allTx) {
      if ((t.scope ?? 'personal') !== mode) continue;
      const k = localDayKey(t.date);
      let e = map.get(k);
      if (e) e.rows.push(t);
      else {
        e = { agg: dayAgg(idx, mode, k), rows: [t], inflow: 0 };
        map.set(k, e);
      }
      if (moneyIn(t)) e.inflow += t.amount;
    }
    return map;
  }, [allTx, idx, mode]);

  // What is due from today to the end of next month.
  const scheduled = useMemo(() => {
    const now = new Date();
    return scheduledByDay({
      recurring,
      loans,
      accounts,
      tx: allTx,
      scope: mode,
      now,
      until: new Date(now.getFullYear(), now.getMonth() + 1 + MAX_AHEAD, 0, 23, 59, 59, 999),
      usdKrw: fxRateToKRW('USD'),
    });
  }, [recurring, loans, accounts, allTx, mode, today]);

  const monthTotals = monthAgg(idx, mode, ym);
  const monthScheduled = useMemo(() => {
    let out = 0;
    for (const [k, list] of scheduled) {
      if (!k.startsWith(ym)) continue;
      for (const s of list) if (s.amount < 0) out -= s.amount;
    }
    return out;
  }, [scheduled, ym]);

  const dayRows = useMemo(
    () =>
      selectedDay
        ? [...(byDay.get(selectedDay)?.rows ?? [])].sort((a, b) => b.date.localeCompare(a.date))
        : [],
    [byDay, selectedDay],
  );
  const daySchedule = selectedDay ? (scheduled.get(selectedDay) ?? []) : [];

  if (!ready) {
    return <SkeletonHome />;
  }

  const monthLabel = `${month.getFullYear()}년 ${month.getMonth() + 1}월`;

  return (
    <>
      <TopBar
        title="캘린더"
        right={
          <button
            type="button"
            onClick={() => router.back()}
            className="tap rounded-full px-3 py-2 text-sm font-semibold"
            style={{ color: 'var(--color-text-3)' }}
          >
            완료
          </button>
        }
      />

      {/* Month switcher */}
      <section className="flex items-center justify-between px-5 pb-2">
        <button
          type="button"
          onClick={() => {
            // Landing back on the current month reopens today.
            setSelectedDay(offset === 1 ? today : null);
            setOffset((o) => o - 1);
          }}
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
        <p className="text-base font-bold" style={{ color: 'var(--color-text-1)' }}>
          {monthLabel}
        </p>
        <button
          type="button"
          onClick={() => {
            setSelectedDay(offset === -1 ? today : null);
            setOffset((o) => Math.min(MAX_AHEAD, o + 1));
          }}
          disabled={offset >= MAX_AHEAD}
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

      {/* Month summary */}
      <section className="grid grid-cols-2 gap-2 px-5 pb-3">
        <div className="rounded-2xl p-3" style={{ background: 'var(--color-card)' }}>
          <p className="text-[11px] font-medium" style={{ color: 'var(--color-text-3)' }}>
            지출
          </p>
          <p
            className="tnum mt-0.5 text-sm font-extrabold"
            style={{ color: 'var(--color-danger)' }}
          >
            -{fmt(monthTotals.expense)}원
          </p>
          {monthScheduled > 0 && (
            <p className="tnum text-[11px] font-semibold" style={{ color: 'var(--color-text-3)' }}>
              예정 -{fmtShort(monthScheduled)}원
            </p>
          )}
        </div>
        <div className="rounded-2xl p-3" style={{ background: 'var(--color-card)' }}>
          <p className="text-[11px] font-medium" style={{ color: 'var(--color-text-3)' }}>
            {mode === 'personal' ? '들어온 돈' : '수입'}
          </p>
          <p
            className="tnum mt-0.5 text-sm font-extrabold"
            style={{ color: 'var(--color-primary)' }}
          >
            +{fmt(monthTotals.inflow)}원
          </p>
        </div>
      </section>

      {/* Calendar grid */}
      <section className="px-3 pb-3">
        <div
          className="overflow-hidden rounded-2xl px-2 pb-2 pt-3"
          style={{ background: 'var(--color-card)' }}
        >
          <div className="grid grid-cols-7 pb-2">
            {WEEKDAYS.map((w, i) => (
              <div
                key={w}
                className="text-center text-[11px] font-bold"
                style={{
                  color:
                    i === 0
                      ? 'var(--color-danger)'
                      : i === 6
                        ? 'var(--color-blue-500)'
                        : 'var(--color-text-3)',
                }}
              >
                {w}
              </div>
            ))}
          </div>
          <div className="space-y-1">
            {cells.map((row, ri) => (
              <div key={ri} className="grid grid-cols-7 gap-1">
                {row.map((cell, ci) => {
                  if (!cell.day || !cell.key) {
                    return <div key={ci} />;
                  }
                  const entry = byDay.get(cell.key);
                  const data = entry?.agg;
                  const due = scheduled.get(cell.key);
                  const dueOut = due
                    ? due.reduce((s, x) => (x.amount < 0 ? s - x.amount : s), 0)
                    : 0;
                  const isSelected = selectedDay === cell.key;
                  const isToday = cell.key === today;
                  const onTint = 'rgba(255,255,255,0.95)';
                  return (
                    <button
                      key={ci}
                      type="button"
                      onClick={() => setSelectedDay(isSelected ? null : cell.key)}
                      className="tap flex flex-col items-center justify-start rounded-xl p-1.5"
                      style={{
                        background: isSelected
                          ? 'var(--color-primary)'
                          : isToday
                            ? 'var(--color-primary-soft)'
                            : 'transparent',
                        minHeight: 56,
                      }}
                    >
                      <span
                        className="text-xs font-bold"
                        style={{
                          color: isSelected
                            ? '#fff'
                            : isToday
                              ? 'var(--color-primary)'
                              : ci === 0
                                ? 'var(--color-danger)'
                                : ci === 6
                                  ? 'var(--color-blue-500)'
                                  : 'var(--color-text-1)',
                        }}
                      >
                        {cell.day}
                      </span>
                      <div className="mt-0.5 flex flex-col items-center gap-0.5 text-[10px] leading-tight">
                        {data && data.expense > 0 && (
                          <span
                            className="tnum font-bold"
                            style={{ color: isSelected ? onTint : 'var(--color-danger)' }}
                          >
                            -{fmtShort(data.expense)}
                          </span>
                        )}
                        {entry && entry.inflow > 0 && (
                          <span
                            className="tnum font-bold"
                            style={{ color: isSelected ? onTint : 'var(--color-primary)' }}
                          >
                            +{fmtShort(entry.inflow)}
                          </span>
                        )}
                        {dueOut > 0 && (
                          <span
                            className="tnum font-semibold"
                            style={{
                              color: isSelected ? 'rgba(255,255,255,0.75)' : 'var(--color-text-4)',
                            }}
                          >
                            -{fmtShort(dueOut)}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Selected day: 예정 first, then what happened */}
      {selectedDay && (
        <section className="px-5 pb-6">
          <div className="mb-2 flex items-baseline justify-between">
            <h2 className="text-sm font-bold" style={{ color: 'var(--color-text-1)' }}>
              {(() => {
                // Parse the local YYYY-MM-DD ourselves; new Date(string) treats
                // it as UTC midnight which can flip days in non-UTC zones.
                const [yy, mm, dd] = selectedDay.split('-').map(Number);
                const d = new Date(yy, mm - 1, dd);
                return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[d.getDay()]})`;
              })()}
            </h2>
            <div className="flex items-center gap-2">
              <span className="text-xs" style={{ color: 'var(--color-text-3)' }}>
                {dayRows.length}건
              </span>
              <Link
                href={`/add?type=expense&date=${selectedDay}`}
                className="tap -mr-1 rounded-full px-2.5 py-1.5 text-xs font-bold"
                style={{ background: 'var(--color-primary-soft)', color: 'var(--color-primary)' }}
              >
                + 추가
              </Link>
            </div>
          </div>
          {daySchedule.length > 0 && (
            <div
              className="mb-2 overflow-hidden rounded-2xl"
              style={{ background: 'var(--color-card)' }}
            >
              {daySchedule.map((s, i) => (
                <ScheduledRow key={s.id} item={s} last={i === daySchedule.length - 1} />
              ))}
            </div>
          )}
          {dayRows.length === 0 ? (
            daySchedule.length === 0 && (
              // One line, not the full illustration: most days of a month are empty.
              <p
                className="rounded-2xl px-4 py-3.5 text-sm"
                style={{ background: 'var(--color-card)', color: 'var(--color-text-3)' }}
              >
                거래가 없어요
              </p>
            )
          ) : (
            <div
              className="overflow-hidden rounded-2xl"
              style={{ background: 'var(--color-card)' }}
            >
              {dayRows.map((t, i) => (
                <TxRow
                  key={t.id}
                  tx={t}
                  showTime
                  showAccount
                  borderBottom={i < dayRows.length - 1}
                />
              ))}
            </div>
          )}
        </section>
      )}
    </>
  );
}

function ScheduledRow({ item, last }: { item: Scheduled; last: boolean }) {
  return (
    <div
      className="flex items-center gap-3 px-4 py-3"
      style={{ borderBottom: last ? 'none' : '1px solid var(--color-divider)', opacity: 0.85 }}
    >
      <MerchantAvatar merchant={item.name} catId={item.cat} size={32} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold" style={{ color: 'var(--color-text-2)' }}>
          {item.name}
        </p>
        <p className="text-[11px] font-semibold" style={{ color: 'var(--color-text-3)' }}>
          예정
        </p>
      </div>
      <span className="tnum text-sm font-bold" style={{ color: 'var(--color-text-3)' }}>
        {item.amount > 0 ? '+' : '-'}
        {fmt(item.amount)}원
      </span>
    </div>
  );
}
