'use client';

import { CreditCard } from 'lucide-react';
import { useState } from 'react';
import { useMode } from '@/components/ModeProvider';
import Money from '@/components/Money';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import DecimalInput from '@/components/ui/DecimalInput';
import EmptyState from '@/components/ui/EmptyState';
import { IconDisplay, IconPicker } from '@/components/ui/IconPicker';
import Sheet from '@/components/ui/Sheet';
import { linkMissing, useAccounts } from '@/lib/accounts';
import { computeMonthlyInterest, useCreditLines } from '@/lib/credit-lines';
import { fmt } from '@/lib/format';
import { tint } from '@/lib/tint';
import type { LineOfCredit } from '@/lib/types';

const COLORS = ['#DC2626', '#BE185D', '#7C3AED', '#3182F6', '#0891B2', '#EA580C'];

export default function CreditLinePage() {
  const toast = useToast();
  const { mode } = useMode();
  const { items, ready, add, update, remove } = useCreditLines();
  const { allAccounts } = useAccounts();
  const [editing, setEditing] = useState<LineOfCredit | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);

  if (!ready) {
    return (
      <div className="flex h-[calc(100dvh-68px)] items-center justify-center">
        <span style={{ color: 'var(--color-text-3)' }}>로딩 중...</span>
      </div>
    );
  }

  const list = items.filter((l) => l.scope === mode);
  const totalUsed = list.reduce((s, l) => s + l.used, 0);
  const totalLimit = list.reduce((s, l) => s + l.limit, 0);

  const startNew = () => {
    setEditing({
      id: 'loc-' + Date.now().toString(36),
      name: '',
      emoji: 'lucide:CreditCard',
      scope: mode,
      bank: '',
      limit: 0,
      used: 0,
      rate: 6,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
    });
    setCreating(true);
  };

  return (
    <>
      <TopBar title={mode === 'business' ? '사업 마이너스 통장' : '마이너스 통장'} back />

      <section className="px-5 pb-3 pt-1">
        <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}>
            총 사용액
          </p>
          <Money
            value={-totalUsed}
            sign="negative"
            className="mt-1 block tracking-tight"
            style={{
              fontSize: 'var(--text-xl)',
              fontWeight: 700,
              color: 'var(--color-danger-ink)',
            }}
          />
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', marginTop: 4 }}>
            한도 합계 {fmt(totalLimit)}원 · {list.length}건
          </p>
        </div>
      </section>

      <section className="px-5 pb-3 pt-2">
        {list.length === 0 ? (
          <EmptyState icon={CreditCard} title="마이너스 통장이 없어요" />
        ) : (
          <div className="space-y-2">
            {list.map((l) => {
              const pct = l.limit > 0 ? Math.round((l.used / l.limit) * 100) : 0;
              const monthlyInterest = computeMonthlyInterest(l.used, l.rate);
              // Its 출금 계좌 is gone, or now the other ledger's: auto interest
              // waits; switched off (a move does that), it is to be chosen again.
              const gone = linkMissing(l, allAccounts);
              const waiting = gone && !!l.autoInterest;
              const noAccount = gone ? !l.autoInterest : !!l.autoInterest && !l.linkedAccountId;
              return (
                <button
                  key={l.id}
                  type="button"
                  onClick={() => {
                    setEditing(l);
                    setCreating(false);
                  }}
                  className="tap w-full rounded-2xl px-4 py-4 text-left"
                  style={{ background: 'var(--color-card)' }}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
                      style={{ background: tint(l.color), color: l.color }}
                    >
                      <IconDisplay value={l.emoji} size={22} color={l.color} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p
                        className="flex items-center gap-1.5"
                        style={{
                          color: 'var(--color-text-1)',
                          fontSize: 'var(--text-base)',
                          fontWeight: 600,
                        }}
                      >
                        <span className="truncate">{l.name}</span>
                        {/* Without a rate the interest below is not worked out. */}
                        {!(l.rate > 0) && (
                          <span
                            className="shrink-0 rounded-full px-2 py-0.5"
                            style={{
                              background: 'var(--color-gray-100)',
                              color: 'var(--color-text-2)',
                              fontSize: 'var(--text-xxs)',
                              fontWeight: 700,
                            }}
                          >
                            조건 미입력
                          </span>
                        )}
                        {noAccount && (
                          <span
                            className="shrink-0 rounded-full px-2 py-0.5"
                            style={{
                              background: 'var(--color-gray-100)',
                              color: 'var(--color-text-2)',
                              fontSize: 'var(--text-xxs)',
                              fontWeight: 700,
                            }}
                          >
                            출금 계좌 정하기
                          </span>
                        )}
                      </p>
                      <p
                        className="truncate"
                        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                      >
                        {l.bank} · 연 {l.rate}%
                      </p>
                      {waiting && (
                        <p
                          className="truncate"
                          style={{
                            color: 'var(--color-danger-ink)',
                            fontSize: 'var(--text-xxs)',
                            fontWeight: 600,
                          }}
                        >
                          연결 계좌를 다시 골라 주세요
                        </p>
                      )}
                    </div>
                    <div className="text-right">
                      <p
                        className="tnum tracking-tight"
                        style={{
                          color: 'var(--color-danger-ink)',
                          fontSize: 'var(--text-lg)',
                          fontWeight: 700,
                          letterSpacing: '-0.025em',
                          lineHeight: 1.1,
                        }}
                      >
                        −{fmt(l.used)}
                      </p>
                      <p
                        className="tnum mt-0.5"
                        style={{
                          color: 'var(--color-text-3)',
                          fontSize: 'var(--text-xxs)',
                          fontWeight: 500,
                        }}
                      >
                        {l.rate > 0 ? `월 이자 약 ${fmt(monthlyInterest)}원` : '월 이자 —'}
                      </p>
                    </div>
                  </div>
                  <div
                    className="mt-3 h-2 overflow-hidden rounded-full"
                    style={{ background: 'var(--color-gray-150)' }}
                  >
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.min(100, pct)}%`,
                        background: l.color,
                        transition: 'width 700ms cubic-bezier(0.16, 1, 0.3, 1)',
                      }}
                    />
                  </div>
                  <div
                    className="mt-1.5 flex items-baseline justify-between tnum"
                    style={{ fontSize: 'var(--text-xxs)', color: 'var(--color-text-3)' }}
                  >
                    <span>
                      <span style={{ color: l.color, fontWeight: 700 }}>{fmt(l.used)}</span>
                      {' / '}
                      {fmt(l.limit)}원
                    </span>
                    <span style={{ color: l.color, fontWeight: 700 }}>{pct}% 사용</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section className="px-5 pb-10 pt-2">
        <button
          type="button"
          onClick={startNew}
          className="tap w-full rounded-2xl border-2 border-dashed py-4"
          style={{
            borderColor: 'var(--color-gray-300)',
            color: 'var(--color-text-2)',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
          }}
        >
          + 마이너스 통장 추가
        </button>
      </section>

      {editing && (
        <Editor
          item={editing}
          isNew={creating}
          onSave={(draft) => {
            const on = !!draft.autoInterest && !!draft.linkedAccountId && !!draft.interestDay;
            const wasOn =
              !creating &&
              !!editing.autoInterest &&
              !!editing.linkedAccountId &&
              !!editing.interestDay;
            // Stamped here, not the next time the app is opened — that could be after the first interest day.
            const l = {
              ...draft,
              postedThrough: on
                ? wasOn && draft.postedThrough
                  ? draft.postedThrough
                  : new Date().toISOString()
                : undefined,
            };
            if (creating) add(l);
            else update(l.id, l);
            toast.show(creating ? '추가 완료' : '수정 완료', 'success');
            setEditing(null);
            setCreating(false);
          }}
          onDelete={creating ? undefined : () => setDeleting(true)}
          onCancel={() => {
            setEditing(null);
            setCreating(false);
          }}
        />
      )}

      <ConfirmDialog
        open={deleting && editing !== null}
        title={`'${editing?.name ?? ''}' 마이너스 통장을 삭제할까요?`}
        confirmLabel="삭제"
        danger
        onCancel={() => setDeleting(false)}
        onConfirm={() => {
          if (editing) remove(editing.id);
          toast.show('삭제 완료', 'info');
          setDeleting(false);
          setEditing(null);
        }}
      />
    </>
  );
}

function Editor({
  item,
  isNew,
  onSave,
  onDelete,
  onCancel,
}: {
  item: LineOfCredit;
  isNew: boolean;
  onSave: (l: LineOfCredit) => void;
  onDelete?: () => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(item);
  const { accounts: all } = useAccounts();
  // Interest leaves a bank account (or cash) of the line's ledger — never a card or money owed to me.
  const accounts = all.filter((a) => a.type === 'bank' || a.type === 'cash');
  // One set but gone, or now the other ledger's, is to be chosen again — the
  // field stays while the line that came with one is edited.
  const linked = accounts.some((a) => a.id === draft.linkedAccountId);
  const relink = !!draft.linkedAccountId && !linked;
  const askLink = !!item.linkedAccountId && !accounts.some((a) => a.id === item.linkedAccountId);
  // Switched on, interest is taken from one of them.
  const valid = draft.name.trim().length > 0 && draft.limit > 0 && (!draft.autoInterest || linked);
  const monthlyInterest = computeMonthlyInterest(draft.used, draft.rate);

  return (
    <Sheet open onClose={onCancel} keep={draft !== item}>
      <h2
        className="mb-4"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xl)', fontWeight: 700 }}
      >
        {isNew ? '마이너스 통장 추가' : '마이너스 통장 편집'}
      </h2>

      <Field label="아이콘">
        <IconPicker
          set="creditLines"
          value={draft.emoji}
          onChange={(v) => setDraft({ ...draft, emoji: v })}
          color={draft.color}
        />
      </Field>

      <Field label="이름 *">
        <input
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          placeholder="예) 토스뱅크 마이너스"
          className="h-12 w-full rounded-xl px-4 outline-none"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-base)',
            fontWeight: 500,
          }}
        />
      </Field>

      <Field label="은행">
        <input
          value={draft.bank}
          onChange={(e) => setDraft({ ...draft, bank: e.target.value })}
          placeholder="예) 토스뱅크"
          className="h-12 w-full rounded-xl px-4 outline-none"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-base)',
            fontWeight: 500,
          }}
        />
      </Field>

      <div className="grid grid-cols-2 gap-2">
        <Field label="한도 *">
          <input
            type="number"
            inputMode="numeric"
            value={draft.limit || ''}
            onChange={(e) => setDraft({ ...draft, limit: Number(e.target.value) || 0 })}
            placeholder="0"
            className="tnum h-12 w-full rounded-xl px-4 outline-none"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 500,
            }}
          />
        </Field>
        <Field label="현재 사용액">
          <input
            type="number"
            inputMode="numeric"
            value={draft.used || ''}
            onChange={(e) => setDraft({ ...draft, used: Number(e.target.value) || 0 })}
            placeholder="0"
            className="tnum h-12 w-full rounded-xl px-4 outline-none"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 500,
            }}
          />
        </Field>
      </div>

      <Field label="연 이자율 (%)">
        <DecimalInput
          value={draft.rate}
          onChange={(n) => setDraft({ ...draft, rate: n })}
          className="tnum h-12 w-full rounded-xl px-4 outline-none"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-base)',
            fontWeight: 500,
          }}
        />
      </Field>

      <Field label="색상">
        <div className="flex flex-wrap gap-2">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setDraft({ ...draft, color: c })}
              className="tap h-9 w-9 rounded-full"
              style={{
                background: c,
                boxShadow:
                  draft.color === c ? `0 0 0 2px var(--color-card), 0 0 0 5px ${c}33` : 'none',
              }}
              aria-label={c}
            />
          ))}
        </div>
      </Field>

      {draft.used > 0 && draft.rate > 0 && (
        <div
          className="mb-3 rounded-xl px-4 py-3"
          style={{ background: 'var(--color-primary-soft)' }}
        >
          <p
            style={{
              color: 'var(--color-primary-ink)',
              fontSize: 'var(--text-xxs)',
              fontWeight: 600,
            }}
          >
            예상 월 이자
          </p>
          <Money
            value={monthlyInterest}
            sign="never"
            className="mt-1 block"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xl)', fontWeight: 700 }}
          />
        </div>
      )}

      <Field label="자동 이자 차감">
        <button
          type="button"
          onClick={() => setDraft({ ...draft, autoInterest: !draft.autoInterest })}
          className="tap flex w-full items-center justify-between rounded-xl px-4 py-3"
          style={{ background: 'var(--color-gray-100)' }}
        >
          <p
            className="text-left"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
          >
            매월 이자 자동 차감
          </p>
          <SmallSwitch on={!!draft.autoInterest} />
        </button>
      </Field>

      {draft.autoInterest && (
        <Field label="이자 납부일 (1-31)">
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={31}
            value={draft.interestDay || ''}
            onChange={(e) =>
              setDraft({
                ...draft,
                interestDay: Math.min(31, Math.max(0, Number(e.target.value) || 0)) || undefined,
              })
            }
            placeholder="예) 25"
            className="tnum h-12 w-full rounded-xl px-4 outline-none"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 500,
            }}
          />
        </Field>
      )}

      {(draft.autoInterest || askLink) && (
        <Field label="출금 계좌">
          <div className="flex gap-2 overflow-x-auto pb-1">
            {accounts.length === 0 ? (
              <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}>계좌 없음</p>
            ) : (
              accounts.map((a) => {
                const sel = draft.linkedAccountId === a.id;
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setDraft({ ...draft, linkedAccountId: a.id })}
                    className="tap shrink-0 rounded-2xl px-4 py-2 text-sm font-medium"
                    style={{
                      background: sel ? tint(a.color) : 'var(--color-gray-100)',
                      color: sel ? a.color : 'var(--color-text-2)',
                      border: `1.5px solid ${sel ? a.color : 'transparent'}`,
                    }}
                  >
                    {a.name}
                  </button>
                );
              })
            )}
          </div>
          {relink && (
            <p
              className="mt-1.5 text-xs font-semibold"
              style={{ color: 'var(--color-danger-ink)' }}
            >
              연결 계좌를 다시 골라 주세요
            </p>
          )}
        </Field>
      )}

      <div className="mt-4 flex gap-2">
        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            className="tap h-12 rounded-xl px-4"
            style={{
              background: 'var(--color-danger-soft)',
              color: 'var(--color-danger-ink)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            삭제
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
            fontWeight: 600,
          }}
        >
          취소
        </button>
        <button
          type="button"
          disabled={!valid}
          onClick={() => onSave(draft)}
          className="tap h-12 flex-1 rounded-xl"
          style={{
            background: valid ? 'var(--color-primary)' : 'var(--color-gray-200)',
            color: valid ? '#fff' : 'var(--color-text-4)',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
          }}
        >
          저장
        </button>
      </div>
    </Sheet>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-3">
      <label
        className="mb-1.5 block"
        style={{
          color: 'var(--color-text-2)',
          fontSize: 'var(--text-sm)',
          fontWeight: 500,
        }}
      >
        {label}
      </label>
      {children}
    </div>
  );
}

function SmallSwitch({ on }: { on: boolean }) {
  return (
    <span
      className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors"
      style={{ background: on ? 'var(--color-primary)' : 'var(--color-gray-300)' }}
    >
      <span
        className="absolute h-5 w-5 rounded-full bg-white shadow transition-transform"
        style={{ transform: on ? 'translateX(22px)' : 'translateX(2px)' }}
      />
    </span>
  );
}
