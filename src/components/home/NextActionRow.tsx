'use client';

import { MoreHorizontal } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useToast } from '@/components/Toast';
import Sheet from '@/components/ui/Sheet';
import { useAllAccounts } from '@/lib/accounts';
import { todayKey } from '@/lib/dates';
import { useHolds } from '@/lib/holds';
import { useLoans } from '@/lib/loans';
import { useMoneyChecks } from '@/lib/money-check';
import {
  hideAction,
  holdsForActions,
  holdWakeMs,
  nextActions,
  readHiddenActions,
  unhideAction,
  useHiddenActions,
  visibleActions,
} from '@/lib/next-actions';
import { usePrinciples } from '@/lib/principles';
import { useAllRecurring } from '@/lib/recurring';
import { useAllTransactions } from '@/lib/storage';
import { chargedAfterCancel } from '@/lib/subscriptions';

/**
 * 할 일: the one next thing to do. '+N' (or ⋯) lists all of them, each with
 * '이번 달 숨기기'. Nothing at all when there is nothing to do.
 */
export default function NextActionRow() {
  const { items: holds } = useHolds();
  const { items: checks } = useMoneyChecks();
  const { value: principles } = usePrinciples();
  const { accounts } = useAllAccounts();
  const { items: recurring } = useAllRecurring();
  const { items: loans } = useLoans();
  const { tx } = useAllTransactions();
  const { value: hidden, set: setHidden } = useHiddenActions();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const day = todayKey();
  // As 보류함 reads them: a hold the card already paid for is not a 할 일.
  const linked = useMemo(() => holdsForActions(holds, tx), [holds, tx]);
  // A hold whose 24 hours run out while home stays open shows then, not at the next store change.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const wait = holdWakeMs(linked, Date.now());
    if (wait === null) return;
    const id = window.setTimeout(() => setTick((n) => n + 1), wait);
    return () => window.clearTimeout(id);
  }, [linked, tick]);

  const afterCancel = useMemo(() => chargedAfterCancel(recurring, tx), [recurring, tx]);
  const { actions, now } = useMemo(() => {
    const now = new Date();
    return {
      now,
      actions: nextActions({
        holds: linked,
        checks,
        principles,
        accounts,
        recurring,
        loans,
        afterCancel,
        now,
      }),
    };
  }, [linked, checks, principles, accounts, recurring, loans, afterCancel, day, tick]);
  const visible = useMemo(() => visibleActions(actions, hidden, now), [actions, hidden, now]);

  if (visible.length === 0) return null;

  const hide = (id: string) => {
    if (visible.length <= 1) setOpen(false);
    setHidden(hideAction(readHiddenActions(), id, now));
    toast.show('이번 달엔 숨겨요', {
      variant: 'info',
      action: {
        label: '되돌리기',
        onClick: () => setHidden(unhideAction(readHiddenActions(), id)),
      },
    });
  };

  const first = visible[0];
  const more = visible.length - 1;

  return (
    <section className="px-5 pb-3">
      <div
        className="flex items-center gap-1.5 rounded-2xl py-1 pl-4 pr-1.5"
        style={{ background: 'var(--color-card)' }}
      >
        <Link href={first.href} className="tap flex min-w-0 flex-1 items-center gap-2.5 py-2.5">
          <span
            className="shrink-0 rounded-md px-1.5 py-0.5"
            style={{
              background: 'var(--color-primary-soft)',
              color: 'var(--color-primary)',
              fontSize: 'var(--text-xxs)',
              fontWeight: 800,
            }}
          >
            할 일
          </span>
          <span
            className="tnum line-clamp-2 min-w-0 flex-1"
            style={{
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-sm)',
              fontWeight: 700,
              lineHeight: 1.35,
            }}
          >
            {first.text}
          </span>
        </Link>
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={more > 0 ? `할 일 ${visible.length}개 보기` : '할 일 더보기'}
          className="tap flex h-9 min-w-9 shrink-0 items-center justify-center rounded-full px-2"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-2)',
            fontSize: 'var(--text-xs)',
            fontWeight: 800,
          }}
        >
          {more > 0 ? `+${more}` : <MoreHorizontal size={16} strokeWidth={2.4} aria-hidden />}
        </button>
      </div>

      <Sheet open={open} onClose={() => setOpen(false)} title="할 일">
        <div className="flex flex-col">
          {visible.map((a, i) => (
            <div
              key={a.id}
              className="flex items-center gap-3 py-3"
              style={{
                borderBottom: i < visible.length - 1 ? '1px solid var(--color-divider)' : 'none',
              }}
            >
              <Link
                href={a.href}
                onClick={() => setOpen(false)}
                className="tap tnum min-w-0 flex-1"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 700,
                  lineHeight: 1.4,
                }}
              >
                {a.text}
              </Link>
              <button
                type="button"
                onClick={() => hide(a.id)}
                className="tap shrink-0 rounded-full px-3 py-1.5"
                style={{
                  background: 'var(--color-gray-100)',
                  color: 'var(--color-text-2)',
                  fontSize: 'var(--text-xxs)',
                  fontWeight: 700,
                }}
              >
                이번 달 숨기기
              </button>
            </div>
          ))}
        </div>
      </Sheet>
    </section>
  );
}
