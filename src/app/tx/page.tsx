'use client';

import { BellRing, ChevronRight, Minus, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import { AccountSheet, CategorySheet } from '@/components/PickerSheets';
import { SkeletonHome } from '@/components/Skeleton';
import { useToast } from '@/components/Toast';
import Sheet from '@/components/ui/Sheet';
import { useAccounts } from '@/lib/accounts';
import { noticeTwinTitle } from '@/lib/auto-categorize';
import { installmentProgress } from '@/lib/card-billing';
import { CATEGORIES, categoriesForRow, isTransferCategory } from '@/lib/categories';
import {
  CATEGORY_RULES_KEY,
  type CategoryRule,
  sameName,
  useCategoryRules,
  withRule,
} from '@/lib/category-rules';
import { fmt, minus } from '@/lib/format';
import { isHistoryOnly } from '@/lib/integrity';
import {
  canReimburse,
  costPatch,
  isCosted,
  splitFamily,
  toBusinessPatch,
  toPersonalPatch,
} from '@/lib/reimburse';
import { isSettleGap } from '@/lib/settle-gap';
import { patchTransactions, updateTransactions, useAllTransactions } from '@/lib/storage';
import { readStorageValue } from '@/lib/store-factory';
import {
  accountChoices,
  copyAsNew,
  copyTwin,
  installmentToSave,
  isOwnerMoveRow,
  paidSoFar,
  samePlan,
} from '@/lib/tx-effects';
import type { Transaction } from '@/lib/types';
import { reopenSettled } from '@/lib/use-reimburse';

type Installment = Transaction['installment'];
const MONTH_CHOICES = [1, 2, 3, 6, 10, 12];

const fmtDate = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleDateString('ko-KR', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  });
};
const fmtTime = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
};

// A static route with ?id= (not /tx/[id]): a dynamic segment has to ask the
// server on every tap, and this page only ever reads local data.
export default function TxDetailPageWrap() {
  return (
    <Suspense fallback={null}>
      <TxDetailPage />
    </Suspense>
  );
}

function TxDetailPage() {
  const id = useSearchParams().get('id') ?? '';
  const router = useRouter();
  const toast = useToast();
  const { tx, ready, remove, update, restore, add } = useAllTransactions();
  const { allAccounts } = useAccounts();
  const { items: rules, set: setRules } = useCategoryRules();
  const [picking, setPicking] = useState<null | 'cat' | 'acc' | 'inst'>(null);

  const onCopy = (force = false) => {
    if (!item) return;
    // A new purchase made now: it moves its balance, and a 할부 starts at part 1.
    const copy = copyAsNew(item);
    // The card notice may have recorded this payment already, as on the add screen.
    const twin = force ? undefined : copyTwin(tx, item, copy);
    if (twin) {
      toast.show(noticeTwinTitle(twin), {
        variant: 'info',
        durationMs: 5000,
        action: { label: '그래도 복사', onClick: () => onCopy(true) },
      });
      return;
    }
    add(copy);
    toast.show('거래 복사됨 (오늘 날짜로)', 'success');
    router.replace(`/tx?id=${copy.id}`);
  };

  const item = tx.find((t) => t.id === id);

  if (!ready) {
    return <SkeletonHome />;
  }

  if (!item) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
        <p className="mb-2 text-lg font-semibold" style={{ color: 'var(--color-text-1)' }}>
          거래를 찾을 수 없어요
        </p>
        <p className="mb-6 text-sm" style={{ color: 'var(--color-text-3)' }}>
          이미 지웠거나 없는 거래예요.
        </p>
        <button
          type="button"
          onClick={() => router.replace('/')}
          className="tap rounded-2xl px-5 py-3 text-sm font-semibold"
          style={{ background: 'var(--color-primary)', color: '#fff' }}
        >
          홈으로
        </button>
      </div>
    );
  }

  const cat = CATEGORIES[item.cat];
  // All scopes — a business row opened from personal mode still names its account.
  const account = allAccounts.find((a) => a.id === item.acc);
  const isIncome = item.amount > 0;

  const onDelete = () => {
    const settledRow = item.reimburse === 'done' && tx.some((t) => t.settles?.includes(item.id));
    const removed = remove(item.id);
    // A 정산 taken out: what it had paid for is owed again.
    const listed = new Set(removed.flatMap((t) => t.settles ?? []));
    const reopened = tx.filter((t) => listed.has(t.id) && t.reimburse === 'done').length;
    // A 대여금 돌려받기 or 대여 goes from both ledgers at once.
    const owner = removed.find(isOwnerMoveRow);
    const what = owner
      ? `${owner.amount > 0 ? '대여' : '대여금 돌려받기'}를 지웠어요 (개인·사업 함께)`
      : reopened > 0
        ? `정산을 지웠어요 · ${reopened}건 다시 정산 대기`
        : removed.length > 1
          ? '이체 양쪽을 지웠어요'
          : settledRow
            ? `지웠어요 · 정산받은 ${fmt(item.amount)}원은 사업에 돌려줄 돈`
            : '지웠어요';
    toast.show(what, {
      variant: 'info',
      durationMs: 5000,
      action: {
        label: '되돌리기',
        onClick: () => {
          restore(removed);
          toast.show('복원 완료', 'success');
        },
      },
    });
    router.back();
  };

  const updateField = (patch: Partial<typeof item>) => {
    update(item.id, patch);
    toast.show('수정 완료', 'success');
  };

  // Category and account are the two things a recorded row most often gets
  // wrong; both change right here. A transfer leg keeps its category and its
  // accounts (they are what make it a transfer).
  const scope = item.scope ?? 'personal';
  const transfer = isTransferCategory(item.cat) || !!item.transferPairId;
  const catChoices = categoriesForRow(item.amount, scope);
  // 잔액 보정 and 대출 원금 are posted by the app and stay what they are.
  const fixedCat = transfer || !catChoices.some((c) => c.id === item.cat);
  const accChoices = accountChoices(item, allAccounts);

  const changeCategory = (catId: string) => {
    setPicking(null);
    if (catId === item.cat) return;
    const from = item.cat;
    update(item.id, { cat: catId });
    const name = item.merchant.trim();
    const catName = CATEGORIES[catId]?.name ?? '카테고리';
    // The other rows from this place still filed the old way — the same name as
    // the exact rule below reads it, in this ledger, on this side.
    const same = name
      ? tx.filter(
          (t) =>
            t.id !== item.id &&
            !t.transferPairId &&
            (t.scope ?? 'personal') === scope &&
            t.cat === from &&
            t.amount > 0 === isIncome &&
            sameName(t.merchant, name),
        )
      : [];
    toast.show(`${catName}(으)로 바꿨어요`, {
      variant: 'success',
      durationMs: 6000,
      action: name
        ? {
            label: '이 소비처 전부',
            onClick: () => {
              patchTransactions(
                same.map((t) => t.id),
                { cat: catId },
              );
              // First in the list and exact, for this ledger and side only: it replaces
              // an older rule for the same name there, and nothing else.
              const now = readStorageValue<unknown>(CATEGORY_RULES_KEY, rules);
              setRules(
                withRule(Array.isArray(now) ? (now as CategoryRule[]) : rules, {
                  id: `rule-${Date.now().toString(36)}`,
                  match: name,
                  cat: catId,
                  scope,
                  exact: true,
                }),
              );
              toast.show(
                same.length > 0
                  ? `${same.length + 1}건 변경 · 앞으로도 ${catName}`
                  : `앞으로도 ${catName}`,
                'success',
              );
            },
          }
        : undefined,
    });
  };

  const changeAccount = (accId: string) => {
    setPicking(null);
    if (accId === item.acc) return;
    update(item.id, { acc: accId });
    toast.show('계좌를 바꿨어요', 'success');
  };

  // 할부: a card purchase billed in parts. The row's amount and balance stay as
  // they are — only what each card bill takes changes. A debt-only 대납 row
  // (filed under a transfer category) is still a purchase on the card.
  const onCard = account?.type === 'card' && item.amount < 0 && !item.transferPairId;
  const inst = item.installment && item.installment.months > 1 ? item.installment : undefined;
  const progress = onCard && account && inst ? installmentProgress(account, item) : null;
  const instLabel = !inst
    ? '일시불'
    : progress
      ? `${inst.months}개월 · ${progress.left > 0 ? `${progress.left}회 남음` : '다 냄'}`
      : `${inst.months}개월`;
  const changeInstallment = (next: Installment) => {
    setPicking(null);
    const prev = item.installment;
    // The 회차 the sheet showed are the parts paid by now (paidSoFar), counted
    // to the card's next payment (firstDue) — never a count saved months ago.
    const saved = account ? installmentToSave(account, next, new Date(), prev) : next;
    if (samePlan(prev, saved)) return;
    // A purchase cut in two by 일부 돌려받기 is still one plan on the card.
    const family = splitFamily(item, tx);
    const plan = (to: (t: Transaction) => Installment) =>
      updateTransactions(
        family.map((t): [string, Partial<Transaction>] => [t.id, { installment: to(t) }]),
      );
    plan(() => saved);
    toast.show(next ? `${next.months}개월 할부로 바꿨어요` : '일시불로 바꿨어요', {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => plan((t) => t.installment) },
    });
  };

  // 사업 대납: a business cost paid with my own card. The row moves to the
  // business ledger and waits on the 정산 list until the business pays it back.
  const due = item.reimburse === 'due';
  const canFlag = (due && !isSettleGap(item)) || canReimburse(item, allAccounts);
  const toggleReimburse = () => {
    update(item.id, due ? toPersonalPatch(item, tx, rules) : toBusinessPatch(item, tx, rules));
    toast.show(due ? '개인 지출로 되돌렸어요' : '사업 비용으로 옮겼어요', 'success');
  };
  // Debt only: owed by the business, but not one of its costs.
  const costed = isCosted(item);
  const toggleCosted = () => {
    update(item.id, costPatch(item, !costed, tx, rules));
    toast.show(costed ? '채무로만 잡았어요' : '사업 비용으로 잡았어요', 'success');
  };

  return (
    <div className="flex min-h-dvh flex-col" style={{ background: 'var(--color-bg)' }}>
      <header className="flex items-center justify-between px-3 pt-3">
        <button
          type="button"
          onClick={() => router.back()}
          className="tap flex h-10 w-10 items-center justify-center rounded-full"
          aria-label="뒤로"
        >
          <svg viewBox="0 0 24 24" fill="none" width={22} height={22}>
            <path
              d="M15 6l-6 6 6 6"
              stroke="var(--color-text-1)"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <div className="flex items-center gap-1">
          {!item.transferPairId && !isOwnerMoveRow(item) && (
            <button
              type="button"
              onClick={() => onCopy()}
              className="tap h-10 rounded-full px-3 text-sm font-medium"
              style={{ color: 'var(--color-text-2)' }}
            >
              복사
            </button>
          )}
          <button
            type="button"
            onClick={() => router.push(`/tx/edit?id=${item.id}`)}
            className="tap h-10 rounded-full px-3 text-sm font-medium"
            style={{ color: 'var(--color-primary-ink)' }}
          >
            편집
          </button>
          <button
            type="button"
            onClick={onDelete}
            className="tap ml-2 h-10 rounded-full px-3 text-sm font-medium"
            style={{ color: 'var(--color-danger-ink)' }}
          >
            삭제
          </button>
        </div>
      </header>

      <section className="px-6 pb-7 pt-4 text-center">
        {isTransferCategory(item.cat) || item.transferPairId ? (
          <CategoryIcon catId={item.cat} size={60} style={{ margin: '0 auto 12px' }} />
        ) : (
          <div className="mb-3 flex justify-center">
            <MerchantAvatar merchant={item.merchant} catId={item.cat} size={60} />
          </div>
        )}
        <button
          type="button"
          onClick={() => {
            if (item.merchant.trim()) {
              router.push(`/merchant?name=${encodeURIComponent(item.merchant.trim())}`);
            }
          }}
          className="tap inline-flex max-w-full items-center gap-1 rounded-full px-3 py-1"
          style={{
            color: 'var(--color-text-2)',
            fontSize: 'var(--text-base)',
            fontWeight: 600,
          }}
          aria-label={`${item.merchant}의 모든 거래 보기`}
        >
          <span className="truncate">{item.merchant}</span>
          <svg viewBox="0 0 24 24" width={14} height={14} fill="none">
            <path
              d="M9 6l6 6-6 6"
              stroke="var(--color-text-3)"
              strokeWidth={2.4}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <p
          className="tnum mt-1"
          style={{
            color: isIncome ? 'var(--color-primary-ink)' : 'var(--color-text-1)',
            fontSize: 'var(--text-3xl)',
            fontWeight: 700,
            letterSpacing: '-0.03em',
            lineHeight: 1.1,
          }}
        >
          {isIncome ? '+' : minus(item.amount)}
          {fmt(item.amount)}
          <span style={{ fontSize: 'var(--text-xl)', marginLeft: 2, color: 'var(--color-text-3)' }}>
            원
          </span>
        </p>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          {fixedCat || (item.reimburse && !costed) ? (
            <p
              style={{
                color: 'var(--color-text-3)',
                fontSize: 'var(--text-xxs)',
                fontWeight: 600,
              }}
            >
              {item.reimburse && !costed
                ? '사업 대납 · 채무'
                : `${cat?.name ?? '기타'}${transfer ? ' · 이체' : ''}`}
            </p>
          ) : item.splits && item.splits.length > 0 ? (
            // Its parts are listed below; which is which is changed on the edit screen.
            <Link
              href={`/tx/edit?id=${item.id}`}
              className="tap flex h-9 items-center gap-0.5 rounded-full pl-3.5 pr-2"
              style={{
                background: 'var(--color-card)',
                color: 'var(--color-text-2)',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              {item.splits.length}개로 나눔
              <ChevronRight size={15} strokeWidth={2.6} color="var(--color-text-3)" />
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => setPicking('cat')}
              aria-label={`카테고리 ${cat?.name ?? '기타'} 바꾸기`}
              className="tap flex h-9 items-center gap-0.5 rounded-full pl-3.5 pr-2"
              style={{
                background: 'var(--color-card)',
                color: 'var(--color-text-2)',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              {cat?.name ?? '기타'}
              <ChevronRight size={15} strokeWidth={2.6} color="var(--color-text-3)" />
            </button>
          )}
          {item.source === 'notification' && (
            <Link
              href="/inbox"
              className="tap flex h-9 items-center gap-1 rounded-full px-3"
              style={{
                background: 'var(--color-primary-soft)',
                color: 'var(--color-primary-ink)',
                fontSize: 'var(--text-xs)',
                fontWeight: 600,
              }}
            >
              <BellRing size={13} strokeWidth={2.4} />
              자동 기록
            </Link>
          )}
        </div>
      </section>

      <section
        className="mx-4 overflow-hidden rounded-2xl"
        style={{ background: 'var(--color-card)' }}
      >
        {item.splits?.map((part, i) => (
          <Row
            // Parts are only ever replaced as a whole, on the edit screen.
            key={i}
            label={
              <span className="flex min-w-0 items-center gap-2.5">
                <CategoryIcon catId={part.cat} size={24} />
                <span className="truncate" style={{ color: 'var(--color-text-1)' }}>
                  {CATEGORIES[part.cat]?.name ?? '기타'}
                  {part.memo ? ` · ${part.memo}` : ''}
                </span>
              </span>
            }
            value={`${fmt(part.amount)}원`}
          />
        ))}
        <Row label="날짜" value={fmtDate(item.date)} />
        <Row label="시간" value={fmtTime(item.date)} />
        {transfer ? (
          <Row label="계좌" value={account?.name ?? '삭제된 계좌'} />
        ) : (
          <button
            type="button"
            onClick={() => setPicking('acc')}
            className="tap flex w-full items-center justify-between px-5 py-4 text-left"
          >
            <span className="text-sm font-medium" style={{ color: 'var(--color-text-3)' }}>
              계좌
            </span>
            <span
              className="flex items-center gap-0.5 text-sm font-medium"
              style={{ color: 'var(--color-text-1)' }}
            >
              {account?.name ?? '삭제된 계좌'}
              <ChevronRight size={15} strokeWidth={2.6} color="var(--color-text-3)" />
            </span>
          </button>
        )}
        {onCard && (
          <button
            type="button"
            onClick={() => setPicking('inst')}
            className="tap flex w-full items-center justify-between px-5 py-4 text-left"
          >
            <span className="text-sm font-medium" style={{ color: 'var(--color-text-3)' }}>
              할부
            </span>
            <span
              className="tnum flex items-center gap-0.5 text-sm font-medium"
              style={{ color: 'var(--color-text-1)' }}
            >
              {instLabel}
              <ChevronRight size={15} strokeWidth={2.6} color="var(--color-text-3)" />
            </span>
          </button>
        )}
        {canFlag && (
          <button
            type="button"
            role="switch"
            aria-checked={due}
            onClick={toggleReimburse}
            className="tap flex w-full items-center justify-between px-5 py-3.5 text-left"
          >
            <span className="text-sm font-medium" style={{ color: 'var(--color-text-3)' }}>
              사업 대납
            </span>
            <span className="flex items-center gap-2.5">
              {due && (
                <span className="text-sm font-medium" style={{ color: 'var(--color-primary-ink)' }}>
                  정산 대기
                </span>
              )}
              <span
                aria-hidden
                className="relative inline-block h-7 w-12 rounded-full transition-colors"
                style={{ background: due ? 'var(--color-primary)' : 'var(--color-gray-200)' }}
              >
                <span
                  className="absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform"
                  style={{ left: 2, transform: due ? 'translateX(20px)' : 'translateX(0)' }}
                />
              </span>
            </span>
          </button>
        )}
        {due && canFlag && (
          <button
            type="button"
            role="switch"
            aria-checked={costed}
            onClick={toggleCosted}
            className="tap flex w-full items-center justify-between px-5 py-3.5 text-left"
          >
            <span className="text-sm font-medium" style={{ color: 'var(--color-text-3)' }}>
              사업 비용으로 잡기
            </span>
            <span className="flex items-center gap-2.5">
              {!costed && (
                <span className="text-sm font-medium" style={{ color: 'var(--color-text-2)' }}>
                  채무만
                </span>
              )}
              <span
                aria-hidden
                className="relative inline-block h-7 w-12 rounded-full transition-colors"
                style={{ background: costed ? 'var(--color-primary)' : 'var(--color-gray-200)' }}
              >
                <span
                  className="absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform"
                  style={{ left: 2, transform: costed ? 'translateX(20px)' : 'translateX(0)' }}
                />
              </span>
            </span>
          </button>
        )}
        {item.reimburse === 'done' && (
          <button
            type="button"
            onClick={() => {
              // The payment that settled it goes back too, or it would be owed twice.
              const r = reopenSettled(item.id);
              if (!r) return;
              toast.show(
                r.transfer === 'removed'
                  ? `정산 취소 · 이체 ${fmt(r.from)}원도 지웠어요${
                      r.others > 0 ? ` · 외 ${r.others}건도 정산 대기로` : ''
                    }`
                  : r.transfer === 'shrunk'
                    ? `정산 취소 · 이체 ${fmt(r.from)} → ${fmt(r.to)}원`
                    : '정산 대기로 되돌렸어요',
                {
                  variant: 'info',
                  durationMs: 5000,
                  action: { label: '취소', onClick: r.undo },
                },
              );
            }}
            className="tap flex w-full items-center justify-between px-5 py-4 text-left"
          >
            <span className="text-sm font-medium" style={{ color: 'var(--color-text-3)' }}>
              사업 대납
            </span>
            <span className="text-sm font-medium" style={{ color: 'var(--color-text-1)' }}>
              정산 완료 · 되돌리기
            </span>
          </button>
        )}
        {item.outstanding && (
          <button
            type="button"
            onClick={() => {
              update(item.id, { outstanding: undefined });
              toast.show(isIncome ? '수금 완료' : '지급 완료', {
                variant: 'success',
                action: { label: '취소', onClick: () => update(item.id, { outstanding: true }) },
              });
            }}
            className="tap flex w-full items-center justify-between px-5 py-4 text-left"
          >
            <span className="text-sm font-medium" style={{ color: 'var(--color-text-3)' }}>
              외상
            </span>
            <span className="text-sm font-medium" style={{ color: 'var(--color-primary-ink)' }}>
              {isIncome ? '수금 완료로' : '지급 완료로'}
            </span>
          </button>
        )}
        <RowEditable
          label="메모"
          placeholder="메모 추가"
          value={item.memo ?? ''}
          onSave={(v) => updateField({ memo: v })}
        />
      </section>

      <div className="flex-1" />
      {/* No bottom nav here, so the page clears the home indicator itself. */}
      <div style={{ height: 'calc(env(safe-area-inset-bottom) + 16px)' }} />

      <CategorySheet
        open={picking === 'cat'}
        onClose={() => setPicking(null)}
        choices={catChoices}
        value={item.cat}
        onPick={changeCategory}
      />
      <AccountSheet
        open={picking === 'acc'}
        onClose={() => setPicking(null)}
        choices={accChoices}
        value={item.acc}
        onPick={changeAccount}
      />
      {picking === 'inst' && (
        <InstallmentSheet
          value={inst}
          paid={account ? paidSoFar(account, item) : (inst?.paidBefore ?? 0)}
          amount={-item.amount}
          opening={isHistoryOnly(item)}
          onClose={() => setPicking(null)}
          onPick={changeInstallment}
        />
      )}
    </div>
  );
}

/**
 * 일시불 or N개월. A row loaded with the opening balances may already have had
 * some parts billed (이미 낸 회차, `paid` by now); the bill then picks up from
 * the next one.
 */
function InstallmentSheet({
  value,
  paid: paidNow,
  amount,
  opening,
  onClose,
  onPick,
}: {
  value: Installment;
  paid: number;
  amount: number;
  opening: boolean;
  onClose: () => void;
  onPick: (next: Installment) => void;
}) {
  const [months, setMonths] = useState(value?.months ?? 1);
  const [paid, setPaid] = useState(paidNow);
  const choices = MONTH_CHOICES.includes(months)
    ? MONTH_CHOICES
    : [...MONTH_CHOICES, months].sort((a, b) => a - b);
  const plan = (m: number, p: number): Installment =>
    m > 1 ? { months: m, ...(p > 0 ? { paidBefore: Math.min(p, m - 1) } : {}) } : undefined;
  const dirty = months !== (value?.months ?? 1) || paid !== paidNow;
  // One part still owed at most — or, on its own months, a plan paid off by now.
  const most = months === (value?.months ?? 1) ? Math.max(months - 1, paidNow) : months - 1;

  return (
    <Sheet open onClose={onClose} title="할부" keep={opening && dirty}>
      <div className="grid grid-cols-3 gap-2">
        {choices.map((m) => {
          const on = m === months;
          return (
            <button
              key={m}
              type="button"
              onClick={() => {
                // A purchase made in the app picks and closes; an opening row also needs its 회차.
                // The months it already has change nothing.
                if (!opening || m === 1) {
                  if (m === (value?.months ?? 1)) onClose();
                  else onPick(plan(m, 0));
                } else if (m !== months) {
                  setMonths(m);
                  setPaid((p) => Math.min(p, m - 1));
                }
              }}
              aria-pressed={on}
              className="tap tnum h-12 rounded-xl"
              style={{
                background: on ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                color: on ? 'var(--color-primary-ink)' : 'var(--color-text-1)',
                boxShadow: on ? 'inset 0 0 0 1.5px var(--color-primary)' : 'none',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              {m === 1 ? '일시불' : `${m}개월`}
            </button>
          );
        })}
      </div>
      {months > 1 && (
        <p
          className="tnum mt-2"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
        >
          한 달 약 {fmt(amount / months)}원
        </p>
      )}

      {opening && months > 1 && (
        <>
          <div
            className="mt-4 flex items-center justify-between rounded-xl px-4 py-2.5"
            style={{ background: 'var(--color-gray-100)' }}
          >
            <span
              style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
            >
              이미 낸 회차
            </span>
            <span className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setPaid(Math.max(0, paid - 1))}
                disabled={paid <= 0}
                aria-label="한 회 줄이기"
                className="tap flex h-9 w-9 items-center justify-center rounded-full disabled:opacity-40"
                style={{ background: 'var(--color-card)' }}
              >
                <Minus size={16} strokeWidth={2.6} />
              </button>
              <span
                className="tnum w-12 text-center"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-base)',
                  fontWeight: 700,
                }}
              >
                {paid}회
              </span>
              <button
                type="button"
                onClick={() => setPaid(Math.min(most, paid + 1))}
                disabled={paid >= most}
                aria-label="한 회 늘리기"
                className="tap flex h-9 w-9 items-center justify-center rounded-full disabled:opacity-40"
                style={{ background: 'var(--color-card)' }}
              >
                <Plus size={16} strokeWidth={2.6} />
              </button>
            </span>
          </div>
          <button
            type="button"
            onClick={() => (dirty ? onPick(plan(months, paid)) : onClose())}
            className="tap mt-4 h-12 w-full rounded-xl"
            style={{
              background: 'var(--color-primary)',
              color: '#fff',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            {months}개월 · {paid}회 냄 · 남은 {months - paid}회
          </button>
        </>
      )}
    </Sheet>
  );
}

function Row({ label, value }: { label: React.ReactNode; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 px-5 py-4">
      <span className="min-w-0 text-sm font-medium" style={{ color: 'var(--color-text-3)' }}>
        {label}
      </span>
      <span className="tnum shrink-0 text-sm font-medium" style={{ color: 'var(--color-text-1)' }}>
        {value}
      </span>
    </div>
  );
}

function RowEditable({
  label,
  placeholder,
  value,
  onSave,
}: {
  label: string;
  placeholder: string;
  value: string;
  onSave: (v: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const commit = () => {
    if (draft.trim() !== value) onSave(draft.trim());
    setEditing(false);
  };

  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => {
          setDraft(value);
          setEditing(true);
        }}
        className="tap flex w-full items-center justify-between px-5 py-4 text-left"
      >
        <span className="text-sm font-medium" style={{ color: 'var(--color-text-3)' }}>
          {label}
        </span>
        <span
          className="text-sm font-medium"
          style={{ color: value ? 'var(--color-text-1)' : 'var(--color-text-3)' }}
        >
          {value || placeholder}
        </span>
      </button>
    );
  }

  return (
    <div className="flex items-center gap-3 px-5 py-3">
      <span className="text-sm font-medium" style={{ color: 'var(--color-text-3)' }}>
        {label}
      </span>
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) commit();
          if (e.key === 'Escape') setEditing(false);
        }}
        // biome-ignore lint/a11y/noAutofocus: the field appears because the row was tapped
        autoFocus
        placeholder={placeholder}
        className="h-10 flex-1 rounded-lg px-3 text-sm outline-none"
        style={{
          background: 'var(--color-gray-100)',
          color: 'var(--color-text-1)',
        }}
      />
    </div>
  );
}
