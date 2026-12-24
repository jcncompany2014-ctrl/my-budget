'use client';

import { X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import { useMode } from '@/components/ModeProvider';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useAllAccounts } from '@/lib/accounts';
import { todayKey } from '@/lib/dates';
import { fmt, fmtShort } from '@/lib/format';
import { fxRateToKRW } from '@/lib/quotes';
import { cycleLabel, isActiveAt, resumeCursor, usdLabel, useRecurring } from '@/lib/recurring';
import { useAllTransactions } from '@/lib/storage';
import {
  type ChargedAfterCancel,
  chargedAfterCancel,
  detectSubscriptions,
  type FoundSubscription,
  reviewSubscriptions,
  type SubscriptionReview,
} from '@/lib/subscriptions';
import type { RecurringItem } from '@/lib/types';

/** '7.2만' from 10,000 up, '9,900원' below. */
const won = (n: number) => (Math.abs(n) >= 10_000 ? fmtShort(n) : `${fmt(n)}원`);
const monthDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

/**
 * Shops the home prompt and this screen no longer suggest as 정기결제 (shared
 * with the home prompt, which files them as `recurring:<scope>:<merchant>`).
 * Device-local, like that prompt's own list.
 */
const DISMISS_KEY = 'asset/smart-dismissed/v1';

function readDismissed(): Set<string> {
  try {
    return new Set(JSON.parse(window.localStorage.getItem(DISMISS_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

/**
 * 구독 정리 — every subscription with what it costs a month and a year, its
 * next charge, the last real charge (with a price change or a trial turning
 * into a charge called out), and one action each: 유지 or 해지할래요. Below,
 * monthly charges nobody registered yet.
 */
export default function SubscriptionsPage() {
  const router = useRouter();
  const toast = useToast();
  const { mode } = useMode();
  const { items, ready, update, add, remove } = useRecurring();
  const { tx } = useAllTransactions();
  const { accounts } = useAllAccounts();
  const [cancelling, setCancelling] = useState<SubscriptionReview | null>(null);
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  useEffect(() => setDismissed(readDismissed()), []);
  const rate = fxRateToKRW('USD');
  const day = todayKey();

  const { active, ended, totals, afterCancel, found } = useMemo(() => {
    const now = new Date();
    const reviews = reviewSubscriptions(items, tx, rate, now);
    const active = reviews
      .filter((r) => isActiveAt(r.item, now))
      .sort((a, b) => (a.daysUntil ?? 9_999) - (b.daysUntil ?? 9_999));
    const ended = reviews.filter((r) => !isActiveAt(r.item, now));
    const totals = active.reduce(
      (s, r) => ({ monthly: s.monthly + r.monthly, yearly: s.yearly + r.yearly }),
      { monthly: 0, yearly: 0 },
    );
    const afterCancel = new Map<string, ChargedAfterCancel[]>();
    for (const c of chargedAfterCancel(items, tx, rate)) {
      afterCancel.set(c.item.id, [...(afterCancel.get(c.item.id) ?? []), c]);
    }
    const found = detectSubscriptions(tx, items, now, rate).filter((f) => f.scope === mode);
    return { active, ended, totals, afterCancel, found };
    // `day`: the dates on screen move at midnight even when nothing else changes.
  }, [items, tx, rate, mode, day]);

  const estimated = !rate && active.some((r) => r.item.usd);
  const shownFound = found.filter((f) => !dismissed.has(`recurring:${f.key}`));
  const accountName = (id?: string) => accounts.find((a) => a.id === id)?.name;

  if (!ready) return null;

  const keep = (r: SubscriptionReview) => {
    const before = r.item.keptAt;
    update(r.item.id, { keptAt: new Date().toISOString() });
    toast.show(`${r.item.name} 유지`, {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => update(r.item.id, { keptAt: before }) },
    });
  };

  const cancel = (r: SubscriptionReview) => {
    update(r.item.id, { cancelledAt: new Date().toISOString() });
    toast.show(`${r.item.name} 해지로 표시했어요`, {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => update(r.item.id, { cancelledAt: undefined }) },
    });
  };

  const uncancel = (item: RecurringItem) => {
    const { cancelledAt, postedThrough } = item;
    // Recorded again from now: the months it was off are not posted.
    const next = resumeCursor(item, { ...item, cancelledAt: undefined });
    update(item.id, { cancelledAt: undefined, postedThrough: next.postedThrough });
    toast.show('해지를 취소했어요', {
      variant: 'info',
      action: {
        label: '되돌리기',
        onClick: () => update(item.id, { cancelledAt, postedThrough }),
      },
    });
  };

  const register = (f: FoundSubscription) => {
    const item: RecurringItem = {
      id: 'r-' + Date.now().toString(36),
      name: f.merchant,
      emoji: 'lucide:Repeat',
      amount: f.amount,
      day: f.day,
      cat: f.cat,
      scope: f.scope,
      acc: f.acc,
      // The card notice records it; the app only expects it.
      mode: 'card',
      // The charges that got it found are already in the ledger.
      postedThrough: new Date().toISOString(),
    };
    add(item);
    toast.show(`${f.merchant} 등록했어요`, {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => remove(item.id) },
    });
  };

  const dismiss = (f: FoundSubscription) => {
    const next = new Set(readDismissed());
    next.add(`recurring:${f.key}`);
    try {
      window.localStorage.setItem(DISMISS_KEY, JSON.stringify([...next]));
    } catch {
      // Full storage: the suggestion simply comes back next time.
    }
    setDismissed(next);
  };

  return (
    <>
      <TopBar
        title="구독 정리"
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

      <section className="px-5 pb-3 pt-1">
        <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
          <p className="text-xs font-medium" style={{ color: 'var(--color-text-3)' }}>
            구독 {active.length}개{estimated ? ' · 환율 추정' : ''}
          </p>
          <p className="tnum mt-1 text-2xl font-extrabold" style={{ color: 'var(--color-text-1)' }}>
            월 {won(totals.monthly)}
            <span className="ml-1.5 text-sm font-bold" style={{ color: 'var(--color-text-3)' }}>
              · 연 {won(totals.yearly)}
            </span>
          </p>
        </div>
      </section>

      {active.length > 0 && (
        <section className="space-y-2 px-5 pb-3">
          {active.map((r) => (
            <SubscriptionCard
              key={r.item.id}
              r={r}
              accountName={accountName(r.item.acc)}
              onKeep={() => keep(r)}
              onCancel={() => setCancelling(r)}
            />
          ))}
        </section>
      )}

      {shownFound.length > 0 && (
        <section className="px-5 pb-3 pt-2">
          <h2 className="mb-2 px-1 text-[13px] font-bold" style={{ color: 'var(--color-text-2)' }}>
            찾은 구독
          </h2>
          <div className="space-y-2">
            {shownFound.map((f) => (
              <div
                key={f.key}
                className="flex items-center gap-3 rounded-2xl px-4 py-3"
                style={{ background: 'var(--color-card)' }}
              >
                <MerchantAvatar merchant={f.merchant} catId={f.cat} size={36} />
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate text-[14px] font-semibold"
                    style={{ color: 'var(--color-text-1)' }}
                  >
                    {f.merchant}
                  </p>
                  <p className="tnum truncate text-[11px]" style={{ color: 'var(--color-text-3)' }}>
                    매월 {f.day}일쯤 · {f.count}번 · {fmt(f.amount)}원
                    {accountName(f.acc) ? ` · ${accountName(f.acc)}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => register(f)}
                  className="tap shrink-0 rounded-lg px-3 py-1.5 text-xs font-bold"
                  style={{ background: 'var(--color-primary)', color: '#fff' }}
                >
                  등록
                </button>
                <button
                  type="button"
                  onClick={() => dismiss(f)}
                  aria-label="숨기기"
                  className="tap -mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
                >
                  <X size={16} strokeWidth={2.4} color="var(--color-text-3)" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {ended.length > 0 && (
        <section className="px-5 pb-10 pt-2">
          <h2 className="mb-2 px-1 text-[13px] font-bold" style={{ color: 'var(--color-text-2)' }}>
            해지한 구독
          </h2>
          <div className="space-y-2">
            {ended.map((r) => {
              const late = afterCancel.get(r.item.id);
              return (
                <div
                  key={r.item.id}
                  className="rounded-2xl px-4 py-3"
                  style={{ background: 'var(--color-card)' }}
                >
                  <div className="flex items-center gap-3">
                    <MerchantAvatar
                      merchant={r.item.name}
                      catId={r.item.cat}
                      size={36}
                      style={{ opacity: 0.55 }}
                    />
                    <div className="min-w-0 flex-1">
                      <p
                        className="truncate text-[14px] font-semibold"
                        style={{ color: 'var(--color-text-2)' }}
                      >
                        {r.item.name}
                      </p>
                      <p className="tnum text-[11px]" style={{ color: 'var(--color-text-3)' }}>
                        {r.item.cancelledAt
                          ? `${monthDay(r.item.cancelledAt)} 해지 · 연 ${won(r.yearly)}`
                          : `${r.item.until ? `${monthDay(r.item.until)} ` : ''}종료`}
                      </p>
                    </div>
                    {r.item.cancelledAt && (
                      <button
                        type="button"
                        onClick={() => uncancel(r.item)}
                        className="tap shrink-0 rounded-lg px-3 py-1.5 text-xs font-bold"
                        style={{
                          background: 'var(--color-gray-100)',
                          color: 'var(--color-text-1)',
                        }}
                      >
                        해지 취소
                      </button>
                    )}
                  </div>
                  {late && (
                    <p
                      className="tnum mt-2 rounded-lg px-3 py-2 text-xs font-bold"
                      style={{
                        background: 'var(--color-danger-soft)',
                        color: 'var(--color-danger)',
                      }}
                    >
                      해지 후 결제 {late.length}건 · {monthDay(late[0].row.date)}{' '}
                      {fmt(-late[0].row.amount)}원
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      <ConfirmDialog
        open={cancelling !== null}
        title={`${cancelling?.item.name ?? ''} 해지할래요?`}
        description={cancelling ? `해지하면 연 ${won(cancelling.yearly)} 아껴요` : undefined}
        confirmLabel="해지할래요"
        danger
        onCancel={() => setCancelling(null)}
        onConfirm={() => {
          if (cancelling) cancel(cancelling);
          setCancelling(null);
        }}
      />
    </>
  );
}

function SubscriptionCard({
  r,
  accountName,
  onKeep,
  onCancel,
}: {
  r: SubscriptionReview;
  accountName?: string;
  onKeep: () => void;
  onCancel: () => void;
}) {
  const { item, last, daysUntil } = r;
  const soon = daysUntil !== null && daysUntil <= 3;
  return (
    <div className="rounded-2xl px-4 py-3" style={{ background: 'var(--color-card)' }}>
      <div className="flex items-center gap-3">
        <MerchantAvatar merchant={item.name} catId={item.cat} size={40} />
        <div className="min-w-0 flex-1">
          <p
            className="truncate text-[15px] font-semibold"
            style={{ color: 'var(--color-text-1)' }}
          >
            {item.name}
          </p>
          <div className="mt-0.5 flex items-center gap-1.5">
            <span className="truncate" style={{ color: 'var(--color-text-3)', fontSize: 11 }}>
              {cycleLabel(item)}
              {accountName ? ` · ${accountName}` : ''}
            </span>
            {daysUntil !== null && (
              <span
                className="tnum shrink-0 rounded-full px-1.5 py-0.5"
                style={{
                  background: soon ? 'var(--color-danger)' : 'var(--color-gray-100)',
                  color: soon ? '#fff' : 'var(--color-text-3)',
                  fontSize: 10,
                  fontWeight: 800,
                }}
              >
                {daysUntil === 0 ? '오늘' : `D-${daysUntil}`}
              </span>
            )}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <p className="tnum text-[15px] font-bold" style={{ color: 'var(--color-text-1)' }}>
            {item.usd ? usdLabel(item.usd) : `${fmt(item.amount)}원`}
          </p>
          <p className="tnum" style={{ color: 'var(--color-text-3)', fontSize: 11 }}>
            월 {won(r.monthly)} · 연 {won(r.yearly)}
          </p>
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <span className="tnum text-[11px]" style={{ color: 'var(--color-text-3)' }}>
          {last ? `최근 ${monthDay(last.date)} ${fmt(-last.amount)}원` : '최근 결제 —'}
        </span>
        {r.priceChanged && r.change !== null && (
          <Flag tone="danger">
            가격 변동 {r.change > 0 ? '+' : '−'}
            {Math.round(Math.abs(r.change) * 100)}%
          </Flag>
        )}
        {r.trial && <Flag tone="primary">체험 전환?</Flag>}
        {item.keptAt && <Flag tone="gray">{monthDay(item.keptAt)} 유지</Flag>}
        <span className="flex-1" />
        <button
          type="button"
          onClick={onKeep}
          className="tap rounded-lg px-3 py-1.5 text-xs font-bold"
          style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
        >
          유지
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="tap rounded-lg px-3 py-1.5 text-xs font-bold"
          style={{ background: 'var(--color-danger-soft)', color: 'var(--color-danger)' }}
        >
          해지할래요
        </button>
      </div>
    </div>
  );
}

function Flag({
  tone,
  children,
}: {
  tone: 'danger' | 'primary' | 'gray';
  children: React.ReactNode;
}) {
  const palette = {
    danger: { bg: 'var(--color-danger-soft)', fg: 'var(--color-danger)' },
    primary: { bg: 'var(--color-primary-soft)', fg: 'var(--color-primary)' },
    gray: { bg: 'var(--color-gray-100)', fg: 'var(--color-text-3)' },
  }[tone];
  return (
    <span
      className="tnum rounded-full px-2 py-0.5"
      style={{ background: palette.bg, color: palette.fg, fontSize: 10, fontWeight: 800 }}
    >
      {children}
    </span>
  );
}
