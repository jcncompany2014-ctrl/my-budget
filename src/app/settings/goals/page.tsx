'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { useMode } from '@/components/ModeProvider';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import { IconDisplay, IconPicker } from '@/components/ui/IconPicker';
import Sheet from '@/components/ui/Sheet';
import { useAllAccounts } from '@/lib/accounts';
import { fmt, fmtShort } from '@/lib/format';
import { goalDueText, isGoalAccount, useGoalProgress, useGoals } from '@/lib/goals';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue } from '@/lib/store-factory';
import type { Account, SavingsGoal, Scope } from '@/lib/types';

// New goals take the next of these in turn; there is no colour to pick.
const COLORS = ['#00B956', '#3182F6', '#8B5CF6', '#FF8A1F', '#14B8A6', '#F472B6'];

/** An overdrawn account can take a goal below zero — fmt alone drops the sign. */
const signed = (n: number) => `${n < 0 ? '−' : ''}${fmt(n)}`;

export default function GoalsSettingsPage() {
  const router = useRouter();
  const toast = useToast();
  const { mode } = useMode();
  const { goals, ready, add, upsert, remove, set } = useGoals();
  const [editing, setEditing] = useState<{ goal: SavingsGoal; isNew: boolean } | null>(null);

  if (!ready) return null;

  const startNew = () =>
    setEditing({
      goal: {
        id: `g-${Date.now().toString(36)}`,
        name: '',
        emoji: 'lucide:Target',
        target: 0,
        current: 0,
        due: '',
        color: COLORS[goals.length % COLORS.length],
        scope: mode,
      },
      isNew: true,
    });

  const handleSave = (g: SavingsGoal, before: SavingsGoal, isNew: boolean) => {
    setEditing(null);
    if (isNew) {
      add(g);
      toast.show('목표를 만들었어요', {
        variant: 'success',
        action: { label: '되돌리기', onClick: () => remove(g.id) },
      });
    } else {
      upsert(g);
      toast.show('목표를 바꿨어요', {
        variant: 'success',
        action: { label: '되돌리기', onClick: () => upsert(before) },
      });
    }
  };

  const storedGoals = (): SavingsGoal[] => {
    const raw = readStorageValue<unknown>(KEYS.goals, []);
    return Array.isArray(raw) ? [...(raw as SavingsGoal[])] : [];
  };

  const handleDelete = (g: SavingsGoal) => {
    setEditing(null);
    const index = storedGoals().findIndex((x) => x?.id === g.id);
    remove(g.id);
    toast.show(`'${g.name}' 목표를 지웠어요`, {
      variant: 'info',
      action: {
        label: '되돌리기',
        onClick: () => {
          const next = storedGoals();
          if (next.some((x) => x?.id === g.id)) return;
          next.splice(index < 0 ? next.length : Math.min(index, next.length), 0, g);
          set(next);
        },
      },
    });
  };

  return (
    <>
      <TopBar
        title="목표 관리"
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

      {goals.length > 0 && (
        <section className="px-5 pb-3 pt-1">
          <GoalRows
            goals={goals}
            scope={mode}
            onOpen={(g) => setEditing({ goal: g, isNew: false })}
          />
        </section>
      )}

      <section className="px-5 pb-10 pt-1">
        <button
          type="button"
          onClick={startNew}
          className="tap w-full rounded-2xl border-2 border-dashed py-4"
          style={{
            borderColor: 'var(--color-gray-300)',
            color: 'var(--color-text-2)',
            fontSize: 'var(--text-sm)',
            fontWeight: 700,
          }}
        >
          + 목표 추가
        </button>
      </section>

      {editing && (
        <GoalEditor
          goal={editing.goal}
          isNew={editing.isNew}
          scope={mode}
          onSave={(g) => handleSave(g, editing.goal, editing.isNew)}
          onDelete={editing.isNew ? undefined : () => handleDelete(editing.goal)}
          onCancel={() => setEditing(null)}
        />
      )}
    </>
  );
}

/** The list, apart from the page so live quotes redraw only it. */
function GoalRows({
  goals,
  scope,
  onOpen,
}: {
  goals: SavingsGoal[];
  scope: Scope;
  onOpen: (g: SavingsGoal) => void;
}) {
  const { progress } = useGoalProgress(goals, scope);
  return (
    <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
      {goals.map((g, i) => {
        const p = progress.get(g.id);
        if (!p) return null;
        const due = goalDueText(p);
        const color = g.color || 'var(--color-primary)';
        return (
          <button
            key={g.id}
            type="button"
            onClick={() => onOpen(g)}
            className="tap flex w-full items-center gap-3 px-4 py-3 text-left"
            style={{ borderTop: i > 0 ? '1px solid var(--color-divider)' : 'none' }}
          >
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
              style={{ background: g.color ? `${g.color}1f` : 'var(--color-primary-soft)' }}
            >
              <IconDisplay value={g.emoji} size={18} color={color} />
            </div>
            <div className="min-w-0 flex-1">
              <p
                className="truncate"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 700,
                }}
              >
                {g.name}
              </p>
              <p
                className="tnum truncate"
                style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
              >
                {signed(p.current)} / {p.target === null ? '—' : `${fmt(p.target)}원`} · {due.text}
              </p>
            </div>
            <p
              className="tnum shrink-0"
              style={{
                color: p.pct === null ? 'var(--color-text-3)' : color,
                fontSize: 'var(--text-base)',
                fontWeight: 800,
              }}
            >
              {p.pct === null ? '—' : `${p.pct}%`}
            </p>
          </button>
        );
      })}
    </div>
  );
}

const fieldLabel = {
  color: 'var(--color-text-2)',
  fontSize: 'var(--text-sm)',
  fontWeight: 600,
} as const;

const inputStyle = {
  background: 'var(--color-gray-100)',
  color: 'var(--color-text-1)',
  fontSize: 'var(--text-base)',
  fontWeight: 500,
} as const;

function Chip({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="tap rounded-full px-3 py-1.5"
      style={{
        background: selected ? 'var(--color-text-1)' : 'var(--color-gray-100)',
        color: selected ? 'var(--color-card)' : 'var(--color-text-2)',
        fontSize: 'var(--text-xs)',
        fontWeight: 700,
      }}
      aria-pressed={selected}
    >
      {children}
    </button>
  );
}

function GoalEditor({
  goal,
  isNew,
  scope,
  onSave,
  onDelete,
  onCancel,
}: {
  goal: SavingsGoal;
  isNew: boolean;
  scope: Scope;
  onSave: (g: SavingsGoal) => void;
  onDelete?: () => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(goal);
  const { accounts } = useAllAccounts();
  const choices = useMemo(
    () => accounts.filter((a) => a.scope === scope && isGoalAccount(a)),
    [accounts, scope],
  );
  const months = draft.kind === 'months';
  const linked = draft.accountIds ?? [];
  const valid =
    draft.name.trim().length > 0 && (months ? (draft.targetMonths ?? 0) > 0 : draft.target > 0);

  const toggleAccount = (a: Account) => {
    const next = linked.includes(a.id) ? linked.filter((id) => id !== a.id) : [...linked, a.id];
    setDraft({ ...draft, accountIds: next.length > 0 ? next : undefined });
  };

  return (
    <Sheet open onClose={onCancel} keep={draft !== goal}>
      <h2
        className="mb-4"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}
      >
        {isNew ? '새 목표' : '목표 편집'}
      </h2>

      <div className="mb-3">
        <p className="mb-1.5" style={fieldLabel}>
          아이콘
        </p>
        <IconPicker
          set="goals"
          value={draft.emoji}
          onChange={(v) => setDraft({ ...draft, emoji: v })}
          color={draft.color}
        />
      </div>

      <div className="mb-3">
        <p className="mb-1.5" style={fieldLabel}>
          이름
        </p>
        <input
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          placeholder="예) 비상금"
          className="h-12 w-full rounded-xl px-4 outline-none"
          style={inputStyle}
        />
      </div>

      <div className="mb-3">
        <div className="mb-1.5 flex items-center justify-between">
          <p style={fieldLabel}>목표</p>
          <div
            className="flex rounded-full p-[3px]"
            style={{ background: 'var(--color-gray-100)' }}
          >
            {(
              [
                ['amount', '금액'],
                ['months', '지출 N개월치'],
              ] as const
            ).map(([k, label]) => {
              const sel = (k === 'months') === months;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setDraft({ ...draft, kind: k })}
                  className="tap rounded-full px-3 py-1"
                  style={{
                    background: sel ? 'var(--color-card)' : 'transparent',
                    color: sel ? 'var(--color-text-1)' : 'var(--color-text-3)',
                    fontSize: 'var(--text-xs)',
                    fontWeight: 700,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
        {months ? (
          <div className="flex items-center gap-2">
            <input
              type="number"
              inputMode="numeric"
              value={draft.targetMonths || ''}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  targetMonths: Math.min(36, Math.max(0, Math.round(Number(e.target.value) || 0))),
                })
              }
              placeholder="6"
              className="tnum h-12 w-24 rounded-xl px-4 outline-none"
              style={inputStyle}
            />
            <span style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)' }}>
              개월치 지출
            </span>
          </div>
        ) : (
          <input
            type="number"
            inputMode="numeric"
            value={draft.target || ''}
            onChange={(e) =>
              setDraft({ ...draft, target: Math.max(0, Number(e.target.value) || 0) })
            }
            placeholder="0"
            className="tnum h-12 w-full rounded-xl px-4 outline-none"
            style={inputStyle}
          />
        )}
      </div>

      <div className="mb-3">
        <p className="mb-1.5" style={fieldLabel}>
          연결 계좌
        </p>
        <div className="flex flex-wrap gap-1.5">
          <Chip
            selected={linked.length === 0}
            onClick={() => setDraft({ ...draft, accountIds: undefined })}
          >
            직접 입력
          </Chip>
          {choices.map((a) => (
            <Chip key={a.id} selected={linked.includes(a.id)} onClick={() => toggleAccount(a)}>
              {a.name}
            </Chip>
          ))}
        </div>
        {linked.length === 0 && (
          <input
            type="number"
            inputMode="numeric"
            value={draft.current || ''}
            onChange={(e) =>
              setDraft({ ...draft, current: Math.max(0, Number(e.target.value) || 0) })
            }
            placeholder="지금 모인 돈"
            className="tnum mt-2 h-12 w-full rounded-xl px-4 outline-none"
            style={inputStyle}
          />
        )}
      </div>

      <div className="mb-3">
        <p className="mb-1.5" style={fieldLabel}>
          기한
        </p>
        <div className="flex items-center gap-2">
          <input
            type="date"
            value={draft.due ?? ''}
            onChange={(e) => setDraft({ ...draft, due: e.target.value })}
            className="h-12 min-w-0 flex-1 rounded-xl px-4 outline-none"
            style={{
              ...inputStyle,
              color: draft.due ? 'var(--color-text-1)' : 'var(--color-text-3)',
            }}
          />
          <Chip selected={!draft.due} onClick={() => setDraft({ ...draft, due: '' })}>
            없음
          </Chip>
        </div>
      </div>

      <EditorFooter
        draft={draft}
        scope={scope}
        valid={valid}
        onSave={onSave}
        onDelete={onDelete}
        onCancel={onCancel}
      />
    </Sheet>
  );
}

/**
 * What the goal would show, live (linked accounts' value now, the target in
 * won), and the buttons. Apart from the form so a quote tick redraws only this.
 * An N-months goal also keeps today's won target in `target` for screens that
 * read only that.
 */
function EditorFooter({
  draft,
  scope,
  valid,
  onSave,
  onDelete,
  onCancel,
}: {
  draft: SavingsGoal;
  scope: Scope;
  valid: boolean;
  onSave: (g: SavingsGoal) => void;
  onDelete?: () => void;
  onCancel: () => void;
}) {
  const goals = useMemo(() => [draft], [draft]);
  const { progress, monthlySpend } = useGoalProgress(goals, scope);
  const p = progress.get(draft.id);
  const months = draft.kind === 'months';

  const save = () => {
    const g: SavingsGoal = { ...draft, name: draft.name.trim() };
    if (g.kind === 'months' && p?.target != null) g.target = p.target;
    onSave(g);
  };

  return (
    <>
      {p && (
        <div className="rounded-xl px-3.5 py-2.5" style={{ background: 'var(--color-gray-50)' }}>
          <p
            className="tnum"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
          >
            지금 {signed(p.current)}원 / {p.target === null ? '—' : `${fmt(p.target)}원`}
            {p.pct !== null && <span style={{ color: 'var(--color-text-3)' }}> · {p.pct}%</span>}
          </p>
          <p
            className="tnum mt-0.5"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
          >
            {months
              ? monthlySpend !== null && monthlySpend > 0
                ? `월 평균 지출 ${fmtShort(monthlySpend)}원 기준`
                : '월 지출 기록이 부족해 금액은 —'
              : goalDueText(p).text}
          </p>
        </div>
      )}

      <div className="mt-4 flex gap-2">
        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            className="tap h-12 rounded-xl px-4"
            style={{
              background: 'var(--color-danger-soft)',
              color: 'var(--color-danger)',
              fontSize: 'var(--text-sm)',
              fontWeight: 700,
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
            fontWeight: 700,
          }}
        >
          취소
        </button>
        <button
          type="button"
          disabled={!valid}
          onClick={save}
          className="tap h-12 flex-1 rounded-xl"
          style={{
            background: valid ? 'var(--color-primary)' : 'var(--color-gray-200)',
            color: valid ? '#fff' : 'var(--color-text-4)',
            fontSize: 'var(--text-sm)',
            fontWeight: 700,
          }}
        >
          저장
        </button>
      </div>
    </>
  );
}
