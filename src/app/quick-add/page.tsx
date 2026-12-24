'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useDeferredValue, useEffect, useMemo, useState } from 'react';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import { useMode } from '@/components/ModeProvider';
import Money from '@/components/Money';
import { AccountSheet, CategorySheet } from '@/components/PickerSheets';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import CardTitle from '@/components/ui/CardTitle';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useAccounts } from '@/lib/accounts';
import { noticeTwinTitle } from '@/lib/auto-categorize';
import { CATEGORIES, expenseCategoriesByScope, incomeCategoriesByScope } from '@/lib/categories';
import { useCategoryRules } from '@/lib/category-rules';
import { defaultAccountId } from '@/lib/default-account';
import { handEntryTwin } from '@/lib/dup-guard';
import { useFavorites } from '@/lib/favorites';
import { fmt, isExpense } from '@/lib/format';
import { addHold, decideAtLabel, makeHold, useHolds } from '@/lib/holds';
import {
  cancelCategory,
  closeLogEntryByHand,
  previewNotification,
  takeQuickAddNotice,
} from '@/lib/inbox';
import { parseHoldText, parseQuickText, quickCategory, resolveQuick } from '@/lib/quick-parse';
import { canReimburse, toBusinessPatch } from '@/lib/reimburse';
import { allTransactions, useAllTransactions } from '@/lib/storage';
import type { Scope, Transaction } from '@/lib/types';

type Parsed = {
  amount: number;
  merchant: string;
  date: Date;
  /** Null when nothing was guessed yet (a notice that named no card). */
  cat: string | null;
  /** The ledger `cat` was guessed for. */
  catScope: Scope | null;
  type: 'expense' | 'income';
  /** Set when a pasted card notification named the card. */
  acc?: string;
  /** A pasted 승인취소: money back, filed as 환불 or against a business cost — never 매출. */
  cancel?: boolean;
};

/** A pasted card/pay notification ("신한카드(1234)승인 … 12,500원 … GS25") read by the inbox parser. */
function parseNotificationText(raw: string): Parsed | null {
  if (!/승인|결제|취소|\[Web발신\]|카드/.test(raw)) return null;
  const { result, account, cat } = previewNotification(raw);
  if (!result.ok || result.notice.currency !== 'KRW') return null;
  const n = result.notice;
  return {
    amount: n.amount,
    merchant: n.merchant,
    date: n.date ?? new Date(),
    cat: cat ?? null,
    // A cancellation is filed for the card's ledger, 개인 when no card is known.
    catScope: cat ? (account?.scope ?? 'personal') : null,
    type: n.kind === 'cancel' ? 'income' : 'expense',
    acc: account?.id,
    cancel: n.kind === 'cancel' || undefined,
  };
}

export default function QuickAddPageWrap() {
  return (
    <Suspense fallback={null}>
      <QuickAddPage />
    </Suspense>
  );
}

function QuickAddPage() {
  const router = useRouter();
  const search = useSearchParams();
  const toast = useToast();
  const { mode } = useMode();
  const { accounts, allAccounts } = useAccounts();
  const { tx: history, add, remove } = useAllTransactions();
  const { items: favorites } = useFavorites();
  const { items: rules } = useCategoryRules();
  const { remove: removeHold } = useHolds();
  const [text, setText] = useState('');
  const deferredText = useDeferredValue(text);
  // A row a card notice already recorded, waiting for "그래도 추가".
  const [twin, setTwin] = useState<{
    row: Transaction;
    tx: Transaction;
    message: string;
    entry?: string;
  } | null>(null);
  // The auto-record entry this was opened from (자동 기록 내역 → 기록 · 직접 입력):
  // it closes on the row saved here.
  const [entry, setEntry] = useState<string | null>(null);
  // Its text is handed over in this tab's storage, never in the address (that
  // reaches request logs); ?text= still works for a link from elsewhere. Applied
  // after mount: parsing reads accounts from localStorage, which the server render lacks.
  const presetText = search.get('text');
  useEffect(() => {
    const handed = takeQuickAddNotice();
    if (handed) {
      setText(handed.text);
      setEntry(handed.id);
    } else if (presetText) setText(presetText);
  }, [presetText]);

  // "보류 에어팟 35만": written down for the 보류함, not recorded as spent.
  const holdLine = useMemo(() => parseHoldText(deferredText), [deferredText]);

  const parsed = useMemo<Parsed | null>(() => {
    if (holdLine) return null;
    const notice = parseNotificationText(deferredText);
    if (notice) return notice;
    const q = parseQuickText(deferredText);
    if (!q) return null;
    return {
      amount: q.amount,
      date: q.date,
      catScope: mode,
      ...resolveQuick(q, mode, history, rules),
    };
  }, [holdLine, deferredText, mode, history, rules]);

  // Shops, newest first: not what posts itself (정기결제) and not a name the line could not carry.
  const recent = useMemo(() => {
    const seen = new Set<string>();
    const out: Transaction[] = [];
    for (const t of history) {
      if (out.length >= 6) break;
      if ((t.scope ?? 'personal') !== mode || !isExpense(t) || t.recurring) continue;
      if (!t.merchant || /\d/.test(t.merchant) || seen.has(t.merchant)) continue;
      seen.add(t.merchant);
      out.push(t);
    }
    return out;
  }, [history, mode]);

  // What the line was read as can be corrected with a tap before saving.
  const [catPick, setCatPick] = useState<string | null>(null);
  const [accPick, setAccPick] = useState<string | null>(null);
  const [picking, setPicking] = useState<'cat' | 'acc' | null>(null);
  useEffect(() => {
    if (!text.trim()) {
      setCatPick(null);
      setAccPick(null);
    }
  }, [text]);

  // The account picked here, else the card a pasted notification named, else
  // the one last used for this kind of row.
  const account = useMemo(() => {
    if (!parsed) return undefined;
    const picked = accPick ? allAccounts.find((a) => a.id === accPick) : undefined;
    if (picked) return picked;
    const named = allAccounts.find((a) => a.id === parsed.acc);
    if (named) return named;
    const id = defaultAccountId(history, accounts, mode, parsed.type === 'income');
    return accounts.find((a) => a.id === id);
  }, [parsed, accPick, allAccounts, accounts, history, mode]);

  const scope = account?.scope ?? mode;
  // A business 승인취소 lowers the cost it came back from: picked among the costs.
  const asCost = parsed?.type !== 'income' || !!parsed.cancel;
  const catChoices = useMemo(
    () => (asCost ? expenseCategoriesByScope(scope) : incomeCategoriesByScope(scope)),
    [asCost, scope],
  );
  // A pick made for spending does not carry over once the line reads as income,
  // and a guess made for one ledger is made again when the account is in the other.
  const cat = useMemo(() => {
    if (!parsed) return '';
    if (catPick && catChoices.some((c) => c.id === catPick)) return catPick;
    if (parsed.cat && parsed.catScope === scope) return parsed.cat;
    if (parsed.cancel) {
      return cancelCategory(parsed.merchant, scope, undefined, {
        amount: parsed.amount,
        date: parsed.date.toISOString(),
      });
    }
    return quickCategory(parsed.merchant, scope, parsed.type, history, rules);
  }, [parsed, catPick, catChoices, scope, history, rules]);
  const accChoices = useMemo(
    () => accounts.filter((a) => a.type !== 'receivable' && a.type !== 'investment'),
    [accounts],
  );

  const myFavorites = favorites.filter((f) => f.scope === mode);

  /** `from`: the auto-record entry this row writes down — it closes on the row. */
  const save = (tx: Transaction, message: string, force = false, from?: string) => {
    if (!force) {
      // The card notice may have recorded this payment already: in this ledger
      // or on this very account — that day, for a back-dated line.
      const row = handEntryTwin(allTransactions(), tx);
      if (row) {
        setTwin({ row, tx, message, entry: from });
        return;
      }
    }
    add(tx);
    const reopen = from ? closeLogEntryByHand(from, tx) : undefined;
    toast.show(message, {
      variant: 'success',
      durationMs: 4500,
      action: {
        label: '되돌리기',
        onClick: () => {
          remove(tx.id);
          reopen?.();
          toast.show('취소됨', 'info');
        },
      },
    });
    // Back to wherever this was opened from, like the full entry screen.
    router.back();
  };

  const saveHold = () => {
    if (!holdLine) return;
    const h = makeHold({
      name: holdLine.name || '큰 지출',
      amount: holdLine.amount,
      scope: mode,
    });
    addHold(h);
    toast.show(`보류함에 넣었어요 · ${decideAtLabel(h.createdAt)} 이후 결정`, {
      variant: 'success',
      durationMs: 5000,
      action: { label: '되돌리기', onClick: () => removeHold(h.id) },
    });
    router.back();
  };

  const submitParsed = () => {
    if (holdLine) {
      saveHold();
      return;
    }
    if (!parsed) return;
    if (!account) {
      toast.show('계좌가 없어요', 'error');
      return;
    }
    save(
      {
        id: 'tn-' + Date.now().toString(36),
        date: parsed.date.toISOString(),
        amount: parsed.type === 'expense' ? -parsed.amount : parsed.amount,
        cat,
        merchant: parsed.merchant,
        memo: '',
        acc: account.id,
        scope: account.scope,
        // When it was saved: a notice that comes in later knows it was typed after.
        createdAt: new Date().toISOString(),
      },
      '저장 완료',
      false,
      entry ?? undefined,
    );
  };

  const applyFavorite = (favId: string) => {
    const f = myFavorites.find((x) => x.id === favId);
    if (!f) return;
    // A favourite can outlive the account it was saved with.
    const acc = allAccounts.some((a) => a.id === f.acc)
      ? f.acc
      : defaultAccountId(history, accounts, mode, f.type === 'income');
    if (!acc) {
      toast.show('계좌가 없어요', 'error');
      return;
    }
    const now = new Date().toISOString();
    const tx: Transaction = {
      id: 'tn-' + Date.now().toString(36),
      date: now,
      amount: f.type === 'expense' ? -f.amount : f.amount,
      cat: f.cat,
      merchant: f.name,
      memo: '',
      acc,
      scope: f.scope,
      createdAt: now,
    };
    // Saved from a 사업 대납 entry: filed as 대납 again, paid with the personal card.
    if (f.reimburse && canReimburse(tx, allAccounts)) {
      Object.assign(tx, toBusinessPatch(tx, history, rules));
      save(tx, `${f.name} 사업 대납으로 저장`);
      return;
    }
    save(tx, `${f.name} 저장 완료`);
  };

  return (
    <>
      <TopBar title="빠른 입력" back />

      <section className="px-5 pt-1">
        {/* A card SMS spans several lines — an <input> would glue them together. */}
        {text.includes('\n') ? (
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={5}
            // biome-ignore lint/a11y/noAutofocus: swapped in mid-typing; keep the caret
            autoFocus
            className="w-full resize-none rounded-2xl px-5 py-4 outline-none"
            style={{
              background: 'var(--color-card)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 500,
              lineHeight: 1.5,
            }}
          />
        ) : (
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData('text');
              if (pasted.includes('\n')) {
                e.preventDefault();
                setText(pasted.trim());
              }
            }}
            onKeyDown={(e) => {
              // isComposing: Enter that only commits a Hangul IME composition must not save.
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submitParsed();
              }
            }}
            placeholder="스타벅스 5천"
            enterKeyHint="done"
            // biome-ignore lint/a11y/noAutofocus: this page exists only to type one line
            autoFocus
            className="h-14 w-full rounded-2xl px-5 outline-none"
            style={{
              background: 'var(--color-card)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-lg)',
              fontWeight: 500,
            }}
          />
        )}

        {holdLine && (
          <div className="mt-3 rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
            <div className="flex items-center gap-3">
              <MerchantAvatar merchant={holdLine.name} catId="etc" size={40} />
              <div className="min-w-0 flex-1">
                <p
                  className="truncate"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-base)',
                    fontWeight: 600,
                  }}
                >
                  {holdLine.name || '큰 지출'}
                </p>
                <p
                  className="truncate"
                  style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
                >
                  보류 · 24시간 뒤 결정
                </p>
              </div>
              <Money
                value={holdLine.amount}
                sign="never"
                className="shrink-0"
                style={{
                  fontSize: 'var(--text-lg)',
                  fontWeight: 700,
                  color: 'var(--color-text-1)',
                }}
              />
            </div>
            <button
              type="button"
              onClick={saveHold}
              className="tap mt-3 h-12 w-full rounded-xl"
              style={{
                background: 'var(--color-text-1)',
                color: 'var(--color-card)',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              보류함에 넣기
            </button>
          </div>
        )}

        {parsed && (
          <div className="mt-3 rounded-2xl p-4" style={{ background: 'var(--color-primary-soft)' }}>
            <div className="flex items-center gap-3">
              <MerchantAvatar merchant={parsed.merchant} catId={cat} size={40} />
              <div className="min-w-0 flex-1">
                <p
                  className="truncate"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-base)',
                    fontWeight: 600,
                  }}
                >
                  {parsed.merchant}
                </p>
                <p
                  className="truncate"
                  style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)' }}
                >
                  {parsed.date.toLocaleDateString('ko-KR', {
                    month: 'long',
                    day: 'numeric',
                    weekday: 'short',
                  })}
                </p>
              </div>
              <Money
                value={parsed.amount}
                sign={parsed.type === 'income' ? 'positive' : 'negative'}
                className="shrink-0"
                style={{
                  fontSize: 'var(--text-lg)',
                  fontWeight: 700,
                  color:
                    parsed.type === 'income' ? 'var(--color-primary-ink)' : 'var(--color-text-1)',
                }}
              />
            </div>
            <div className="mt-3 flex gap-2">
              {(
                [
                  ['cat', CATEGORIES[cat]?.name ?? '기타'],
                  ['acc', account?.name ?? '계좌 없음'],
                ] as const
              ).map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setPicking(kind)}
                  className="tap flex h-10 min-w-0 flex-1 items-center justify-between gap-1 rounded-xl px-3"
                  style={{ background: 'var(--color-card)' }}
                >
                  <span
                    className="truncate"
                    style={{
                      color: 'var(--color-text-1)',
                      fontSize: 'var(--text-xs)',
                      fontWeight: 600,
                    }}
                  >
                    {label}
                  </span>
                  <svg viewBox="0 0 24 24" width={14} height={14} fill="none" aria-hidden="true">
                    <path
                      d="M6 9l6 6 6-6"
                      stroke="var(--color-text-3)"
                      strokeWidth={2.4}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={submitParsed}
              className="tap mt-2 h-12 w-full rounded-xl"
              style={{
                background: 'var(--color-primary)',
                color: '#fff',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              저장
            </button>
          </div>
        )}
      </section>

      {myFavorites.length > 0 && (
        <section className="px-5 pt-4">
          <CardTitle className="mb-2">즐겨찾기 거래</CardTitle>
          <div className="grid grid-cols-2 gap-2">
            {myFavorites.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => applyFavorite(f.id)}
                className="tap flex items-center gap-3 rounded-2xl px-4 py-3 text-left"
                style={{ background: 'var(--color-card)' }}
              >
                <MerchantAvatar merchant={f.name} catId={f.cat} size={32} />
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate"
                    style={{
                      color: 'var(--color-text-1)',
                      fontSize: 'var(--text-sm)',
                      fontWeight: 600,
                    }}
                  >
                    {f.name}
                  </p>
                  <p
                    className="tnum mt-0.5"
                    style={{
                      color:
                        f.type === 'income' ? 'var(--color-primary-ink)' : 'var(--color-text-3)',
                      fontSize: 'var(--text-xxs)',
                    }}
                  >
                    {f.type === 'income' ? '+' : '−'}
                    {fmt(f.amount)}원
                  </p>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* The last things typed or recorded: one tap writes the line, which can still be changed. */}
      {!text && recent.length > 0 && (
        <section className="px-5 pt-5">
          <CardTitle className="mb-2">최근에 쓴 곳</CardTitle>
          <div
            className="overflow-hidden rounded-2xl py-1.5"
            style={{ background: 'var(--color-card)' }}
          >
            {recent.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setText(`${t.merchant} ${Math.abs(t.amount)}`)}
                className="tap flex w-full items-center gap-3 px-5 py-2.5 text-left"
              >
                <MerchantAvatar merchant={t.merchant} catId={t.cat} size={40} />
                <span
                  className="min-w-0 flex-1 truncate"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-base)',
                    fontWeight: 500,
                  }}
                >
                  {t.merchant}
                </span>
                <span
                  className="tnum shrink-0"
                  style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)' }}
                >
                  {fmt(t.amount)}원
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* No bottom nav on this page, so it clears the home indicator itself. */}
      <div style={{ height: 'calc(env(safe-area-inset-bottom) + 20px)' }} />

      <CategorySheet
        open={picking === 'cat'}
        onClose={() => setPicking(null)}
        choices={catChoices}
        value={cat}
        onPick={(id) => {
          setCatPick(id);
          setPicking(null);
        }}
      />
      <AccountSheet
        open={picking === 'acc'}
        onClose={() => setPicking(null)}
        choices={accChoices}
        value={account?.id}
        onPick={(id) => {
          setAccPick(id);
          setPicking(null);
        }}
      />

      <ConfirmDialog
        open={twin !== null}
        title={twin ? noticeTwinTitle(twin.row) : ''}
        confirmLabel="그래도 추가"
        onCancel={() => setTwin(null)}
        onConfirm={() => {
          const pending = twin;
          setTwin(null);
          if (pending) save(pending.tx, pending.message, true, pending.entry);
        }}
      />
    </>
  );
}
