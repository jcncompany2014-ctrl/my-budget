'use client';

import { Banknote } from 'lucide-react';
import { useMemo, useState } from 'react';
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
import { parseLocalDay, todayKey } from '@/lib/dates';
import { fmt, fmtShort } from '@/lib/format';
import { changedFields, loanProgress, savedLoan } from '@/lib/loan-edit';
import {
  computeMonthlyPayment,
  nextLoanDue,
  paymentEvery,
  schedule,
  termsMissing,
  useLoans,
} from '@/lib/loans';
import { isOwnerLoanDebt } from '@/lib/owner-ledger';
import { loansBesideOwner } from '@/lib/receivables';
import { tint } from '@/lib/tint';
import type { Loan } from '@/lib/types';
import { useOwnerOwed } from '@/lib/use-reimburse';

const COLORS = ['#3182F6', '#00B956', '#F472B6', '#FF8A1F', '#8B5CF6', '#14B8A6'];

export default function LoansPage() {
  const toast = useToast();
  const { mode } = useMode();
  const { items, ready, add, update, remove } = useLoans();
  const { allAccounts } = useAccounts();
  // The owner's loan to the business sits in 대표에게 갚을 돈, as in the wallet.
  const owed = useOwnerOwed();
  const [editing, setEditing] = useState<Loan | null>(null);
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
  // The total the wallet's 대출 잔액 shows.
  const { listed, inOwner } = loansBesideOwner(list, owed);
  const totalDebt = listed.reduce((s, l) => s + l.remaining, 0);

  const startNew = () => {
    setEditing({
      id: 'loan-' + Date.now().toString(36),
      name: '',
      emoji: 'lucide:Landmark',
      scope: mode,
      lender: '',
      principal: 0,
      remaining: 0,
      rate: 4,
      termMonths: 60,
      startDate: todayKey(),
      // Worked out from the loan date and the term on save (savedLoan).
      dueDate: '',
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
    });
    setCreating(true);
  };

  return (
    <>
      <TopBar title={mode === 'business' ? '사업 대출' : '개인 대출'} back />

      <section className="px-5 pb-3 pt-1">
        <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}>
            총 대출 잔액
          </p>
          <Money
            value={-totalDebt}
            sign="negative"
            className="mt-1 block tracking-tight"
            style={{
              fontSize: 'var(--text-xl)',
              fontWeight: 700,
              color: 'var(--color-danger-ink)',
            }}
          />
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', marginTop: 4 }}>
            {list.length}건
            {inOwner > 0 && ` · 대표 차입금 ${fmtShort(inOwner)}원은 대표에게 갚을 돈에 있어요`}
          </p>
        </div>
      </section>

      <section className="px-5 pb-3 pt-2">
        {list.length === 0 ? (
          <EmptyState icon={Banknote} title="대출이 없어요" />
        ) : (
          <div className="space-y-2">
            {list.map((l) => {
              // An owner loan repaid past zero is no debt: 초과 상환.
              const { paid, pct, over } = loanProgress(l);
              const every = paymentEvery(l);
              const periodInterest = ((l.remaining * (l.rate / 100)) / 12) * every;
              // No rate, no term: it is repaid on 정산 with the 사업자 대여금.
              const owner = isOwnerLoanDebt(l);
              // Its 출금 계좌 is gone, or now the other ledger's: auto payment
              // waits; switched off (a move does that), it is to be chosen again.
              const gone = !owner && linkMissing(l, allAccounts);
              const waiting = gone && !!l.autoPayment;
              const noAccount =
                !owner && (gone ? !l.autoPayment : !!l.autoPayment && !l.linkedAccountId);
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
                        {!owner && termsMissing(l) && <MissingChip />}
                        {noAccount && <MissingChip label="출금 계좌 정하기" />}
                      </p>
                      <p
                        className="truncate"
                        style={{
                          color: 'var(--color-text-3)',
                          fontSize: 'var(--text-xxs)',
                        }}
                      >
                        {owner
                          ? `${l.lender || '대표'} · 정산`
                          : `${l.lender} · 연 ${l.rate}% · ${l.termMonths}개월`}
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
                          color: over > 0 ? 'var(--color-text-1)' : 'var(--color-danger-ink)',
                          fontSize: 'var(--text-lg)',
                          fontWeight: 700,
                          letterSpacing: '-0.025em',
                          lineHeight: 1.1,
                        }}
                      >
                        {over > 0 ? fmt(over) : `−${fmt(l.remaining)}`}
                      </p>
                      {over > 0 && (
                        <p
                          className="mt-0.5"
                          style={{
                            color: 'var(--color-text-3)',
                            fontSize: 'var(--text-xxs)',
                            fontWeight: 500,
                          }}
                        >
                          초과 상환
                        </p>
                      )}
                      {!owner && (
                        <p
                          className="tnum mt-0.5"
                          style={{
                            color: 'var(--color-text-3)',
                            fontSize: 'var(--text-xxs)',
                            fontWeight: 500,
                          }}
                        >
                          {every === 1 ? '월' : `${every}개월`} 이자 약{' '}
                          {fmt(Math.round(periodInterest))}원
                        </p>
                      )}
                    </div>
                  </div>
                  <div
                    className="mt-3 h-2 overflow-hidden rounded-full"
                    style={{ background: 'var(--color-gray-150)' }}
                  >
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${pct}%`,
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
                      <span style={{ color: l.color, fontWeight: 700 }}>{fmt(paid)}</span>
                      {' / '}
                      {fmt(l.principal)}원
                    </span>
                    <span style={{ color: l.color, fontWeight: 700 }}>{pct}% 상환</span>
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
          + 대출 추가
        </button>
      </section>

      {editing && (
        <LoanEditor
          loan={editing}
          isNew={creating}
          onSave={(l) => {
            const next = savedLoan(l, { creating, wasAuto: !!editing.autoPayment });
            if (creating) add(next);
            // Only what the sheet changed: an auto payment posted while it was
            // open keeps its `remaining` and `postedThrough`.
            else update(next.id, changedFields(editing, next));
            toast.show(creating ? '대출 추가 완료' : '수정 완료', 'success');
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
        title={`'${editing?.name ?? ''}' 대출을 삭제할까요?`}
        description="이미 기록된 상환 거래는 그대로 남아요."
        confirmLabel="삭제"
        danger
        onCancel={() => setDeleting(false)}
        onConfirm={() => {
          if (editing) remove(editing.id);
          toast.show('대출 삭제 완료', 'info');
          setDeleting(false);
          setEditing(null);
        }}
      />
    </>
  );
}

function LoanEditor({
  loan,
  isNew,
  onSave,
  onDelete,
  onCancel,
}: {
  loan: Loan;
  isNew: boolean;
  onSave: (l: Loan) => void;
  onDelete?: () => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(loan);
  const [openedAt] = useState(() => new Date());
  const { accounts } = useAccounts();
  // 대표 차입금: no rate, no term, no auto payment — it is repaid on 정산.
  const owner = isOwnerLoanDebt(draft);
  const computed = computeMonthlyPayment(draft.principal, draft.rate, draft.termMonths);
  const monthly = draft.monthlyPayment ?? computed;
  const every = paymentEvery(draft);
  // A fixed monthly figure only describes a plain monthly loan; with a grace
  // period or a quarterly schedule the payment is worked out per due date.
  const plain = every === 1 && !draft.graceUntil;
  // The loan as saving it would leave it — auto payment switched on starts
  // from now — so the next payment and the schedule below agree.
  const asSaved = useMemo(
    () => savedLoan(draft, { creating: isNew, wasAuto: !!loan.autoPayment, now: openedAt }),
    [draft, isNew, loan.autoPayment, openedAt],
  );
  const due = termsMissing(asSaved) ? null : nextLoanDue(asSaved);
  // Paid from an account of the loan's own ledger (`accounts`): one gone, or
  // now the other ledger's, is to be chosen again.
  const linked = accounts.some((a) => a.id === draft.linkedAccountId);
  const valid =
    draft.name.trim().length > 0 &&
    draft.principal > 0 &&
    (owner ||
      (draft.termMonths > 0 &&
        // Auto payment silently never posts without both.
        (!draft.autoPayment || (!!draft.paymentDay && linked))));

  // A stored payment that merely equals the formula keeps following it when the
  // terms change; one the user typed (an interest-only loan, a rounded bank figure) stays.
  const setTerms = (patch: Partial<Loan>) =>
    setDraft({
      ...draft,
      ...patch,
      monthlyPayment: draft.monthlyPayment === computed ? undefined : draft.monthlyPayment,
    });

  return (
    <Sheet open onClose={onCancel} keep={draft !== loan}>
      <h2
        className="mb-4 flex items-center gap-2"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xl)', fontWeight: 700 }}
      >
        {isNew ? '대출 추가' : '대출 편집'}
        {!isNew && !owner && termsMissing(draft) && <MissingChip />}
      </h2>

      <Field label="아이콘">
        <IconPicker
          set="loans"
          value={draft.emoji}
          onChange={(v) => setDraft({ ...draft, emoji: v })}
          color={draft.color}
        />
      </Field>

      <Field label="이름 *">
        <input
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          placeholder="예) 주택담보대출"
          className="h-12 w-full rounded-xl px-4 outline-none"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-base)',
            fontWeight: 500,
          }}
        />
      </Field>

      <Field label="대출 기관">
        <input
          value={draft.lender}
          onChange={(e) => setDraft({ ...draft, lender: e.target.value })}
          placeholder="예) KB국민은행"
          className="h-12 w-full rounded-xl px-4 outline-none"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-base)',
            fontWeight: 500,
          }}
        />
      </Field>

      {/* Said in so many words: only a loan marked here loses its terms when saved. */}
      {draft.scope === 'business' && (
        <button
          type="button"
          onClick={() => setDraft({ ...draft, ownerLoan: !owner })}
          className="tap mb-3 flex w-full items-center justify-between rounded-xl px-4 py-3"
          style={{ background: 'var(--color-gray-100)' }}
        >
          <span
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
          >
            대표 차입금 (대표에게 빌린 돈)
          </span>
          <SmallSwitch on={owner} />
        </button>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Field label="원금 *">
          <NumInput
            value={draft.principal}
            // 잔액 follows 원금 until it is given its own value.
            onChange={(n) =>
              setTerms({
                principal: n,
                remaining: draft.remaining === draft.principal ? n : draft.remaining,
              })
            }
          />
        </Field>
        <Field label="잔액">
          <NumInput
            value={draft.remaining}
            onChange={(n) => setDraft({ ...draft, remaining: n })}
          />
        </Field>
      </div>

      {!owner && (
        <div className="grid grid-cols-2 gap-2">
          <Field label="연 이자율 (%)">
            <NumInput value={draft.rate} onChange={(n) => setTerms({ rate: n })} step="0.01" />
          </Field>
          <Field label="기간 (개월)">
            <NumInput value={draft.termMonths} onChange={(n) => setTerms({ termMonths: n })} />
          </Field>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Field label="대출일">
          <DateInput
            value={draft.startDate}
            onChange={(v) => v && setDraft({ ...draft, startDate: v })}
          />
        </Field>
        {owner ? (
          <Field label="갚기로 한 날 (선택)">
            <DateInput value={draft.dueDate} onChange={(v) => setDraft({ ...draft, dueDate: v })} />
          </Field>
        ) : (
          <Field label="거치 종료일 (이자만)">
            <DateInput
              value={draft.graceUntil ?? ''}
              onChange={(v) => setDraft({ ...draft, graceUntil: v || undefined })}
            />
          </Field>
        )}
      </div>

      {!owner && (
        <BankTerms
          draft={draft}
          setDraft={setDraft}
          every={every}
          plain={plain}
          monthly={monthly}
          due={due}
          accounts={accounts}
          askLink={!!loan.linkedAccountId && !accounts.some((a) => a.id === loan.linkedAccountId)}
        />
      )}

      {!owner && <ScheduleTable loan={asSaved} />}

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

/** A bank loan's 납부 주기, 납부일, 상환액 and 자동 상환 — a 대표 차입금 has none of them. */
function BankTerms({
  draft,
  setDraft,
  every,
  plain,
  monthly,
  due,
  accounts,
  askLink,
}: {
  draft: Loan;
  setDraft: (l: Loan) => void;
  every: number;
  plain: boolean;
  monthly: number;
  due: ReturnType<typeof nextLoanDue>;
  accounts: ReturnType<typeof useAccounts>['accounts'];
  /** The loan came with an 출금 계좌 to choose again: the field stays while it is edited. */
  askLink: boolean;
}) {
  // The 출금 계좌 is one of this ledger's `accounts`; one set but gone, or now
  // the other ledger's (a move turns auto payment off), is to be chosen again.
  const linked = accounts.some((a) => a.id === draft.linkedAccountId);
  const relink = !!draft.linkedAccountId && !linked;
  return (
    <>
      <Field label="납부 주기">
        <div className="grid grid-cols-4 gap-2">
          {(
            [
              [1, '매월'],
              [3, '3개월'],
              [6, '6개월'],
              [12, '1년'],
            ] as const
          ).map(([n, label]) => {
            const sel = every === n;
            return (
              <button
                key={n}
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    paymentEveryMonths: n === 1 ? undefined : n,
                    paymentAnchor: n === 1 ? undefined : draft.paymentAnchor,
                  })
                }
                className="tap rounded-xl py-3"
                style={{
                  background: sel ? 'var(--color-primary)' : 'var(--color-gray-100)',
                  color: sel ? '#fff' : 'var(--color-text-2)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 600,
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      </Field>

      {every > 1 ? (
        <Field label="다음 납부일">
          <DateInput
            value={draft.paymentAnchor ?? ''}
            onChange={(v) =>
              setDraft({
                ...draft,
                paymentAnchor: v || undefined,
                // The day of the month comes with the date.
                paymentDay: v ? parseLocalDay(v).getDate() : draft.paymentDay,
              })
            }
          />
        </Field>
      ) : (
        // The schedule needs the day even when payments are not posted automatically.
        <Field label="납부일 (1-31)">
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={31}
            value={draft.paymentDay ?? ''}
            onChange={(e) =>
              setDraft({
                ...draft,
                // Empty stays empty while typing — snapping to 1 made "5" impossible to enter.
                paymentDay:
                  e.target.value === ''
                    ? undefined
                    : Math.min(31, Math.max(1, Number(e.target.value) || 1)),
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

      {plain ? (
        // Editable: 원리금균등 by default, but an interest-only loan pays just the interest.
        <Field label={draft.monthlyPayment === undefined ? '월 상환액 (원리금균등)' : '월 상환액'}>
          <NumInput
            value={monthly}
            onChange={(n) => setDraft({ ...draft, monthlyPayment: n > 0 ? n : undefined })}
          />
        </Field>
      ) : (
        due && (
          <div
            className="mb-3 flex items-baseline justify-between rounded-xl px-4 py-3"
            style={{ background: 'var(--color-gray-100)' }}
          >
            <span
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
            >
              {due.date.getMonth() + 1}월 {due.date.getDate()}일 납부
            </span>
            <span className="tnum text-right">
              <span
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-base)',
                  fontWeight: 700,
                }}
              >
                {fmt(due.interest + due.principal)}원
              </span>
              <span
                className="block"
                style={{
                  color: 'var(--color-text-3)',
                  fontSize: 'var(--text-xxs)',
                  fontWeight: 500,
                }}
              >
                이자 {fmt(due.interest)}
                {due.principal > 0 ? ` · 원금 ${fmt(due.principal)}` : ''}
              </span>
            </span>
          </div>
        )
      )}

      <Field label="자동 상환">
        <button
          type="button"
          onClick={() =>
            setDraft(
              draft.autoPayment
                ? { ...draft, autoPayment: false }
                : {
                    ...draft,
                    autoPayment: true,
                    paymentDay:
                      draft.paymentDay ?? (Number(draft.startDate.slice(8, 10)) || undefined),
                    linkedAccountId: linked
                      ? draft.linkedAccountId
                      : (
                          accounts.find((a) => a.main && a.type === 'bank') ??
                          accounts.find((a) => a.type === 'bank')
                        )?.id,
                  },
            )
          }
          className="tap flex w-full items-center justify-between rounded-xl px-4 py-3"
          style={{ background: 'var(--color-gray-100)' }}
        >
          <div className="text-left">
            <p
              style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
            >
              납부일에 자동 기록
            </p>
          </div>
          <SmallSwitch on={!!draft.autoPayment} />
        </button>
      </Field>

      {(draft.autoPayment || askLink) && (
        <>
          <Field label="출금 계좌">
            <div className="flex gap-2 overflow-x-auto pb-1">
              {accounts.length === 0 ? (
                <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}>
                  계좌 없음
                </p>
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
        </>
      )}
    </>
  );
}

/**
 * 조건 미입력: rate 0 or no payment day — the schedule and the wallet's
 * figures are not worked out. Also says what else a loan is waiting for.
 */
function MissingChip({ label = '조건 미입력' }: { label?: string }) {
  return (
    <span
      className="shrink-0 rounded-full px-2 py-0.5"
      style={{
        background: 'var(--color-gray-100)',
        color: 'var(--color-text-2)',
        fontSize: 'var(--text-xxs)',
        fontWeight: 700,
      }}
    >
      {label}
    </span>
  );
}

const SHOWN = 12;
const shortDate = (d: Date) =>
  `${String(d.getFullYear()).slice(2)}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;

/** 상환 일정 from the terms as edited: 날짜 · 이자 · 원금 · 잔액, the first 12 and then all. */
function ScheduleTable({ loan }: { loan: Loan }) {
  const [all, setAll] = useState(false);
  const missing = termsMissing(loan);
  const rows = useMemo(() => (missing ? [] : schedule(loan)), [loan, missing]);
  if (missing || rows.length === 0) return null;
  const ends = rows[rows.length - 1].balance <= 0;
  const interest = rows.reduce((s, r) => s + r.interest, 0);
  const shown = all ? rows : rows.slice(0, SHOWN);
  const cell = 'tnum text-right';
  return (
    <div className="mb-3">
      <div className="mb-1.5 flex items-baseline justify-between">
        <span style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>
          상환 일정
        </span>
        <span
          className="tnum"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 500 }}
        >
          {ends ? `${rows.length}회 · 이자 ${fmt(interest)}원` : '완납 —'}
        </span>
      </div>
      <div className="rounded-xl px-3 py-2" style={{ background: 'var(--color-gray-100)' }}>
        <div
          className="grid grid-cols-[auto_1fr_1fr_1fr] gap-x-3 pb-1.5"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 600 }}
        >
          <span>날짜</span>
          <span className="text-right">이자</span>
          <span className="text-right">원금</span>
          <span className="text-right">잔액</span>
        </div>
        {shown.map((r) => (
          <div
            key={r.date.getTime()}
            className="grid grid-cols-[auto_1fr_1fr_1fr] gap-x-3 py-1"
            style={{
              borderTop: '1px solid var(--color-divider)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-xs)',
              fontWeight: 500,
            }}
          >
            <span className="tnum" style={{ color: 'var(--color-text-2)' }}>
              {shortDate(r.date)}
            </span>
            <span className={cell}>{fmt(r.interest)}</span>
            <span className={cell}>{fmt(r.principal)}</span>
            <span className={cell}>{fmt(r.balance)}</span>
          </div>
        ))}
      </div>
      {rows.length > SHOWN && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="tap mt-1.5 w-full rounded-xl py-2.5"
          style={{ color: 'var(--color-primary-ink)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
        >
          {all ? '접기' : `전체 ${rows.length}회`}
        </button>
      )}
    </div>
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

function DateInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input
      type="date"
      value={/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ''}
      onChange={(e) => onChange(e.target.value)}
      className="tnum h-12 w-full min-w-0 rounded-xl px-3 outline-none"
      style={{
        background: 'var(--color-gray-100)',
        color: 'var(--color-text-1)',
        fontSize: 'var(--text-sm)',
        fontWeight: 500,
      }}
    />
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

function NumInput({
  value,
  onChange,
  step,
}: {
  value: number;
  onChange: (n: number) => void;
  step?: string;
}) {
  // step like "0.01" or "0.1" → use DecimalInput which handles trailing-dot UX
  const decimal = !!step && step.includes('.');
  if (decimal) {
    return (
      <DecimalInput
        value={value}
        onChange={onChange}
        className="tnum h-12 w-full rounded-xl px-4 outline-none"
        style={{
          background: 'var(--color-gray-100)',
          color: 'var(--color-text-1)',
          fontSize: 'var(--text-base)',
          fontWeight: 500,
        }}
      />
    );
  }
  return (
    <input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      value={value || ''}
      onChange={(e) => {
        const raw = e.target.value.replace(/[^0-9]/g, '');
        onChange(Number(raw) || 0);
      }}
      placeholder="0"
      className="tnum h-12 w-full rounded-xl px-4 outline-none"
      style={{
        background: 'var(--color-gray-100)',
        color: 'var(--color-text-1)',
        fontSize: 'var(--text-base)',
        fontWeight: 500,
      }}
    />
  );
}
