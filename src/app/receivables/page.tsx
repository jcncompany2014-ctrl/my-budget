'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import DatePickerSection from '@/components/DatePickerSection';
import BankIcon from '@/components/icons/BankIcon';
import Money from '@/components/Money';
import { SkeletonHome } from '@/components/Skeleton';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import Sheet from '@/components/ui/Sheet';
import { updateAccount, useAllAccounts } from '@/lib/accounts';
import { fmt, fmtShort } from '@/lib/format';
import { isOwnerLoanReceivable } from '@/lib/owner-ledger';
import {
  ageLabel,
  checkedLine,
  friendReceivables,
  promiseLine,
  type Receivable,
  receivableLine,
  receivableSummary,
  repayProblem,
} from '@/lib/receivables';
import { presetSearch } from '@/lib/search-view';
import { addTransactions, removeTransaction, useAllTransactions } from '@/lib/storage';
import { buildTransferLegs } from '@/lib/transfers';
import type { Account } from '@/lib/types';

/**
 * 빌려준 돈 — money lent to friends, oldest first. Each one is a receivable
 * account; being paid back or lending more is a transfer to or from a bank
 * account, so the balance and the ledger stay in step. The owner's loan to
 * the business is settled on /reimburse instead.
 */
export default function ReceivablesPage() {
  const router = useRouter();
  const { accounts, ready } = useAllAccounts();
  const { tx } = useAllTransactions();
  const [openId, setOpenId] = useState<string | null>(null);

  const personal = useMemo(() => accounts.filter((a) => a.scope === 'personal'), [accounts]);
  const list = useMemo(() => friendReceivables(personal, tx), [personal, tx]);
  const summary = useMemo(() => receivableSummary(list), [list]);
  const banks = useMemo(
    () =>
      personal
        .filter((a) => a.type === 'bank' || a.type === 'cash')
        .sort((a, b) => Number(!!b.main) - Number(!!a.main)),
    [personal],
  );
  const owner = personal.filter((a) => isOwnerLoanReceivable(a) && a.balance !== 0);
  const owed = list.filter((r) => r.account.balance !== 0);
  const settled = list.filter((r) => r.account.balance === 0);
  const selected = list.find((r) => r.account.id === openId);
  const oldest = summary.oldest ? ageLabel(summary.oldest) : null;

  if (!ready) return <SkeletonHome />;

  return (
    <>
      <TopBar
        title="빌려준 돈"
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
        <div className="rounded-2xl px-5 py-4" style={{ background: 'var(--color-card)' }}>
          <p
            className="tnum"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 800 }}
          >
            친구 {summary.count}명 · {fmtShort(summary.total)}원
          </p>
          {oldest && (
            <p
              className="tnum mt-0.5"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
            >
              가장 오래된 {oldest}
            </p>
          )}
        </div>
      </section>

      {owed.length > 0 && (
        <section className="px-5 pb-3">
          <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
            {owed.map((r, i) => (
              <Row key={r.account.id} r={r} last={i === owed.length - 1} onOpen={setOpenId} />
            ))}
          </div>
        </section>
      )}

      {owner.map((a) => (
        <section key={a.id} className="px-5 pb-3">
          <Link
            href="/reimburse"
            className="tap flex items-center justify-between rounded-2xl px-4 py-3.5"
            style={{ background: 'var(--color-card)' }}
          >
            <span
              className="tnum"
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
            >
              {a.name} {fmtShort(a.balance)} → 정산
            </span>
            <ChevronRight size={18} color="var(--color-text-4)" />
          </Link>
        </section>
      ))}

      {settled.length > 0 && (
        <section className="px-5 pb-6 pt-2">
          <h2
            className="mb-2"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
          >
            다 받은 돈
          </h2>
          <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
            {settled.map((r, i) => (
              <Row key={r.account.id} r={r} last={i === settled.length - 1} onOpen={setOpenId} />
            ))}
          </div>
        </section>
      )}

      {selected && (
        <ReceivableSheet
          key={selected.account.id}
          r={selected}
          banks={banks}
          onClose={() => setOpenId(null)}
        />
      )}
    </>
  );
}

function Row({ r, last, onOpen }: { r: Receivable; last: boolean; onOpen: (id: string) => void }) {
  const a = r.account;
  const promise = promiseLine(a);
  const facts = [checkedLine(a.checkedAt), promise].filter(Boolean).join(' · ');
  const late = !!promise?.endsWith('지남');
  // How long it has been out — only while something is still owed.
  const age = r.since && a.balance > 0 ? ageLabel(r.since) : null;
  return (
    <button
      type="button"
      onClick={() => onOpen(a.id)}
      className="tap flex w-full items-center gap-3 px-4 py-3.5 text-left"
      style={{ borderBottom: last ? 'none' : '1px solid var(--color-divider)' }}
    >
      <BankIcon name={a.name} size={40} />
      <span className="min-w-0 flex-1">
        <span
          className="block truncate"
          style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 600 }}
        >
          {a.name}
        </span>
        <span
          className="tnum block truncate"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
        >
          {receivableLine(r)}
          {age ? ` · ${age}` : ''}
        </span>
        {facts && (
          <span
            className="tnum block truncate"
            style={{
              color: late ? 'var(--color-danger)' : 'var(--color-text-3)',
              fontSize: 'var(--text-xs)',
              fontWeight: late ? 700 : 400,
            }}
          >
            {facts}
          </span>
        )}
      </span>
      <Money
        value={a.balance}
        sign="auto"
        style={{
          color: a.balance < 0 ? 'var(--color-danger)' : 'var(--color-text-1)',
          fontSize: 'var(--text-base)',
          fontWeight: 700,
        }}
      />
    </button>
  );
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** One friend: record a repayment or more lending, confirm the balance, keep the dates. */
function ReceivableSheet({
  r,
  banks,
  onClose,
}: {
  r: Receivable;
  banks: Account[];
  onClose: () => void;
}) {
  const toast = useToast();
  const a = r.account;
  const [move, setMove] = useState<null | 'repay' | 'lend'>(null);
  const [lentAt, setLentAt] = useState(a.lentAt ?? '');
  const [promisedAt, setPromisedAt] = useState(a.promisedAt ?? '');
  const datesDirty = lentAt !== (a.lentAt ?? '') || promisedAt !== (a.promisedAt ?? '');

  const saveDates = () => {
    const prev = { lentAt: a.lentAt, promisedAt: a.promisedAt };
    updateAccount(a.id, {
      lentAt: DAY.test(lentAt) ? lentAt : undefined,
      promisedAt: DAY.test(promisedAt) ? promisedAt : undefined,
    });
    toast.show('저장했어요', {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => updateAccount(a.id, prev) },
    });
    onClose();
  };

  const confirm = () => {
    const prev = a.checkedAt;
    updateAccount(a.id, { checkedAt: new Date().toISOString() });
    toast.show(`${a.name} ${fmt(a.balance)}원 확인했어요`, {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => updateAccount(a.id, { checkedAt: prev }) },
    });
    onClose();
  };

  if (move) {
    return (
      <MoveSheet
        account={a}
        kind={move}
        banks={banks}
        onBack={() => setMove(null)}
        onDone={onClose}
      />
    );
  }

  return (
    <Sheet open onClose={onClose} keep={datesDirty}>
      <div className="mb-4 flex items-center gap-3">
        <BankIcon name={a.name} size={44} />
        <div className="min-w-0 flex-1">
          <p
            className="truncate"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}
          >
            {a.name}
          </p>
          <p className="tnum truncate" style={{ color: 'var(--color-text-3)', fontSize: 12 }}>
            {receivableLine(r)}
          </p>
        </div>
        <Money
          value={a.balance}
          sign="auto"
          style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 800 }}
        />
      </div>

      <div className="grid grid-cols-3 gap-2">
        {(
          [
            ['돌려받았어요', () => setMove('repay')],
            ['더 빌려줬어요', () => setMove('lend')],
            ['확인했어요', confirm],
          ] as const
        ).map(([label, onClick]) => (
          <button
            key={label}
            type="button"
            onClick={onClick}
            className="tap h-12 rounded-xl"
            style={{
              background:
                label === '돌려받았어요' ? 'var(--color-primary)' : 'var(--color-gray-100)',
              color: label === '돌려받았어요' ? '#fff' : 'var(--color-text-1)',
              fontSize: 13,
              fontWeight: 700,
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {checkedLine(a.checkedAt) && (
        <p className="tnum mt-2" style={{ color: 'var(--color-text-3)', fontSize: 11 }}>
          {checkedLine(a.checkedAt)}
        </p>
      )}

      <div className="mt-4 grid grid-cols-2 gap-2">
        <DateField label="빌려준 날" value={lentAt} onChange={setLentAt} />
        <DateField label="약속일" value={promisedAt} onChange={setPromisedAt} />
      </div>

      {datesDirty ? (
        <button
          type="button"
          onClick={saveDates}
          className="tap mt-1 h-12 w-full rounded-xl"
          style={{
            background: 'var(--color-primary)',
            color: '#fff',
            fontSize: 'var(--text-sm)',
            fontWeight: 700,
          }}
        >
          저장
        </button>
      ) : (
        <Link
          href="/search"
          onClick={() => presetSearch({ acc: a.id })}
          className="tap mt-1 flex items-center justify-between rounded-xl px-4 py-3.5"
          style={{ background: 'var(--color-gray-100)' }}
        >
          <span
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
          >
            이 계좌 내역
          </span>
          <ChevronRight size={18} color="var(--color-text-3)" />
        </Link>
      )}
    </Sheet>
  );
}

/**
 * 돌려받았어요 (receivable → bank) or 더 빌려줬어요 (bank → receivable), as one
 * transfer. Part of the amount is fine; the account defaults to the main bank.
 */
function MoveSheet({
  account,
  kind,
  banks,
  onBack,
  onDone,
}: {
  account: Account;
  kind: 'repay' | 'lend';
  banks: Account[];
  onBack: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const repay = kind === 'repay';
  const [text, setText] = useState('');
  const [bankId, setBankId] = useState(
    () => (banks.find((b) => b.main && b.type === 'bank') ?? banks[0])?.id ?? '',
  );
  const [date, setDate] = useState(() => new Date());
  const amount = Number(text) || 0;
  const bank = banks.find((b) => b.id === bankId);
  // Paid back more than is owed: the friend would owe less than nothing.
  const problem = repay ? repayProblem(account, amount) : null;
  const valid = amount > 0 && !!bank && !problem;

  const submit = () => {
    if (!valid || !bank) return;
    const legs = buildTransferLegs({
      fromAcc: repay ? account : bank,
      toAcc: repay ? bank : account,
      amount,
      date: date.toISOString(),
      memo: repay ? '빌려준 돈 상환' : '빌려줌',
    });
    // Both legs in one write: never a transfer with only one side saved.
    addTransactions(legs);
    toast.show(
      repay
        ? `${account.name} ${fmt(amount)}원 받았어요`
        : `${account.name} ${fmt(amount)}원 더 빌려줬어요`,
      {
        variant: 'success',
        durationMs: 5000,
        action: {
          label: '되돌리기',
          // Removing one leg takes its pair with it.
          onClick: () => removeTransaction(legs[0].id),
        },
      },
    );
    onDone();
  };

  return (
    <Sheet
      open
      onClose={onDone}
      keep={text !== ''}
      title={repay ? '돌려받았어요' : '더 빌려줬어요'}
    >
      <div
        className="flex items-center rounded-xl px-4"
        style={{ background: 'var(--color-gray-100)' }}
      >
        <input
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          value={text ? fmt(Number(text)) : ''}
          onChange={(e) => setText(e.target.value.replace(/[^0-9]/g, ''))}
          placeholder="0"
          // biome-ignore lint/a11y/noAutofocus: the sheet opens to type an amount
          autoFocus
          className="tnum h-14 w-full min-w-0 bg-transparent outline-none"
          style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xl)', fontWeight: 800 }}
        />
        <span
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-base)', fontWeight: 700 }}
        >
          원
        </span>
      </div>
      {problem ? (
        <p
          className="tnum mt-2"
          style={{ color: 'var(--color-danger)', fontSize: 'var(--text-xs)', fontWeight: 700 }}
        >
          {problem}
        </p>
      ) : (
        repay &&
        account.balance > 0 && (
          <button
            type="button"
            onClick={() => setText(String(Math.round(account.balance)))}
            className="tap tnum mt-2 rounded-full px-3 py-1.5"
            style={{
              background: 'var(--color-primary-soft)',
              color: 'var(--color-primary)',
              fontSize: 12,
              fontWeight: 800,
            }}
          >
            전액 {fmt(account.balance)}원
          </button>
        )
      )}

      <p
        className="mb-2 mt-4"
        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
      >
        {repay ? '입금 계좌' : '출금 계좌'}
      </p>
      {banks.length === 0 ? (
        <p style={{ color: 'var(--color-text-4)', fontSize: 'var(--text-sm)' }}>계좌 없음</p>
      ) : (
        <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1">
          {banks.map((b) => {
            const on = b.id === bankId;
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => setBankId(b.id)}
                className="tap shrink-0 rounded-xl px-3.5 py-2.5"
                style={{
                  background: on ? 'var(--color-primary)' : 'var(--color-gray-100)',
                  color: on ? '#fff' : 'var(--color-text-2)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 700,
                }}
              >
                {b.name}
              </button>
            );
          })}
        </div>
      )}

      <div className="h-4" />
      <DatePickerSection date={date} onChange={setDate} bare pastOnly />

      <div className="mt-4 flex gap-2">
        <button
          type="button"
          onClick={onBack}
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
          onClick={submit}
          className="tap tnum h-12 flex-[2] rounded-xl"
          style={{
            background: valid ? 'var(--color-primary)' : 'var(--color-gray-200)',
            color: valid ? '#fff' : 'var(--color-text-4)',
            fontSize: 'var(--text-sm)',
            fontWeight: 700,
          }}
        >
          {amount > 0 ? `${fmt(amount)}원 ${repay ? '받았어요' : '빌려줬어요'}` : '금액'}
        </button>
      </div>
    </Sheet>
  );
}

function DateField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="mb-3">
      <span
        className="mb-1.5 block"
        style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
      >
        {label}
      </span>
      <input
        type="date"
        value={DAY.test(value) ? value : ''}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        className="tnum h-12 w-full min-w-0 rounded-xl px-3 outline-none"
        style={{
          background: 'var(--color-gray-100)',
          color: 'var(--color-text-1)',
          fontSize: 'var(--text-sm)',
          fontWeight: 500,
        }}
      />
    </div>
  );
}
