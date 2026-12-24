'use client';

import Link from 'next/link';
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

/** A day's figure, short enough for a seventh of the screen: 6300 → '6,300', 136000 → '13.6만'. */
const dayFigure = (won: number) => (won >= 1_000_000 ? `${fmt(won / 10_000)}만` : fmtShort(won));

export default function CalendarPage() {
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
      for (const s of list) out += s.spend;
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
      <TopBar title="캘린더" back />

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
        <p className="text-base font-semibold" style={{ color: 'var(--color-text-1)' }}>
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
      <section className="px-5 pb-3">
        <div
          className="grid grid-cols-2 gap-3 rounded-2xl p-5"
          style={{ background: 'var(--color-card)' }}
        >
          {(
            [
              [
                mode === 'business' ? '비용' : '쓴 돈',
                monthTotals.expense,
                monthScheduled > 0 ? `예정 ${fmtShort(monthScheduled)}` : null,
              ],
              [mode === 'business' ? '매출' : '들어온 돈', monthTotals.inflow, null],
            ] as const
          ).map(([name, value, more]) => (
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
              <p
                className="tnum mt-0.5 truncate"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-lg)',
                  fontWeight: 700,
                }}
              >
                {fmt(value)}원
              </p>
              {more && (
                <p
                  className="tnum"
                  style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
                >
                  {more}
                </p>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Calendar grid */}
      <section className="px-5 pb-3">
        <div
          className="overflow-hidden rounded-2xl px-1.5 pb-2 pt-4"
          style={{ background: 'var(--color-card)' }}
        >
          <div className="grid grid-cols-7 pb-2">
            {WEEKDAYS.map((w, i) => (
              <div
                key={w}
                className="text-center text-xxs font-semibold"
                style={{
                  color: i === 0 ? 'var(--color-danger-ink)' : 'var(--color-text-3)',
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
                  return (
                    <button
                      key={ci}
                      type="button"
                      onClick={() => setSelectedDay(isSelected ? null : cell.key)}
                      aria-pressed={isSelected}
                      className="tap flex min-w-0 flex-col items-center pb-1 pt-0.5"
                      style={{ minHeight: 62 }}
                    >
                      <span
                        className="tnum flex h-7 w-7 items-center justify-center rounded-full"
                        style={{
                          background: isSelected
                            ? 'var(--color-text-1)'
                            : isToday
                              ? 'var(--color-gray-150)'
                              : 'transparent',
                          color: isSelected
                            ? 'var(--color-card)'
                            : ci === 0
                              ? 'var(--color-danger-ink)'
                              : 'var(--color-text-1)',
                          fontSize: 'var(--text-sm)',
                          fontWeight: isSelected || isToday ? 700 : 500,
                        }}
                      >
                        {cell.day}
                      </span>
                      {/* Spending in ink, money in with a + in colour, what is still to come in pale. */}
                      <span
                        className="tnum mt-0.5 flex flex-col items-center whitespace-nowrap"
                        style={{
                          color: 'var(--color-text-2)',
                          fontSize: 11,
                          fontWeight: 500,
                          lineHeight: 1.3,
                          letterSpacing: '-0.03em',
                        }}
                      >
                        {data && data.expense > 0 && <span>{dayFigure(data.expense)}</span>}
                        {entry && entry.inflow > 0 && (
                          <span style={{ color: 'var(--color-primary-ink)', fontWeight: 600 }}>
                            +{dayFigure(entry.inflow)}
                          </span>
                        )}
                        {dueOut > 0 && (
                          <span style={{ color: 'var(--color-text-4)' }}>{dayFigure(dueOut)}</span>
                        )}
                      </span>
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
            <h2 className="text-lg font-bold" style={{ color: 'var(--color-text-1)' }}>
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
                className="tap -mr-1 rounded-full px-2.5 py-1.5 text-xs font-semibold"
                style={{
                  background: 'var(--color-primary-soft)',
                  color: 'var(--color-primary-ink)',
                }}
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
              {dayRows.map((t) => (
                <TxRow key={t.id} tx={t} showTime showAccount />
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
        <p className="truncate text-sm font-medium" style={{ color: 'var(--color-text-2)' }}>
          {item.name}
        </p>
        <p className="text-xxs font-medium" style={{ color: 'var(--color-text-3)' }}>
          예정
        </p>
      </div>
      <span className="tnum text-sm font-semibold" style={{ color: 'var(--color-text-3)' }}>
        {item.amount > 0 ? '+' : '-'}
        {fmt(item.amount)}원
      </span>
    </div>
  );
}
