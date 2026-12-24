'use client';

import { Check, ChevronLeft, ChevronRight, Ellipsis } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import { useMode } from '@/components/ModeProvider';
import TopBar from '@/components/TopBar';
import {
  activeIn,
  type BudgetLine,
  budgetTotal,
  budgetUsed,
  isFixedCost,
  isThinMonth,
  loanCharges,
  type MonthPlan,
  parseYm,
  REST_KEY,
  useMonthBudget,
} from '@/lib/budgets';
import { daysLeftInMonth } from '@/lib/daily-allowance';
import { localDayKey } from '@/lib/dates';
import { fmt } from '@/lib/format';
import { monthKeyOffset } from '@/lib/ledger-index';
import {
  chargeKRW,
  daysUntilDate,
  nextOccurrence,
  occurrenceIn,
  runsInMonth,
} from '@/lib/recurring';
import { monthRange, presetSearch } from '@/lib/search-view';
import type { Budget, Loan, RecurringItem, Scope, Transaction } from '@/lib/types';

const daysIn = (ym: string) => {
  const [y, m] = parseYm(ym);
  return new Date(y, m + 1, 0).getDate();
};

function monthLabel(ym: string) {
  const [y, m] = parseYm(ym);
  return y === new Date().getFullYear() ? `${m + 1}월` : `${y}년 ${m + 1}월`;
}

/** 한 달 예산: the month's plan, each budget line, and the fixed charges by day. */
export default function BudgetPage() {
  const { mode } = useMode();
  // Months back from this one; the label is derived, so a page left open past midnight stays right.
  const [offset, setOffset] = useState(0);
  const ym = monthKeyOffset(offset);
  const month = useMonthBudget(mode, ym);
  const isCurrent = offset === 0;

  // The current month is measured against the days gone by, a past one against all of it.
  const today = new Date();
  const total = daysIn(ym);
  const elapsed = isCurrent ? today.getDate() : total;
  const pace = isCurrent ? elapsed / total : undefined;

  return (
    <>
      <TopBar
        back
        title={mode === 'business' ? '사업 예산' : '예산'}
        right={
          <Link
            href="/settings/budgets"
            className="tap rounded-full px-3 py-2"
            style={{
              color: 'var(--color-primary-ink)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            설정
          </Link>
        }
      />

      {month.ready && (
        <>
          <PlanCard
            plan={month.plan}
            out={month.out}
            // Today included, as home's 오늘 쓸 수 있는 돈 counts it.
            daysLeft={isCurrent ? daysLeftInMonth(today) : null}
            recorded={month.days}
            elapsed={elapsed}
            switcher={
              <MonthSwitch
                label={monthLabel(ym)}
                onPrev={() => setOffset((o) => o - 1)}
                onNext={isCurrent ? undefined : () => setOffset((o) => Math.min(0, o + 1))}
              />
            }
          />

          {month.lines.length > 0 && <LinesCard lines={month.lines} pace={pace} offset={offset} />}

          <FixedCard
            scope={mode}
            ym={ym}
            isCurrent={isCurrent}
            items={month.items}
            loans={month.loans}
            budgets={month.budgets}
            paid={month.paid}
            rows={month.rows}
            edge={month.edge}
            usdKrw={month.usdKrw}
          />
        </>
      )}
    </>
  );
}

function MonthSwitch({
  label,
  onPrev,
  onNext,
}: {
  label: string;
  onPrev: () => void;
  /** Absent on the current month: there is nothing ahead to look at yet. */
  onNext?: () => void;
}) {
  const btn = 'tap flex h-9 w-9 items-center justify-center rounded-full disabled:opacity-30';
  const style = { background: 'var(--color-gray-100)', color: 'var(--color-text-1)' };
  return (
    <div className="flex items-center gap-1.5">
      <button type="button" onClick={onPrev} className={btn} style={style} aria-label="이전 달">
        <ChevronLeft size={15} strokeWidth={2.6} />
      </button>
      <span
        className="tnum min-w-[2.75rem] text-center"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
      >
        {label}
      </span>
      <button
        type="button"
        onClick={onNext}
        disabled={!onNext}
        className={btn}
        style={style}
        aria-label="다음 달"
      >
        <ChevronRight size={15} strokeWidth={2.6} />
      </button>
    </div>
  );
}

function PlanCard({
  plan,
  out,
  daysLeft,
  recorded,
  elapsed,
  switcher,
}: {
  plan: MonthPlan;
  out: number;
  daysLeft: number | null;
  recorded: number;
  elapsed: number;
  switcher: React.ReactNode;
}) {
  const has = plan.total > 0;
  // With no line for the money spent day to day, the plan is only the fixed bills:
  // the month's whole outgoings can't be over or under it.
  const capped = plan.spend > 0;
  // Card capture was off for weeks at a time: a month with rows on fewer than
  // half its days reads low, and says so instead of looking thrifty.
  const thin = isThinMonth(recorded, elapsed);
  return (
    <section className="px-5 pb-3 pt-1">
      <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
        <div className="flex items-center justify-between gap-2">
          <p
            className="tnum"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
          >
            {has && !capped ? '매달 나가는 고정비' : '한 달 계획'}
            {daysLeft !== null && <span style={{ fontWeight: 500 }}> · {daysLeft}일 남음</span>}
          </p>
          {switcher}
        </div>
        <p
          className="tnum mt-1"
          style={{
            color: 'var(--color-text-1)',
            fontSize: 34,
            fontWeight: 700,
            letterSpacing: '-0.03em',
            lineHeight: 1.2,
          }}
        >
          {has ? fmt(plan.total) : '—'}
          {has && (
            <span className="ml-0.5" style={{ fontSize: 'var(--text-lg)', letterSpacing: 0 }}>
              원
            </span>
          )}
        </p>

        {capped && (
          <div className="mt-3 grid grid-cols-3 gap-2">
            <PlanPart label="쓰는 돈" value={plan.spend} />
            <PlanPart label="고정" value={plan.fixed} />
            <PlanPart label="저축" value={plan.saving} />
          </div>
        )}

        {/* No pace mark here: 저축 and most 고정 leave early in the month by design. */}
        {capped && <Bar value={out} max={plan.total} height={8} />}
        <div
          className="tnum mt-2 flex justify-between gap-2"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
        >
          <span>나간 돈 {fmt(out)}원</span>
          {capped && (
            <span
              style={{
                color: out > plan.total ? 'var(--color-danger-ink)' : 'var(--color-text-3)',
                fontWeight: out > plan.total ? 600 : 500,
              }}
            >
              {out > plan.total
                ? `${fmt(out - plan.total)}원 넘음`
                : `${fmt(plan.total - out)}원 남음`}
            </span>
          )}
        </div>
        {thin && (
          <p
            className="mt-2"
            style={{ color: 'var(--color-warn-ink)', fontSize: 'var(--text-xxs)', fontWeight: 500 }}
          >
            기록된 날 {recorded}/{elapsed}일 · 실제로 나간 돈은 더 많을 수 있어요
          </p>
        )}
      </div>
    </section>
  );
}

function PlanPart({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl px-3 py-2" style={{ background: 'var(--color-gray-50)' }}>
      <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 500 }}>
        {label}
      </p>
      <p
        className="tnum mt-0.5 truncate"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
      >
        {value > 0 ? fmt(value) : '0'}
      </p>
    </div>
  );
}

function Bar({
  value,
  max,
  tick,
  height = 6,
}: {
  value: number;
  max: number;
  tick?: number;
  height?: number;
}) {
  const ratio = max > 0 ? value / max : 0;
  const color =
    ratio > 1
      ? 'var(--color-danger)'
      : // Nearly gone with most of the month still ahead; on pace it is only a bar.
        tick !== undefined && ratio >= 0.8 && ratio > tick
        ? 'var(--color-orange-500)'
        : 'var(--color-primary)';
  return (
    <div
      className="relative mt-2 overflow-hidden rounded-full"
      style={{ height, background: 'var(--color-gray-150)' }}
    >
      <div
        className="h-full rounded-full"
        style={{ width: `${Math.min(100, Math.max(0, ratio * 100))}%`, background: color }}
      />
      {tick !== undefined && (
        // How far into the month today is — spending left of it is on pace.
        <div
          aria-hidden
          className="absolute inset-y-0"
          style={{
            left: `${Math.min(100, tick * 100)}%`,
            width: 2,
            background: 'var(--color-text-2)',
            opacity: 0.35,
          }}
        />
      )}
    </div>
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

function LinesCard({
  lines,
  pace,
  offset,
}: {
  lines: BudgetLine[];
  pace?: number;
  offset: number;
}) {
  const limit = budgetTotal(lines);
  const used = budgetUsed(lines);
  return (
    <section className="px-5 pb-3">
      <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
        <div className="flex items-baseline justify-between px-4 pb-1 pt-4">
          <h2 style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}>
            항목별
          </h2>
          <p className="tnum" style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}>
            {fmt(used)} / {fmt(limit)}원
          </p>
        </div>
        {lines.map((l) => (
          <LineRow key={l.key} line={l} pace={pace} offset={offset} />
        ))}
      </div>
    </section>
  );
}

function LineRow({ line, pace, offset }: { line: BudgetLine; pace?: number; offset: number }) {
  const over = line.used > line.limit;
  const rest = line.key === REST_KEY;
  const body = (
    <>
      {rest ? <RestIcon size={36} /> : <CategoryIcon catId={line.key} size={36} />}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p
            className="truncate"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
          >
            {line.name}
          </p>
          <p
            className="tnum shrink-0"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
          >
            {fmt(line.used)}
            <span style={{ color: 'var(--color-text-3)', fontWeight: 500 }}>
              {' '}
              / {fmt(line.limit)}
            </span>
          </p>
        </div>
        <Bar value={line.used} max={line.limit} tick={pace} />
        <p
          className="tnum mt-1"
          style={{
            color: over ? 'var(--color-danger-ink)' : 'var(--color-text-3)',
            fontSize: 'var(--text-xxs)',
            fontWeight: over ? 600 : 500,
          }}
        >
          {over ? `${fmt(line.used - line.limit)}원 넘음` : `${fmt(line.limit - line.used)}원 남음`}
        </p>
      </div>
    </>
  );
  const style = { borderTop: '1px solid var(--color-divider)' };
  // A category opens its rows for the month; 그 외 전부 spans many, so it has nowhere to go.
  if (rest) {
    return (
      <div className="flex items-center gap-3 px-4 py-3" style={style}>
        {body}
      </div>
    );
  }
  return (
    <Link
      href="/search"
      onClick={() => presetSearch({ cat: line.key, ...monthRange(offset) })}
      className="tap flex items-center gap-3 px-4 py-3"
      style={style}
    >
      {body}
    </Link>
  );
}

type FixedRow = {
  id: string;
  day: number;
  name: string;
  cat: string;
  amount: number;
  status: 'paid' | 'due' | 'missing' | 'bundled';
  daysLeft?: number;
  /** Planned under its category's own budget line rather than as 고정. */
  budgeted?: boolean;
  saving?: boolean;
  href: string;
};

/**
 * The month's fixed charges in day order (10 · 15 · 23 · 30 …): a 정기결제 is
 * 나감 once a row paid it, D-n while its day is ahead, and 기록 없음 when the
 * day passed without one — never assumed paid because the date went by. A
 * payment counts for the month its id names, wherever its date fell (`edge`).
 */
function fixedRows(args: {
  scope: Scope;
  ym: string;
  isCurrent: boolean;
  items: readonly RecurringItem[];
  loans: readonly Loan[];
  budgets: Readonly<Record<string, Budget>>;
  paid: ReadonlyMap<string, Transaction>;
  rows: readonly Transaction[];
  edge: readonly Transaction[];
  usdKrw: number | null;
}): FixedRow[] {
  const { scope, ym, isCurrent, items, loans, budgets, paid, rows, edge, usdKrw } = args;
  const [y, m] = parseYm(ym);
  const today = new Date();
  const out: FixedRow[] = [];
  for (const r of items) {
    if (!r.toAcc && !isFixedCost(r)) continue;
    if (!runsInMonth(r, m) || !activeIn(r, y, m)) continue;
    let status: FixedRow['status'] = 'missing';
    let daysLeft: number | undefined;
    if (paid.has(r.id)) status = 'paid';
    else if ((r.mode ?? 'post') === 'none') status = 'bundled';
    else if (isCurrent) {
      const next = nextOccurrence(r, today);
      if (next && localDayKey(next).startsWith(ym)) {
        status = 'due';
        daysLeft = daysUntilDate(next, today);
      }
    }
    out.push({
      id: r.id,
      day: occurrenceIn(r.day, y, m).getDate(),
      name: r.name,
      cat: r.cat,
      amount: Math.round(chargeKRW(r, usdKrw)),
      status,
      daysLeft,
      budgeted: !r.toAcc && !!budgets[r.cat],
      saving: !!r.toAcc,
      href: '/settings/recurring',
    });
  }
  const ids = new Set(rows.map((t) => t.id));
  for (const t of edge) ids.add(t.id);
  for (const c of loanCharges(loans, scope, ym)) {
    let status: FixedRow['status'] = c.rowIds.some((id) => ids.has(id)) ? 'paid' : 'missing';
    let daysLeft: number | undefined;
    if (status === 'missing' && isCurrent) {
      const d = daysUntilDate(new Date(y, m, c.day), today);
      if (d >= 0) {
        status = 'due';
        daysLeft = d;
      }
    }
    out.push({
      id: `loan-${c.loan.id}`,
      day: c.day,
      name: c.loan.name,
      cat: 'loan_payment',
      amount: c.amount,
      status,
      daysLeft,
      href: '/settings/loans',
    });
  }
  return out.sort((a, b) => a.day - b.day || a.name.localeCompare(b.name, 'ko'));
}

function FixedCard(props: {
  scope: Scope;
  ym: string;
  isCurrent: boolean;
  items: readonly RecurringItem[];
  loans: readonly Loan[];
  budgets: Readonly<Record<string, Budget>>;
  paid: ReadonlyMap<string, Transaction>;
  rows: readonly Transaction[];
  edge: readonly Transaction[];
  usdKrw: number | null;
}) {
  const { scope, ym, isCurrent, items, loans, budgets, paid, rows, edge, usdKrw } = props;
  const list = useMemo(
    () => fixedRows({ scope, ym, isCurrent, items, loans, budgets, paid, rows, edge, usdKrw }),
    [scope, ym, isCurrent, items, loans, budgets, paid, rows, edge, usdKrw],
  );
  if (list.length === 0) return null;
  const done = list.filter((r) => r.status === 'paid').length;
  const expected = list.filter((r) => r.status !== 'bundled').length;

  return (
    <section className="px-5 pb-6">
      <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
        <div className="flex items-baseline justify-between px-4 pb-1 pt-4">
          <h2 style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}>
            {scope === 'business' ? '고정비' : '고정 · 저축'}
          </h2>
          <p className="tnum" style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}>
            {done}/{expected} 나감
          </p>
        </div>
        {list.map((r) => (
          <Link
            key={r.id}
            href={r.href}
            className="tap flex items-center gap-3 px-4 py-2.5"
            style={{ borderTop: '1px solid var(--color-divider)' }}
          >
            <span
              className="tnum w-8 shrink-0"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
            >
              {r.day}일
            </span>
            <MerchantAvatar merchant={r.name} catId={r.cat} size={30} />
            <div className="min-w-0 flex-1">
              <p
                className="truncate"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 500,
                }}
              >
                {r.name}
              </p>
              <p
                className="tnum truncate"
                style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
              >
                {fmt(r.amount)}원{r.saving ? ' · 저축' : r.budgeted ? ' · 예산에 포함' : ''}
              </p>
            </div>
            <Status row={r} />
          </Link>
        ))}
      </div>
    </section>
  );
}

function Status({ row }: { row: FixedRow }) {
  if (row.status === 'paid') {
    return (
      <span
        className="flex shrink-0 items-center gap-0.5"
        style={{ color: 'var(--color-primary-ink)', fontSize: 'var(--text-xxs)', fontWeight: 700 }}
      >
        <Check size={12} strokeWidth={3} />
        나감
      </span>
    );
  }
  if (row.status === 'due') {
    const soon = (row.daysLeft ?? 99) <= 3;
    return (
      <span
        className="tnum shrink-0 rounded-full px-2 py-0.5"
        style={{
          background: 'var(--color-gray-100)',
          color: soon ? 'var(--color-text-1)' : 'var(--color-text-3)',
          fontSize: 'var(--text-xxs)',
          fontWeight: 700,
        }}
      >
        {row.daysLeft === 0 ? '오늘' : `D-${row.daysLeft}`}
      </span>
    );
  }
  return (
    <span
      className="shrink-0"
      style={{
        color: row.status === 'missing' ? 'var(--color-warn-ink)' : 'var(--color-text-3)',
        fontSize: 'var(--text-xxs)',
        fontWeight: 600,
      }}
    >
      {row.status === 'missing' ? '기록 없음' : '묶음'}
    </span>
  );
}
