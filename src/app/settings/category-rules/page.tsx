'use client';

import { X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import { useMode } from '@/components/ModeProvider';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import { CATEGORIES, expenseCategoriesByScope, incomeCategoriesByScope } from '@/lib/categories';
import {
  CATEGORY_RULES_KEY,
  type CategoryRule,
  rulesFor,
  useCategoryRules,
  withRule,
} from '@/lib/category-rules';
import { useCustomCategories } from '@/lib/customCategories';
import { readStorageValue } from '@/lib/store-factory';
import type { Category } from '@/lib/types';

const inputStyle = {
  background: 'var(--color-gray-100)',
  color: 'var(--color-text-1)',
  fontSize: 'var(--text-sm)',
  fontWeight: 600,
} as const;

/**
 * 자동 분류 규칙 of the current ledger. A rule finds its words in a merchant
 * name (포함) or names the whole merchant (이름 전체 — what "이 소비처 전부"
 * makes); the whole-name rule wins when both fit.
 */
export default function CategoryRulesPage() {
  const router = useRouter();
  const toast = useToast();
  const { mode } = useMode();
  const { items, ready, set, update } = useCategoryRules();
  const { items: custom } = useCustomCategories();

  const cats = useMemo(
    () => [...expenseCategoriesByScope(mode), ...incomeCategoriesByScope(mode)],
    [mode],
  );
  const list = useMemo(() => rulesFor(items, mode), [items, mode]);
  const [matchInput, setMatchInput] = useState('');
  const [pickedCat, setPickedCat] = useState('');
  const [exact, setExact] = useState(false);
  const cat = cats.some((c) => c.id === pickedCat) ? pickedCat : (cats[0]?.id ?? '');

  if (!ready) return null;

  /** Puts removed rules back where they were, leaving out `drop`. */
  const restore = (removed: { rule: CategoryRule; index: number }[], drop?: string) => {
    const raw = readStorageValue<unknown>(CATEGORY_RULES_KEY, []);
    const next = (Array.isArray(raw) ? (raw as CategoryRule[]) : []).filter(
      (r) => r && r.id !== drop,
    );
    for (const { rule, index } of removed) {
      if (next.some((r) => r.id === rule.id)) continue;
      next.splice(Math.min(index, next.length), 0, rule);
    }
    set(next);
  };

  const handleAdd = () => {
    const match = matchInput.trim();
    if (!match || !cat) return;
    const rule: CategoryRule = {
      id: `rule-${Date.now().toString(36)}`,
      match,
      cat,
      scope: mode,
      ...(exact ? { exact: true } : {}),
    };
    const next = withRule(items, rule);
    // A rule for the same words in this ledger is replaced; undo brings it back.
    const replaced = items
      .map((r, index) => ({ rule: r, index }))
      .filter(({ rule: r }) => !next.includes(r));
    set(next);
    setMatchInput('');
    toast.show('규칙을 넣었어요', {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => restore(replaced, rule.id) },
    });
  };

  const handleDelete = (r: CategoryRule) => {
    const index = items.findIndex((x) => x?.id === r.id);
    set(items.filter((x) => x?.id !== r.id));
    toast.show(`'${r.match}' 규칙을 지웠어요`, {
      variant: 'info',
      action: { label: '되돌리기', onClick: () => restore([{ rule: r, index }]) },
    });
  };

  const nameOf = (id: string) =>
    CATEGORIES[id]?.name ?? custom.find((c) => c.id === id)?.name ?? '알 수 없음';

  return (
    <>
      <TopBar
        title="자동 분류 규칙"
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

      <section className="px-5 pb-3 pt-1">
        <div className="space-y-2 rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
          <input
            value={matchInput}
            onChange={(e) => setMatchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleAdd();
            }}
            placeholder={mode === 'business' ? '거래처·소비처 이름' : '소비처 이름'}
            className="h-11 w-full rounded-xl px-3.5 outline-none"
            style={inputStyle}
          />
          <div className="flex gap-2">
            <select
              value={cat}
              onChange={(e) => setPickedCat(e.target.value)}
              className="h-11 min-w-0 flex-1 rounded-xl px-3 outline-none"
              style={inputStyle}
            >
              {cats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <MatchToggle exact={exact} onToggle={() => setExact((v) => !v)} tall />
          </div>
          <button
            type="button"
            onClick={handleAdd}
            disabled={!matchInput.trim()}
            className="tap h-11 w-full rounded-xl"
            style={{
              background: matchInput.trim() ? 'var(--color-primary)' : 'var(--color-gray-200)',
              color: matchInput.trim() ? '#fff' : 'var(--color-text-4)',
              fontSize: 'var(--text-sm)',
              fontWeight: 700,
            }}
          >
            규칙 넣기
          </button>
        </div>
      </section>

      <section className="px-5 pb-10 pt-1">
        <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
          {list.length === 0 ? (
            <p
              className="px-4 py-4"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
            >
              규칙 없음
            </p>
          ) : (
            list.map((r, i) => (
              <RuleRow
                key={r.id}
                rule={r}
                cats={cats}
                currentName={nameOf(r.cat)}
                first={i === 0}
                onMatch={(match) => update(r.id, { match })}
                onCat={(c) => update(r.id, { cat: c, scope: mode })}
                onExact={() => update(r.id, { exact: !r.exact || undefined })}
                onDelete={() => handleDelete(r)}
              />
            ))
          )}
        </div>
      </section>
    </>
  );
}

function MatchToggle({
  exact,
  onToggle,
  tall,
}: {
  exact: boolean;
  onToggle: () => void;
  tall?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`tap shrink-0 rounded-xl px-3 ${tall ? 'h-11' : 'h-8'}`}
      style={{
        background: exact ? 'var(--color-text-1)' : 'var(--color-gray-100)',
        color: exact ? 'var(--color-card)' : 'var(--color-text-2)',
        fontSize: 'var(--text-xs)',
        fontWeight: 700,
      }}
      aria-pressed={exact}
    >
      {exact ? '이름 전체' : '포함'}
    </button>
  );
}

function RuleRow({
  rule,
  cats,
  currentName,
  first,
  onMatch,
  onCat,
  onExact,
  onDelete,
}: {
  rule: CategoryRule;
  cats: Category[];
  currentName: string;
  first: boolean;
  onMatch: (match: string) => void;
  onCat: (cat: string) => void;
  onExact: () => void;
  onDelete: () => void;
}) {
  // Typed into locally and saved when the field is left: one write per edit, not per key.
  const [draft, setDraft] = useState(rule.match);
  useEffect(() => setDraft(rule.match), [rule.match]);
  const commit = () => {
    const next = draft.trim();
    if (!next) setDraft(rule.match);
    else if (next !== rule.match) onMatch(next);
  };
  const known = cats.some((c) => c.id === rule.cat);

  return (
    <div
      className="flex items-start gap-3 px-4 py-3"
      style={{ borderTop: first ? 'none' : '1px solid var(--color-divider)' }}
    >
      <CategoryIcon catId={rule.cat} size={32} style={{ marginTop: 2 }} />
      <div className="min-w-0 flex-1 space-y-1.5">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          className="h-8 w-full rounded-lg px-2.5 outline-none"
          style={inputStyle}
          aria-label="소비처"
        />
        <div className="flex items-center gap-1.5">
          <MatchToggle exact={!!rule.exact} onToggle={onExact} />
          <select
            value={rule.cat}
            onChange={(e) => onCat(e.target.value)}
            className="h-8 min-w-0 flex-1 rounded-lg px-2 outline-none"
            style={inputStyle}
            aria-label="카테고리"
          >
            {!known && <option value={rule.cat}>{currentName}</option>}
            {cats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <button
        type="button"
        onClick={onDelete}
        className="tap flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
        style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-3)' }}
        aria-label="규칙 지우기"
      >
        <X size={15} strokeWidth={2.4} />
      </button>
    </div>
  );
}
