'use client';

import { AlertTriangle, Check, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import DatePickerSection from '@/components/DatePickerSection';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import { SkeletonHome } from '@/components/Skeleton';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import Sheet from '@/components/ui/Sheet';
import { useAllAccounts } from '@/lib/accounts';
import { fmt, fmtShort } from '@/lib/format';
import { useLoans } from '@/lib/loans';
import {
  isOwnerLoanReceivable,
  overdrawMessage,
  ownerLoanDebt,
  ownerLoanReceivable,
  ownerOwed,
  ownerRepaymentProblem,
} from '@/lib/owner-ledger';
import { useAllRecurring } from '@/lib/recurring';
import { dueTotal, isDue, payoutAccounts, planPartialSettlement } from '@/lib/reimburse';
import { useAllTransactions } from '@/lib/storage';
import { stampAt } from '@/lib/transfers';
import { isOwnerMoveRow } from '@/lib/tx-effects';
import type { Account, Loan, Transaction } from '@/lib/types';
import { type Recorded, repayOwnerLoan, settlePartially, settleRows } from '@/lib/use-reimburse';

const shortDate = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
};

/**
 * A date picked on a sheet, and when the money moved: untouched, the moment it
 * is saved (a screen left open past midnight still saves today).
 */
function usePickedDate() {
  const [date, setDate] = useState<Date>(() => new Date());
  const [touched, setTouched] = useState(false);
  const pick = (d: Date) => {
    setDate(d);
    setTouched(true);
  };
  return { date, pick, at: () => stampAt(date, touched) };
}

/**
 * 대표 ↔ 사업 정산: what the business owes its owner — 대납 (business costs
 * paid with personal money) and 사업자 대여금 — and the three ways it is paid
 * back: chosen 대납 rows, a part payment (oldest rows first), and the loan.
 */
export default function ReimbursePage() {
  const router = useRouter();
  const toast = useToast();
  const { tx, ready } = useAllTransactions();
  const { accounts } = useAllAccounts();
  const { items: loans } = useLoans();
  const { items: recurring } = useAllRecurring();

  const owed = useMemo(() => ownerOwed(tx, accounts, loans), [tx, accounts, loans]);
  const due = useMemo(() => tx.filter(isDue).sort((a, b) => b.date.localeCompare(a.date)), [tx]);
  // Everything is ticked to begin with; rows are unticked to leave them for later.
  const [skipped, setSkipped] = useState<Set<string>>(() => new Set());
  const chosen = useMemo(() => due.filter((t) => !skipped.has(t.id)), [due, skipped]);
  const total = dueTotal(chosen);

  // Money that can be spent: never locked savings (청년도약 · 청약 · 공제).
  const bizAccounts = useMemo(
    () => payoutAccounts(accounts, recurring, 'business'),
    [accounts, recurring],
  );
  const myAccounts = useMemo(
    () => payoutAccounts(accounts, recurring, 'personal'),
    [accounts, recurring],
  );
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const { date, pick: setDate, at } = usePickedDate();
  useEffect(() => {
    if (!fromId && bizAccounts.length > 0) {
      setFromId((bizAccounts.find((a) => a.main) ?? bizAccounts[0]).id);
    }
    if (!toId && myAccounts.length > 0) {
      setToId((myAccounts.find((a) => a.main) ?? myAccounts[0]).id);
    }
  }, [bizAccounts, myAccounts, fromId, toId]);
  const from = bizAccounts.find((a) => a.id === fromId);
  const to = myAccounts.find((a) => a.id === toId);

  const receivable = ownerLoanReceivable(accounts);
  const ownerLoan = ownerLoanDebt(loans);
  // What is lent, by the business screens' rule: the 사업자 대여금 — or, with no
  // such account at all, the 대표 차입금 itself (its repayment makes the account).
  const lentOnLoan = !receivable && !!ownerLoan && !accounts.some(isOwnerLoanReceivable);
  const dueLabel = ownerLoan?.dueDate
    ? `만기 ${ownerLoan.dueDate.slice(0, 10).replace(/-/g, '/')}`
    : '';
  const loanLine = receivable
    ? ownerLoan
      ? [`${ownerLoan.name} 남은 ${fmtShort(ownerLoan.remaining)}`, dueLabel]
          .filter(Boolean)
          .join(' · ')
      : '사업 쪽 대표 차입금 미등록'
    : dueLabel;
  const [sheet, setSheet] = useState<null | 'part' | 'loan'>(null);

  const history = useMemo(
    () =>
      tx
        .filter(
          (t) => (t.amount > 0 && t.transferPairId?.startsWith('settle-')) || isOwnerMoveRow(t),
        )
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, 8),
    [tx],
  );

  const accountName = (id: string) => accounts.find((a) => a.id === id)?.name ?? '';
  // Said, not blocking: the money has moved, and the app's balance may only be behind.
  const overdraw = overdrawMessage(from, total);
  const valid = total > 0 && !!from && !!to;

  const done = (r: Recorded | null, what: string) => {
    if (!r) {
      toast.show('정산할 내역이 없어요', 'error');
      return;
    }
    setSkipped(new Set());
    setSheet(null);
    toast.show(`${fmt(r.amount)}원 ${what}`, {
      variant: 'success',
      durationMs: 5000,
      action: {
        label: '되돌리기',
        onClick: () => {
          r.undo();
          toast.show('취소됨', 'info');
        },
      },
    });
  };

  const settle = () => {
    if (!valid || !from || !to) return;
    done(settleRows({ rows: chosen, from, to, date: at().toISOString() }), '정산 완료');
  };

  if (!ready) return <SkeletonHome />;

  return (
    <>
      <TopBar
        title="대표 ↔ 사업 정산"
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
        <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}>
            사업이 대표에게 갚을 돈
          </p>
          <p
            className="tnum mt-1 tracking-tight"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xl)', fontWeight: 800 }}
          >
            {fmt(owed.total)}원
          </p>
          <p
            className="tnum"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', marginTop: 4 }}
          >
            대여금 {fmtShort(owed.loans)} · 대납 {fmtShort(owed.reimburse)}
          </p>
        </div>
      </section>

      {due.length > 0 && (
        <>
          <section className="px-5 pb-3">
            <div className="mb-2 flex items-center justify-between">
              <h2
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 700,
                }}
              >
                대납 {due.length}건
              </h2>
              <button
                type="button"
                onClick={() =>
                  setSkipped(skipped.size === 0 ? new Set(due.map((t) => t.id)) : new Set())
                }
                className="tap -mr-2 rounded-full px-2 py-1.5"
                style={{
                  color: 'var(--color-primary)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 700,
                }}
              >
                {skipped.size === 0 ? '전체 해제' : '전체 선택'}
              </button>
            </div>
            <div
              className="overflow-hidden rounded-2xl"
              style={{ background: 'var(--color-card)' }}
            >
              {due.map((t, i) => (
                <DueRow
                  key={t.id}
                  t={t}
                  on={!skipped.has(t.id)}
                  account={accountName(t.acc)}
                  last={i === due.length - 1}
                  onToggle={(on) =>
                    setSkipped((prev) => {
                      const next = new Set(prev);
                      if (on) next.delete(t.id);
                      else next.add(t.id);
                      return next;
                    })
                  }
                />
              ))}
            </div>
          </section>

          <section className="px-5 pb-3">
            <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
              <AccountChips
                label="보낼 사업 계좌"
                accounts={bizAccounts}
                value={fromId}
                onPick={setFromId}
              />
              <div className="h-3" />
              <AccountChips
                label="받을 내 계좌"
                accounts={myAccounts}
                value={toId}
                onPick={setToId}
              />
              <div className="h-3" />
              <DatePickerSection date={date} onChange={setDate} bare pastOnly />
              <Problem text={total > 0 ? overdraw : null} warn />
              <button
                type="button"
                disabled={!valid}
                onClick={settle}
                className="tap mt-4 w-full rounded-2xl"
                style={{
                  height: 52,
                  background: valid ? 'var(--color-primary)' : 'var(--color-gray-200)',
                  color: valid ? '#fff' : 'var(--color-text-4)',
                  fontSize: 'var(--text-base)',
                  fontWeight: 700,
                }}
              >
                {total > 0 ? `${chosen.length}건 · ${fmt(total)}원 정산` : '정산'}
              </button>
              <button
                type="button"
                onClick={() => setSheet('part')}
                className="tap mt-2 w-full rounded-2xl"
                style={{
                  height: 46,
                  background: 'var(--color-gray-100)',
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 700,
                }}
              >
                일부 돌려받기
              </button>
            </div>
          </section>
        </>
      )}

      {(receivable || lentOnLoan) && (
        <section className="px-5 pb-3">
          <h2
            className="mb-2"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
          >
            대여금
          </h2>
          <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
            <div className="flex items-baseline justify-between gap-2">
              <span
                className="truncate"
                style={{
                  color: 'var(--color-text-2)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 600,
                }}
              >
                {receivable?.name ?? ownerLoan?.name}
              </span>
              <span
                className="tnum"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-base)',
                  fontWeight: 800,
                }}
              >
                {fmt(receivable?.balance ?? ownerLoan?.remaining ?? 0)}원
              </span>
            </div>
            {loanLine && (
              <p
                className="tnum mt-1"
                style={{
                  color: 'var(--color-text-3)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                }}
              >
                {loanLine}
              </p>
            )}
            {ownerLoan ? (
              <button
                type="button"
                onClick={() => setSheet('loan')}
                className="tap mt-3 w-full rounded-2xl"
                style={{
                  height: 46,
                  background: 'var(--color-primary-soft)',
                  color: 'var(--color-primary)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 700,
                }}
              >
                대여금 돌려받기
              </button>
            ) : (
              <Link
                href="/settings/loans"
                className="tap mt-3 flex h-11 w-full items-center justify-center rounded-2xl"
                style={{
                  background: 'var(--color-gray-100)',
                  color: 'var(--color-text-2)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 700,
                }}
              >
                대출 관리
              </Link>
            )}
          </div>
        </section>
      )}

      {history.length > 0 && (
        <section className="px-5 pb-6">
          <h2
            className="mb-2"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
          >
            정산 내역
          </h2>
          <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
            {history.map((t, i) => {
              const loanRow = isOwnerMoveRow(t);
              return (
                <Link
                  key={t.id}
                  href={`/tx?id=${t.id}`}
                  className="tap flex items-center justify-between px-4 py-3"
                  style={{
                    borderBottom:
                      i < history.length - 1 ? '1px solid var(--color-divider)' : 'none',
                  }}
                >
                  <span className="min-w-0">
                    <span
                      className="block truncate"
                      style={{
                        color: 'var(--color-text-1)',
                        fontSize: 'var(--text-sm)',
                        fontWeight: 600,
                      }}
                    >
                      {loanRow
                        ? t.amount > 0
                          ? '대여'
                          : '대여금 돌려받기'
                        : t.memo || '대납 정산'}
                    </span>
                    <span style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}>
                      {shortDate(t.date)} · {accountName(t.acc)}
                    </span>
                  </span>
                  <span
                    className="tnum shrink-0"
                    style={{
                      color: 'var(--color-text-1)',
                      fontSize: 'var(--text-sm)',
                      fontWeight: 700,
                    }}
                  >
                    {fmt(Math.abs(t.amount))}원
                  </span>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {sheet === 'part' && (
        <PartSheet
          due={due}
          bizAccounts={bizAccounts}
          myAccounts={myAccounts}
          initialFrom={fromId}
          initialTo={toId}
          onClose={() => setSheet(null)}
          onSettle={(amount, f, t, d) =>
            done(settlePartially({ amount, from: f, to: t, date: d.toISOString() }), '돌려받음')
          }
        />
      )}
      {sheet === 'loan' && ownerLoan && (receivable || lentOnLoan) && (
        <LoanSheet
          receivable={receivable}
          loan={ownerLoan}
          bizAccounts={bizAccounts}
          myAccounts={myAccounts}
          initialFrom={fromId}
          initialTo={toId}
          onClose={() => setSheet(null)}
          onRepay={(amount, f, t, d) =>
            done(
              repayOwnerLoan({
                amount,
                receivable,
                personal: t,
                business: f,
                loan: ownerLoan,
                date: d.toISOString(),
              }),
              '대여금 돌려받음',
            )
          }
        />
      )}
    </>
  );
}

function DueRow({
  t,
  on,
  account,
  last,
  onToggle,
}: {
  t: Transaction;
  on: boolean;
  account: string;
  last: boolean;
  onToggle: (on: boolean) => void;
}) {
  return (
    <div
      className="flex items-center"
      style={{ borderBottom: last ? 'none' : '1px solid var(--color-divider)' }}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={on}
        onClick={() => onToggle(!on)}
        className="tap flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left"
      >
        <span
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
          style={{
            background: on ? 'var(--color-primary)' : 'transparent',
            border: on ? 'none' : '2px solid var(--color-gray-300)',
          }}
        >
          {on && <Check size={14} strokeWidth={3.2} color="#fff" />}
        </span>
        <MerchantAvatar merchant={t.merchant} catId={t.cat} size={36} />
        <span className="min-w-0 flex-1">
          <span
            className="block truncate"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 500 }}
          >
            {t.merchant}
          </span>
          <span
            className="block truncate"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
          >
            {shortDate(t.date)} · {account}
          </span>
        </span>
        <span
          className="tnum shrink-0"
          style={{
            color: on ? 'var(--color-text-1)' : 'var(--color-text-4)',
            fontSize: 'var(--text-base)',
            fontWeight: 600,
          }}
        >
          {fmt(-t.amount)}원
        </span>
      </button>
      <Link
        href={`/tx?id=${t.id}`}
        className="tap flex h-12 w-10 shrink-0 items-center justify-center"
        aria-label={`${t.merchant} 상세`}
      >
        <ChevronRight size={18} color="var(--color-text-4)" />
      </Link>
    </div>
  );
}

/** Why the button is off — or, with `warn`, something to know that does not stop it. */
function Problem({ text, warn = false }: { text: string | null; warn?: boolean }) {
  if (!text) return null;
  return (
    <p
      className="tnum mt-3 flex items-center gap-1.5 rounded-xl px-3 py-2.5"
      style={{
        background: warn ? 'var(--color-gray-100)' : 'var(--color-danger-soft)',
        color: warn ? 'var(--color-text-2)' : 'var(--color-danger)',
        fontSize: 'var(--text-xs)',
        fontWeight: 700,
      }}
    >
      <AlertTriangle
        size={14}
        strokeWidth={2.4}
        className="shrink-0"
        color={warn ? 'var(--color-orange-500)' : undefined}
      />
      {text}
    </p>
  );
}

function AmountField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const n = Number(value) || 0;
  return (
    <div>
      <input
        type="number"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="금액"
        className="tnum h-12 w-full rounded-xl px-4 outline-none"
        style={{
          background: 'var(--color-gray-100)',
          color: 'var(--color-text-1)',
          fontSize: 'var(--text-lg)',
          fontWeight: 700,
        }}
      />
      {n > 0 && (
        <p
          className="tnum mt-1 px-1"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
        >
          {fmt(n)}원
        </p>
      )}
    </div>
  );
}

function PartSheet({
  due,
  bizAccounts,
  myAccounts,
  initialFrom,
  initialTo,
  onClose,
  onSettle,
}: {
  due: Transaction[];
  bizAccounts: Account[];
  myAccounts: Account[];
  initialFrom: string;
  initialTo: string;
  onClose: () => void;
  onSettle: (amount: number, from: Account, to: Account, date: Date) => void;
}) {
  const [text, setText] = useState('');
  const [fromId, setFromId] = useState(initialFrom);
  const [toId, setToId] = useState(initialTo);
  const { date, pick: setDate, at } = usePickedDate();
  const amount = Math.round(Number(text) || 0);
  const from = bizAccounts.find((a) => a.id === fromId);
  const to = myAccounts.find((a) => a.id === toId);
  const plan = useMemo(() => planPartialSettlement(due, amount), [due, amount]);
  const overdraw = overdrawMessage(from, plan.settled);
  const short = amount > 0 && plan.settled < amount;
  const valid = plan.settled > 0 && !!from && !!to && !short;

  return (
    <Sheet open onClose={onClose} keep={text !== ''} title="일부 돌려받기">
      <AmountField value={text} onChange={setText} />
      {amount > 0 && (
        <p
          className="tnum mt-2 px-1"
          style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
        >
          오래된 순 · 전액 {plan.whole.length}건
          {plan.split
            ? ` + ${plan.split.row.merchant} ${fmtShort(plan.split.part)} (남은 ${fmtShort(-plan.split.row.amount - plan.split.part)})`
            : ''}
        </p>
      )}
      <div className="h-3" />
      <AccountChips
        label="보낸 사업 계좌"
        accounts={bizAccounts}
        value={fromId}
        onPick={setFromId}
      />
      <div className="h-3" />
      <AccountChips label="받은 내 계좌" accounts={myAccounts} value={toId} onPick={setToId} />
      <div className="h-3" />
      <DatePickerSection date={date} onChange={setDate} bare pastOnly />
      {short ? (
        <Problem text={`대납은 ${fmtShort(plan.settled)}까지만 정산돼요`} />
      ) : (
        <Problem text={amount > 0 ? overdraw : null} warn />
      )}
      <button
        type="button"
        disabled={!valid}
        onClick={() => from && to && onSettle(amount, from, to, at())}
        className="tap mt-4 w-full rounded-2xl"
        style={{
          height: 52,
          background: valid ? 'var(--color-primary)' : 'var(--color-gray-200)',
          color: valid ? '#fff' : 'var(--color-text-4)',
          fontSize: 'var(--text-base)',
          fontWeight: 700,
        }}
      >
        {plan.settled > 0 ? `${fmt(plan.settled)}원 정산` : '정산'}
      </button>
    </Sheet>
  );
}

function LoanSheet({
  receivable,
  loan,
  bizAccounts,
  myAccounts,
  initialFrom,
  initialTo,
  onClose,
  onRepay,
}: {
  /** Undefined while there is no 사업자 대여금 — the repayment makes it. */
  receivable?: Account;
  loan: Loan;
  bizAccounts: Account[];
  myAccounts: Account[];
  initialFrom: string;
  initialTo: string;
  onClose: () => void;
  onRepay: (amount: number, from: Account, to: Account, date: Date) => void;
}) {
  const start = String(Math.min(receivable?.balance ?? loan.remaining, loan.remaining));
  const [text, setText] = useState(start);
  const [fromId, setFromId] = useState(initialFrom);
  const [toId, setToId] = useState(initialTo);
  const { date, pick: setDate, at } = usePickedDate();
  const amount = Math.round(Number(text) || 0);
  const from = bizAccounts.find((a) => a.id === fromId);
  const to = myAccounts.find((a) => a.id === toId);
  const problem = ownerRepaymentProblem({
    amount,
    receivable,
    loan,
    business: from,
    personal: to,
  });
  const valid = amount > 0 && !problem && !!from && !!to;

  return (
    <Sheet open onClose={onClose} keep={text !== start} title="대여금 돌려받기">
      <AmountField value={text} onChange={setText} />
      <div className="h-3" />
      <AccountChips
        label="보낸 사업 계좌"
        accounts={bizAccounts}
        value={fromId}
        onPick={setFromId}
      />
      <div className="h-3" />
      <AccountChips label="받은 내 계좌" accounts={myAccounts} value={toId} onPick={setToId} />
      <div className="h-3" />
      <DatePickerSection date={date} onChange={setDate} bare pastOnly />
      {problem ? (
        <Problem text={amount > 0 ? problem : null} />
      ) : (
        <Problem text={amount > 0 ? overdrawMessage(from, amount) : null} warn />
      )}
      <button
        type="button"
        disabled={!valid}
        onClick={() => from && to && onRepay(amount, from, to, at())}
        className="tap mt-4 w-full rounded-2xl"
        style={{
          height: 52,
          background: valid ? 'var(--color-primary)' : 'var(--color-gray-200)',
          color: valid ? '#fff' : 'var(--color-text-4)',
          fontSize: 'var(--text-base)',
          fontWeight: 700,
        }}
      >
        {amount > 0 ? `${fmt(amount)}원 돌려받기` : '돌려받기'}
      </button>
    </Sheet>
  );
}

function AccountChips({
  label,
  accounts,
  value,
  onPick,
}: {
  label: string;
  accounts: Account[];
  value: string;
  onPick: (id: string) => void;
}) {
  return (
    <div>
      <p
        className="mb-2"
        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
      >
        {label}
      </p>
      {accounts.length === 0 ? (
        <p style={{ color: 'var(--color-text-4)', fontSize: 'var(--text-sm)' }}>계좌 없음</p>
      ) : (
        <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1">
          {accounts.map((a) => {
            const on = a.id === value;
            return (
              <button
                key={a.id}
                type="button"
                onClick={() => onPick(a.id)}
                className="tap shrink-0 rounded-xl px-3.5 py-2.5"
                style={{
                  background: on ? 'var(--color-primary)' : 'var(--color-gray-100)',
                  color: on ? '#fff' : 'var(--color-text-2)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 700,
                }}
              >
                {a.name}
                <span
                  className="tnum ml-1.5"
                  style={{ opacity: 0.75, fontSize: 'var(--text-xxs)', fontWeight: 600 }}
                >
                  {a.balance < 0 ? '−' : ''}
                  {fmtShort(Math.abs(a.balance))}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
