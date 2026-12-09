'use client';

import { Copy } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import Sheet from '@/components/ui/Sheet';
import { haptics } from '@/lib/haptics';
import {
  normalizePrinciples,
  type Principles,
  principlesMarkdown,
  readPrinciples,
  usePrinciples,
} from '@/lib/principles';

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const DAYS = Array.from({ length: 28 }, (_, i) => i + 1);

/** 3,700,000 → "370" · 10,000,000 → "1,000" · 0 → "" */
const manwon = (won: number) =>
  won > 0 ? (won / 10_000).toLocaleString('ko-KR', { maximumFractionDigits: 2 }) : '';

export default function PrinciplesPage() {
  const router = useRouter();
  const toast = useToast();
  const { value: p, set } = usePrinciples();
  const [dayOpen, setDayOpen] = useState(false);

  /** One write of the whole set, over what is stored now; normalised (a target under its floor is lifted). */
  const change = (patch: (cur: Principles) => Principles, undo = true) => {
    const prev = readPrinciples();
    set(normalizePrinciples(patch(prev)));
    if (undo) {
      toast.show('저장했어요', { action: { label: '되돌리기', onClick: () => set(prev) } });
    }
  };

  const toggleMonth = (m: number) => {
    const has = p.reviewMonths.includes(m);
    // At least one month stays: an empty list would fall back to the defaults.
    if (has && p.reviewMonths.length === 1) {
      haptics.warn();
      return;
    }
    haptics.light();
    change(
      (cur) => ({
        ...cur,
        reviewMonths: has ? cur.reviewMonths.filter((x) => x !== m) : [...cur.reviewMonths, m],
      }),
      false,
    );
  };

  const copy = async () => {
    try {
      // What is stored now — a field left by this very tap has just been saved.
      await navigator.clipboard.writeText(principlesMarkdown(readPrinciples()));
      toast.show('복사했어요', 'success');
    } catch {
      toast.show('복사하지 못했어요', 'error');
    }
  };

  return (
    <>
      <TopBar
        title="내 돈 원칙"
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

      <Group title="돈">
        <Line label="비상금">
          <CountInput
            value={p.emergency.floor}
            max={36}
            label="비상금 최소 개월"
            onCommit={(floor) =>
              change((cur) => ({ ...cur, emergency: { ...cur.emergency, floor } }))
            }
          />
          <Unit>~</Unit>
          <CountInput
            value={p.emergency.target}
            max={36}
            label="비상금 목표 개월"
            onCommit={(target) =>
              change((cur) => ({ ...cur, emergency: { ...cur.emergency, target } }))
            }
          />
          <Unit>개월</Unit>
        </Line>
        <Line label="투자 계좌 목표">
          <ManwonInput
            won={p.investTarget}
            label="투자 계좌 목표"
            onCommit={(investTarget) => change((cur) => ({ ...cur, investTarget }))}
          />
          <Unit>만원</Unit>
        </Line>
        <Line label="개인 지출 상한">
          <ManwonInput
            won={p.spendCap}
            label="개인 지출 상한"
            none="없음"
            onCommit={(spendCap) => change((cur) => ({ ...cur, spendCap }))}
          />
          <Unit>만원/월</Unit>
        </Line>
        <Line label="큰 지출 · 개인">
          <ManwonInput
            won={p.bigSpend.personal}
            label="큰 지출 개인 기준"
            onCommit={(personal) =>
              change((cur) => ({ ...cur, bigSpend: { ...cur.bigSpend, personal } }))
            }
          />
          <Unit>만원 이상</Unit>
        </Line>
        <Line label="큰 지출 · 사업">
          <ManwonInput
            won={p.bigSpend.business}
            label="큰 지출 사업 기준"
            onCommit={(business) =>
              change((cur) => ({ ...cur, bigSpend: { ...cur.bigSpend, business } }))
            }
          />
          <Unit>만원 이상</Unit>
        </Line>
        <Line label="사업 여유비">
          <ManwonInput
            won={p.bizBuffer}
            label="사업 여유비"
            onCommit={(bizBuffer) => change((cur) => ({ ...cur, bizBuffer }))}
          />
          <Unit>만원</Unit>
        </Line>
        <Line label="최소 인건비" last>
          <ManwonInput
            won={p.minSalary}
            label="최소 인건비"
            none="없음"
            onCommit={(minSalary) => change((cur) => ({ ...cur, minSalary }))}
          />
          <Unit>만원/월</Unit>
        </Line>
      </Group>

      <Group title="점검">
        <div className="px-4 py-3" style={{ borderBottom: '1px solid var(--color-divider)' }}>
          <p className="mb-2.5 text-[15px] font-semibold" style={{ color: 'var(--color-text-1)' }}>
            보험·세금·고정비
          </p>
          <div className="grid grid-cols-6 gap-1.5">
            {MONTHS.map((m) => {
              const on = p.reviewMonths.includes(m);
              return (
                <button
                  key={m}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleMonth(m)}
                  className="tap tnum h-9 rounded-lg"
                  style={{
                    background: on ? 'var(--color-primary)' : 'var(--color-gray-100)',
                    color: on ? '#fff' : 'var(--color-text-2)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 700,
                  }}
                >
                  {m}월
                </button>
              );
            })}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setDayOpen(true)}
          className="tap flex w-full items-center justify-between px-4 py-3.5 text-left"
        >
          <span className="text-[15px] font-semibold" style={{ color: 'var(--color-text-1)' }}>
            돈 점검
          </span>
          <span
            className="tnum"
            style={{ color: 'var(--color-primary)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
          >
            매달 {p.checkDay}일
          </span>
        </button>
      </Group>

      <section className="px-5 pb-8 pt-4">
        <button
          type="button"
          onClick={() => void copy()}
          className="tap flex h-12 w-full items-center justify-center gap-2 rounded-2xl"
          style={{
            background: 'var(--color-card)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-sm)',
            fontWeight: 700,
          }}
        >
          <Copy size={16} strokeWidth={2.4} aria-hidden />
          원칙 복사
        </button>
      </section>

      <Sheet open={dayOpen} onClose={() => setDayOpen(false)} title="돈 점검 날">
        <div className="grid grid-cols-7 gap-1.5 pb-2">
          {DAYS.map((d) => {
            const on = d === p.checkDay;
            return (
              <button
                key={d}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  haptics.light();
                  setDayOpen(false);
                  if (!on) change((cur) => ({ ...cur, checkDay: d }), false);
                }}
                className="tap tnum h-11 rounded-xl"
                style={{
                  background: on ? 'var(--color-primary)' : 'var(--color-gray-100)',
                  color: on ? '#fff' : 'var(--color-text-1)',
                  fontSize: 'var(--text-base)',
                  fontWeight: 700,
                }}
              >
                {d}
              </button>
            );
          })}
        </div>
      </Sheet>
    </>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="px-5 pb-2 pt-4">
      <h2
        className="mb-2 text-xs font-bold uppercase tracking-wider"
        style={{ color: 'var(--color-text-3)' }}
      >
        {title}
      </h2>
      <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
        {children}
      </div>
    </section>
  );
}

function Line({
  label,
  last,
  children,
}: {
  label: string;
  last?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className="flex items-center gap-2 px-4 py-2.5"
      style={{ borderBottom: last ? 'none' : '1px solid var(--color-divider)' }}
    >
      <span
        className="min-w-0 flex-1 truncate text-[15px] font-semibold"
        style={{ color: 'var(--color-text-1)' }}
      >
        {label}
      </span>
      {children}
    </div>
  );
}

function Unit({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="shrink-0"
      style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
    >
      {children}
    </span>
  );
}

const inputStyle = {
  background: 'var(--color-gray-100)',
  color: 'var(--color-text-1)',
  fontSize: 'var(--text-base)',
  fontWeight: 600,
} as const;

/** Text kept while typing; saved when the field is left, only if it was changed. */
function useDraft(shown: string) {
  const [draft, setDraft] = useState(shown);
  useEffect(() => {
    setDraft(shown);
  }, [shown]);
  return [draft, setDraft] as const;
}

/** An amount typed in 만원 and stored in won. Empty is 0 (`none` says what 0 means). */
function ManwonInput({
  won,
  label,
  none,
  onCommit,
}: {
  won: number;
  label: string;
  none?: string;
  onCommit: (won: number) => void;
}) {
  const shown = manwon(won);
  const [draft, setDraft] = useDraft(shown);
  const commit = () => {
    if (draft === shown) return;
    const text = draft.replace(/[,\s]/g, '');
    const v = text === '' ? 0 : Number(text);
    if (!Number.isFinite(v) || v < 0) {
      setDraft(shown);
      return;
    }
    const next = Math.round(v * 10_000);
    if (next === won) setDraft(shown);
    else onCommit(next);
  };
  return (
    <input
      aria-label={label}
      value={draft}
      inputMode="decimal"
      enterKeyHint="done"
      placeholder={none ?? '0'}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
      className="tnum h-9 w-24 shrink-0 rounded-lg px-2.5 text-right outline-none"
      style={inputStyle}
    />
  );
}

/** A whole number of months (0–max). */
function CountInput({
  value,
  max,
  label,
  onCommit,
}: {
  value: number;
  max: number;
  label: string;
  onCommit: (n: number) => void;
}) {
  const shown = String(value);
  const [draft, setDraft] = useDraft(shown);
  const commit = () => {
    if (draft === shown) return;
    const v = Number(draft.trim());
    if (draft.trim() === '' || !Number.isInteger(v) || v < 0 || v > max) {
      setDraft(shown);
      return;
    }
    if (v === value) setDraft(shown);
    else onCommit(v);
  };
  return (
    <input
      aria-label={label}
      value={draft}
      inputMode="numeric"
      enterKeyHint="done"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
      className="tnum h-9 w-12 shrink-0 rounded-lg px-2 text-center outline-none"
      style={inputStyle}
    />
  );
}
