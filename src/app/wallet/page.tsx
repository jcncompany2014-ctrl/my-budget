'use client';

import { ArrowLeftRight, HandCoins, Landmark, LineChart } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useMemo, useState } from 'react';
import BankIcon from '@/components/icons/BankIcon';
import CardIcon from '@/components/icons/CardIcon';
import { useMode } from '@/components/ModeProvider';
import Money from '@/components/Money';
import NetWorthTrend from '@/components/NetWorthTrend';
import { SkeletonHome } from '@/components/Skeleton';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import EmptyState from '@/components/ui/EmptyState';
import { IconDisplay } from '@/components/ui/IconPicker';
import Sheet from '@/components/ui/Sheet';
import { isLocked } from '@/lib/account-kinds';
import { updateAccount, useAccounts } from '@/lib/accounts';
import { nextBill } from '@/lib/card-billing';
import { computeMonthlyInterest, useCreditLines } from '@/lib/credit-lines';
import { daysUntilKey, localDayKey } from '@/lib/dates';
import { fmt, fmtShort } from '@/lib/format';
import { useInvestments } from '@/lib/investments';
import { loanOutlook, useLoans } from '@/lib/loans';
import { type CashSplit, computeNetWorth, type NetWorth, splitCash } from '@/lib/net-worth';
import { isOwnerLoanDebt, isOwnerLoanReceivable } from '@/lib/owner-ledger';
import { usePrinciples } from '@/lib/principles';
import { useHoldingQuotes } from '@/lib/quotes';
import { friendReceivables, monthsLabel, receivableSummary } from '@/lib/receivables';
import { isActiveAt, useAllRecurring } from '@/lib/recurring';
import { presetSearch } from '@/lib/search-view';
import { addTransactions, removeTransaction, useAllTransactions } from '@/lib/storage';
import type {
  Account,
  Investment,
  LineOfCredit,
  Loan,
  RecurringItem,
  Scope,
  Transaction,
} from '@/lib/types';
import { useReimburseDue } from '@/lib/use-reimburse';

/* ─── Small formatters ─────────────────────────────────────────────────── */

const md = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;
const ym = (d: Date) => `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}`;
/** '약 39만' — or exact won below 1만. */
const approx = (won: number) => (Math.abs(won) >= 10_000 ? `약 ${fmtShort(won)}` : `${fmt(won)}원`);
/** 'N만' with thousands separators, for value/target pairs ('690/1,000만'). */
const man = (won: number) => Math.round(won / 10_000).toLocaleString('ko-KR');
const signed = (won: number) => `${won < 0 ? '−' : ''}${fmt(won)}`;
const per = (every: number) =>
  every === 1 ? '월' : every === 3 ? '분기' : every === 12 ? '연' : `${every}개월`;

/** '확인 12일 전' for a balance last confirmed against the bank or card app. */
function checkedAgo(iso: string | undefined): string {
  if (!iso) return '확인 안 함';
  const days = -daysUntilKey(localDayKey(iso));
  return days <= 0 ? '오늘 확인' : `확인 ${days}일 전`;
}

/** '만기 D-412' / '만기 오늘' / '만기 지남'. */
function maturityLabel(day: string | undefined): string | null {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const n = daysUntilKey(day);
  return n > 0 ? `만기 D-${n}` : n === 0 ? '만기 오늘' : '만기 지남';
}

export default function WalletPage() {
  const { accounts, ready } = useAccounts();
  const { items: loans, ready: loansReady } = useLoans();
  const { items: creditLines } = useCreditLines();
  const { items: investmentItems, ready: invReady } = useInvestments();
  const { items: recurring } = useAllRecurring();
  const { value: principles } = usePrinciples();
  const { tx: allTx } = useAllTransactions();
  const reimburseDue = useReimburseDue();
  const { mode } = useMode();
  const [checking, setChecking] = useState<Account | null>(null);

  const modeInvestments = useMemo(
    () => investmentItems.filter((i) => i.scope === mode),
    [investmentItems, mode],
  );
  const modeLoans = useMemo(() => loans.filter((l) => l.scope === mode), [loans, mode]);
  const split = useMemo(() => splitCash(accounts, recurring), [accounts, recurring]);
  const groups = useMemo(() => {
    const invAccounts = accounts.filter((a) => a.type === 'investment');
    // The one personal investment account without a target of its own follows 돈의 골격.
    const untargeted = invAccounts.filter((a) => a.scope === 'personal' && !a.target);
    return {
      cards: accounts.filter((a) => a.type === 'card'),
      invAccounts,
      defaultTargetId: untargeted.length === 1 ? untargeted[0].id : null,
      ownerLoans: accounts.filter((a) => isOwnerLoanReceivable(a) && a.balance !== 0),
      // Business receivables (보증금 …) stay plain rows; friends are summed up.
      otherReceivables: accounts.filter((a) => a.type === 'receivable' && a.scope === 'business'),
    };
  }, [accounts]);

  const friends = useMemo(
    () =>
      mode === 'personal'
        ? friendReceivables(
            accounts.filter((a) => a.scope === 'personal'),
            allTx,
          )
        : [],
    [accounts, allTx, mode],
  );
  const friendSum = useMemo(() => receivableSummary(friends), [friends]);

  // What went into each investment account this month (transfers in − out).
  const monthFlow = useMemo(() => {
    const ids = new Set(groups.invAccounts.map((a) => a.id));
    const out = new Map<string, number>();
    if (ids.size === 0) return out;
    const month = localDayKey(new Date()).slice(0, 7);
    for (const t of allTx) {
      if (!ids.has(t.acc) || !t.transferPairId) continue;
      if (localDayKey(t.date).slice(0, 7) !== month) continue;
      out.set(t.acc, (out.get(t.acc) ?? 0) + t.amount);
    }
    return out;
  }, [groups.invAccounts, allTx]);

  // 정기 납입 into each account (적금 · 청약 · 공제), per month and per year.
  const inflow = useMemo(() => {
    const now = new Date();
    const out = new Map<string, { monthly: number; yearly: number }>();
    for (const r of recurring) {
      if (!r.toAcc || !isActiveAt(r, now)) continue;
      const cur = out.get(r.toAcc) ?? { monthly: 0, yearly: 0 };
      if ((r.everyMonths ?? 1) === 12) cur.yearly += r.amount;
      else cur.monthly += r.amount;
      out.set(r.toAcc, cur);
    }
    return out;
  }, [recurring]);

  if (!ready || !loansReady || !invReady) {
    return <SkeletonHome />;
  }

  const empty = accounts.length === 0 && modeLoans.length === 0 && modeInvestments.length === 0;

  // Built here, rendered inside the live part: a quote tick redraws the live
  // part only — these elements are the same objects, so React skips them.
  const beforeInvest = (
    <>
      {empty && (
        <section className="px-5 pt-3">
          <EmptyState
            icon={Landmark}
            iconColor="#3182F6"
            title={`${mode === 'business' ? '사업 계좌' : '개인 계좌'}가 없어요`}
          />
        </section>
      )}

      {split.spendable.length > 0 && (
        <Section title="바로 쓸 돈">
          {split.spendable.map((a) => (
            <AccountCard
              key={a.id}
              account={a}
              onCheck={setChecking}
              note={a.target ? targetNote(a.balance, a.target) : undefined}
            />
          ))}
        </Section>
      )}

      {split.locked.length > 0 && (
        <Section title="저축·청약·공제">
          {split.locked.map((a) => (
            <AccountCard
              key={a.id}
              account={a}
              onCheck={setChecking}
              note={savingNote(a, inflow.get(a.id))}
            />
          ))}
        </Section>
      )}
    </>
  );

  const afterInvest = (
    <>
      {mode === 'personal' &&
        (reimburseDue > 0 || groups.ownerLoans.length > 0 || friends.length > 0) && (
          <Section title="받을 돈">
            {reimburseDue > 0 && (
              <ReimburseCard label="사업 대납" amount={reimburseDue} tone="text" />
            )}
            {groups.ownerLoans.map((a) => (
              <OwnerLoanRow key={a.id} name={a.name} amount={a.balance} />
            ))}
            {friends.length > 0 && (
              <Link
                href="/receivables"
                className="tap flex items-center gap-3 rounded-2xl px-4 py-4"
                style={{ background: 'var(--color-card)' }}
              >
                <RoundIcon>
                  <HandCoins size={20} strokeWidth={2.2} />
                </RoundIcon>
                <div className="min-w-0 flex-1">
                  <p style={titleStyle}>빌려준 돈</p>
                  <p className="truncate" style={subStyle}>
                    {friendSum.count > 0
                      ? `친구 ${friendSum.count}명${
                          friendSum.oldestMonths !== null
                            ? ` · 가장 오래된 ${monthsLabel(friendSum.oldestMonths)}`
                            : ''
                        }`
                      : '다 받았어요'}
                  </p>
                </div>
                <Money value={friendSum.total} sign="never" style={amountStyle} />
              </Link>
            )}
          </Section>
        )}

      {mode === 'business' && groups.otherReceivables.length > 0 && (
        <Section title="받을 돈">
          {groups.otherReceivables.map((a) => (
            <AccountCard key={a.id} account={a} onCheck={setChecking} />
          ))}
        </Section>
      )}

      {mode === 'business' && reimburseDue > 0 && (
        <Section title="갚을 돈">
          <ReimburseCard label="대표 대납" amount={reimburseDue} tone="danger" />
        </Section>
      )}

      {groups.cards.length > 0 && (
        <Section title="카드">
          {groups.cards.map((a) => (
            <CardRow key={a.id} card={a} tx={allTx} onCheck={setChecking} />
          ))}
        </Section>
      )}

      {(modeLoans.length > 0 || creditLines.length > 0) && (
        <Section
          title="대출"
          right={
            <Link
              href="/settings/loans"
              style={{ color: 'var(--color-primary)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
            >
              관리
            </Link>
          }
        >
          {modeLoans.map((l) => (
            <LoanRow key={l.id} loan={l} />
          ))}
          {creditLines.map((l) => (
            <CreditLineRow key={l.id} line={l} />
          ))}
        </Section>
      )}

      <div className="h-6" />
    </>
  );

  return (
    <>
      <TopBar
        title={mode === 'business' ? '사업 자산' : '개인 자산'}
        right={
          <Link
            href="/settings/accounts"
            className="tap rounded-full px-3 py-2"
            style={{ color: 'var(--color-primary)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
          >
            관리
          </Link>
        }
      />

      <LiveWallet
        mode={mode}
        accounts={accounts}
        investments={modeInvestments}
        loans={modeLoans}
        creditLines={creditLines}
        reimburseDue={reimburseDue}
        split={split}
        invAccounts={groups.invAccounts}
        defaultTargetId={groups.defaultTargetId}
        investTarget={principles.investTarget}
        monthFlow={monthFlow}
        recurring={recurring}
        onCheck={setChecking}
        beforeInvest={beforeInvest}
        afterInvest={afterInvest}
      />

      {checking && (
        <BalanceSheet
          // A balance moved by a notice while the sheet is open shows the new figure.
          account={accounts.find((a) => a.id === checking.id) ?? checking}
          onClose={() => setChecking(null)}
        />
      )}
    </>
  );
}

/* ─── Live part: everything that moves with a quote ───────────────────── */

function LiveWallet({
  mode,
  accounts,
  investments,
  loans,
  creditLines,
  reimburseDue,
  split,
  invAccounts,
  defaultTargetId,
  investTarget,
  monthFlow,
  recurring,
  onCheck,
  beforeInvest,
  afterInvest,
}: {
  mode: Scope;
  accounts: Account[];
  investments: Investment[];
  loans: Loan[];
  creditLines: LineOfCredit[];
  reimburseDue: number;
  split: CashSplit;
  invAccounts: Account[];
  defaultTargetId: string | null;
  investTarget: number;
  monthFlow: Map<string, number>;
  recurring: RecurringItem[];
  onCheck: (a: Account) => void;
  beforeInvest: ReactNode;
  afterInvest: ReactNode;
}) {
  const { quotes } = useHoldingQuotes(investments);
  const nw = computeNetWorth({
    accounts,
    investments,
    loans,
    creditLines,
    quotes,
    owedToMe: mode === 'personal' ? reimburseDue : 0,
    owedToOwner: mode === 'business' ? reimburseDue : 0,
  });
  const cards = accounts.some((a) => a.type === 'card');
  const locLimit = creditLines.reduce((s, l) => s + l.limit, 0);

  return (
    <>
      <section className="px-5 pb-2 pt-1">
        <p
          className="flex items-center gap-1.5"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
        >
          순자산
          {nw.fxWaiting > 0 && <Chip>환율 대기</Chip>}
        </p>
        <p
          className="tnum mt-1 block tracking-tight"
          style={{
            fontSize: 'var(--text-3xl)',
            fontWeight: 800,
            color: nw.net >= 0 ? 'var(--color-text-1)' : 'var(--color-danger)',
            letterSpacing: '-0.025em',
          }}
        >
          {signed(nw.net)}원
        </p>
        <NetWorthTrend scope={mode} current={nw.net} />
      </section>

      <section className="grid grid-cols-2 gap-2 px-5 pb-3 pt-1 tabular-nums">
        <SummaryRow label="바로 쓸 돈" value={split.spendableTotal} tone="text" />
        {split.locked.length > 0 && (
          <SummaryRow label="묶인 돈" value={split.lockedTotal} tone="text" />
        )}
        {(invAccounts.length > 0 || investments.length > 0) && (
          <SummaryRow label="투자" value={nw.investment} tone="text" />
        )}
        {cards && (
          <SummaryRow label="카드 사용" value={Math.abs(nw.cardDebt)} tone="danger" prefix="−" />
        )}
        {loans.length > 0 && (
          <SummaryRow label="대출 잔액" value={nw.loanDebt} tone="danger" prefix="−" />
        )}
        {nw.receivable > 0 && <SummaryRow label="받을 돈" value={nw.receivable} tone="text" />}
        {nw.ownerPayable > 0 && (
          <SummaryRow label="대표 대납" value={nw.ownerPayable} tone="danger" prefix="−" />
        )}
        {nw.creditLineUsed > 0 && (
          <SummaryRow
            label={`마이너스 사용 (한도 ${fmtShort(locLimit)})`}
            value={nw.creditLineUsed}
            tone="danger"
            prefix="−"
          />
        )}
      </section>

      {(nw.pnl || nw.fxWaiting > 0) && <PnlCard nw={nw} />}

      {beforeInvest}

      {(invAccounts.length > 0 || nw.unlinked.length > 0) && (
        <Section title="투자">
          {invAccounts.map((a) => (
            <InvestmentRow
              key={a.id}
              account={a}
              nw={nw}
              target={a.target || (a.id === defaultTargetId ? investTarget : 0)}
              flow={monthFlow.get(a.id) ?? 0}
              locked={isLocked(a, recurring)}
              onCheck={onCheck}
            />
          ))}
          {nw.unlinked.length > 0 && (
            <Link
              href="/settings/investments"
              className="tap flex w-full items-center gap-3 rounded-2xl px-4 py-4 text-left"
              style={{ background: 'var(--color-card)' }}
            >
              <div
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white"
                style={{ background: '#8B95A1' }}
              >
                <LineChart size={22} strokeWidth={2.2} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate" style={titleStyle}>
                  연동 안 된 종목
                </p>
                <p className="truncate" style={subStyle}>
                  {nw.unlinked.length}개 · 계좌 연결 필요
                </p>
              </div>
              <Money value={nw.unlinkedValue} sign="never" style={amountStyle} />
            </Link>
          )}
        </Section>
      )}

      {afterInvest}
    </>
  );
}

/** 투자 손익 over the holdings — 예수금 and typed balances are not a gain. */
function PnlCard({ nw }: { nw: NetWorth }) {
  const waiting = nw.fxWaiting > 0 || !nw.pnl;
  const pnl = nw.pnl ? nw.pnl.value - nw.pnl.cost : 0;
  const pct = nw.pnl && nw.pnl.cost > 0 ? (pnl / nw.pnl.cost) * 100 : 0;
  const up = pnl >= 0;
  const tone = waiting
    ? 'var(--color-text-2)'
    : up
      ? 'var(--color-primary)'
      : 'var(--color-danger)';
  return (
    <section className="px-5 pb-3">
      <Link
        href="/settings/investments"
        className="tap flex items-center justify-between rounded-2xl px-4 py-3"
        style={{
          background: waiting
            ? 'var(--color-card)'
            : up
              ? 'var(--color-primary-soft)'
              : 'var(--color-danger-soft)',
        }}
      >
        <div>
          <p style={{ color: tone, fontSize: 11, fontWeight: 800 }}>투자 손익</p>
          <p
            className="tnum mt-0.5"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 800 }}
          >
            {waiting ? '—' : `${up ? '+' : '−'}${fmt(pnl)}원`}
          </p>
        </div>
        <div className="text-right">
          {waiting ? (
            <Chip>환율 대기</Chip>
          ) : (
            <span
              className="rounded-full px-2.5 py-1 tnum"
              style={{
                background: 'rgba(255,255,255,0.6)',
                color: tone,
                fontSize: 12,
                fontWeight: 800,
              }}
            >
              {up ? '+' : '−'}
              {Math.abs(pct).toFixed(2)}%
            </span>
          )}
          {nw.pnl && !waiting && (
            <p
              className="tnum mt-1"
              style={{ color: 'var(--color-text-3)', fontSize: 10, fontWeight: 600 }}
            >
              평단 {man(nw.pnl.cost)}만 → {man(nw.pnl.value)}만
            </p>
          )}
        </div>
      </Link>
    </section>
  );
}

/** An investment account: its holdings live, plus 예수금, and how far it is from its target. */
function InvestmentRow({
  account,
  nw,
  target,
  flow,
  locked,
  onCheck,
}: {
  account: Account;
  nw: NetWorth;
  target: number;
  flow: number;
  locked: boolean;
  onCheck: (a: Account) => void;
}) {
  const holdings = nw.accountHoldings(account);
  const value = nw.accountValue(account);
  // Gain over the holdings that have a cost — 예수금 is not a gain.
  const gain = nw.accountPnl(account);
  const pnl = gain ? gain.value - gain.cost : 0;
  const pct = gain ? (pnl / gain.cost) * 100 : 0;
  const maturity = locked ? maturityLabel(account.maturity) : null;
  const sub = [
    holdings > 0 ? `${holdings}개 종목` : account.bank,
    holdings > 0 && account.balance !== 0 ? `예수금 ${fmtShort(account.balance)}원` : null,
    locked ? (maturity ?? '묶인 돈') : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const body = (
    <>
      <div className="flex w-full items-center gap-3">
        <BankIcon name={account.bank || account.name} size={44} />
        <div className="min-w-0 flex-1">
          <p className="truncate" style={titleStyle}>
            {account.name}
          </p>
          <p className="truncate" style={subStyle}>
            {sub}
          </p>
        </div>
        <div className="text-right">
          <Money value={value} sign="auto" style={amountStyle} />
          {gain && (
            <p
              className="tnum"
              style={{
                fontSize: 11,
                color: pnl >= 0 ? 'var(--color-primary)' : 'var(--color-danger)',
                fontWeight: 700,
              }}
            >
              {pnl >= 0 ? '+' : '−'}
              {Math.abs(pct).toFixed(2)}%
            </p>
          )}
        </div>
      </div>
      {target > 0 && <TargetBar value={value} target={target} flow={flow} />}
    </>
  );
  // With holdings the figure comes from the quotes; without, it is a typed balance to confirm.
  return holdings > 0 ? (
    <Link
      href="/settings/investments"
      className="tap block w-full rounded-2xl px-4 py-4 text-left"
      style={{ background: 'var(--color-card)' }}
    >
      {body}
    </Link>
  ) : (
    <button
      type="button"
      onClick={() => onCheck(account)}
      className="tap block w-full rounded-2xl px-4 py-4 text-left"
      style={{ background: 'var(--color-card)' }}
    >
      {body}
    </button>
  );
}

/** '690/1,000만 · 69% · 이번 달 +0원' with a bar. */
function TargetBar({ value, target, flow }: { value: number; target: number; flow: number }) {
  const pct = target > 0 ? Math.max(0, Math.round((value / target) * 100)) : 0;
  return (
    <div className="mt-3">
      <div
        className="h-1.5 overflow-hidden rounded-full"
        style={{ background: 'var(--color-gray-150)' }}
      >
        <div
          className="h-full rounded-full"
          style={{ width: `${Math.min(100, pct)}%`, background: 'var(--color-primary)' }}
        />
      </div>
      <p
        className="tnum mt-1.5 truncate"
        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 600 }}
      >
        <span style={{ color: 'var(--color-text-1)', fontWeight: 800 }}>
          {man(value)}/{man(target)}만
        </span>{' '}
        · {pct}% · 이번 달 {flow >= 0 ? '+' : '−'}
        {fmt(flow)}원
      </p>
    </div>
  );
}

/* ─── Static rows ──────────────────────────────────────────────────────── */

/** A savings account's 납입 and 만기: '+700,000/월 · 만기 D-412'. */
function savingNote(
  a: Account,
  flow: { monthly: number; yearly: number } | undefined,
): string | undefined {
  const parts = [
    flow?.monthly ? `+${fmt(flow.monthly)}/월` : null,
    flow?.yearly ? `+${fmt(flow.yearly)}/년` : null,
    maturityLabel(a.maturity),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/** A bank account kept at a level (사업 여유비): '310/370만 · 84%'. */
function targetNote(value: number, target: number): string {
  return `목표 ${man(value)}/${man(target)}만 · ${Math.max(0, Math.round((value / target) * 100))}%`;
}

/** A card: its next bill, what 할부 is left after it, and when its balance was last confirmed. */
function CardRow({
  card,
  tx,
  onCheck,
}: {
  card: Account;
  tx: Transaction[];
  onCheck: (a: Account) => void;
}) {
  const bill = useMemo(() => nextBill(card, tx), [tx, card]);
  const note = bill
    ? `${md(bill.payDate)} 결제 ${bill.closed ? '' : '현재 '}${fmt(bill.amount)}원${
        bill.installmentLeft > 0 ? ` · 할부 남은 ${fmt(bill.installmentLeft)}원` : ''
      }`
    : undefined;
  return (
    <AccountCard account={card} onCheck={onCheck} note={note} extra={checkedAgo(card.checkedAt)} />
  );
}

/** A loan: the next payment, when it ends, the interest left — or what is missing to say so. */
function LoanRow({ loan }: { loan: Loan }) {
  const owner = isOwnerLoanDebt(loan);
  const o = useMemo(() => (owner ? null : loanOutlook(loan)), [loan, owner]);
  let line1 = `${loan.lender || loan.name}${loan.rate > 0 ? ` · 연 ${loan.rate}%` : ''}`;
  let line2: string | null = null;
  if (owner) {
    line1 = `${loan.lender || '대표'} · 정산 →`;
  } else if (o && !o.missing && o.next) {
    const n = o.next;
    if (o.grace) {
      line1 = `다음 이자 ${md(n.date)} ${approx(n.interest)}`;
      const after = o.grace.after;
      line2 = `거치 ~${o.grace.until.slice(0, 4)}.${o.grace.until.slice(5, 7)}${
        after ? ` → 이후 ${per(o.every)} ${approx(after.interest + after.principal)}` : ''
      }`;
    } else {
      line1 = `다음 ${md(n.date)} ${fmt(n.interest + n.principal)}원`;
      line2 =
        o.payoff && o.count !== null && o.interestLeft !== null
          ? `완납 ${ym(o.payoff)} · ${o.count}회 · 남은 이자 ${approx(o.interestLeft)}`
          : '완납 —';
    }
  }
  return (
    <Link
      href={owner ? '/reimburse' : '/settings/loans'}
      className="tap flex items-center gap-3 rounded-2xl px-4 py-4"
      style={{ background: 'var(--color-card)' }}
    >
      <div
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
        style={{ background: `${loan.color}1f`, color: loan.color }}
      >
        <IconDisplay value={loan.emoji} size={22} color={loan.color} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5" style={titleStyle}>
          <span className="truncate">{loan.name}</span>
          {o?.missing && <Chip>조건 미입력</Chip>}
        </p>
        <p className="tnum truncate" style={subStyle}>
          {line1}
        </p>
        {line2 && (
          <p className="tnum truncate" style={noteStyle}>
            {line2}
          </p>
        )}
      </div>
      <Money
        value={-loan.remaining}
        sign={loan.remaining > 0 ? 'negative' : 'never'}
        style={loan.remaining > 0 ? debtStyle : amountStyle}
      />
    </Link>
  );
}

function CreditLineRow({ line }: { line: LineOfCredit }) {
  const missing = !(line.rate > 0);
  const interest = computeMonthlyInterest(line.used, line.rate);
  return (
    <Link
      href="/settings/credit-line"
      className="tap flex items-center gap-3 rounded-2xl px-4 py-4"
      style={{ background: 'var(--color-card)' }}
    >
      <div
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
        style={{ background: `${line.color}1f`, color: line.color }}
      >
        <IconDisplay value={line.emoji} size={22} color={line.color} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5" style={titleStyle}>
          <span className="truncate">{line.name}</span>
          {missing && <Chip>조건 미입력</Chip>}
        </p>
        <p className="tnum truncate" style={subStyle}>
          {line.bank ? `${line.bank} · ` : ''}한도 {fmtShort(line.limit)}
          {!missing && interest > 0 ? ` · 월 이자 ${approx(interest)}` : ''}
        </p>
      </div>
      <Money value={-line.used} sign={line.used > 0 ? 'negative' : 'never'} style={debtStyle} />
    </Link>
  );
}

/** 사업자 대여금 — settled with the business on /reimburse, not here. */
function OwnerLoanRow({ name, amount }: { name: string; amount: number }) {
  return (
    <Link
      href="/reimburse"
      className="tap flex items-center gap-3 rounded-2xl px-4 py-4"
      style={{ background: 'var(--color-card)' }}
    >
      <RoundIcon>
        <ArrowLeftRight size={20} strokeWidth={2.2} />
      </RoundIcon>
      <div className="min-w-0 flex-1">
        <p className="truncate" style={titleStyle}>
          {name}
        </p>
        <p style={subStyle}>정산 →</p>
      </div>
      <Money value={amount} sign="auto" style={amountStyle} />
    </Link>
  );
}

/** Unsettled 사업 대납 — opens the 정산 screen. */
function ReimburseCard({
  label,
  amount,
  tone,
}: {
  label: string;
  amount: number;
  tone: 'text' | 'danger';
}) {
  return (
    <Link
      href="/reimburse"
      className="tap flex items-center gap-3 rounded-2xl px-4 py-4"
      style={{ background: 'var(--color-card)' }}
    >
      <RoundIcon>
        <ArrowLeftRight size={20} strokeWidth={2.2} />
      </RoundIcon>
      <div className="min-w-0 flex-1">
        <p style={titleStyle}>{label}</p>
        <p style={subStyle}>정산 대기</p>
      </div>
      <Money
        value={tone === 'danger' ? -amount : amount}
        sign={tone === 'danger' ? 'negative' : 'never'}
        style={tone === 'danger' ? debtStyle : amountStyle}
      />
    </Link>
  );
}

/* ─── Balance check ────────────────────────────────────────────────────── */

/**
 * Confirm a balance against the bank or card app: '맞아요' only records that
 * it was checked; a different figure posts a 잔액 보정 row (and counts as
 * checked too). Non-card balances keep their sign — a 마이너스 account must
 * not come back positive.
 */
function BalanceSheet({ account, onClose }: { account: Account; onClose: () => void }) {
  const toast = useToast();
  const isCard = account.type === 'card';
  const [initial] = useState(() => ({
    text: String(Math.round(isCard ? Math.max(0, -account.balance) : Math.abs(account.balance))),
    neg: !isCard && account.balance < 0,
  }));
  const [text, setText] = useState(initial.text);
  const [neg, setNeg] = useState(initial.neg);
  const actual = Number(text) || 0;
  const target = isCard || neg ? -actual : actual;
  const diff = Math.round((target - account.balance) * 100) / 100;
  const dirty = text !== initial.text || neg !== initial.neg;

  const stamp = (prev: string | undefined, undo?: () => void) => ({
    label: '되돌리기',
    onClick: () => {
      undo?.();
      updateAccount(account.id, { checkedAt: prev });
    },
  });

  const confirm = () => {
    const prev = account.checkedAt;
    updateAccount(account.id, { checkedAt: new Date().toISOString() });
    toast.show('확인했어요', { variant: 'success', action: stamp(prev) });
    onClose();
  };

  const correct = () => {
    if (Math.round(diff) === 0) {
      confirm();
      return;
    }
    const prev = account.checkedAt;
    const row: Transaction = {
      id: 'corr-' + Date.now().toString(36),
      date: new Date().toISOString(),
      amount: diff,
      // Not income or spending — it only brings the app in line with the bank.
      cat: 'adjust',
      merchant: '잔액 보정',
      memo: `${signed(account.balance)} → ${signed(target)}`,
      acc: account.id,
      scope: account.scope,
    };
    addTransactions([row]);
    updateAccount(account.id, { checkedAt: new Date().toISOString() });
    toast.show(`보정했어요 (${diff > 0 ? '+' : '−'}${fmt(diff)}원)`, {
      variant: 'success',
      durationMs: 5000,
      action: stamp(prev, () => removeTransaction(row.id)),
    });
    onClose();
  };

  return (
    <Sheet open onClose={onClose} title={account.name} keep={dirty}>
      <Link
        href="/search"
        onClick={() => presetSearch({ acc: account.id })}
        className="tap mb-3 flex items-center justify-between rounded-xl px-4 py-3.5"
        style={{ background: 'var(--color-gray-100)' }}
      >
        <span style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}>
          이 계좌 내역
        </span>
        <svg viewBox="0 0 24 24" width={18} height={18} fill="none" aria-hidden="true">
          <path
            d="M9 6l6 6-6 6"
            stroke="var(--color-text-3)"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </Link>

      <div
        className="flex items-center justify-between rounded-xl px-4 py-3"
        style={{ background: 'var(--color-gray-100)' }}
      >
        <div>
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 600 }}>
            {isCard ? '앱 사용액' : '앱 잔액'}
          </p>
          <p
            className="tnum mt-0.5"
            style={{
              color: isCard || account.balance < 0 ? 'var(--color-danger)' : 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 700,
            }}
          >
            {isCard ? fmt(Math.max(0, -account.balance)) : signed(account.balance)}원
          </p>
        </div>
        <span style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}>
          {checkedAgo(account.checkedAt)}
        </span>
      </div>

      <div className="mt-3">
        <label
          className="mb-1.5 block"
          style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
        >
          {isCard ? '실제 사용액' : '실제 잔액'}
        </label>
        <div className="flex gap-2">
          {!isCard && (
            <button
              type="button"
              onClick={() => setNeg(!neg)}
              aria-label={neg ? '마이너스 잔액' : '플러스 잔액'}
              className="tap h-12 w-12 shrink-0 rounded-xl"
              style={{
                background: neg ? 'var(--color-danger-soft)' : 'var(--color-gray-100)',
                color: neg ? 'var(--color-danger)' : 'var(--color-text-2)',
                fontSize: 'var(--text-lg)',
                fontWeight: 800,
              }}
            >
              {neg ? '−' : '+'}
            </button>
          )}
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            value={text ? fmt(Number(text)) : ''}
            onChange={(e) => setText(e.target.value.replace(/[^0-9]/g, ''))}
            placeholder="0"
            className="tnum h-12 w-full min-w-0 rounded-xl px-4 outline-none"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-lg)',
              fontWeight: 700,
            }}
          />
        </div>
      </div>

      {Math.round(diff) !== 0 && (
        <p
          className="tnum mt-2"
          style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 700 }}
        >
          보정 {diff > 0 ? '+' : '−'}
          {fmt(diff)}원
        </p>
      )}

      <div className="mt-4 flex gap-2">
        <button
          type="button"
          onClick={confirm}
          className="tap h-12 flex-1 rounded-xl"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-sm)',
            fontWeight: 700,
          }}
        >
          맞아요
        </button>
        <button
          type="button"
          disabled={Math.round(diff) === 0}
          onClick={correct}
          className="tap h-12 flex-1 rounded-xl"
          style={{
            background: Math.round(diff) !== 0 ? 'var(--color-primary)' : 'var(--color-gray-200)',
            color: Math.round(diff) !== 0 ? '#fff' : 'var(--color-text-4)',
            fontSize: 'var(--text-sm)',
            fontWeight: 700,
          }}
        >
          보정하기
        </button>
      </div>
    </Sheet>
  );
}

/* ─── Building blocks ──────────────────────────────────────────────────── */

const titleStyle = {
  color: 'var(--color-text-1)',
  fontSize: 'var(--text-base)',
  fontWeight: 600,
} as const;
const subStyle = { color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' } as const;
const noteStyle = {
  color: 'var(--color-text-2)',
  fontSize: 'var(--text-xs)',
  fontWeight: 600,
} as const;
const amountStyle = {
  fontSize: 'var(--text-base)',
  fontWeight: 700,
  color: 'var(--color-text-1)',
} as const;
const debtStyle = { ...amountStyle, color: 'var(--color-danger)' } as const;

function Chip({ children }: { children: ReactNode }) {
  return (
    <span
      className="shrink-0 rounded-full px-2 py-0.5"
      style={{
        background: 'var(--color-gray-100)',
        color: 'var(--color-text-2)',
        fontSize: 10,
        fontWeight: 800,
      }}
    >
      {children}
    </span>
  );
}

function RoundIcon({ children }: { children: ReactNode }) {
  return (
    <div
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
      style={{ background: 'var(--color-primary-soft)', color: 'var(--color-primary)' }}
    >
      {children}
    </div>
  );
}

function Section({
  title,
  right,
  children,
}: {
  title: string;
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="px-5 pb-3 pt-3">
      <div className="mb-2 flex items-center justify-between">
        <h2 style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 700 }}>
          {title}
        </h2>
        {right}
      </div>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

function SummaryRow({
  label,
  value,
  tone,
  prefix,
}: {
  label: string;
  value: number;
  tone: 'text' | 'danger';
  prefix?: string;
}) {
  const v = Math.round(value);
  return (
    <div className="rounded-2xl px-4 py-3" style={{ background: 'var(--color-card)' }}>
      <p
        className="truncate"
        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 500 }}
      >
        {label}
      </p>
      <p
        className="tnum mt-1 truncate"
        style={{
          fontSize: 'var(--text-base)',
          fontWeight: 800,
          // Nothing owed is not a red "−0원"; a negative balance is.
          color:
            (tone === 'danger' && v !== 0) || (tone === 'text' && v < 0)
              ? 'var(--color-danger)'
              : 'var(--color-text-1)',
          letterSpacing: '-0.01em',
        }}
      >
        {tone === 'danger' ? (v !== 0 ? (prefix ?? '') : '') : v < 0 ? '−' : ''}
        {fmt(v)}원
      </p>
    </div>
  );
}

function AccountCard({
  account,
  onCheck,
  note,
  extra,
}: {
  account: Account;
  onCheck?: (a: Account) => void;
  /** Extra line under the name — a card's next payment, a savings account's 납입. */
  note?: string;
  /** Appended to the subtitle — when the balance was last confirmed. */
  extra?: string;
}) {
  const isCard = account.type === 'card';
  const Wrapper = onCheck ? 'button' : 'div';
  const sub = [
    account.bank,
    account.last4 ? `****${account.last4}` : null,
    account.main ? '주거래' : null,
    account.savingsTarget ? '저축' : null,
    extra ?? null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Wrapper
      type={onCheck ? 'button' : undefined}
      onClick={onCheck ? () => onCheck(account) : undefined}
      className="tap flex w-full items-center gap-3 rounded-2xl px-4 py-4 text-left"
      style={{ background: 'var(--color-card)' }}
    >
      {isCard ? (
        <CardIcon name={account.bank || account.name} size={36} />
      ) : (
        <BankIcon
          name={account.type === 'receivable' ? account.name : account.bank || account.name}
          size={44}
        />
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate" style={titleStyle}>
          {account.name}
        </p>
        <p className="tnum truncate" style={subStyle}>
          {sub}
        </p>
        {note && (
          <p className="tnum truncate" style={noteStyle}>
            {note}
          </p>
        )}
      </div>
      {/* A card owes a negative balance; a card in credit or a cleared one is not red. */}
      <Money
        value={account.balance}
        sign="auto"
        style={account.balance < 0 ? debtStyle : amountStyle}
      />
    </Wrapper>
  );
}
