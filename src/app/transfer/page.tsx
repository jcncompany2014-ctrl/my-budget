'use client';

import { ArrowLeftRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import DatePickerSection from '@/components/DatePickerSection';
import BankIcon from '@/components/icons/BankIcon';
import CardIcon from '@/components/icons/CardIcon';
import Keypad from '@/components/Keypad';
import { useMode } from '@/components/ModeProvider';
import Money from '@/components/Money';
import { useToast } from '@/components/Toast';
import Sheet from '@/components/ui/Sheet';
import { useAllAccounts } from '@/lib/accounts';
import { fmt } from '@/lib/format';
import { useLoans } from '@/lib/loans';
import { defaultTransferTarget, lendsByDefault, plainTransferAccounts } from '@/lib/owner-ledger';
import { addTransactions, allTransactions, useAllTransactions } from '@/lib/storage';
import {
  buildTransferLegs,
  findDepositAccount,
  newDepositAccount,
  stampAt,
  TRANSFER_KIND_LABEL,
  type TransferKind,
  transferKind,
} from '@/lib/transfers';
import type { Account } from '@/lib/types';
import { lendToBusiness } from '@/lib/use-reimburse';

/** Stands in for the 임차보증금 account until the first deposit creates it. */
const NEW_DEPOSIT_ID = '__new-deposit__';

const isCashLike = (a: Account) => a.type === 'bank' || a.type === 'cash';

export default function TransferPage() {
  const router = useRouter();
  const toast = useToast();
  const { mode } = useMode();
  const { accounts, add: addAccount, remove: removeAccount } = useAllAccounts();
  const { items: loans } = useLoans();
  const { tx: history, remove } = useAllTransactions();

  const [amount, setAmount] = useState('');
  const [fromId, setFromId] = useState<string>('');
  const [toId, setToId] = useState<string>('');
  const [toTouched, setToTouched] = useState(false);
  const [memo, setMemo] = useState('');
  const [date, setDate] = useState<Date>(() => new Date());
  // Untouched, the transfer is stamped when it is saved — not when the screen opened.
  const [dateTouched, setDateTouched] = useState(false);
  // Personal → business cash: 대여 or 출자 as picked; unpicked, what the last
  // such move was (lendsByDefault).
  const [lendPick, setLendPick] = useState<boolean | null>(null);

  // Starts filled in: money leaves the main account of the ledger on screen,
  // and goes where it went the last time it left that account (after a 대여,
  // the business account — never the 사업자 대여금 alone).
  useEffect(() => {
    if (fromId || accounts.length === 0) return;
    const mine = accounts.filter((a) => a.scope === mode && a.type !== 'receivable');
    const start = mine.find((a) => a.main) ?? mine.find((a) => a.type !== 'card') ?? mine[0];
    if (start) setFromId(start.id);
  }, [accounts, mode, fromId]);
  useEffect(() => {
    if (toTouched || !fromId) return;
    setToId(defaultTransferTarget(history, accounts, fromId));
  }, [fromId, toTouched, history, accounts]);

  // The 임차보증금 account exists only once a deposit has been paid; until then
  // the 보증금 shortcut points at a stand-in that the transfer creates.
  const deposit = findDepositAccount(accounts);
  const standIn = useMemo(() => newDepositAccount(NEW_DEPOSIT_ID), []);
  // Never the 사업자 대여금: it moves by 대여 (below) or 대여금 돌려받기 (/reimburse).
  const open = useMemo(() => plainTransferAccounts(accounts), [accounts]);
  const lentKept = open.length < accounts.length;
  const pickable = useMemo(
    () => (toId === NEW_DEPOSIT_ID || fromId === NEW_DEPOSIT_ID ? [...open, standIn] : open),
    [open, standIn, toId, fromId],
  );
  const fromAcc = pickable.find((a) => a.id === fromId);
  const toAcc = pickable.find((a) => a.id === toId);
  const byAccounts: TransferKind = fromAcc && toAcc ? transferKind(fromAcc, toAcc) : 'plain';
  const canLend =
    byAccounts === 'capital' && !!fromAcc && !!toAcc && isCashLike(fromAcc) && isCashLike(toAcc);
  const lendDefault = useMemo(
    () => canLend && lendPick === null && lendsByDefault(history, accounts, loans),
    [canLend, lendPick, history, accounts, loans],
  );
  const kind: TransferKind = canLend && (lendPick ?? lendDefault) ? 'lend' : byAccounts;

  const valid =
    !!fromAcc &&
    !!toAcc &&
    fromAcc.id !== toAcc.id &&
    fromAcc.id !== NEW_DEPOSIT_ID &&
    Number(amount) > 0;

  // Shortcuts for the money between the owner and the business.
  const mainOf = (scope: Account['scope']) => {
    const cash = accounts.filter((a) => a.scope === scope && isCashLike(a));
    return cash.find((a) => a.main) ?? cash[0];
  };
  const myMain = mainOf('personal');
  const bizMain = mainOf('business');
  const presets: { kind: TransferKind; from?: Account; to?: Account }[] = [
    { kind: 'capital', from: myMain, to: bizMain },
    { kind: 'lend', from: myMain, to: bizMain },
    { kind: 'draw', from: bizMain, to: myMain },
    { kind: 'deposit', from: bizMain, to: deposit ?? standIn },
  ];
  const applyPreset = (p: (typeof presets)[number]) => {
    if (!p.from || !p.to) return;
    setToTouched(true);
    setFromId(p.from.id);
    setToId(p.to.id);
    if (p.kind === 'lend' || p.kind === 'capital') setLendPick(p.kind === 'lend');
  };
  const lend = presets.find((p) => p.kind === 'lend');
  const onLend = lend?.from && lend.to ? () => applyPreset(lend) : undefined;

  const submit = () => {
    if (!valid || !fromAcc || !toAcc) return;
    const when = stampAt(date, dateTouched).toISOString();
    if (kind === 'lend') {
      // 대여: the 사업자 대여금 and the 대표 차입금 grow with it (created the first time).
      const r = lendToBusiness({
        amount: Number(amount),
        personal: fromAcc,
        business: toAcc,
        date: when,
        memo: memo.trim(),
      });
      if (!r) return;
      toast.show(`${TRANSFER_KIND_LABEL.lend} · ${toAcc.name}(으)로 ${fmt(r.amount)}원`, {
        variant: 'success',
        durationMs: 4500,
        action: {
          label: '되돌리기',
          onClick: () => {
            r.undo();
            toast.show('취소됨', 'info');
          },
        },
      });
      router.back();
      return;
    }
    // The first deposit creates the 임차보증금 account (before the rows, so its balance moves).
    let target = toAcc;
    let created: Account | null = null;
    if (toAcc.id === NEW_DEPOSIT_ID) {
      created = newDepositAccount();
      addAccount(created);
      target = created;
    }
    const legs = buildTransferLegs({
      fromAcc,
      toAcc: target,
      amount: Number(amount),
      date: when,
      memo: memo.trim(),
    });
    // One write for both legs — never a transfer with only one side saved.
    addTransactions(legs);
    const label = kind === 'plain' ? '' : `${TRANSFER_KIND_LABEL[kind]} · `;
    toast.show(`${label}${target.name}(으)로 ${fmt(Number(amount))}원`, {
      variant: 'success',
      durationMs: 4500,
      action: {
        label: '되돌리기',
        onClick: () => {
          // Removing one leg takes its pair with it.
          remove(legs[0].id);
          // …and an account this transfer created goes too, if nothing else uses it.
          if (created && !allTransactions().some((t) => t.acc === created?.id)) {
            removeAccount(created.id);
          }
          toast.show('취소됨', 'info');
        },
      },
    });
    router.back();
  };

  const swap = () => {
    setToTouched(true);
    setFromId(toId);
    setToId(fromId);
  };

  return (
    <div className="flex min-h-dvh flex-col" style={{ background: 'var(--color-card)' }}>
      <header className="flex items-center justify-between px-3 pt-3">
        <button
          type="button"
          onClick={() => router.back()}
          className="tap rounded-full px-3 py-2 font-medium"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)' }}
        >
          취소
        </button>
        <h1 style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 600 }}>
          계좌 이체
        </h1>
        <div className="w-12" />
      </header>

      <section className="px-6 pb-3 pt-5 text-center">
        <p className="tnum text-[40px] font-bold tracking-tight">
          {Number(amount) > 0 ? (
            <>
              <span style={{ color: 'var(--color-text-1)' }}>{fmt(Number(amount))}</span>
              <span className="ml-1 text-[26px]" style={{ color: 'var(--color-text-3)' }}>
                원
              </span>
            </>
          ) : (
            <span style={{ color: 'var(--color-text-4)' }}>0원</span>
          )}
        </p>
        {/* Fixed height so the keypad does not jump when the tag appears. */}
        <p className="mt-1 flex h-5 items-center justify-center gap-1">
          {canLend
            ? (['lend', 'capital'] as const).map((k) => {
                const on = kind === k;
                return (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setLendPick(k === 'lend')}
                    className="tap rounded-full px-2 py-0.5"
                    style={{
                      background: on ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                      color: on ? 'var(--color-primary-ink)' : 'var(--color-text-3)',
                      fontSize: 'var(--text-xxs)',
                      fontWeight: 600,
                    }}
                  >
                    {TRANSFER_KIND_LABEL[k]}
                  </button>
                );
              })
            : kind !== 'plain' && (
                <span
                  className="rounded-full px-2 py-0.5"
                  style={{
                    background: 'var(--color-primary-soft)',
                    color: 'var(--color-primary-ink)',
                    fontSize: 'var(--text-xxs)',
                    fontWeight: 600,
                  }}
                >
                  {TRANSFER_KIND_LABEL[kind]}
                </span>
              )}
        </p>
      </section>

      {bizMain && (
        <section className="no-scrollbar flex gap-1.5 overflow-x-auto px-4 pb-2">
          {presets.map((p) => {
            const on = kind === p.kind;
            return (
              <button
                key={p.kind}
                type="button"
                disabled={!p.from || !p.to}
                onClick={() => applyPreset(p)}
                className="tap shrink-0 rounded-full px-3 py-1.5 disabled:opacity-40"
                style={{
                  background: on ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                  color: on ? 'var(--color-primary-ink)' : 'var(--color-text-2)',
                  boxShadow: on ? 'inset 0 0 0 1.5px var(--color-primary)' : 'none',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                }}
              >
                {TRANSFER_KIND_LABEL[p.kind]}
              </button>
            );
          })}
        </section>
      )}

      <section className="relative grid grid-cols-2 gap-2 px-4 pb-2">
        <AccountPicker
          label="보낼 계좌"
          accounts={pickable}
          selectedId={fromId}
          onSelect={setFromId}
          excludeId={toId}
          lentKept={lentKept}
          onLend={onLend}
        />
        <AccountPicker
          label="받을 계좌"
          accounts={pickable}
          selectedId={toId}
          onSelect={(id) => {
            setToTouched(true);
            setToId(id);
          }}
          excludeId={fromId}
          lentKept={lentKept}
          onLend={onLend}
        />
        <button
          type="button"
          onClick={swap}
          disabled={!fromId || !toId}
          className="tap absolute left-1/2 top-1/2 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full disabled:opacity-40"
          style={{
            background: 'var(--color-card)',
            boxShadow: '0 1px 4px rgba(20, 28, 40, 0.14)',
            marginTop: -4,
          }}
          aria-label="보낼 계좌와 받을 계좌 바꾸기"
        >
          <ArrowLeftRight size={16} strokeWidth={2.4} color="var(--color-text-2)" />
        </button>
      </section>

      <section className="flex flex-col gap-2 px-4 pb-2">
        <DatePickerSection
          date={date}
          onChange={(d) => {
            setDate(d);
            setDateTouched(true);
          }}
          bare
        />
        <input
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
          placeholder="메모"
          enterKeyHint="done"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
          }}
          className="h-12 w-full rounded-xl px-4 outline-none"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-base)',
            fontWeight: 500,
          }}
        />
      </section>

      <div className="flex-1" />

      <Keypad value={amount} onChange={setAmount} />

      <div
        className="px-4 pb-6 pt-2"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 16px)' }}
      >
        <button
          type="button"
          disabled={!valid}
          onClick={submit}
          className="tap h-14 w-full rounded-2xl tracking-tight"
          style={{
            fontSize: 'var(--text-base)',
            fontWeight: 600,
            background: valid ? 'var(--color-primary)' : 'var(--color-gray-200)',
            color: valid ? '#fff' : 'var(--color-text-4)',
          }}
        >
          이체하기
        </button>
      </div>
    </div>
  );
}

function AccountPicker({
  label,
  accounts,
  selectedId,
  onSelect,
  excludeId,
  lentKept,
  onLend,
}: {
  label: string;
  accounts: Account[];
  selectedId: string;
  onSelect: (id: string) => void;
  excludeId?: string;
  /** A 사업자 대여금 exists, left out of `accounts`: say where it moves instead. */
  lentKept?: boolean;
  /** Sets up a 대여 (undefined without both main accounts). */
  onLend?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = accounts.find((a) => a.id === selectedId);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="tap rounded-2xl px-4 py-3 text-left"
        style={{ background: 'var(--color-gray-100)' }}
      >
        <p
          style={{
            color: 'var(--color-text-3)',
            fontSize: 'var(--text-xxs)',
            fontWeight: 500,
          }}
        >
          {label}
        </p>
        {selected ? (
          <>
            <p
              className="mt-1 truncate"
              style={{
                color: 'var(--color-text-1)',
                fontSize: 'var(--text-base)',
                fontWeight: 600,
              }}
            >
              {selected.name}
            </p>
            <p
              className="tnum mt-0.5"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
            >
              {selected.id === NEW_DEPOSIT_ID
                ? '새 계좌 · 사업'
                : `${fmt(Math.abs(selected.balance))}원 · ${selected.scope === 'business' ? '사업' : '개인'}`}
            </p>
          </>
        ) : (
          <p
            className="mt-1"
            style={{ color: 'var(--color-text-4)', fontSize: 'var(--text-base)', fontWeight: 600 }}
          >
            선택
          </p>
        )}
      </button>

      {open && (
        <Sheet open onClose={() => setOpen(false)}>
          <h3
            className="mb-3"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 600 }}
          >
            {label}
          </h3>
          <Group
            label="개인 계좌"
            accounts={accounts.filter((a) => a.scope === 'personal')}
            excludeId={excludeId}
            onPick={(id) => {
              onSelect(id);
              setOpen(false);
            }}
            selectedId={selectedId}
          />
          <Group
            label="사업 계좌"
            accounts={accounts.filter((a) => a.scope === 'business')}
            excludeId={excludeId}
            onPick={(id) => {
              onSelect(id);
              setOpen(false);
            }}
            selectedId={selectedId}
          />
          {lentKept && (
            <p
              className="mt-2 text-center"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
            >
              사업자 대여금은{' '}
              {onLend ? (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onLend();
                  }}
                  className="tap"
                  style={{ color: 'var(--color-primary-ink)', fontWeight: 600 }}
                >
                  대여
                </button>
              ) : (
                '대여'
              )}
              {' · '}
              <Link
                href="/reimburse"
                className="tap"
                style={{ color: 'var(--color-primary-ink)', fontWeight: 600 }}
              >
                대여금 돌려받기
              </Link>
              로 기록해요
            </p>
          )}
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="tap mt-4 h-12 w-full rounded-xl"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            닫기
          </button>
        </Sheet>
      )}
    </>
  );
}

function Group({
  label,
  accounts,
  selectedId,
  excludeId,
  onPick,
}: {
  label: string;
  accounts: Account[];
  selectedId: string;
  excludeId?: string;
  onPick: (id: string) => void;
}) {
  if (accounts.length === 0) return null;
  return (
    <>
      <p
        className="mb-2 mt-1"
        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 600 }}
      >
        {label}
      </p>
      <div className="mb-2 space-y-1.5">
        {accounts.map((a) => {
          const disabled = a.id === excludeId;
          const sel = a.id === selectedId;
          return (
            <button
              key={a.id}
              type="button"
              disabled={disabled}
              onClick={() => onPick(a.id)}
              className="tap flex w-full items-center justify-between rounded-xl px-4 py-3 disabled:opacity-30"
              style={{
                background: sel ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                border: `2px solid ${sel ? 'var(--color-primary)' : 'transparent'}`,
              }}
            >
              <div className="flex items-center gap-3">
                {a.type === 'card' ? (
                  <CardIcon name={a.bank || a.name} size={36} />
                ) : (
                  <BankIcon name={a.bank || a.name} size={36} />
                )}
                <span
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-base)',
                    fontWeight: 500,
                  }}
                >
                  {a.name}
                </span>
              </div>
              <Money
                value={a.balance}
                sign={a.type === 'card' ? 'negative' : 'auto'}
                style={{
                  color: a.type === 'card' ? 'var(--color-danger-ink)' : 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 600,
                }}
              />
            </button>
          );
        })}
      </div>
    </>
  );
}
