'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import { useMode } from '@/components/ModeProvider';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import Sheet from '@/components/ui/Sheet';
import { fmt, fmtShort } from '@/lib/format';
import {
  holdCharge,
  holdLeftMs,
  leftLabel,
  linkCharges,
  linkedRows,
  markPaidEarly,
  skippedThisYear,
  unlinkPatch,
  useHolds,
} from '@/lib/holds';
import { fileAsBusiness } from '@/lib/inbox';
import { useAllTransactions } from '@/lib/storage';
import type { Hold, Transaction } from '@/lib/types';

/** '35만' from 10,000 up, '9,900원' below. */
const won = (n: number) => (Math.abs(n) >= 10_000 ? fmtShort(n) : `${fmt(n)}원`);

const stamp = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes(),
  ).padStart(2, '0')}`;
};

/** '사업' on a business hold, '대납' on one paid with personal money for the business. */
function LedgerTag({ hold }: { hold: Hold }) {
  const label = hold.reimburse ? '대납' : hold.scope === 'business' ? '사업' : null;
  if (!label) return null;
  return (
    <span
      className="ml-1.5 rounded px-1 align-middle text-[10px] font-bold"
      style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-3)' }}
    >
      {label}
    </span>
  );
}

/**
 * 보류함 — big purchases written down and decided after 24 hours (큰 지출 룰).
 * Undecided ones of both ledgers count down; once the 24 hours are up they can
 * be bought (straight into the entry screen, unless the card already paid) or
 * let go. What was decided, and what was let go this year (adding up at the
 * top), are this ledger's.
 */
export default function HoldsPage() {
  const router = useRouter();
  const toast = useToast();
  const { mode, setMode } = useMode();
  const { items: all, ready, set, update, remove, add } = useHolds();
  const { tx } = useAllTransactions();
  const [openId, setOpenId] = useState<string | null>(null);
  // Re-read the clock when the app comes back, not on a timer.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === 'visible') setNow(Date.now());
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, []);

  // The card charge that paid for a held item is remembered on the hold — one
  // before the 24 hours were up as paid early, and an undecided hold as bought.
  const marked = useMemo(() => linkCharges(markPaidEarly(all, tx), tx), [all, tx]);
  useEffect(() => {
    if (ready && marked !== all) set(marked);
  }, [ready, marked, all]);

  const { open, decided, saved } = useMemo(() => {
    // Undecided ones of both ledgers: the 할 일 and the badges that lead here count every hold.
    const open = marked
      .filter((h) => !h.decision)
      .sort(
        (a, b) => holdLeftMs(a, now) - holdLeftMs(b, now) || a.createdAt.localeCompare(b.createdAt),
      );
    // What was decided, and 참은 돈, follow the ledger (a 대납 hold is held in 개인).
    const decided = marked
      .filter((h) => h.decision && h.scope === mode)
      .sort((a, b) => (b.decidedAt ?? b.createdAt).localeCompare(a.decidedAt ?? a.createdAt));
    return { open, decided, saved: skippedThisYear(decided, new Date(now)) };
  }, [marked, mode, now]);

  if (!ready) return null;

  const current = openId ? marked.find((h) => h.id === openId) : undefined;
  const currentCharge = current?.txId ? tx.find((t) => t.id === current.txId) : undefined;

  // Buying is decided when the entry is saved: backing out of it leaves the hold open.
  const enter = (h: Hold) => {
    const q = new URLSearchParams({ amount: String(h.amount), merchant: h.name, hold: h.id });
    if (h.cat) q.set('cat', h.cat);
    if (h.acc) q.set('acc', h.acc);
    if (h.reimburse) q.set('reimburse', '1');
    // Entered in the hold's own ledger.
    if (h.scope !== mode) setMode(h.scope);
    router.push(`/add?${q.toString()}`);
  };

  const decide = (h: Hold, decision: 'buy' | 'skip', alternatives: string[]) => {
    const before = { decision: h.decision, decidedAt: h.decidedAt };
    setOpenId(null);
    if (decision === 'buy') {
      // Paid by card already: it is in the ledger, and is not entered a second time.
      // By amount alone, only a charge no other hold has a better claim to.
      const paid =
        (h.txId ? tx.find((t) => t.id === h.txId) : undefined) ??
        holdCharge(h, tx, { byAmount: true, taken: linkedRows(marked, h.id), rivals: marked });
      if (paid || h.paidEarly) {
        update(h.id, {
          decision,
          decidedAt: new Date().toISOString(),
          alternatives,
          ...(paid ? { txId: paid.id } : {}),
        });
        // A 대납 hold's charge on my own card is the business's to pay back.
        const unfile = h.reimburse && paid ? fileAsBusiness(paid.id) : null;
        const said = !paid
          ? '이미 결제됐어요'
          : unfile
            ? `사업 비용으로 옮겼어요 · ${paid.merchant}`
            : `이미 기록돼 있어요 · ${paid.merchant}`;
        // Not it: the charge is never linked to this hold again, and the purchase is entered.
        toast.show(said, {
          variant: 'success',
          action: {
            label: '아니에요',
            onClick: () => {
              unfile?.();
              update(h.id, unlinkPatch(h, paid?.id));
              enter(h);
            },
          },
        });
        return;
      }
      update(h.id, { alternatives });
      enter(h);
      return;
    }
    update(h.id, { decision, decidedAt: new Date().toISOString(), alternatives });
    toast.show('안 사기로 했어요', {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => update(h.id, before) },
    });
  };

  const drop = (h: Hold) => {
    remove(h.id);
    setOpenId(null);
    toast.show('삭제했어요', {
      variant: 'info',
      action: { label: '되돌리기', onClick: () => add(h) },
    });
  };

  return (
    <>
      <TopBar
        title="보류함"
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
            올해 참은 돈
          </p>
          <p className="tnum mt-1 text-2xl font-extrabold" style={{ color: 'var(--color-text-1)' }}>
            {won(saved.total)}
            {saved.count > 0 && (
              <span className="ml-1.5 text-sm font-bold" style={{ color: 'var(--color-text-3)' }}>
                · {saved.count}건
              </span>
            )}
          </p>
        </div>
      </section>

      {open.length > 0 && (
        <section className="space-y-2 px-5 pb-3">
          {open.map((h) => {
            const left = holdLeftMs(h, now);
            return (
              <button
                key={h.id}
                type="button"
                onClick={() => setOpenId(h.id)}
                className="tap flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left"
                style={{ background: 'var(--color-card)' }}
              >
                <MerchantAvatar merchant={h.name} catId={h.cat ?? 'etc'} size={40} />
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate text-[15px] font-semibold"
                    style={{ color: 'var(--color-text-1)' }}
                  >
                    {h.name || '이름 없음'}
                    <LedgerTag hold={h} />
                  </p>
                  <p
                    className="tnum truncate text-[11px] font-semibold"
                    style={{ color: left > 0 ? 'var(--color-text-3)' : 'var(--color-primary)' }}
                  >
                    {left > 0 ? `결정까지 ${leftLabel(left)} 남음` : '결정할 수 있어요'}
                    {h.paidEarly ? ' · 24시간 전에 결제됐어요' : ''}
                  </p>
                </div>
                <p
                  className="tnum shrink-0 text-[15px] font-bold"
                  style={{ color: 'var(--color-text-1)' }}
                >
                  {fmt(h.amount)}원
                </p>
              </button>
            );
          })}
        </section>
      )}

      {decided.length > 0 && (
        <section className="px-5 pb-10 pt-2">
          <h2 className="mb-2 px-1 text-[13px] font-bold" style={{ color: 'var(--color-text-2)' }}>
            결정한 것
          </h2>
          <div className="space-y-2">
            {decided.map((h) => (
              <button
                key={h.id}
                type="button"
                onClick={() => setOpenId(h.id)}
                className="tap flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left"
                style={{ background: 'var(--color-card)' }}
              >
                <MerchantAvatar
                  merchant={h.name}
                  catId={h.cat ?? 'etc'}
                  size={36}
                  style={{ opacity: 0.6 }}
                />
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate text-[14px] font-semibold"
                    style={{ color: 'var(--color-text-2)' }}
                  >
                    {h.name || '이름 없음'}
                    <LedgerTag hold={h} />
                  </p>
                  <p className="tnum truncate text-[11px]" style={{ color: 'var(--color-text-3)' }}>
                    {h.decidedAt ? stamp(h.decidedAt) : ''}
                    {h.paidEarly
                      ? ' · 24시간 전에 결제됐어요'
                      : h.decision === 'skip' && h.txId
                        ? ' · 결제됐어요'
                        : ''}
                  </p>
                </div>
                <span
                  className="shrink-0 rounded-full px-2 py-0.5"
                  style={{
                    background:
                      h.decision === 'skip' ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                    color: h.decision === 'skip' ? 'var(--color-primary)' : 'var(--color-text-2)',
                    fontSize: 11,
                    fontWeight: 800,
                  }}
                >
                  {h.decision === 'skip' ? '안 살래요' : '살게요'}
                </span>
                <p
                  className="tnum shrink-0 text-[14px] font-bold"
                  style={{ color: 'var(--color-text-2)' }}
                >
                  {fmt(h.amount)}원
                </p>
              </button>
            ))}
          </div>
        </section>
      )}

      {current && (
        <HoldSheet
          key={current.id}
          hold={current}
          charge={currentCharge}
          now={now}
          onClose={() => setOpenId(null)}
          onOpenCharge={(t) => router.push(`/tx?id=${encodeURIComponent(t.id)}`)}
          onSaveAlternatives={(alternatives) => {
            update(current.id, { alternatives });
            setOpenId(null);
          }}
          onDecide={(d, alternatives) => decide(current, d, alternatives)}
          // Taken back, a linked charge goes with the decision and is not linked again.
          onUndecide={() => {
            update(current.id, unlinkPatch(current));
            setOpenId(null);
          }}
          onDelete={() => drop(current)}
        />
      )}
    </>
  );
}

function HoldSheet({
  hold,
  charge,
  now,
  onClose,
  onOpenCharge,
  onSaveAlternatives,
  onDecide,
  onUndecide,
  onDelete,
}: {
  hold: Hold;
  /** The row that recorded the purchase, when it is linked. */
  charge?: Transaction;
  now: number;
  onClose: () => void;
  onOpenCharge: (t: Transaction) => void;
  onSaveAlternatives: (alternatives: string[]) => void;
  onDecide: (d: 'buy' | 'skip', alternatives: string[]) => void;
  onUndecide: () => void;
  onDelete: () => void;
}) {
  const [alt, setAlt] = useState<[string, string]>([
    hold.alternatives?.[0] ?? '',
    hold.alternatives?.[1] ?? '',
  ]);
  const dirty =
    alt[0] !== (hold.alternatives?.[0] ?? '') || alt[1] !== (hold.alternatives?.[1] ?? '');
  const alternatives = alt.map((s) => s.trim()).filter(Boolean);
  const left = holdLeftMs(hold, now);

  return (
    <Sheet open onClose={onClose} keep={dirty}>
      <div className="mb-4 flex items-center gap-3">
        <MerchantAvatar merchant={hold.name} catId={hold.cat ?? 'etc'} size={44} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-lg font-bold" style={{ color: 'var(--color-text-1)' }}>
            {hold.name || '이름 없음'}
          </p>
          <p className="tnum text-xs" style={{ color: 'var(--color-text-3)' }}>
            {stamp(hold.createdAt)}에 적음
          </p>
        </div>
        <p
          className="tnum shrink-0 text-lg font-extrabold"
          style={{ color: 'var(--color-text-1)' }}
        >
          {fmt(hold.amount)}원
        </p>
      </div>

      {hold.paidEarly && (
        <p className="mb-3 text-xs" style={{ color: 'var(--color-text-3)' }}>
          24시간 전에 결제됐어요
        </p>
      )}

      {charge && (
        <button
          type="button"
          onClick={() => onOpenCharge(charge)}
          className="tap mb-3 flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left"
          style={{ background: 'var(--color-gray-100)' }}
        >
          <span
            className="tnum min-w-0 flex-1 truncate text-xs font-semibold"
            style={{ color: 'var(--color-text-2)' }}
          >
            {stamp(charge.date)} · {charge.merchant}
          </span>
          <span
            className="tnum shrink-0 text-xs font-bold"
            style={{ color: 'var(--color-text-2)' }}
          >
            {fmt(charge.amount)}원
          </span>
        </button>
      )}

      {([0, 1] as const).map((i) => (
        <div key={i} className="mb-3">
          <label
            className="mb-1.5 block text-[13px] font-semibold"
            style={{ color: 'var(--color-text-2)' }}
          >
            대안 {i + 1}
          </label>
          <input
            value={alt[i]}
            onChange={(e) =>
              setAlt((cur) => (i === 0 ? [e.target.value, cur[1]] : [cur[0], e.target.value]))
            }
            className="h-12 w-full rounded-xl px-4 text-[15px] font-medium outline-none"
            style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
          />
        </div>
      ))}

      {hold.decision ? (
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            onClick={onDelete}
            className="tap h-12 rounded-xl px-4 text-sm font-bold"
            style={{ background: 'var(--color-danger-soft)', color: 'var(--color-danger)' }}
          >
            삭제
          </button>
          <button
            type="button"
            onClick={onUndecide}
            className="tap h-12 flex-1 rounded-xl text-sm font-bold"
            style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
          >
            결정 취소
          </button>
          <button
            type="button"
            onClick={() => onSaveAlternatives(alternatives)}
            className="tap h-12 flex-1 rounded-xl text-sm font-bold"
            style={{ background: 'var(--color-primary)', color: '#fff' }}
          >
            {dirty ? '저장' : '닫기'}
          </button>
        </div>
      ) : left > 0 ? (
        <>
          <p
            className="tnum mb-3 text-center text-xs font-semibold"
            style={{ color: 'var(--color-text-3)' }}
          >
            결정까지 {leftLabel(left)} 남음
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onDelete}
              className="tap h-12 rounded-xl px-4 text-sm font-bold"
              style={{ background: 'var(--color-danger-soft)', color: 'var(--color-danger)' }}
            >
              삭제
            </button>
            <button
              type="button"
              onClick={() => (dirty ? onSaveAlternatives(alternatives) : onClose())}
              className="tap h-12 flex-1 rounded-xl text-sm font-bold"
              style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
            >
              {dirty ? '저장' : '닫기'}
            </button>
          </div>
        </>
      ) : (
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            onClick={onDelete}
            className="tap h-12 rounded-xl px-4 text-sm font-bold"
            style={{ background: 'var(--color-danger-soft)', color: 'var(--color-danger)' }}
          >
            삭제
          </button>
          <button
            type="button"
            onClick={() => onDecide('skip', alternatives)}
            className="tap h-12 flex-1 rounded-xl text-sm font-bold"
            style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
          >
            안 살래요
          </button>
          <button
            type="button"
            onClick={() => onDecide('buy', alternatives)}
            className="tap h-12 flex-1 rounded-xl text-sm font-bold"
            style={{ background: 'var(--color-primary)', color: '#fff' }}
          >
            살게요
          </button>
        </div>
      )}
    </Sheet>
  );
}
