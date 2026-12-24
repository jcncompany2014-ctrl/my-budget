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
import WonInput from '@/components/ui/WonInput';
import { isLocked } from '@/lib/account-kinds';
import { billingLinkMissing, linkMissing, updateAccount, useAccounts } from '@/lib/accounts';
import {
  type BalanceCheck,
  balanceCheck,
  correctionAmount,
  correctionRow,
  shownBalance,
  shownFigure,
  storedBalance,
} from '@/lib/balance-check';
import { businessCashNow } from '@/lib/biz-forecast';
import { DEPRECIATION_YEARS, pnlByMonth } from '@/lib/biz-pnl';
import { nextBill } from '@/lib/card-billing';
import { computeMonthlyInterest, useCreditLines } from '@/lib/credit-lines';
import { daysUntilKey, localDayKey } from '@/lib/dates';
import { fmt, fmtShort, pctOf } from '@/lib/format';
import { useInvestments } from '@/lib/investments';
import { loanOutlook, useLoans } from '@/lib/loans';
import {
  businessOwed,
  type CashSplit,
  computeNetWorth,
  countsDeposit,
  depositStartsBlank,
  equipmentValue,
  type NetWorth,
  receivableParts,
  splitCash,
} from '@/lib/net-worth';
import { isOwnerLoanDebt, type OwnerOwed, ownerOwed } from '@/lib/owner-ledger';
import { usePrinciples } from '@/lib/principles';
import { useHoldingQuotes } from '@/lib/quotes';
import {
  ageLabel,
  friendReceivables,
  loansBesideOwner,
  ownerOwedLine,
  receivableSummary,
} from '@/lib/receivables';
import { isActiveAt, useAllRecurring } from '@/lib/recurring';
import { presetSearch } from '@/lib/search-view';
import { addTransactions, removeTransaction, useAllTransactions } from '@/lib/storage';
import { useTaxpayerType } from '@/lib/taxpayer';
import { tint } from '@/lib/tint';
import type {
  Account,
  Investment,
  LineOfCredit,
  Loan,
  RecurringItem,
  Scope,
  Transaction,
} from '@/lib/types';
import { useOwnerOwed } from '@/lib/use-reimburse';

/* ─── Small formatters ─────────────────────────────────────────────────── */

const md = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;
const ym = (d: Date) => `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}`;
/** '약 39만' — or exact won below 1만. */
const approx = (won: number) => (Math.abs(won) >= 10_000 ? `약 ${fmtShort(won)}` : `${fmt(won)}원`);
/** 'N만' with thousands separators, for value/target pairs ('690/1,000만'). */
const man = (won: number) => Math.round(won / 10_000).toLocaleString('ko-KR');
const signed = (won: number) => `${won < 0 ? '−' : ''}${fmt(won)}`;
/** fmtShort with its sign kept below 1만 too: '−3,000' · '−2.3만'. */
const short = (won: number) => `${won < 0 ? '−' : ''}${fmtShort(Math.abs(won))}`;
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

/** One stable empty list, so a card without rows keeps its memoized bill. */
const NO_TX: readonly Transaction[] = [];

export default function WalletPage() {
  const { accounts, allAccounts, ready } = useAccounts();
  const { items: loans, ready: loansReady } = useLoans();
  const { items: creditLines } = useCreditLines();
  const { items: investmentItems, ready: invReady } = useInvestments();
  const { items: recurring } = useAllRecurring();
  const { value: principles } = usePrinciples();
  const { tx: allTx } = useAllTransactions();
  // 대납 + 사업자 대여금: the figure /reimburse opens with. Net worth takes only
  // the 대납 part — the 대여금 is already an account (personal) or a loan (business).
  const { mode } = useMode();
  const mine = useOwnerOwed();
  // The business counts its own 대표 차입금 when no 사업자 대여금 mirrors it, as its home does.
  const owed = useMemo(
    () => (mode === 'business' ? ownerOwed(allTx, allAccounts, loans) : mine),
    [mode, allTx, allAccounts, loans, mine],
  );
  const [checking, setChecking] = useState<Account | null>(null);

  const modeInvestments = useMemo(
    () => investmentItems.filter((i) => i.scope === mode),
    [investmentItems, mode],
  );
  const modeLoans = useMemo(() => loans.filter((l) => l.scope === mode), [loans, mode]);
  // The owner's loan to the business is one sum seen from both ledgers: on the
  // business side it sits inside 대표에게 갚을 돈, not a second time among the loans.
  const loanSplit = useMemo(() => loansBesideOwner(modeLoans, owed), [modeLoans, owed]);
  // The business card says what its tile counts: 대납 + the 대표 차입금.
  const bizOwed = useMemo(() => businessOwed(owed, loanSplit.inOwner), [owed, loanSplit]);
  const split = useMemo(() => splitCash(accounts, recurring), [accounts, recurring]);
  // 설비 at the book value the 종소세 tab's 감가상각 leaves (pnlByMonth is cached per ledger).
  const { value: taxpayer } = useTaxpayerType();
  const equipment = useMemo(
    () => (mode === 'business' ? equipmentValue(pnlByMonth(allTx), new Date(), taxpayer) : 0),
    [allTx, mode, taxpayer],
  );
  const groups = useMemo(() => {
    const invAccounts = accounts.filter((a) => a.type === 'investment');
    const cards = accounts.filter((a) => a.type === 'card');
    // The one personal investment account without a target of its own follows 돈의 골격.
    const untargeted = invAccounts.filter((a) => a.scope === 'personal' && !a.target);
    return {
      cards,
      invAccounts,
      // Which accounts the ledger pass reads, as values: a balance moving or a
      // check being stamped does not send it over every row again.
      cardIds: cards.map((a) => a.id).join('\n'),
      invIds: invAccounts.map((a) => a.id).join('\n'),
      defaultTargetId: untargeted.length === 1 ? untargeted[0].id : null,
      // Business receivables (보증금 …) stay plain rows; friends are summed up, and
      // the personal 사업자 대여금 is inside 사업이 갚을 돈.
      businessReceivables: accounts.filter(
        (a) => a.type === 'receivable' && a.scope === 'business',
      ),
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

  // One pass over the ledger: each card's own rows (its bill reads nothing
  // else) and what went into each investment account this month (transfers
  // in − out).
  const { cardIds: cardKey, invIds: invKey } = groups;
  const ledger = useMemo(() => {
    const cardIds = new Set(cardKey ? cardKey.split('\n') : []);
    const invIds = new Set(invKey ? invKey.split('\n') : []);
    const cardRows = new Map<string, Transaction[]>();
    const monthFlow = new Map<string, number>();
    if (cardIds.size === 0 && invIds.size === 0) return { cardRows, monthFlow };
    const month = localDayKey(new Date()).slice(0, 7);
    for (const t of allTx) {
      if (cardIds.has(t.acc)) {
        const rows = cardRows.get(t.acc);
        if (rows) rows.push(t);
        else cardRows.set(t.acc, [t]);
      } else if (invIds.has(t.acc) && t.transferPairId) {
        if (localDayKey(t.date).slice(0, 7) !== month) continue;
        monthFlow.set(t.acc, (monthFlow.get(t.acc) ?? 0) + t.amount);
      }
    }
    return { cardRows, monthFlow };
  }, [cardKey, invKey, allTx]);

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

  // 사업 여유비: the one in 원칙, measured as the business home does — all
  // business cash less rows dated later (`day`: they count once their day comes).
  const day = localDayKey(new Date());
  const bizCash = useMemo(
    () => (mode === 'business' ? businessCashNow(accounts, recurring, allTx, new Date()) : null),
    [mode, accounts, recurring, allTx, day],
  );
  const bizBuffer = principles.bizBuffer;

  if (!ready || !loansReady || !invReady) {
    return <SkeletonHome />;
  }

  const empty = accounts.length === 0 && modeLoans.length === 0 && modeInvestments.length === 0;
  // The sheet follows the live account: a balance a notice moves shows the new
  // figure, and one deleted or synced away meanwhile closes it — a check
  // stamped on it would land on nothing.
  const checkingNow = checking ? accounts.find((a) => a.id === checking.id) : undefined;
  // Closed for good, so the sheet does not open again if the account comes back.
  if (checking && !checkingNow) setChecking(null);

  // Built here, rendered inside the live part: a quote tick redraws the live
  // part only — these elements are the same objects, so React skips them.
  const beforeInvest = (
    <>
      {empty && (
        <section className="px-5 pt-3">
          <EmptyState
            icon={Landmark}
            title={`${mode === 'business' ? '사업 계좌' : '개인 계좌'}가 없어요`}
          />
        </section>
      )}

      {split.spendable.length > 0 && (
        <Section
          title="통장·현금"
          // 바로 쓸 돈 is the personal figure home shows; the business has its 여유비.
          right={mode === 'personal' ? <SpendableNote split={split} /> : undefined}
        >
          {split.spendable.map((a) => (
            <AccountCard
              key={a.id}
              account={a}
              onCheck={setChecking}
              note={
                a.scope === 'business'
                  ? a.id === bizCash?.mainId && bizBuffer > 0
                    ? targetNote(bizCash.start, bizBuffer)
                    : undefined
                  : a.target
                    ? targetNote(a.balance, a.target)
                    : undefined
              }
            />
          ))}
        </Section>
      )}

      {split.locked.length > 0 && (
        <Section title="묶인 돈">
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

  const oldestAge = friendSum.oldest ? ageLabel(friendSum.oldest) : null;
  const afterInvest = (
    <>
      {mode === 'personal' && (owed.total !== 0 || friends.length > 0) && (
        <Section title="받을 돈">
          {owed.total !== 0 && (
            <ReimburseCard
              label={owed.total > 0 ? '사업이 갚을 돈' : '사업에 돌려줄 돈'}
              owed={owed}
              tone="text"
            />
          )}
          {friends.length > 0 && (
            <Link href="/receivables" className="tap flex items-center gap-3 px-5 py-3">
              <RoundIcon>
                <HandCoins size={20} strokeWidth={2.2} />
              </RoundIcon>
              <div className="min-w-0 flex-1">
                <p style={titleStyle}>빌려준 돈</p>
                <p className="truncate" style={subStyle}>
                  {friendSum.count > 0
                    ? `친구 ${friendSum.count}명${oldestAge ? ` · 가장 오래된 ${oldestAge}` : ''}`
                    : '다 받았어요'}
                </p>
              </div>
              <Money value={friendSum.total} sign="never" style={amountStyle} />
            </Link>
          )}
        </Section>
      )}

      {mode === 'business' && groups.businessReceivables.length > 0 && (
        <Section title="받을 돈">
          {groups.businessReceivables.map((a) => (
            <AccountCard key={a.id} account={a} onCheck={setChecking} />
          ))}
        </Section>
      )}

      {mode === 'business' && (bizOwed.total > 0 || bizOwed.flag) && (
        <Section title="갚을 돈">
          <ReimburseCard
            label="대표에게 갚을 돈"
            owed={bizOwed}
            tone="danger"
            flag={bizOwed.flag}
          />
        </Section>
      )}

      {groups.cards.length > 0 && (
        <Section title="카드">
          {groups.cards.map((a) => (
            <CardRow
              key={a.id}
              card={a}
              rows={ledger.cardRows.get(a.id) ?? NO_TX}
              waiting={!!a.autoBilling && billingLinkMissing(a, accounts)}
              onCheck={setChecking}
            />
          ))}
        </Section>
      )}

      {(loanSplit.listed.length > 0 || creditLines.length > 0) && (
        <Section
          title="대출"
          right={
            <Link
              href="/settings/loans"
              style={{
                color: 'var(--color-primary-ink)',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              관리
            </Link>
          }
        >
          {loanSplit.listed.map((l) => (
            <LoanRow
              key={l.id}
              loan={l}
              waiting={!!l.autoPayment && !isOwnerLoanDebt(l) && linkMissing(l, accounts)}
            />
          ))}
          {creditLines.map((l) => (
            <CreditLineRow
              key={l.id}
              line={l}
              waiting={!!l.autoInterest && linkMissing(l, accounts)}
            />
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
            style={{
              color: 'var(--color-primary-ink)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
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
        ownerLoanDebt={loanSplit.inOwner}
        creditLines={creditLines}
        reimburseDue={owed.reimburse}
        equipment={equipment}
        split={split}
        invAccounts={groups.invAccounts}
        defaultTargetId={groups.defaultTargetId}
        investTarget={principles.investTarget}
        monthFlow={ledger.monthFlow}
        recurring={recurring}
        onCheck={setChecking}
        beforeInvest={beforeInvest}
        afterInvest={afterInvest}
      />

      {checkingNow && (
        <BalanceSheet
          account={checkingNow}
          deposit={
            checkingNow.type === 'investment' &&
            modeInvestments.some((i) => i.linkedAccountId === checkingNow.id)
          }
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
  ownerLoanDebt,
  creditLines,
  reimburseDue,
  equipment,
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
  /** Every loan of the ledger — net worth counts them all. */
  loans: Loan[];
  /** What the business owes on the owner's loan, shown with 대표에게 갚을 돈 rather than 대출. */
  ownerLoanDebt: number;
  investments: Investment[];
  creditLines: LineOfCredit[];
  /** Unsettled 사업 대납: owed to me (personal), owed by the business (business). */
  reimburseDue: number;
  /** The business's 설비 at book value; 0 for the personal ledger. */
  equipment: number;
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
    equipment,
  });
  const locLimit = creditLines.reduce((s, l) => s + l.limit, 0);
  // The parts add up to 순자산: each is what it adds (or takes away, negative).
  const bankLoans = nw.loanDebt - ownerLoanDebt;
  const toOwner = nw.ownerPayable + ownerLoanDebt;
  // Personal 받을 돈 in home's two rows (빌려준 돈 · 사업이 갚을 돈), and anything else apart.
  const owedParts = mode === 'personal' ? receivableParts(accounts, reimburseDue) : null;
  const parts: Part[] = [
    { label: '통장·현금', value: split.spendableTotal },
    { label: '묶인 돈', value: split.lockedTotal },
    { label: '투자', value: nw.investment },
    { label: `설비 (감가 ${DEPRECIATION_YEARS}년 추정)`, value: nw.equipment },
    // Owed on cards is negative; a card in credit after a refund adds.
    { label: '카드', value: nw.cardDebt },
    { label: '대출', value: -bankLoans },
    ...(owedParts
      ? [
          { label: '빌려준 돈', value: owedParts.lent },
          { label: '사업이 갚을 돈', value: owedParts.business },
          { label: '돌려줄 돈', value: owedParts.other },
        ]
      : [{ label: '받을 돈', value: nw.receivable }]),
    { label: '대표에게 갚을 돈', value: -toOwner },
    { label: `마이너스 통장 (한도 ${fmtShort(locLimit)})`, value: -nw.creditLineUsed },
  ].filter((p) => Math.round(p.value) !== 0);

  return (
    <>
      <section className="px-5 pb-3 pt-1">
        <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
          <p
            className="flex items-center gap-1.5"
            style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
          >
            순자산
            {nw.fxWaiting > 0 && <Chip>환율 대기</Chip>}
          </p>
          <p
            className="tnum mt-0.5 flex items-baseline"
            style={{
              fontSize: 'var(--text-3xl)',
              fontWeight: 700,
              color: nw.net >= 0 ? 'var(--color-text-1)' : 'var(--color-danger-ink)',
              letterSpacing: '-0.035em',
              lineHeight: 1.2,
            }}
          >
            {signed(nw.net)}
            <span className="ml-0.5" style={{ fontSize: 'var(--text-xl)', letterSpacing: 0 }}>
              원
            </span>
          </p>
          <NetWorthTrend scope={mode} current={nw.net} />
        </div>
      </section>

      <Composition parts={parts} />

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
              className="tap flex w-full items-center gap-3 px-5 py-3 text-left"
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
      ? 'var(--color-primary-ink)'
      : 'var(--color-danger-ink)';
  return (
    <section className="px-5 pb-3">
      <Link
        href="/settings/investments"
        className="tap flex items-center justify-between rounded-2xl px-5 py-4"
        style={{ background: 'var(--color-card)' }}
      >
        <div>
          <p style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>
            투자 손익
          </p>
          <p
            className="tnum mt-0.5"
            style={{ color: tone, fontSize: 'var(--text-lg)', fontWeight: 700 }}
          >
            {waiting ? '—' : `${up ? '+' : '−'}${fmt(pnl)}원`}
          </p>
        </div>
        <div className="text-right">
          {waiting ? (
            <Chip>환율 대기</Chip>
          ) : (
            <span
              className="tnum"
              style={{ color: tone, fontSize: 'var(--text-sm)', fontWeight: 600 }}
            >
              {up ? '+' : '−'}
              {Math.abs(pct).toFixed(2)}%
            </span>
          )}
          {nw.pnl && !waiting && (
            <p
              className="tnum mt-1"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 500 }}
            >
              원금 {man(nw.pnl.cost)}만 → 평가 {man(nw.pnl.value)}만
            </p>
          )}
        </div>
      </Link>
    </section>
  );
}

/** An investment account: its holdings live, plus confirmed 예수금, and how far it is from its target. */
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
                fontSize: 'var(--text-xxs)',
                color: pnl >= 0 ? 'var(--color-primary-ink)' : 'var(--color-danger-ink)',
                fontWeight: 600,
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
  // Without holdings the figure is a typed balance to confirm.
  if (holdings === 0) {
    return (
      <button
        type="button"
        onClick={() => onCheck(account)}
        className="tap block w-full px-5 py-3 text-left"
      >
        {body}
      </button>
    );
  }
  // With holdings it comes from the quotes. The cash waiting beside them
  // (예수금) is confirmed on its own, and counts from then on.
  return (
    <div>
      <Link href="/settings/investments" className="tap block w-full px-5 pb-1.5 pt-3 text-left">
        {body}
      </Link>
      <button
        type="button"
        onClick={() => onCheck(account)}
        className="tap flex w-full items-center gap-2 px-5 pb-3 pt-1.5 text-left"
      >
        {/* Not counted until confirmed: until then it is only what the app has. */}
        <span className="tnum min-w-0 flex-1 truncate" style={noteStyle}>
          {countsDeposit(account) ? '예수금' : '앱 잔액'} {short(account.balance)}원
        </span>
        <span className="shrink-0" style={subStyle}>
          {countsDeposit(account) ? checkedAgo(account.checkedAt) : '예수금 확인 전'}
        </span>
      </button>
    </div>
  );
}

/** '690/1,000만 · 69% · 이번 달 +0원' with a bar. */
function TargetBar({ value, target, flow }: { value: number; target: number; flow: number }) {
  const pct = pctOf(value, target);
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
        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 500 }}
      >
        <span style={{ color: 'var(--color-text-1)', fontWeight: 700 }}>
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
  return `목표 ${man(value)}/${man(target)}만 · ${pctOf(value, target)}%`;
}

/**
 * A card: its next bill (the card company's own figure when it announced one
 * for that payment day), what 할부 is left after it, and when its balance was
 * last confirmed. A bill paid automatically whose 결제 계좌 is gone, or now the
 * other ledger's, waits for one: the row says so instead.
 */
function CardRow({
  card,
  rows,
  waiting,
  onCheck,
}: {
  card: Account;
  /** This card's rows only — its bill reads nothing else. */
  rows: readonly Transaction[];
  waiting: boolean;
  onCheck: (a: Account) => void;
}) {
  const bill = useMemo(() => nextBill(card, rows), [rows, card]);
  const note = waiting
    ? '결제 계좌를 다시 골라 주세요'
    : bill
      ? `${md(bill.payDate)} 결제 ${bill.closed ? '' : '현재 '}${fmt(bill.amount)}원${
          bill.installmentLeft > 0 ? ` · 할부 남은 ${fmt(bill.installmentLeft)}원` : ''
        }`
      : undefined;
  return (
    <AccountCard
      account={card}
      onCheck={onCheck}
      note={note}
      warn={waiting}
      extra={checkedAgo(card.checkedAt)}
    />
  );
}

/**
 * A loan: the next payment, when it ends, the interest left — or what is
 * missing to say so, and an auto payment that waits for its 출금 계좌.
 */
function LoanRow({ loan, waiting }: { loan: Loan; waiting: boolean }) {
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
      className="tap flex items-center gap-3 px-5 py-3"
    >
      <div
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
        style={{ background: tint(loan.color), color: loan.color }}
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
        {waiting ? (
          <p className="truncate" style={warnStyle}>
            연결 계좌를 다시 골라 주세요
          </p>
        ) : (
          line2 && (
            <p className="tnum truncate" style={noteStyle}>
              {line2}
            </p>
          )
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

function CreditLineRow({ line, waiting }: { line: LineOfCredit; waiting: boolean }) {
  const missing = !(line.rate > 0);
  const interest = computeMonthlyInterest(line.used, line.rate);
  return (
    <Link href="/settings/credit-line" className="tap flex items-center gap-3 px-5 py-3">
      <div
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
        style={{ background: tint(line.color), color: line.color }}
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
        {waiting && (
          <p className="truncate" style={warnStyle}>
            연결 계좌를 다시 골라 주세요
          </p>
        )}
      </div>
      <Money value={-line.used} sign={line.used > 0 ? 'negative' : 'never'} style={debtStyle} />
    </Link>
  );
}

/**
 * What the business owes its owner — 대납 and 사업자 대여금 in one figure, the
 * one /reimburse opens with — owed to me on the personal side, owed by the
 * business on the other. Opens the 정산 screen.
 */
function ReimburseCard({
  label,
  owed,
  tone,
  flag,
}: {
  label: string;
  owed: OwnerOwed;
  tone: 'text' | 'danger';
  /** When the two ledgers' records of the owner's loan disagree. */
  flag?: string | null;
}) {
  return (
    <Link href="/reimburse" className="tap flex items-center gap-3 px-5 py-3">
      <RoundIcon>
        <ArrowLeftRight size={20} strokeWidth={2.2} />
      </RoundIcon>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5" style={titleStyle}>
          <span className="truncate">{label}</span>
          {flag && <Chip>{flag}</Chip>}
        </p>
        <p className="tnum truncate" style={subStyle}>
          {ownerOwedLine(owed)}
        </p>
      </div>
      <Money
        value={tone === 'danger' ? -owed.total : owed.total}
        sign={tone === 'danger' ? 'negative' : 'never'}
        style={tone === 'danger' ? debtStyle : amountStyle}
      />
    </Link>
  );
}

/**
 * 바로 쓸 돈 beside the 통장·현금 heading: those balances less what the
 * cards owe — the figure home and the 돈 점검 show.
 */
function SpendableNote({ split }: { split: CashSplit }) {
  return (
    <span
      className="tnum min-w-0 truncate pl-3"
      style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
    >
      바로 쓸 돈 {short(split.spendableNet)}
      {split.cardOwed > 0 && (
        <span style={{ color: 'var(--color-text-3)', fontWeight: 500 }}>
          {' '}
          · 카드값 {short(split.cardOwed)} 빼고
        </span>
      )}
    </span>
  );
}

/* ─── Balance check ────────────────────────────────────────────────────── */

/**
 * Confirm a balance against the bank or card app — the same check the 돈 점검
 * makes. '맞아요' stamps `checkedAt`; a different figure posts one 잔액 보정
 * row and stamps it too; undo takes the row back out and restores the earlier
 * stamp. The figure keeps its sign: a 마이너스 account, or a card in credit
 * after a refund, must not come back the other way round.
 *
 * For an investment account with holdings (`deposit`) the balance is its
 * 예수금: confirming it, or correcting it, is what makes it count beside the
 * holdings (depositConfirmed); undo takes that back too. Until then the
 * figure is only what the app has — maybe the account's whole value, typed
 * before the holdings — so the field starts empty and waits for the 예수금.
 */
function BalanceSheet({
  account,
  deposit = false,
  onClose,
}: {
  account: Account;
  deposit?: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const isCard = account.type === 'card';
  const unconfirmed = deposit && !countsDeposit(account);
  const shownLabel = isCard ? '앱 사용액' : deposit && !unconfirmed ? '앱 예수금' : '앱 잔액';
  const actualLabel = isCard ? '실제 사용액' : deposit ? '실제 예수금' : '실제 잔액';
  // What the bank or card app shows. Until the user types, the field follows the
  // balance: one a notice moves while the sheet is open is not a correction.
  const shown = shownFigure(account);
  const blank = depositStartsBlank(account, deposit);
  const [typedText, setText] = useState<string | null>(null);
  const [typedNeg, setNeg] = useState<boolean | null>(null);
  const text = typedText ?? (blank ? '' : String(shown.won));
  const neg = typedNeg ?? (blank ? false : shown.neg);
  // No figure yet: neither 맞아요 nor 보정하기.
  const waiting = blank && text === '';
  const typed = (neg ? -1 : 1) * (Number(text) || 0);
  const diff = waiting ? 0 : correctionAmount(account, storedBalance(account, typed));

  const write = (check: BalanceCheck) => {
    const row = check.row;
    // The row first, so the stamp lands on the corrected balance.
    if (row) addTransactions([row]);
    const was = account.depositConfirmed;
    updateAccount(account.id, deposit ? { ...check.stamp, depositConfirmed: true } : check.stamp);
    toast.show(
      row ? `보정했어요 (${row.amount > 0 ? '+' : '−'}${fmt(row.amount)}원)` : '확인했어요',
      {
        variant: 'success',
        action: {
          label: '되돌리기',
          onClick: () => {
            if (row) removeTransaction(row.id);
            updateAccount(
              account.id,
              deposit ? { ...check.unstamp, depositConfirmed: was } : check.unstamp,
            );
          },
        },
      },
    );
    onClose();
  };

  return (
    <Sheet open onClose={onClose} title={account.name} keep={diff !== 0}>
      <Link
        href="/search"
        onClick={() => presetSearch({ acc: account.id })}
        className="tap mb-3 flex items-center justify-between rounded-xl px-4 py-3.5"
        style={{ background: 'var(--color-gray-100)' }}
      >
        <span style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}>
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
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 500 }}>
            {shownLabel}
          </p>
          <p
            className="tnum mt-0.5"
            style={{
              // Owed on a card, a 마이너스 account: red. A card in credit reads −, plainly.
              color: account.balance < 0 ? 'var(--color-danger-ink)' : 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 600,
            }}
          >
            {signed(shownBalance(account))}원
          </p>
        </div>
        <span style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}>
          {unconfirmed ? '예수금 확인 전' : checkedAgo(account.checkedAt)}
        </span>
      </div>

      <div className="mt-3">
        <label
          className="mb-1.5 block"
          style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
        >
          {actualLabel}
        </label>
        {/*
          The number pad has no minus key: ± keeps the sign — a 마이너스 balance,
          or a card's amount in credit after a refund.
        */}
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setNeg(!neg)}
            aria-label={neg ? '마이너스' : '플러스'}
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
          <WonInput
            value={text}
            onValue={setText}
            placeholder={blank ? '보유 종목은 빼고' : '0'}
            aria-label={actualLabel}
            className="tnum h-12 w-full min-w-0 rounded-xl px-4 outline-none"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-lg)',
              fontWeight: 600,
            }}
          />
        </div>
      </div>

      {diff !== 0 && (
        <p
          className="tnum mt-2"
          style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
        >
          보정 {diff > 0 ? '+' : '−'}
          {fmt(diff)}원
        </p>
      )}

      {/* A typed figure that differs is a correction; '맞아요' is for the balance as it is. */}
      <div className="mt-4 flex gap-2">
        <button
          type="button"
          disabled={waiting || diff !== 0}
          onClick={() => write(balanceCheck(account))}
          className="tap h-12 flex-1 rounded-xl"
          style={{
            background: 'var(--color-gray-100)',
            color: !waiting && diff === 0 ? 'var(--color-text-1)' : 'var(--color-text-4)',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
          }}
        >
          맞아요
        </button>
        <button
          type="button"
          disabled={diff === 0}
          onClick={() =>
            write(balanceCheck(account, correctionRow(account, storedBalance(account, typed))))
          }
          className="tap h-12 flex-1 rounded-xl"
          style={{
            background: diff !== 0 ? 'var(--color-primary)' : 'var(--color-gray-200)',
            color: diff !== 0 ? '#fff' : 'var(--color-text-4)',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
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
  fontWeight: 500,
} as const;
const subStyle = { color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' } as const;
const noteStyle = {
  color: 'var(--color-text-2)',
  fontSize: 'var(--text-xs)',
  fontWeight: 500,
} as const;
/** A note that asks for something: a payment that waits for its account. */
const warnStyle = { ...noteStyle, color: 'var(--color-danger-ink)', fontWeight: 600 } as const;
const amountStyle = {
  fontSize: 'var(--text-base)',
  fontWeight: 600,
  color: 'var(--color-text-1)',
} as const;
const debtStyle = { ...amountStyle, color: 'var(--color-danger-ink)' } as const;

function Chip({ children }: { children: ReactNode }) {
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
      {children}
    </span>
  );
}

function RoundIcon({ children }: { children: ReactNode }) {
  return (
    <div
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
      style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-2)' }}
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
        <h2 style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}>
          {title}
        </h2>
        {right}
      </div>
      <div
        className="overflow-hidden rounded-2xl py-1.5"
        style={{ background: 'var(--color-card)' }}
      >
        {children}
      </div>
    </section>
  );
}

type Part = { label: string; value: number };

/** What 순자산 is made of: what there is, then what is owed — each a bar on the same scale. */
function Composition({ parts }: { parts: Part[] }) {
  const have = parts.filter((p) => p.value > 0).sort((a, b) => b.value - a.value);
  const owe = parts.filter((p) => p.value < 0).sort((a, b) => a.value - b.value);
  if (have.length + owe.length === 0) return null;
  const max = Math.max(...parts.map((p) => Math.abs(p.value)));
  const block = (title: string, list: Part[], fill: string) =>
    list.length > 0 && (
      <div>
        <p className="flex items-baseline justify-between gap-3">
          <span
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}
          >
            {title}
          </span>
          <span
            className="tnum"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}
          >
            {short(list.reduce((sum, p) => sum + Math.abs(p.value), 0))}원
          </span>
        </p>
        <div className="mt-3 flex flex-col gap-3">
          {list.map((p) => (
            <div key={p.label}>
              <p
                className="flex items-baseline justify-between gap-3"
                style={{ fontSize: 'var(--text-sm)' }}
              >
                <span
                  className="min-w-0 truncate"
                  style={{ color: 'var(--color-text-2)', fontWeight: 500 }}
                >
                  {p.label}
                </span>
                <span
                  className="tnum shrink-0"
                  style={{ color: 'var(--color-text-1)', fontWeight: 600 }}
                >
                  {fmt(p.value)}원
                </span>
              </p>
              <span
                className="mt-1.5 block h-1.5 rounded-full"
                style={{
                  width: `${Math.max(1.5, (Math.abs(p.value) / max) * 100)}%`,
                  background: fill,
                }}
              />
            </div>
          ))}
        </div>
      </div>
    );
  return (
    <section className="px-5 pb-3">
      <div
        className="flex flex-col gap-6 rounded-2xl p-5"
        style={{ background: 'var(--color-card)' }}
      >
        {block('가진 돈', have, 'var(--color-primary)')}
        {block('갚을 돈', owe, 'var(--color-gray-400)')}
      </div>
    </section>
  );
}

function AccountCard({
  account,
  onCheck,
  note,
  warn = false,
  extra,
}: {
  account: Account;
  onCheck?: (a: Account) => void;
  /** Extra line under the name — a card's next payment, a savings account's 납입. */
  note?: string;
  /** The note asks for something (warnStyle). */
  warn?: boolean;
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
      className="tap flex w-full items-center gap-3 px-5 py-3 text-left"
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
          <p className="tnum truncate" style={warn ? warnStyle : noteStyle}>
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
