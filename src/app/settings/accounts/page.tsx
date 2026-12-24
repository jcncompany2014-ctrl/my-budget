'use client';

import {
  Banknote,
  CreditCard,
  HandCoins,
  Landmark,
  type LucideIcon,
  Plus,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import BankIcon from '@/components/icons/BankIcon';
import CardIcon from '@/components/icons/CardIcon';
import { useMode } from '@/components/ModeProvider';
import { SkeletonList } from '@/components/Skeleton';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import EmptyState from '@/components/ui/EmptyState';
import Sheet from '@/components/ui/Sheet';
import WonInput from '@/components/ui/WonInput';
import { isLocked, offersTarget } from '@/lib/account-kinds';
import {
  addLentAccount,
  canLendFrom,
  confirmedDays,
  moveAccountToLedger,
} from '@/lib/account-move';
import { billingLinkMissing, linksTo, takeAccountToEdit, useAccounts } from '@/lib/accounts';
import { editedFields, savedAccount } from '@/lib/balance-check';
import { defaultCycleStart } from '@/lib/card-billing';
import { namesIssuer } from '@/lib/card-notification';
import { useCreditLines } from '@/lib/credit-lines';
import { parseLocalDay, todayKey } from '@/lib/dates';
import { fmt } from '@/lib/format';
import { cardLabel } from '@/lib/inbox-import';
import { INSTITUTIONS, type Institution } from '@/lib/institutions';
import { useInvestments } from '@/lib/investments';
import { useLoans } from '@/lib/loans';
import { isOwnerLoanReceivable } from '@/lib/owner-ledger';
import { useAllRecurring } from '@/lib/recurring';
import { allTransactions } from '@/lib/storage';
import type { Account, AccountType, RecurringItem, Scope } from '@/lib/types';

const COLORS = [
  '#00B956',
  '#3182F6',
  '#F472B6',
  '#FF8A1F',
  '#8B5CF6',
  '#14B8A6',
  '#FFCC00',
  '#EF4444',
];
const TYPE_META: Record<AccountType, { label: string; Icon: LucideIcon }> = {
  bank: { label: '은행', Icon: Landmark },
  card: { label: '카드', Icon: CreditCard },
  cash: { label: '현금', Icon: Banknote },
  investment: { label: '투자', Icon: TrendingUp },
  receivable: { label: '받을 돈', Icon: HandCoins },
};
const TYPE_LABELS: Record<AccountType, string> = {
  bank: '은행',
  card: '카드',
  cash: '현금',
  investment: '투자',
  receivable: '받을 돈',
};
const LEDGER_LABEL: Record<Scope, string> = { personal: '개인', business: '사업' };

/** When money lent on `day` left the account: now for today, else midday that day. */
function lentDate(day: string | undefined): string {
  if (!day || day === todayKey()) return new Date().toISOString();
  const d = parseLocalDay(day);
  if (Number.isNaN(d.getTime())) return new Date().toISOString();
  d.setHours(12);
  return d.toISOString();
}

/** What deleting an account leaves behind: its rows, and what is paid from or kept in it. */
function deleteNote(
  rows: number,
  links: { cards: number; loans: number; holdings: number },
): string | undefined {
  const out: string[] = [];
  if (rows > 0) {
    out.push(`이 계좌로 기록된 거래 ${rows}건은 남지만, 계좌 이름은 더 이상 표시되지 않아요.`);
  }
  const paid = [
    links.cards > 0 ? `카드 ${links.cards}개` : null,
    links.loans > 0 ? `대출 ${links.loans}개` : null,
  ].filter(Boolean);
  if (paid.length > 0) {
    out.push(`${paid.join('·')}의 출금 계좌예요. 삭제하면 다른 계좌를 다시 골라야 해요.`);
  }
  if (links.holdings > 0) out.push(`종목 ${links.holdings}개는 연동 안 된 종목이 돼요.`);
  return out.length > 0 ? out.join(' ') : undefined;
}

export default function AccountsSettingsPage() {
  const toast = useToast();
  const { mode, setMode } = useMode();
  const { accounts, allAccounts, ready, add, update, remove } = useAccounts();
  const { items: recurring } = useAllRecurring();
  const { items: investments } = useInvestments();
  const { items: loans } = useLoans();
  const { items: creditLines } = useCreditLines();
  const [editing, setEditing] = useState<Account | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Counted when 삭제 is tapped — the screen itself doesn't follow the ledger.
  const [leftBehind, setLeftBehind] = useState<string | undefined>(undefined);

  // Arriving from "처음 보는 카드 → 새 카드": that card's editor is already open.
  useEffect(() => {
    if (!ready) return;
    const id = takeAccountToEdit();
    // Added into the other ledger, by its chip: that ledger's list is the one it is on.
    const target = id ? allAccounts.find((a) => a.id === id) : undefined;
    if (target) {
      if (target.scope !== mode) setMode(target.scope);
      setEditing(target);
      setCreating(false);
    }
  }, [ready, allAccounts, mode, setMode]);

  if (!ready) {
    return (
      <>
        <TopBar back title={mode === 'business' ? '사업 계좌' : '개인 계좌'} />
        <SkeletonList rows={4} />
      </>
    );
  }

  const handleSave = (draft: Account, lentFrom?: Account) => {
    // Nothing the final kind doesn't have: billing without a payment day, a
    // 주거래 or 묶인 돈 flag left from another kind.
    const a = savedAccount(draft);
    // Auto payment counts from the moment it is switched on.
    if (a.autoBilling && !(editing?.autoBilling && !creating)) {
      a.billingPostedThrough = new Date().toISOString();
    }
    // A balance typed as 예수금 beside linked holdings is that cash: it counts from now on.
    if (
      !creating &&
      editing &&
      a.type === 'investment' &&
      a.balance !== editing.balance &&
      investments.some((i) => i.linkedAccountId === a.id)
    ) {
      a.depositConfirmed = true;
    }
    if (creating || !editing) {
      // Money lent out of an account leaves it: one transfer, not counted twice.
      let undo: (() => void) | null = null;
      if (lentFrom && a.type === 'receivable')
        undo = addLentAccount(a, lentFrom, lentDate(a.lentAt));
      else add(a);
      if (undo && lentFrom) {
        toast.show(`${lentFrom.name} → ${a.name} ${fmt(a.balance)}원 옮겼어요`, {
          variant: 'success',
          action: { label: '되돌리기', onClick: undo },
        });
      } else {
        toast.show('계좌 추가 완료', 'success');
      }
    } else {
      // Only the fields changed in the sheet: while it was open a notice may
      // have moved the balance or taught the account a card, or a check stamped
      // checkedAt, and writing the whole draft back would undo that. Turning
      // 주거래 on takes it off the ledger's other accounts (updateAccount).
      const fields = editedFields(editing, a);
      // The other ledger: the account goes with its rows (moveAccountToLedger),
      // and leaves 주거래 · 저축 대상 behind.
      const to = a.scope !== editing.scope ? a.scope : null;
      if (to) {
        delete fields.scope;
        delete fields.main;
        delete fields.savingsTarget;
      }
      update(a.id, fields);
      const move = to ? moveAccountToLedger(a.id, to) : null;
      if (to && move) {
        toast.show(
          `${LEDGER_LABEL[to]} 장부로 옮겼어요${move.moved > 0 ? ` · 거래 ${move.moved}건` : ''}`,
          { variant: 'success', action: { label: '되돌리기', onClick: move.undo } },
        );
      } else {
        toast.show('계좌 수정 완료', 'success');
      }
    }
    setEditing(null);
    setCreating(false);
  };

  const handleDelete = (id: string) => {
    remove(id);
    toast.show('계좌 삭제 완료', 'info');
    setDeleting(false);
    setEditing(null);
  };

  const startNew = (type: AccountType) => {
    const receivable = type === 'receivable';
    setEditing({
      id: 'acc-' + Date.now().toString(36),
      name: '',
      // Money lent: the person is the name, the day it was lent is today.
      bank: receivable ? (mode === 'personal' ? '빌려준 돈' : '받을 돈') : '',
      type,
      balance: 0,
      color: mode === 'business' ? '#3182F6' : '#00B956',
      scope: mode,
      ...(receivable ? { lentAt: todayKey() } : {}),
    });
    setCreating(true);
  };

  return (
    <>
      <TopBar title={mode === 'business' ? '사업 계좌' : '개인 계좌'} back />

      <section className="px-5 pb-3 pt-1">
        {accounts.length === 0 ? (
          <EmptyState icon={Wallet} title="계좌가 없어요" />
        ) : (
          <div
            className="overflow-hidden rounded-2xl py-1"
            style={{ background: 'var(--color-card)' }}
          >
            {accounts.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => {
                  setEditing(a);
                  setCreating(false);
                }}
                className="tap flex w-full items-center gap-3 px-5 py-3 text-left"
              >
                {/* One column of marks: a card's is wider than a bank's round one. */}
                <span className="flex w-10 shrink-0 justify-center">
                  {a.type === 'card' ? (
                    <CardIcon name={a.bank || a.name} size={32} />
                  ) : (
                    <BankIcon
                      name={a.type === 'receivable' ? a.name : a.bank || a.name}
                      size={40}
                    />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate text-base font-medium"
                    style={{ color: 'var(--color-text-1)' }}
                  >
                    {a.name}
                  </p>
                  <p className="tnum truncate text-xs" style={{ color: 'var(--color-text-3)' }}>
                    {[
                      a.bank || TYPE_LABELS[a.type],
                      a.last4,
                      a.type === 'card' && a.billingDay ? `매월 ${a.billingDay}일` : null,
                      a.main ? '주거래' : null,
                      isLocked(a, recurring) ? '묶인 돈' : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {a.type === 'card' && !a.billingDay ? (
                    <p
                      className="mt-0.5 text-xs font-semibold"
                      style={{ color: 'var(--color-primary-ink)' }}
                    >
                      결제일 정하기
                    </p>
                  ) : billingLinkMissing(a, allAccounts) ? (
                    // The account its bill was paid from is gone.
                    <p
                      className="mt-0.5 text-xs font-semibold"
                      style={{ color: 'var(--color-primary-ink)' }}
                    >
                      결제 계좌 정하기
                    </p>
                  ) : null}
                </div>
                <p
                  className="tnum shrink-0 text-base font-semibold"
                  style={{
                    // Red only where below zero is wrong: a card always owes.
                    color:
                      a.balance < 0 && a.type !== 'card'
                        ? 'var(--color-danger-ink)'
                        : 'var(--color-text-1)',
                  }}
                >
                  {a.balance < 0 ? '−' : ''}
                  {fmt(a.balance)}원
                </p>
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="grid grid-cols-3 gap-2 px-5 pb-10 pt-2">
        {(
          [
            ['bank', '계좌'],
            ['card', '카드'],
            ['receivable', '받을 돈'],
          ] as const
        ).map(([type, label]) => (
          <button
            key={type}
            type="button"
            onClick={() => startNew(type)}
            className="tap flex items-center justify-center gap-1 rounded-2xl border-2 border-dashed py-4 text-sm font-semibold"
            style={{ borderColor: 'var(--color-gray-300)', color: 'var(--color-text-2)' }}
          >
            <Plus size={16} strokeWidth={2.6} />
            {label}
          </button>
        ))}
      </section>

      {editing && (
        <AccountEditor
          account={editing}
          isNew={creating}
          payFrom={allAccounts.filter(
            (a) => (a.type === 'bank' || a.type === 'cash') && a.id !== editing.id,
          )}
          recurring={recurring}
          hasHoldings={investments.some((i) => i.linkedAccountId === editing.id)}
          onSave={handleSave}
          onDelete={
            creating
              ? undefined
              : () => {
                  const id = editing.id;
                  setLeftBehind(
                    deleteNote(
                      allTransactions().reduce((n, t) => (t.acc === id ? n + 1 : n), 0),
                      linksTo(id, { accounts: allAccounts, loans, creditLines, investments }),
                    ),
                  );
                  setDeleting(true);
                }
          }
          onCancel={() => {
            setEditing(null);
            setCreating(false);
          }}
        />
      )}

      <ConfirmDialog
        open={deleting && editing !== null}
        title={`'${editing?.name ?? ''}' 계좌를 삭제할까요?`}
        description={leftBehind}
        confirmLabel="삭제"
        danger
        onCancel={() => setDeleting(false)}
        onConfirm={() => editing && handleDelete(editing.id)}
      />
    </>
  );
}

const BANK_LABEL: Record<AccountType, string> = {
  bank: '은행',
  card: '카드사',
  cash: '보관 위치',
  investment: '증권사',
  receivable: '구분',
};

function AccountEditor({
  account,
  isNew,
  payFrom,
  recurring,
  hasHoldings,
  onSave,
  onDelete,
  onCancel,
}: {
  account: Account;
  isNew: boolean;
  /** Bank and cash accounts of both ledgers — a card's bill is paid from one of its own. */
  payFrom: Account[];
  /** 정기결제 — a savings 정기 납입 makes an account 묶인 돈 unless it says otherwise. */
  recurring: RecurringItem[];
  /** Holdings are linked to this (investment) account: its balance is only the cash in it. */
  hasHoldings: boolean;
  /** `lentFrom`: the account a new 받을 돈 was sent from. */
  onSave: (a: Account, lentFrom?: Account) => void;
  onDelete?: () => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(account);
  // The name the last pick filled in — replaced by the next pick unless edited since.
  const [picked, setPicked] = useState('');
  // The sign of a non-card balance, kept apart so clearing the field doesn't lose it.
  const [neg, setNeg] = useState(account.type !== 'card' && account.balance < 0);
  // A new 받을 돈: the account the money was sent from, if it is not recorded yet.
  const [lentFromId, setLentFromId] = useState<string | undefined>(undefined);
  // When each account's balance was last confirmed — read once, for a new 받을 돈 only.
  const [confirmed] = useState(() =>
    isNew ? confirmedDays(payFrom, allTransactions()) : new Map<string, string>(),
  );

  const valid = draft.name.trim().length > 0;
  const isCard = draft.type === 'card';
  // The ledger the account is (or is moving) in.
  const payers = payFrom.filter((a) => a.scope === draft.scope);
  // Money lent earlier may already be out of a balance confirmed since: only
  // an account that still has it can send it now.
  const lenders =
    isNew && draft.type === 'receivable'
      ? payers.filter((a) => canLendFrom(draft.lentAt, confirmed.get(a.id)))
      : [];
  const lentFrom = lenders.find((a) => a.id === lentFromId);
  // A 결제 계좌 that is still one of them: a deleted one is no link, and no auto payment.
  const billingLinked = payers.some((a) => a.id === draft.billingAccountId);
  /** A balance carried over a change of kind: a card owes (negative); leaving card, the owed amount reads positive. */
  const balanceFor = (type: AccountType, balance: number) =>
    type === 'card' ? -Math.abs(balance) : draft.type === 'card' ? Math.abs(balance) : balance;
  const canLock = draft.type === 'bank' || draft.type === 'investment';
  // 사업 여유비 is in 원칙, not a target on a business 통장.
  const canTarget = offersTarget(draft);
  const locked = canLock && isLocked(draft, recurring);
  // Money lent to my own business: settled on 정산, counted once with what the business owes me.
  const canOwnerLoan = draft.type === 'receivable' && draft.scope === 'personal';
  const ownerLoan = canOwnerLoan && isOwnerLoanReceivable(draft);
  const balanceLabel = isCard
    ? '사용액 (갚을 돈)'
    : draft.type === 'receivable'
      ? '받을 돈'
      : draft.type === 'investment' && hasHoldings
        ? '예수금'
        : '잔액';

  const changeType = (type: AccountType, patch: Partial<Account> = {}) => {
    // The same kind again (or a pick of the same kind) keeps the balance as it is —
    // a card in credit after a refund must not turn into one that owes.
    const balance = type === draft.type ? draft.balance : balanceFor(type, draft.balance);
    setNeg(type !== 'card' && balance < 0);
    setDraft({ ...draft, ...patch, type, balance });
  };

  const pick = (inst: Institution) => {
    changeType(inst.type, {
      name: !draft.name.trim() || draft.name === picked ? inst.name : draft.name,
      bank: inst.name,
      color: inst.color,
    });
    setPicked(inst.name);
  };

  return (
    <Sheet open onClose={onCancel} keep={draft !== account}>
      {/* Live preview header */}
      <div
        className="mb-5 flex items-center gap-3 rounded-2xl px-4 py-3"
        style={{ background: 'var(--color-gray-50)' }}
      >
        {draft.type === 'card' ? (
          <CardIcon name={draft.bank || draft.name || '카드'} size={36} />
        ) : (
          <BankIcon
            name={
              draft.type === 'receivable'
                ? draft.name || '받을 돈'
                : draft.bank || draft.name || '계좌'
            }
            size={44}
          />
        )}
        <div className="min-w-0 flex-1">
          <p
            className="truncate"
            style={{
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 600,
            }}
          >
            {draft.name || (isNew ? (draft.type === 'card' ? '새 카드' : '새 계좌') : '계좌')}
          </p>
          <p
            className="truncate"
            style={{
              color: 'var(--color-text-3)',
              fontSize: 'var(--text-xxs)',
            }}
          >
            {TYPE_LABELS[draft.type]}
            {draft.bank ? ` · ${draft.bank}` : ''}
          </p>
        </div>
      </div>

      {isNew && draft.type !== 'receivable' && (
        <QuickPick type={draft.type} selected={draft.bank} onPick={pick} />
      )}

      <Field label={draft.type === 'receivable' ? '누구' : '이름'} required>
        <input
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          placeholder={draft.type === 'receivable' ? '예) 이름' : '예) 주거래 통장'}
          className="h-12 w-full rounded-xl px-4 text-base font-medium outline-none"
          style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
        />
      </Field>

      <Field label={BANK_LABEL[draft.type]}>
        <input
          value={draft.bank}
          onChange={(e) => setDraft({ ...draft, bank: e.target.value })}
          placeholder={
            isCard
              ? '예) 신한카드'
              : draft.type === 'receivable'
                ? '빌려준 돈'
                : '예) 토스뱅크 (선택)'
          }
          className="h-12 w-full rounded-xl px-4 text-base font-medium outline-none"
          style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
        />
      </Field>

      <Field label="종류">
        <div className="grid grid-cols-5 gap-2">
          {(['bank', 'card', 'cash', 'investment', 'receivable'] as AccountType[]).map((t) => {
            const sel = draft.type === t;
            const { Icon, label } = TYPE_META[t];
            return (
              <button
                key={t}
                type="button"
                onClick={() => changeType(t)}
                className="tap flex flex-col items-center justify-center gap-1.5 rounded-xl py-3"
                style={{
                  background: sel ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                  color: sel ? 'var(--color-primary-ink)' : 'var(--color-text-2)',
                  boxShadow: sel ? 'inset 0 0 0 1.5px var(--color-primary)' : 'none',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                }}
              >
                <Icon size={18} strokeWidth={2.4} />
                {label}
              </button>
            );
          })}
        </div>
      </Field>

      {/* An account added to the wrong ledger moves with its rows, re-filed there. */}
      {!isNew && !ownerLoan && (
        <Field label="장부">
          <div className="grid grid-cols-2 gap-2">
            {(['personal', 'business'] as const).map((s) => {
              const sel = draft.scope === s;
              return (
                <button
                  key={s}
                  type="button"
                  onClick={() => setDraft({ ...draft, scope: s })}
                  className="tap h-11 rounded-xl"
                  style={{
                    background: sel ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                    color: sel ? 'var(--color-primary-ink)' : 'var(--color-text-2)',
                    boxShadow: sel ? 'inset 0 0 0 1.5px var(--color-primary)' : 'none',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
                  }}
                >
                  {LEDGER_LABEL[s]}
                </button>
              );
            })}
          </div>
        </Field>
      )}

      {/*
        The phone's number pad has no minus key: a card takes the amount owed and
        stores it negative; other accounts keep their sign with the ± button (a
        마이너스 balance must not come back positive after an edit).
      */}
      <Field label={balanceLabel}>
        <div className="flex gap-2">
          {!isCard && (
            <button
              type="button"
              onClick={() => {
                setNeg(!neg);
                setDraft({ ...draft, balance: -draft.balance });
              }}
              aria-label={neg ? '마이너스 잔액' : '플러스 잔액'}
              className="tap h-12 w-12 shrink-0 rounded-xl"
              style={{
                background: neg ? 'var(--color-danger-soft)' : 'var(--color-gray-100)',
                color: neg ? 'var(--color-danger-ink)' : 'var(--color-text-2)',
                fontSize: 'var(--text-lg)',
                fontWeight: 700,
              }}
            >
              {neg ? '−' : '+'}
            </button>
          )}
          <WonInput
            value={Math.abs(draft.balance)}
            onValue={(v) => setDraft({ ...draft, balance: isCard || neg ? -Number(v) : Number(v) })}
            placeholder="0"
            className="tnum h-12 w-full min-w-0 rounded-xl px-4 text-base font-medium outline-none"
            style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
          />
        </div>
      </Field>

      {canOwnerLoan && (
        <button
          type="button"
          onClick={() => setDraft({ ...draft, ownerLoan: !ownerLoan })}
          className="tap mb-3 flex w-full items-center justify-between rounded-xl px-4 py-3"
          style={{ background: 'var(--color-gray-100)' }}
        >
          <span
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
          >
            사업자 대여금 (내 사업에 빌려준 돈)
          </span>
          <SmallSwitch on={ownerLoan} />
        </button>
      )}

      {draft.type === 'receivable' && !ownerLoan && (
        <div className="grid grid-cols-2 gap-2">
          <Field label="빌려준 날">
            <DateInput value={draft.lentAt} onChange={(v) => setDraft({ ...draft, lentAt: v })} />
          </Field>
          <Field label="약속일">
            <DateInput
              value={draft.promisedAt}
              onChange={(v) => setDraft({ ...draft, promisedAt: v })}
            />
          </Field>
        </div>
      )}

      {/* Money lent now leaves an account: recorded as one transfer, not counted twice. */}
      {!ownerLoan && lenders.length > 0 && (
        <Field label="지금 보낸 계좌">
          <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1">
            {[undefined, ...lenders].map((a) => {
              const sel = a?.id === lentFrom?.id;
              return (
                <button
                  key={a?.id ?? 'none'}
                  type="button"
                  onClick={() => setLentFromId(a?.id)}
                  className="tap shrink-0 rounded-xl px-3.5 py-2.5"
                  style={{
                    background: sel ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                    color: sel ? 'var(--color-primary-ink)' : 'var(--color-text-2)',
                    boxShadow: sel ? 'inset 0 0 0 1.5px var(--color-primary)' : 'none',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
                  }}
                >
                  {a ? a.name : '없음'}
                </button>
              );
            })}
          </div>
        </Field>
      )}

      {canLock && (
        <>
          <button
            type="button"
            onClick={() => setDraft({ ...draft, locked: !locked })}
            className="tap mb-2 flex w-full items-center justify-between rounded-xl px-4 py-3"
            style={{ background: 'var(--color-gray-100)' }}
          >
            <span
              style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
            >
              묶인 돈 (중도해지 손해)
            </span>
            <SmallSwitch on={locked} />
          </button>
          {locked && (
            <Field label="만기">
              <DateInput
                value={draft.maturity}
                onChange={(v) => setDraft({ ...draft, maturity: v })}
              />
            </Field>
          )}
        </>
      )}

      {canTarget && (
        <Field label="목표 금액">
          <WonInput
            value={draft.target ?? 0}
            onValue={(v) => setDraft({ ...draft, target: Number(v) || undefined })}
            placeholder="예) 10,000,000"
            className="tnum h-12 w-full rounded-xl px-4 text-base font-medium outline-none"
            style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
          />
        </Field>
      )}

      <Field label="색상">
        <div className="grid grid-cols-8 justify-items-center gap-1">
          {COLORS.map((c) => {
            const sel = draft.color === c;
            return (
              <button
                key={c}
                type="button"
                onClick={() => setDraft({ ...draft, color: c })}
                className="tap h-9 w-9 rounded-full"
                style={{
                  background: c,
                  boxShadow: sel ? `0 0 0 2px var(--color-card), 0 0 0 5px ${c}33` : 'none',
                }}
                aria-label={c}
              />
            );
          })}
        </div>
      </Field>

      {(draft.type === 'card' || draft.type === 'bank') && (
        <Field label={draft.type === 'card' ? '카드 끝 4자리' : '체크카드 끝 4자리'}>
          <input
            type="text"
            inputMode="numeric"
            maxLength={4}
            value={draft.last4 ?? ''}
            onChange={(e) =>
              setDraft({ ...draft, last4: e.target.value.replace(/[^0-9*]/g, '') || undefined })
            }
            placeholder="1234"
            className="tnum h-12 w-full rounded-xl px-4 text-base font-medium outline-none"
            style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
          />
          {draft.cards && draft.cards.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {draft.cards.map((c) => (
                <button
                  key={`${c.issuer ?? ''}|${c.last4 ?? ''}`}
                  type="button"
                  onClick={() => {
                    const cards = (draft.cards ?? []).filter((x) => x !== c);
                    setDraft({
                      ...draft,
                      cards: cards.length > 0 ? cards : undefined,
                      // The digits and issuer the notice filled in would go on
                      // matching it; a name that says the issuer is the user's own.
                      last4: c.last4 && draft.last4 === c.last4 ? undefined : draft.last4,
                      bank:
                        c.issuer && draft.bank === c.issuer && !namesIssuer(draft.name)
                          ? ''
                          : draft.bank,
                    });
                  }}
                  aria-label={`${cardLabel(c)} 알림 연결 해제`}
                  className="tap tnum flex h-8 items-center gap-1 rounded-full pl-3 pr-2"
                  style={{
                    background: 'var(--color-primary-soft)',
                    color: 'var(--color-primary-ink)',
                    fontSize: 'var(--text-xs)',
                    fontWeight: 600,
                  }}
                >
                  {cardLabel(c)} 알림
                  <X size={13} strokeWidth={2.8} />
                </button>
              ))}
            </div>
          )}
        </Field>
      )}

      {draft.type === 'card' && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Field label="결제일">
              <DayInput
                value={draft.billingDay}
                onChange={(d) =>
                  setDraft({
                    ...draft,
                    billingDay: d,
                    // The bill almost always leaves the main account — one tap fewer.
                    billingAccountId:
                      draft.billingAccountId ??
                      (d
                        ? (payers.find((a) => a.main) ?? (payers.length === 1 ? payers[0] : null))
                            ?.id
                        : undefined),
                  })
                }
              />
            </Field>
            <Field label="이용기간 시작일">
              <DayInput
                value={draft.cycleStartDay}
                placeholder={draft.billingDay ? String(defaultCycleStart(draft.billingDay)) : ''}
                onChange={(d) => setDraft({ ...draft, cycleStartDay: d })}
              />
            </Field>
          </div>
          {draft.billingDay ? (
            <Field label="결제 계좌">
              <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1">
                {payers.map((a) => {
                  const sel = draft.billingAccountId === a.id;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          billingAccountId: sel ? undefined : a.id,
                          autoBilling: sel ? false : draft.autoBilling,
                        })
                      }
                      className="tap shrink-0 rounded-xl px-3.5 py-2.5"
                      style={{
                        background: sel ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                        color: sel ? 'var(--color-primary-ink)' : 'var(--color-text-2)',
                        boxShadow: sel ? 'inset 0 0 0 1.5px var(--color-primary)' : 'none',
                        fontSize: 'var(--text-sm)',
                        fontWeight: 600,
                      }}
                    >
                      {a.name}
                    </button>
                  );
                })}
              </div>
              {draft.billingAccountId && !billingLinked && (
                <p
                  className="mt-1.5 text-xs font-semibold"
                  style={{ color: 'var(--color-danger-ink)' }}
                >
                  결제 계좌가 없어요
                </p>
              )}
              <button
                type="button"
                disabled={!billingLinked}
                onClick={() => setDraft({ ...draft, autoBilling: !draft.autoBilling })}
                className="tap mt-2 flex w-full items-center justify-between rounded-xl px-4 py-3 disabled:opacity-40"
                style={{ background: 'var(--color-gray-100)' }}
              >
                <span
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
                  }}
                >
                  결제일에 카드대금 자동 이체
                </span>
                <SmallSwitch on={!!draft.autoBilling && billingLinked} />
              </button>
            </Field>
          ) : null}
        </>
      )}

      {draft.type === 'bank' && (
        <Field label="옵션">
          <button
            type="button"
            onClick={() =>
              setDraft({
                ...draft,
                main: !draft.main,
                savingsTarget: draft.main ? draft.savingsTarget : false,
              })
            }
            className="tap mb-2 flex w-full items-center justify-between rounded-xl px-4 py-3"
            style={{ background: 'var(--color-gray-100)' }}
          >
            <div className="text-left">
              <p
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 600,
                }}
              >
                주거래 계좌
              </p>
              <p
                style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', marginTop: 2 }}
              >
                저축 자동 이체의 출금 계좌로 사용
              </p>
            </div>
            <SmallSwitch on={!!draft.main} />
          </button>
          <button
            type="button"
            onClick={() =>
              setDraft({
                ...draft,
                savingsTarget: !draft.savingsTarget,
                main: draft.savingsTarget ? draft.main : false,
              })
            }
            className="tap flex w-full items-center justify-between rounded-xl px-4 py-3"
            style={{ background: 'var(--color-gray-100)' }}
          >
            <div className="text-left">
              <p
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 600,
                }}
              >
                저축 자동 이체 대상
              </p>
              <p
                style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', marginTop: 2 }}
              >
                저축 카테고리 거래 시 주거래 → 이 계좌로 자동 이체
              </p>
            </div>
            <SmallSwitch on={!!draft.savingsTarget} />
          </button>
        </Field>
      )}

      <div className="mt-2 flex gap-2">
        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            className="tap h-12 rounded-xl px-4 text-sm font-semibold"
            style={{ background: 'var(--color-danger-soft)', color: 'var(--color-danger-ink)' }}
          >
            삭제
          </button>
        )}
        <button
          type="button"
          onClick={onCancel}
          className="tap h-12 flex-1 rounded-xl text-sm font-semibold"
          style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
        >
          취소
        </button>
        <button
          type="button"
          disabled={!valid}
          onClick={() => onSave(draft, ownerLoan ? undefined : lentFrom)}
          className="tap h-12 flex-1 rounded-xl text-sm font-semibold"
          style={{
            background: valid ? 'var(--color-primary)' : 'var(--color-gray-200)',
            color: valid ? '#fff' : 'var(--color-text-4)',
          }}
        >
          저장
        </button>
      </div>
    </Sheet>
  );
}

const PICK_TABS = [
  ['card', '카드'],
  ['bank', '은행'],
  ['investment', '증권'],
] as const;

type PickTab = (typeof PICK_TABS)[number][0];

/** One tap fills in the name, issuer, kind and colour of a new account. */
function QuickPick({
  type,
  selected,
  onPick,
}: {
  type: AccountType;
  selected: string;
  onPick: (inst: Institution) => void;
}) {
  const [tab, setTab] = useState<PickTab>(
    type === 'card' ? 'card' : type === 'investment' ? 'investment' : 'bank',
  );
  return (
    <div className="mb-4">
      <div
        className="mb-2 grid grid-cols-3 gap-1 rounded-xl p-1"
        style={{ background: 'var(--color-gray-100)' }}
      >
        {PICK_TABS.map(([key, label]) => {
          const on = key === tab;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className="tap h-9 rounded-lg"
              style={{
                background: on ? 'var(--color-thumb)' : 'transparent',
                boxShadow: on ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                color: on ? 'var(--color-text-1)' : 'var(--color-text-3)',
                fontSize: 'var(--text-sm)',
                fontWeight: 700,
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        {INSTITUTIONS[tab].map((inst) => {
          const on = selected === inst.name;
          return (
            <button
              key={inst.name}
              type="button"
              onClick={() => onPick(inst)}
              aria-pressed={on}
              className="tap flex h-[68px] flex-col items-center justify-center gap-1.5 rounded-xl px-1"
              style={{
                background: on ? 'var(--color-primary-soft)' : 'var(--color-gray-50)',
                boxShadow: on ? 'inset 0 0 0 1.5px var(--color-primary)' : undefined,
              }}
            >
              {inst.type === 'card' ? (
                <CardIcon name={inst.name} size={24} />
              ) : (
                <BankIcon name={inst.name} size={28} />
              )}
              <span
                className="w-full truncate text-center"
                style={{
                  color: on ? 'var(--color-primary-ink)' : 'var(--color-text-2)',
                  fontSize: 'var(--text-xxs)',
                  fontWeight: 600,
                }}
              >
                {inst.name.replace(/\s?카드$|은행$|증권$/, '')}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-3">
      <label className="mb-1.5 block text-sm font-medium" style={{ color: 'var(--color-text-2)' }}>
        {label}
        {required && <span style={{ color: 'var(--color-danger-ink)' }}> *</span>}
      </label>
      {children}
    </div>
  );
}

/** A calendar day ('YYYY-MM-DD'); empty clears it. */
function DateInput({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (day: string | undefined) => void;
}) {
  return (
    <input
      type="date"
      value={value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ''}
      onChange={(e) => onChange(e.target.value || undefined)}
      className="tnum h-12 w-full min-w-0 rounded-xl px-3 text-sm font-medium outline-none"
      style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
    />
  );
}

/** Day of the month, 1–31; empty clears it. */
function DayInput({
  value,
  placeholder,
  onChange,
}: {
  value: number | undefined;
  placeholder?: string;
  onChange: (day: number | undefined) => void;
}) {
  return (
    <div
      className="flex h-12 items-center rounded-xl px-4"
      style={{ background: 'var(--color-gray-100)' }}
    >
      <span style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>
        매월
      </span>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={2}
        value={value ?? ''}
        placeholder={placeholder}
        onChange={(e) => {
          const n = Number(e.target.value.replace(/[^0-9]/g, ''));
          onChange(n >= 1 ? Math.min(31, n) : undefined);
        }}
        className="tnum h-full w-full min-w-0 bg-transparent px-2 text-right text-base font-medium outline-none"
        style={{ color: 'var(--color-text-1)' }}
      />
      <span style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>
        일
      </span>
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
