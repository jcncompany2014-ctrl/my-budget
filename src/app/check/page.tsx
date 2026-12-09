'use client';

import { ArrowLeft, CalendarPlus, Check, ChevronRight, Copy } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import BankIcon from '@/components/icons/BankIcon';
import CardIcon from '@/components/icons/CardIcon';
import CategoryIcon from '@/components/icons/CategoryIcon';
import Money from '@/components/Money';
import { SkeletonHome } from '@/components/Skeleton';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import { useAllAccounts } from '@/lib/accounts';
import {
  checkableAccounts,
  checkedSince,
  correctionRow,
  shownBalance,
  storedBalance,
} from '@/lib/balance-check';
import { REST_KEY, useLedgerBudgets } from '@/lib/budgets';
import { daysUntilKey, localDayKey } from '@/lib/dates';
import { selfName } from '@/lib/five-selves';
import { fmt, fmtShort } from '@/lib/format';
import { holdsReady, useHolds } from '@/lib/holds';
import { ICS_FILENAME, moneyCheckIcs } from '@/lib/ics';
import { useLoans } from '@/lib/loans';
import {
  budgetLabel,
  buildMoneySnapshot,
  checkFor,
  checkMonthKey,
  isDone,
  isReviewMonth,
  isSubscriptionLike,
  type MoneyCheck,
  type MoneySnapshot,
  monthLabel,
  nextTaxDates,
  snapshotOf,
  summaryRows,
  useMoneyChecks,
  withCheck,
  yearlyFixedCosts,
} from '@/lib/money-check';
import { useNetWorthHistory } from '@/lib/net-worth-history';
import { isFriendReceivable } from '@/lib/owner-ledger';
import { usePrinciples } from '@/lib/principles';
import { fxRateToKRW } from '@/lib/quotes';
import { isActiveAt, monthlyKRW, useAllRecurring } from '@/lib/recurring';
import { moneyCheckMarkdown } from '@/lib/report-markdown';
import { saveFile } from '@/lib/save-file';
import { addTransactions, removeTransaction, useAllTransactions } from '@/lib/storage';
import type { Account, Loan, RecurringItem } from '@/lib/types';

/**
 * 돈 점검 — two minutes a month: confirm the balances, read the month in one
 * screen, decide up to three things, done. ?ym=YYYY-MM picks the month,
 * ?review=1 opens the 반기 점검 outside its months.
 */
export default function CheckPageWrap() {
  return (
    <Suspense fallback={<SkeletonHome />}>
      <CheckPage />
    </Suspense>
  );
}

const REVIEW_ITEMS = [
  { key: 'insurance', label: '보험' },
  { key: 'tax', label: '세금' },
  { key: 'fixed', label: '고정비' },
  { key: 'loans', label: '대출' },
  { key: 'cards', label: '카드' },
  { key: 'lent', label: '빌려준 돈' },
] as const;

type ReviewKey = (typeof REVIEW_ITEMS)[number]['key'];

const shortDay = (d: Date) => `${d.getMonth() + 1}월 ${d.getDate()}일`;
const shortKey = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  return y && m && d ? `${y}.${m}.${d}` : key;
};

function CheckPage() {
  const params = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  // One "now" per visit: the figures and the month must not shift while the screen is open.
  const [now] = useState(() => new Date());
  const ym = checkMonthKey(now, params.get('ym'));
  const label = monthLabel(ym, now);

  const { tx, ready } = useAllTransactions();
  const { accounts, update: updateAccount } = useAllAccounts();
  const { items: recurring, update: updateRecurring } = useAllRecurring();
  const { items: holds } = useHolds();
  const { items: loans } = useLoans();
  // The personal budgets, as home shows them, whichever ledger is on screen.
  const { budgets } = useLedgerBudgets('personal');
  const { value: principles } = usePrinciples();
  const { value: history } = useNetWorthHistory();
  const { items: checks, set: setChecks } = useMoneyChecks();

  const record = checkFor(checks, ym);
  const done = isDone(record);
  const usdKrw = fxRateToKRW('USD');

  const live = useMemo(
    () =>
      buildMoneySnapshot({
        ym,
        now,
        tx,
        accounts,
        recurring,
        budgets,
        principles,
        history,
        usdKrw,
      }),
    [ym, now, tx, accounts, recurring, budgets, principles, history, usdKrw],
  );
  const frozen = done ? snapshotOf(record) : null;
  const snap = frozen ?? live;

  // A balance confirmed any time this calendar month counts for the check.
  const since = useMemo(() => new Date(now.getFullYear(), now.getMonth(), 1), [now]);
  const offered = useMemo(() => checkableAccounts(accounts, recurring), [accounts, recurring]);
  const checkedCount = offered.filter((a) => checkedSince(a, since)).length;
  // What 맞아요 replaced, so tapping it again puts it back.
  const prevChecked = useRef(new Map<string, string | undefined>());

  const subChoices = useMemo(
    () =>
      recurring
        .filter(
          (r) =>
            isSubscriptionLike(r) &&
            isActiveAt(r, now) &&
            !(r.keptAt && Date.parse(r.keptAt) >= since.getTime()),
        )
        .map((r) => ({ r, monthly: monthlyKRW(r, usdKrw) }))
        .sort((a, b) => b.monthly - a.monthly)
        .slice(0, 3),
    [recurring, now, since, usdKrw],
  );
  const lentNext = useMemo(
    () =>
      accounts
        .filter(
          (a) =>
            a.scope === 'personal' &&
            isFriendReceivable(a) &&
            a.balance > 0 &&
            !checkedSince(a, since),
        )
        // Longest-lent first; one without a date has waited unknown time and comes first.
        .sort((a, b) => (a.lentAt ?? '').localeCompare(b.lentAt ?? ''))[0],
    [accounts, since],
  );
  const readyHolds = useMemo(() => holdsReady(holds, now.getTime()), [holds, now]);

  const reviewOn = isReviewMonth(principles, ym) || params.get('review') === '1';
  const reviewed = !!record?.review;
  const [ticks, setTicks] = useState<Set<ReviewKey>>(() => new Set());
  const allTicked = reviewed || REVIEW_ITEMS.every((i) => ticks.has(i.key));

  if (!ready) return <SkeletonHome />;

  const back = () => {
    if (window.history.length > 1) router.back();
    else router.push('/');
  };

  const confirm = (a: Account) => {
    if (checkedSince(a, since)) {
      updateAccount(a.id, { checkedAt: prevChecked.current.get(a.id) });
      prevChecked.current.delete(a.id);
      return;
    }
    prevChecked.current.set(a.id, a.checkedAt);
    updateAccount(a.id, { checkedAt: new Date().toISOString() });
  };

  const fix = (a: Account, typed: number) => {
    const row = correctionRow(a, storedBalance(a, typed));
    const prev = a.checkedAt;
    // Rows before the stamp: the stamp is written over the corrected balance.
    if (row) addTransactions([row]);
    updateAccount(a.id, { checkedAt: new Date().toISOString() });
    if (!row) {
      toast.show('잔액이 같아요', 'info');
      return;
    }
    toast.show(`${row.amount > 0 ? '+' : '−'}${fmt(row.amount)}원 보정했어요`, {
      variant: 'success',
      action: {
        label: '되돌리기',
        onClick: () => {
          removeTransaction(row.id);
          updateAccount(a.id, { checkedAt: prev });
        },
      },
    });
  };

  const keep = (r: RecurringItem) => {
    const prev = r.keptAt;
    updateRecurring(r.id, { keptAt: new Date().toISOString() });
    toast.show(`${r.name} 유지`, {
      variant: 'info',
      action: { label: '되돌리기', onClick: () => updateRecurring(r.id, { keptAt: prev }) },
    });
  };

  const cancelSub = (r: RecurringItem) => {
    updateRecurring(r.id, { cancelledAt: new Date().toISOString() });
    toast.show(`${r.name} 해지로 표시했어요`, {
      variant: 'success',
      action: {
        label: '되돌리기',
        onClick: () => updateRecurring(r.id, { cancelledAt: undefined }),
      },
    });
  };

  const confirmLent = (a: Account) => {
    const prev = a.checkedAt;
    updateAccount(a.id, { checkedAt: new Date().toISOString() });
    toast.show('확인했어요', {
      variant: 'info',
      action: { label: '되돌리기', onClick: () => updateAccount(a.id, { checkedAt: prev }) },
    });
  };

  const complete = () => {
    const prev = checks;
    const next: MoneyCheck = {
      id: ym,
      doneAt: new Date().toISOString(),
      checked: checkedCount,
      total: offered.length,
      snapshot: live,
      ...(reviewed || (reviewOn && allTicked) ? { review: true } : {}),
    };
    setChecks(withCheck(checks, next));
    toast.show(done ? '다시 저장했어요' : `${label} 점검 끝`, {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => setChecks(prev) },
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const saveReview = () => {
    if (!record) return;
    const prev = checks;
    setChecks(withCheck(checks, { ...record, review: true }));
    toast.show('반기 점검 끝', {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => setChecks(prev) },
    });
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(moneyCheckMarkdown(snap, record ?? null));
      toast.show('복사했어요', 'success');
    } catch {
      toast.show('복사하지 못했어요', 'error');
    }
  };

  const addToCalendar = async () => {
    const ics = moneyCheckIcs({ checkDay: principles.checkDay });
    const saved = await saveFile(
      ICS_FILENAME,
      new Blob([ics], { type: 'text/calendar;charset=utf-8' }),
    );
    if (saved) toast.show(`매달 ${principles.checkDay}일 19시`, 'success');
  };

  const status =
    done && record
      ? `${shortDay(new Date(record.doneAt))} 끝 · 잔액 ${record.checked}/${record.total}`
      : record?.auto
        ? '자동 기록만 있어요'
        : null;

  return (
    <>
      <TopBar
        title={`${label} 돈 점검`}
        left={
          <button
            type="button"
            onClick={back}
            className="tap flex h-10 w-10 items-center justify-center rounded-full"
            aria-label="뒤로"
          >
            <ArrowLeft size={20} strokeWidth={2.4} color="var(--color-text-1)" />
          </button>
        }
        right={
          <Link
            href={`/reports/closing?ym=${ym}`}
            className="tap rounded-full px-3 py-2"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
          >
            결산
          </Link>
        }
      />

      {done && (
        <section className="px-5 pb-3 pt-1">
          <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
            <div className="flex items-center gap-2">
              <span
                className="flex h-6 w-6 items-center justify-center rounded-full"
                style={{ background: 'var(--color-primary)', color: '#fff' }}
              >
                <Check size={14} strokeWidth={3} />
              </span>
              <p
                className="tnum flex-1"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 700,
                }}
              >
                {status}
              </p>
              <button
                type="button"
                onClick={complete}
                className="tap rounded-full px-2.5 py-1.5"
                style={{
                  color: 'var(--color-text-3)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 700,
                }}
              >
                다시 저장
              </button>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <ActionButton icon={<Copy size={16} strokeWidth={2.4} />} onClick={copy}>
                볼트용 복사
              </ActionButton>
              <ActionButton
                icon={<CalendarPlus size={16} strokeWidth={2.4} />}
                onClick={addToCalendar}
              >
                캘린더에 추가
              </ActionButton>
            </div>
          </div>
        </section>
      )}

      {/* 1 — 잔액 맞추기 */}
      <section className="px-5 pb-3 pt-1">
        <StepHead n={1} title="잔액 맞추기" right={`${checkedCount}/${offered.length}`} />
        <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
          {offered.length === 0 ? (
            <p
              className="px-4 py-3.5"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)' }}
            >
              맞춰 볼 계좌가 없어요
            </p>
          ) : (
            offered.map((a, i) => (
              <BalanceRow
                key={a.id}
                account={a}
                checked={checkedSince(a, since)}
                last={i === offered.length - 1}
                onConfirm={() => confirm(a)}
                onFix={(typed) => fix(a, typed)}
              />
            ))
          )}
        </div>
      </section>

      {/* 2 — the month */}
      <section className="px-5 pb-3">
        <StepHead n={2} title={`${label} 한 달`} right={frozen ? '저장된 숫자' : undefined} />
        <Summary snap={snap} />
      </section>

      {/* 3 — decisions */}
      {(subChoices.length > 0 || lentNext || readyHolds.length > 0) && (
        <section className="px-5 pb-3">
          <StepHead n={3} title="정리" />
          <div className="space-y-2.5">
            {subChoices.length > 0 && (
              <Card title="구독">
                <div className="space-y-3">
                  {subChoices.map(({ r, monthly }) => (
                    <div key={r.id} className="flex items-center gap-3">
                      <CategoryIcon catId={r.cat} size={32} />
                      <div className="min-w-0 flex-1">
                        <p
                          className="truncate"
                          style={{
                            color: 'var(--color-text-1)',
                            fontSize: 'var(--text-sm)',
                            fontWeight: 700,
                          }}
                        >
                          {r.name}
                        </p>
                        <p
                          className="tnum"
                          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                        >
                          월 {fmt(monthly)}원
                          {r.everyMonths === 12 ? ` · 연 ${fmt(monthly * 12)}원` : ''}
                        </p>
                      </div>
                      <Pill onClick={() => keep(r)}>유지</Pill>
                      <Pill tone="danger" onClick={() => cancelSub(r)}>
                        해지할래요
                      </Pill>
                    </div>
                  ))}
                </div>
              </Card>
            )}

            {lentNext && (
              <Card title="빌려준 돈">
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <p
                      className="truncate"
                      style={{
                        color: 'var(--color-text-1)',
                        fontSize: 'var(--text-sm)',
                        fontWeight: 700,
                      }}
                    >
                      {lentNext.name}{' '}
                      <span className="tnum" style={{ fontWeight: 800 }}>
                        {fmt(lentNext.balance)}원
                      </span>
                    </p>
                    <p
                      className="tnum truncate"
                      style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                    >
                      {[
                        lentNext.lentAt ? `${shortKey(lentNext.lentAt)} 빌려줌` : null,
                        lentNext.promisedAt ? `약속 ${shortKey(lentNext.promisedAt)}` : null,
                        lentNext.checkedAt
                          ? `확인 ${shortKey(localDayKey(lentNext.checkedAt))}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || '날짜 없음'}
                    </p>
                  </div>
                  <Pill onClick={() => confirmLent(lentNext)}>확인했어요</Pill>
                  <Link
                    href="/receivables"
                    className="tap shrink-0 rounded-full px-3 py-2"
                    style={{
                      background: 'var(--color-primary)',
                      color: '#fff',
                      fontSize: 'var(--text-xs)',
                      fontWeight: 800,
                    }}
                  >
                    받았어요
                  </Link>
                </div>
              </Card>
            )}

            {readyHolds.length > 0 && (
              <Link
                href="/holds"
                className="tap flex items-center gap-3 rounded-2xl px-4 py-3.5"
                style={{ background: 'var(--color-card)' }}
              >
                <div className="min-w-0 flex-1">
                  <p
                    style={{
                      color: 'var(--color-text-3)',
                      fontSize: 'var(--text-xxs)',
                      fontWeight: 800,
                    }}
                  >
                    보류
                  </p>
                  <p
                    className="tnum truncate"
                    style={{
                      color: 'var(--color-text-1)',
                      fontSize: 'var(--text-sm)',
                      fontWeight: 700,
                    }}
                  >
                    {readyHolds[0].name} {fmt(readyHolds[0].amount)}원
                    {readyHolds.length > 1 ? ` 외 ${readyHolds.length - 1}개` : ''} · 정할 때예요
                  </p>
                </div>
                <ChevronRight size={18} strokeWidth={2.4} color="var(--color-text-4)" />
              </Link>
            )}
          </div>
        </section>
      )}

      {reviewOn && (
        <Review
          now={now}
          recurring={recurring}
          loans={loans}
          accounts={accounts}
          usdKrw={usdKrw}
          ticked={(k) => reviewed || ticks.has(k)}
          onTick={(k) =>
            setTicks((cur) => {
              const next = new Set(cur);
              if (next.has(k)) next.delete(k);
              else next.add(k);
              return next;
            })
          }
          canSave={done && !reviewed && allTicked}
          onSave={saveReview}
        />
      )}

      {!done && (
        <section className="px-5 pb-10 pt-2">
          <button
            type="button"
            onClick={complete}
            className="tap h-12 w-full rounded-xl"
            style={{
              background: 'var(--color-primary)',
              color: '#fff',
              fontSize: 'var(--text-base)',
              fontWeight: 800,
            }}
          >
            점검 끝
          </button>
          {record?.auto && (
            <p
              className="mt-2 text-center"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
            >
              {status}
            </p>
          )}
        </section>
      )}
      {done && <div className="pb-8" />}
    </>
  );
}

function StepHead({ n, title, right }: { n: number; title: string; right?: string }) {
  return (
    <div className="mb-2 flex items-center gap-2 px-1">
      <span
        className="tnum flex h-5 w-5 items-center justify-center rounded-full"
        style={{
          background: 'var(--color-text-1)',
          color: 'var(--color-card)',
          fontSize: 10,
          fontWeight: 800,
        }}
      >
        {n}
      </span>
      <h2
        className="flex-1"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 700 }}
      >
        {title}
      </h2>
      {right && (
        <span
          className="tnum"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 700 }}
        >
          {right}
        </span>
      )}
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
      <p
        className="mb-3"
        style={{
          color: 'var(--color-text-3)',
          fontSize: 'var(--text-xxs)',
          fontWeight: 800,
          letterSpacing: '0.04em',
        }}
      >
        {title}
      </p>
      {children}
    </div>
  );
}

function Pill({
  children,
  onClick,
  tone,
  active,
}: {
  children: React.ReactNode;
  onClick: () => void;
  tone?: 'danger';
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="tap flex shrink-0 items-center gap-1 rounded-full px-3 py-2"
      style={{
        background: active
          ? 'var(--color-primary)'
          : tone === 'danger'
            ? 'var(--color-danger-soft)'
            : 'var(--color-gray-100)',
        color: active ? '#fff' : tone === 'danger' ? 'var(--color-danger)' : 'var(--color-text-1)',
        fontSize: 'var(--text-xs)',
        fontWeight: 800,
      }}
    >
      {children}
    </button>
  );
}

function ActionButton({
  icon,
  onClick,
  children,
}: {
  icon: React.ReactNode;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="tap flex h-11 items-center justify-center gap-1.5 rounded-xl"
      style={{
        background: 'var(--color-primary-soft)',
        color: 'var(--color-primary)',
        fontSize: 'var(--text-sm)',
        fontWeight: 800,
      }}
    >
      {icon}
      {children}
    </button>
  );
}

function BalanceRow({
  account,
  checked,
  last,
  onConfirm,
  onFix,
}: {
  account: Account;
  checked: boolean;
  last: boolean;
  onConfirm: () => void;
  onFix: (typed: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const isCard = account.type === 'card';
  const typed = Number(text.replace(/[,\s원]/g, ''));
  const valid = text.trim() !== '' && Number.isFinite(typed);
  const diff = valid ? storedBalance(account, typed) - account.balance : 0;

  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  const open = () => {
    setText(String(Math.round(shownBalance(account))));
    setEditing(true);
  };

  return (
    <div
      className="px-4 py-3"
      style={{ borderBottom: last ? 'none' : '1px solid var(--color-divider)' }}
    >
      <div className="flex items-center gap-3">
        {isCard ? (
          <CardIcon name={account.bank || account.name} size={30} />
        ) : (
          <BankIcon name={account.bank || account.name} size={34} />
        )}
        <div className="min-w-0 flex-1">
          <p
            className="truncate"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
          >
            {account.name}
            {account.scope === 'business' && (
              <span style={{ color: 'var(--color-text-3)', fontWeight: 600 }}> · 사업</span>
            )}
          </p>
          <Money
            value={account.balance}
            sign={isCard ? 'negative' : 'auto'}
            style={{
              color: isCard ? 'var(--color-danger)' : 'var(--color-text-2)',
              fontSize: 'var(--text-xs)',
              fontWeight: 700,
            }}
          />
        </div>
        {!editing && (
          <>
            <Pill onClick={open}>고치기</Pill>
            <Pill onClick={onConfirm} active={checked}>
              {checked && <Check size={12} strokeWidth={3} />}
              맞아요
            </Pill>
          </>
        )}
      </div>
      {editing && (
        <div className="mt-2.5">
          <div className="flex items-center gap-2">
            <input
              ref={input}
              type="text"
              inputMode="numeric"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={isCard ? '실제 사용액' : '실제 잔액'}
              aria-label={isCard ? '실제 사용액' : '실제 잔액'}
              className="tnum h-10 min-w-0 flex-1 rounded-xl px-3 outline-none"
              style={{
                background: 'var(--color-gray-100)',
                color: 'var(--color-text-1)',
                fontSize: 'var(--text-base)',
                fontWeight: 700,
              }}
            />
            <Pill onClick={() => setEditing(false)}>취소</Pill>
            <Pill
              active
              onClick={() => {
                if (!valid) return;
                onFix(typed);
                setEditing(false);
              }}
            >
              저장
            </Pill>
          </div>
          {valid && (
            <p
              className="tnum mt-1.5 px-1"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 600 }}
            >
              {diff === 0 ? '차이 없음' : `${diff > 0 ? '+' : '−'}${fmt(diff)}원 보정`}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Summary({ snap }: { snap: MoneySnapshot }) {
  const rows = summaryRows(snap);
  return (
    <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
      <div className="grid grid-cols-2 gap-x-3 gap-y-3.5">
        {rows.map((r) => (
          <div key={r.key} className="min-w-0">
            <p
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 700 }}
            >
              {r.label}
            </p>
            <p
              className="tnum truncate"
              style={{
                color: 'var(--color-text-1)',
                fontSize: 'var(--text-base)',
                fontWeight: 800,
                letterSpacing: '-0.01em',
              }}
            >
              {r.value}
            </p>
            {r.sub && (
              <p
                className="tnum truncate"
                style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
              >
                {r.sub}
              </p>
            )}
          </div>
        ))}
      </div>

      {snap.budgets.length > 0 && (
        <div
          className="mt-4 space-y-2.5 pt-3"
          style={{ borderTop: '1px solid var(--color-divider)' }}
        >
          {snap.budgets.map((b) => {
            const pct = b.limit > 0 ? Math.min(100, (b.used / b.limit) * 100) : 0;
            const over = b.used > b.limit;
            return (
              <div key={b.cat}>
                <div className="flex items-center gap-2">
                  {b.cat === REST_KEY ? (
                    <span
                      className="flex h-6 w-6 items-center justify-center rounded-full"
                      style={{
                        background: 'var(--color-gray-100)',
                        color: 'var(--color-text-3)',
                        fontSize: 10,
                        fontWeight: 800,
                      }}
                    >
                      …
                    </span>
                  ) : (
                    <CategoryIcon catId={b.cat} size={24} />
                  )}
                  <span
                    className="min-w-0 flex-1 truncate"
                    style={{
                      color: 'var(--color-text-1)',
                      fontSize: 'var(--text-sm)',
                      fontWeight: 600,
                    }}
                  >
                    {budgetLabel(b.cat)}
                  </span>
                  <span
                    className="tnum"
                    style={{
                      color: over ? 'var(--color-danger)' : 'var(--color-text-2)',
                      fontSize: 'var(--text-xs)',
                      fontWeight: 700,
                    }}
                  >
                    {fmtShort(b.used)} / {fmtShort(b.limit)}
                  </span>
                </div>
                <div
                  className="ml-8 mt-1 h-1 overflow-hidden rounded-full"
                  style={{ background: 'var(--color-gray-150)' }}
                >
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${pct}%`,
                      background: over ? 'var(--color-danger)' : 'var(--color-primary)',
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {snap.selves.length > 0 && (
        <div
          className="mt-4 flex flex-wrap gap-1.5 pt-3"
          style={{ borderTop: '1px solid var(--color-divider)' }}
        >
          {snap.selves.map((s) => (
            <span
              key={s.id}
              className="tnum rounded-full px-2.5 py-1"
              style={{
                background: 'var(--color-gray-100)',
                color: 'var(--color-text-2)',
                fontSize: 'var(--text-xxs)',
                fontWeight: 700,
              }}
            >
              {selfName(s.id)} {fmtShort(s.amount)}원
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function Review({
  now,
  recurring,
  loans,
  accounts,
  usdKrw,
  ticked,
  onTick,
  canSave,
  onSave,
}: {
  now: Date;
  recurring: readonly RecurringItem[];
  loans: readonly Loan[];
  accounts: readonly Account[];
  usdKrw: number | null;
  ticked: (k: ReviewKey) => boolean;
  onTick: (k: ReviewKey) => void;
  canSave: boolean;
  onSave: () => void;
}) {
  const facts = useMemo(() => {
    const insurance = recurring.filter(
      (r) => (r.cat === 'insurance' || r.cat === 'biz_insurance') && isActiveAt(r, now),
    );
    const tax = nextTaxDates(now);
    const fixed = yearlyFixedCosts(recurring, now, usdKrw);
    const owing = loans.filter((l) => l.remaining > 0);
    const cards = accounts.filter((a) => a.type === 'card');
    const lent = accounts.filter(
      (a) => a.scope === 'personal' && isFriendReceivable(a) && a.balance > 0,
    );
    return { insurance, tax, fixed, owing, cards, lent };
  }, [recurring, loans, accounts, now, usdKrw]);

  const dday = (d: Date) => {
    const n = daysUntilKey(localDayKey(d), now);
    return n === 0 ? '오늘' : `D-${n}`;
  };

  const lines: Record<ReviewKey, string[]> = {
    insurance:
      facts.insurance.length > 0
        ? facts.insurance.map((r) => `${r.name} 월 ${fmt(monthlyKRW(r, usdKrw))}원`)
        : ['등록된 보험 없음'],
    tax: [
      `부가세 ${shortDay(facts.tax.vat)} (${dday(facts.tax.vat)})`,
      `종합소득세 ${shortDay(facts.tax.income)} (${dday(facts.tax.income)})`,
    ],
    fixed: [
      `연 ${fmtShort(facts.fixed.total)}원`,
      `개인 ${fmtShort(facts.fixed.personal)}원 · 사업 ${fmtShort(facts.fixed.business)}원`,
    ],
    loans:
      facts.owing.length > 0
        ? facts.owing.map(
            (l) =>
              `${l.name} ${l.rate}% · 남은 ${fmtShort(l.remaining)}원${l.dueDate ? ` · 만기 ${l.dueDate.slice(0, 7)}` : ''}`,
          )
        : ['대출 없음'],
    cards:
      facts.cards.length > 0
        ? facts.cards.map(
            (a) => `${a.name} · ${a.billingDay ? `결제일 ${a.billingDay}일` : '결제일 없음'}`,
          )
        : ['카드 없음'],
    lent:
      facts.lent.length > 0
        ? facts.lent.map(
            (a) =>
              `${a.name} ${fmtShort(a.balance)}원${a.promisedAt ? ` · 약속 ${shortKey(a.promisedAt)}` : ''}`,
          )
        : ['빌려준 돈 없음'],
  };

  return (
    <section className="px-5 pb-3">
      <div className="mb-2 flex items-center gap-2 px-1">
        <h2
          className="flex-1"
          style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 700 }}
        >
          반기 점검
        </h2>
        <span
          className="tnum"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 700 }}
        >
          {REVIEW_ITEMS.filter((i) => ticked(i.key)).length}/{REVIEW_ITEMS.length}
        </span>
      </div>
      <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
        {REVIEW_ITEMS.map((item, i) => {
          const on = ticked(item.key);
          return (
            <div
              key={item.key}
              className="flex items-start gap-3 px-4 py-3"
              style={{
                borderBottom:
                  i < REVIEW_ITEMS.length - 1 ? '1px solid var(--color-divider)' : 'none',
              }}
            >
              <div className="min-w-0 flex-1">
                <p
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 700,
                  }}
                >
                  {item.label}
                </p>
                {lines[item.key].map((line, j) => (
                  <p
                    key={j}
                    className="tnum truncate"
                    style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                  >
                    {line}
                  </p>
                ))}
              </div>
              <Pill onClick={() => onTick(item.key)} active={on}>
                {on && <Check size={12} strokeWidth={3} />}
                확인
              </Pill>
            </div>
          );
        })}
      </div>
      {canSave && (
        <button
          type="button"
          onClick={onSave}
          className="tap mt-2.5 h-11 w-full rounded-xl"
          style={{
            background: 'var(--color-primary-soft)',
            color: 'var(--color-primary)',
            fontSize: 'var(--text-sm)',
            fontWeight: 800,
          }}
        >
          반기 점검 저장
        </button>
      )}
    </section>
  );
}
