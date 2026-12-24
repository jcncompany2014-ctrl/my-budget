'use client';

import { ArrowLeftRight, Check, Lightbulb, Star, Zap } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import DatePickerSection from '@/components/DatePickerSection';
import CategoryIcon from '@/components/icons/CategoryIcon';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import Keypad from '@/components/Keypad';
import { useMode } from '@/components/ModeProvider';
import { useToast } from '@/components/Toast';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useAccounts } from '@/lib/accounts';
import {
  detectDuplicate,
  fallbackCategory,
  guessCategory,
  noticeTwin,
  noticeTwinTitle,
  suggestAmount,
} from '@/lib/auto-categorize';
import { cardFeeOf, useBusinessProfile } from '@/lib/business-profile';
import { CATEGORIES, expenseCategoriesByScope, incomeCategoriesByScope } from '@/lib/categories';
import { useCategoryRules } from '@/lib/category-rules';
import { defaultAccountId } from '@/lib/default-account';
import { favoriteOf, savingsTargets, useFavorites } from '@/lib/favorites';
import { refundedCategory } from '@/lib/flow';
import { fmt, fmtShort, isSpendingCategory } from '@/lib/format';
import { haptics } from '@/lib/haptics';
import {
  addHold,
  chargeLabel,
  decideAtLabel,
  heldTwins,
  makeHold,
  releasePatch,
  useHolds,
} from '@/lib/holds';
import { fileAsBusiness } from '@/lib/inbox';
import { usePrinciples } from '@/lib/principles';
import { useAllRecurring } from '@/lib/recurring';
import { toBusinessPatch } from '@/lib/reimburse';
import { addTransactions, allTransactions, useAllTransactions } from '@/lib/storage';
import { deriveTemplates, type TxTemplate } from '@/lib/templates';
import { tint } from '@/lib/tint';
import { buildTransferLegs } from '@/lib/transfers';
import type { Transaction } from '@/lib/types';
import { useVendors } from '@/lib/vendors';

const QUICK_AMOUNTS = [1000, 5000, 10000, 50000];
/** 할부: 1 is 일시불. */
const INSTALLMENTS = [1, 2, 3, 6, 10, 12];
/** 투자·출자금: who put the money in, written to the memo. */
const CAPITAL_PARTIES = ['대표', '공동대표', '투자자'];

type TxType = 'expense' | 'income';

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

export default function AddPageWrap() {
  return (
    <Suspense fallback={null}>
      <AddPage />
    </Suspense>
  );
}

function AddPage() {
  const router = useRouter();
  const search = useSearchParams();
  const initialType = (search.get('type') === 'income' ? 'income' : 'expense') as TxType;
  const { mode } = useMode();
  const { add, remove, tx: history } = useAllTransactions();
  const { accounts } = useAccounts();
  const { add: addFav } = useFavorites();
  const { items: rules } = useCategoryRules();
  const { items: vendors } = useVendors();
  const { items: recurring } = useAllRecurring();
  const { items: holds, remove: removeHold, update: updateHold } = useHolds();
  const { value: principles } = usePrinciples();
  const { value: bizProfile } = useBusinessProfile();
  const toast = useToast();

  const expenseList = useMemo(() => expenseCategoriesByScope(mode), [mode]);
  const incomeList = useMemo(() => incomeCategoriesByScope(mode), [mode]);

  // ?amount=&merchant=&cat= arrive from the 보류함 ('살게요'): straight to step 2,
  // with the hold this entry decides (?hold=), its card (?acc=) and 대납 (?reimburse=1).
  const [prefill] = useState(() => {
    const n = Math.round(Number(search.get('amount')));
    const c = search.get('cat');
    return {
      amount: n > 0 ? String(n) : '',
      merchant: search.get('merchant') ?? '',
      cat: c && CATEGORIES[c] ? c : null,
      acc: search.get('acc'),
      reimburse: search.get('reimburse') === '1',
    };
  });
  const [holdId, setHoldId] = useState(() => search.get('hold'));
  const hold = holdId ? holds.find((h) => h.id === holdId) : undefined;

  const [type, setType] = useState<TxType>(initialType);
  const [amount, setAmount] = useState(prefill.amount);
  const [cat, setCat] = useState<string>(prefill.cat ?? expenseList[0]?.id ?? 'food');
  const [merchant, setMerchant] = useState(prefill.merchant);
  const [memo, setMemo] = useState('');
  const [accId, setAccId] = useState<string>('');
  // 저축: which savings account it goes into, when there is more than one.
  const [saveTo, setSaveTo] = useState('');
  const [accTouched, setAccTouched] = useState(false);
  const [step, setStep] = useState<1 | 2>(prefill.amount ? 2 : 1);
  const [catTouched, setCatTouched] = useState(prefill.cat !== null);
  const [vendorId, setVendorId] = useState<string>('');
  const [continueAfterSave, setContinueAfterSave] = useState(false);
  const [installment, setInstallment] = useState(1);
  const [reimburse, setReimburse] = useState(prefill.reimburse);
  // A card notice that already recorded this payment, waiting for "그래도 추가" — for
  // a held purchase, the charges that may have paid for it, asked about one by one.
  const [twin, setTwin] = useState<{ rows: Transaction[]; favorite: boolean } | null>(null);
  // ?date=YYYY-MM-DD arrives from the calendar: that day, at the current time of day.
  const [txDate, setTxDate] = useState<Date>(() => {
    const now = new Date();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(search.get('date') ?? '');
    if (!m) return now;
    const d = new Date(now);
    d.setFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? now : d;
  });
  // Untouched, the row is stamped at the moment it is saved — not when the screen opened.
  const [dateTouched, setDateTouched] = useState(() =>
    /^\d{4}-\d{2}-\d{2}$/.test(search.get('date') ?? ''),
  );

  // Recent merchant suggestions for autocomplete
  const recentMerchants = useMemo(() => {
    const seen = new Map<string, number>();
    history
      .filter((t) => (t.scope ?? 'personal') === mode)
      .forEach((t) => {
        if (t.merchant) seen.set(t.merchant, (seen.get(t.merchant) ?? 0) + 1);
      });
    return Array.from(seen.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 30)
      .map(([m]) => m);
  }, [history, mode]);

  // The category follows the name until one is picked by hand: my rules for
  // this ledger and side → how the name was filed → the built-in table → 기타.
  // A category of the other side or ledger is never kept.
  useEffect(() => {
    const list = type === 'expense' ? expenseList : incomeList;
    const offered = (c: string) => list.some((x) => x.id === c);
    let next = cat;
    if (!catTouched && merchant.trim()) {
      next =
        guessCategory(merchant, mode, history, rules, type, offered) ??
        fallbackCategory(mode, type);
    }
    if (!offered(next)) next = list[0]?.id ?? '';
    if (next !== cat) setCat(next);
  }, [merchant, type, mode, catTouched, history, rules, expenseList, incomeList, cat]);

  // Suggested amount from history (display hint, doesn't auto-fill)
  const amountHint = useMemo(
    () => (merchant.trim().length >= 2 ? suggestAmount(merchant, mode, history, type) : null),
    [merchant, mode, history, type],
  );

  // Habitual hand entries mined from history — chip → step 2 → 저장
  const templates = useMemo(
    () => deriveTemplates(history, { scope: mode, kind: type, recurring }),
    [history, mode, type, recurring],
  );

  // Money moves through a bank, card or cash account — not a loan to someone
  // (receivable) or an investment account, as on 빠른 입력.
  const payAccounts = useMemo(
    () => accounts.filter((a) => a.type !== 'receivable' && a.type !== 'investment'),
    [accounts],
  );

  // Start on the held purchase's card, else the account the last hand-entered
  // row of this kind used (then the main account) — not simply the oldest one.
  const defaultAccId = useMemo(
    () =>
      prefill.acc && payAccounts.some((a) => a.id === prefill.acc)
        ? prefill.acc
        : defaultAccountId(history, payAccounts, mode, type === 'income'),
    [prefill.acc, history, payAccounts, mode, type],
  );
  useEffect(() => {
    if (!accTouched && defaultAccId) setAccId(defaultAccId);
  }, [defaultAccId, accTouched]);

  const valid = useMemo(() => Number(amount) > 0, [amount]);

  // Frequency-sort categories: most-used in current scope+type appear first.
  // Subtle UX win — daily-driver categories surface in the top row.
  const cats = useMemo(() => {
    const list = type === 'expense' ? expenseList : incomeList;
    const usage = new Map<string, number>();
    for (const t of history) {
      if ((t.scope ?? 'personal') !== mode) continue;
      const wantsIncome = type === 'income';
      const isIncomeTx = t.amount > 0;
      if (wantsIncome !== isIncomeTx) continue;
      usage.set(t.cat, (usage.get(t.cat) ?? 0) + 1);
    }
    return [...list].sort((a, b) => (usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0));
  }, [type, expenseList, incomeList, history, mode]);

  const account = accounts.find((a) => a.id === accId);
  const isCard = type === 'expense' && account?.type === 'card';
  // 사업 대납: a business cost paid with my own money.
  const canReimburse =
    mode === 'personal' &&
    type === 'expense' &&
    account?.scope === 'personal' &&
    isSpendingCategory(cat);
  const asReimburse = canReimburse && reimburse;
  // 큰 지출 룰: from this amount a purchase can be held for 24 hours first — a
  // 대납 one at the business threshold, though it is held in this ledger.
  const bigSpend = principles.bigSpend[asReimburse ? 'business' : mode];
  const canHold =
    type === 'expense' && isSpendingCategory(cat) && bigSpend > 0 && Number(amount) >= bigSpend;
  // 저축 with a savings account set up is saved as a transfer into it, which a ★ can't replay.
  const savingsAccs = savingsTargets(accounts, { scope: mode, type, cat, acc: accId });
  const savingsAcc = savingsAccs.find((a) => a.id === saveTo) ?? savingsAccs[0];
  // Card and 정기구독 sales: the PG fee expected on the gross amount.
  const cardFee = mode === 'business' ? cardFeeOf(bizProfile, cat, Number(amount) || 0) : 0;

  const resetForNext = () => {
    setAmount('');
    setMerchant('');
    setMemo('');
    // Let the next merchant suggest its own category again.
    setCatTouched(false);
    setInstallment(1);
    setReimburse(false);
    setStep(1);
    if (!dateTouched) setTxDate(new Date());
  };

  const submit = (saveAsFavorite = false, force = false) => {
    if (!valid) return;
    const numericAmount = Number(amount);
    const now = new Date();
    const backdated = dateTouched && !sameDay(txDate, now);
    const when = backdated ? txDate : now;
    const tx: Transaction = {
      id: 'tn' + now.getTime().toString(36),
      date: when.toISOString(),
      amount: type === 'expense' ? -numericAmount : numericAmount,
      cat,
      merchant: merchant.trim() || CATEGORIES[cat]?.name || '거래',
      memo: memo.trim(),
      acc: accId,
      scope: mode,
      createdAt: now.toISOString(),
    };
    // 환불 from a shop I paid: under that spending, so it lowers it instead of reading as income.
    const refunded = cat === 'refund' && merchant.trim() ? refundedCategory(tx, history) : null;
    if (refunded) tx.cat = refunded;

    if (!force) {
      // The card notice may have recorded this payment already — within the
      // hour in this ledger or on this account (a 대납 one, filed as 대납 too),
      // anywhere on that day for a back-dated entry — or, for a held purchase,
      // a charge since it was held (heldTwins).
      const rows = allTransactions();
      const same = noticeTwin(
        rows,
        { amount: tx.amount, date: tx.date, scope: mode, acc: accId, backdated },
        now,
      );
      const ask = hold ? heldTwins(hold, same, rows, holds) : same ? [same] : [];
      if (ask.length > 0) {
        haptics.warn();
        setTwin({ rows: ask, favorite: saveAsFavorite });
        return;
      }
      const dup = detectDuplicate(tx, history);
      if (dup) {
        haptics.warn();
        toast.show(
          `방금 같은 거래가 있어요 (${fmt(Math.abs(dup.amount))}원). 한 번 더 누르면 추가`,
          {
            variant: 'info',
            durationMs: 4000,
            haptic: false, // explicit warn() above
            action: { label: '추가', onClick: () => submit(saveAsFavorite, true) },
          },
        );
        return;
      }
    }

    // ─── Auto savings transfer ─────────────────────────────────────────
    // When user logs an outflow under '저축' category in personal mode AND
    // a savings-target account exists, pair the deduction (from the account
    // picked here) with an auto deposit into the savings account. Both legs
    // share a transferPairId so the savings account balance moves up.
    if (savingsAcc && account) {
      const legs = buildTransferLegs({
        fromAcc: account,
        toAcc: savingsAcc,
        amount: numericAmount,
        date: when.toISOString(),
        memo: memo.trim() || `저축 자동 이체 → ${savingsAcc.name}`,
      });
      // Override category to keep this in the saving bucket for analytics,
      // but keep transfer linkage so balances move correctly.
      legs[0].cat = 'saving';
      legs[0].merchant = merchant.trim() || `저축 → ${savingsAcc.name}`;
      // The deposit leg stays a plain transfer — two 'saving' legs counted the amount twice.
      legs[1].merchant = merchant.trim() || `← ${account.name}`;
      for (const leg of legs) leg.createdAt = tx.createdAt;
      addTransactions(legs);
      toast.show(`${savingsAcc.name}로 자동 이체 완료`, {
        variant: 'success',
        durationMs: 4500,
        action: {
          label: '되돌리기',
          onClick: () => {
            legs.forEach((l) => remove(l.id));
            toast.show('취소됨', 'info');
          },
        },
      });
      if (continueAfterSave) resetForNext();
      else router.back();
      return;
    }

    if (mode === 'business') {
      tx.vendor = vendorId || undefined;
      // Card and 정기구독 sales: note the expected PG fee on the gross amount.
      if (cardFee > 0) {
        tx.memo = (tx.memo ?? '') + (tx.memo ? ' · ' : '') + `카드 수수료 약 ${fmt(cardFee)}원`;
      }
    }
    if (isCard && installment > 1) tx.installment = { months: installment };
    if (asReimburse) Object.assign(tx, toBusinessPatch(tx, history, rules));

    add(tx);
    // The held purchase is bought with this entry; undoing it leaves the hold as it was.
    const held = hold;
    if (held) {
      updateHold(held.id, { decision: 'buy', decidedAt: now.toISOString(), txId: tx.id });
      setHoldId(null);
    }
    // Saved with its personal category and ledger, so it shows in 개인; replayed, it is 대납 again.
    const fav = saveAsFavorite
      ? favoriteOf(
          {
            name: tx.merchant,
            amount: numericAmount,
            cat,
            acc: accId,
            scope: mode,
            type,
            reimburse: asReimburse,
          },
          now,
        )
      : null;
    if (fav) addFav(fav);
    const favorite = fav !== null;
    toast.show(
      asReimburse
        ? favorite
          ? '사업 대납 + 즐겨찾기 등록'
          : '사업 대납으로 저장'
        : favorite
          ? '저장 + 즐겨찾기 등록'
          : refunded
            ? `${CATEGORIES[refunded]?.name} 지출에서 뺐어요`
            : '저장 완료',
      {
        variant: 'success',
        durationMs: 4500,
        action: {
          label: '되돌리기',
          onClick: () => {
            remove(tx.id);
            if (held) {
              updateHold(held.id, {
                decision: held.decision,
                decidedAt: held.decidedAt,
                txId: held.txId,
              });
            }
            toast.show('취소됨', 'info');
          },
        },
      },
    );
    // Back to wherever + was pressed (home, list, calendar…), not always home.
    if (continueAfterSave) resetForNext();
    else router.back();
  };
  const submitOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit(false);
  };

  // A held purchase's charge was this one: the hold is linked and bought, and
  // nothing is added — the charge is filed as 대납 when the entry was one. A
  // hold it was linked to before lets it go (releasePatch).
  const takeTwin = () => {
    const pending = twin;
    const held = hold;
    setTwin(null);
    if (!pending || !held) return;
    const row = pending.rows[0];
    const other = holds.find((o) => o.id !== held.id && o.txId === row.id);
    if (other) updateHold(other.id, releasePatch(other, row.id));
    updateHold(held.id, { decision: 'buy', decidedAt: new Date().toISOString(), txId: row.id });
    setHoldId(null);
    const unfile = asReimburse ? fileAsBusiness(row.id) : null;
    toast.show(
      `${unfile ? '사업 비용으로 옮겼어요' : '이미 기록돼 있어요'} · ${chargeLabel(row)}`,
      {
        variant: 'success',
        action: {
          label: '되돌리기',
          onClick: () => {
            unfile?.();
            updateHold(held.id, {
              decision: held.decision,
              decidedAt: held.decidedAt,
              txId: held.txId,
            });
            if (other) {
              updateHold(other.id, {
                decision: other.decision,
                decidedAt: other.decidedAt,
                txId: other.txId,
                notTx: other.notTx,
                paidEarly: other.paidEarly,
              });
            }
          },
        },
      },
    );
    if (continueAfterSave) resetForNext();
    else router.back();
  };

  // Not this one: a held purchase never links it again and is asked about the
  // next charge, if any; then the entry is added.
  const addAnyway = () => {
    const pending = twin;
    if (!pending) return;
    const [row, ...more] = pending.rows;
    if (hold && !hold.notTx?.includes(row.id)) {
      updateHold(hold.id, { notTx: [...(hold.notTx ?? []), row.id] });
    }
    if (hold && more.length > 0) {
      setTwin({ ...pending, rows: more });
      return;
    }
    setTwin(null);
    submit(pending.favorite, true);
  };

  // 큰 지출 룰: written down now, decided after 24 hours in the 보류함.
  const holdIt = () => {
    if (!valid || !canHold) return;
    // A 대납 purchase is held here, with its personal category and card, and 대납 remembered.
    const h = makeHold({
      name: merchant.trim() || CATEGORIES[cat]?.name || '큰 지출',
      amount: Number(amount),
      scope: mode,
      cat,
      acc: accId,
      reimburse: asReimburse,
    });
    addHold(h);
    toast.show(`보류함에 넣었어요 · ${decideAtLabel(h.createdAt)} 이후 결정`, {
      variant: 'success',
      durationMs: 5000,
      action: { label: '되돌리기', onClick: () => removeHold(h.id) },
    });
    if (continueAfterSave) resetForNext();
    else router.back();
  };

  const addQuick = (n: number) => {
    setAmount(String((Number(amount) || 0) + n));
  };

  const applyTemplate = (t: TxTemplate) => {
    haptics.light();
    setAmount(String(t.amount));
    setMerchant(t.merchant);
    setCat(t.cat);
    setCatTouched(true);
    if (t.acc && payAccounts.some((a) => a.id === t.acc)) {
      setAccId(t.acc);
      setAccTouched(true);
    }
    setStep(2);
  };

  const merchantLabel = useMemo(() => {
    if (mode === 'business') {
      return type === 'expense' ? '거래처' : '매출처·플랫폼';
    }
    return type === 'expense' ? '소비처' : '받은 곳';
  }, [mode, type]);

  const chipStyle = (on: boolean) => ({
    background: on ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
    color: on ? 'var(--color-primary-ink)' : 'var(--color-text-3)',
    fontSize: 'var(--text-xs)',
    fontWeight: 600,
  });

  return (
    <div className="flex min-h-dvh flex-col" style={{ background: 'var(--color-card)' }}>
      <header className="flex items-center justify-between px-3 pt-3">
        <button
          type="button"
          onClick={() => router.back()}
          className="tap rounded-full px-3 py-2 text-sm font-medium"
          style={{ color: 'var(--color-text-3)' }}
        >
          취소
        </button>
        <div className="flex flex-col items-center gap-1">
          <span
            className="rounded-full px-2 py-0.5 text-xxs font-semibold"
            style={{
              background: mode === 'business' ? 'var(--color-text-1)' : 'var(--color-primary-soft)',
              color: mode === 'business' ? 'var(--color-card)' : 'var(--color-primary-ink)',
            }}
          >
            {mode === 'business' ? '사업' : '개인'}
          </span>
          <div
            className="flex rounded-full p-[3px]"
            style={{ background: 'var(--color-gray-100)' }}
          >
            {(['expense', 'income'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  if (k === type) return;
                  setType(k);
                  // A category picked for the other side says nothing about this one.
                  setCatTouched(false);
                }}
                className="tap rounded-full px-4 py-1.5 text-sm font-medium transition-colors"
                style={{
                  background: type === k ? 'var(--color-card)' : 'transparent',
                  color: type === k ? 'var(--color-text-1)' : 'var(--color-text-3)',
                  boxShadow: type === k ? '0 1px 2px rgba(0,0,0,0.08)' : 'none',
                }}
              >
                {mode === 'business'
                  ? k === 'expense'
                    ? '비용'
                    : '매출'
                  : k === 'expense'
                    ? '지출'
                    : '수입'}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center">
          <Link
            href="/transfer"
            replace
            className="tap flex h-10 w-9 items-center justify-center rounded-full"
            aria-label="이체"
          >
            <ArrowLeftRight size={19} strokeWidth={2.2} color="var(--color-text-2)" />
          </Link>
          <Link
            href="/quick-add"
            replace
            className="tap flex h-10 w-9 items-center justify-center rounded-full"
            aria-label="빠른 입력"
          >
            <Zap size={19} strokeWidth={2.2} color="var(--color-text-2)" />
          </Link>
        </div>
      </header>

      {step === 1 && (
        <div className="flex flex-1 flex-col">
          <section className="px-6 pb-3 pt-8 text-center">
            <p className="tnum mt-2 text-[44px] font-bold tracking-tight">
              {Number(amount) > 0 ? (
                <>
                  <span style={{ color: 'var(--color-text-1)' }}>{fmt(Number(amount))}</span>
                  <span className="ml-1 text-2xl" style={{ color: 'var(--color-text-3)' }}>
                    원
                  </span>
                </>
              ) : (
                <span style={{ color: 'var(--color-text-4)' }}>0원</span>
              )}
            </p>
          </section>

          {amountHint !== null && !amount && (
            <div className="px-4 pb-2 text-center">
              <button
                type="button"
                onClick={() => setAmount(String(amountHint))}
                className="tap inline-flex items-center gap-1 rounded-full px-3 py-1.5"
                style={{
                  background: 'var(--color-primary-soft)',
                  color: 'var(--color-primary-ink)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                }}
              >
                <Lightbulb size={12} strokeWidth={2.4} />
                <span>평소 {fmt(amountHint)}원</span>
              </button>
            </div>
          )}

          {!amount && templates.length > 0 && (
            <div className="pb-3">
              <p
                className="mb-2 px-5"
                style={{
                  color: 'var(--color-text-3)',
                  fontSize: 'var(--text-xxs)',
                  fontWeight: 700,
                  letterSpacing: '0.02em',
                }}
              >
                자주 쓰는 거래
              </p>
              <div className="no-scrollbar flex gap-2 overflow-x-auto px-4 pb-1">
                {templates.map((t) => (
                  <button
                    key={`${t.merchant}-${t.cat}`}
                    type="button"
                    onClick={() => applyTemplate(t)}
                    className="tap flex shrink-0 items-center gap-2 rounded-2xl py-2 pl-2 pr-3.5"
                    style={{
                      background: 'var(--color-card)',
                      border: '1px solid var(--color-gray-150)',
                      boxShadow: '0 1px 2px rgba(20, 28, 40, 0.04)',
                    }}
                  >
                    <MerchantAvatar merchant={t.merchant} catId={t.cat} size={28} />
                    <span className="text-left">
                      <span
                        className="block max-w-[96px] truncate"
                        style={{
                          color: 'var(--color-text-1)',
                          fontSize: 'var(--text-xs)',
                          fontWeight: 600,
                        }}
                      >
                        {t.merchant}
                      </span>
                      <span
                        className="tnum block"
                        style={{
                          color: 'var(--color-text-3)',
                          fontSize: 'var(--text-xxs)',
                          fontWeight: 500,
                        }}
                      >
                        {fmt(t.amount)}원
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap justify-center gap-2 px-4 pb-3">
            {QUICK_AMOUNTS.map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => addQuick(n)}
                className="tap rounded-full px-3 py-1.5"
                style={{
                  border: '1px solid var(--color-gray-200)',
                  background: 'var(--color-card)',
                  color: 'var(--color-text-2)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 500,
                }}
              >
                +{fmtShort(n)}
              </button>
            ))}
          </div>

          <div className="flex-1" />

          <Keypad value={amount} onChange={setAmount} />

          <div
            className="px-4 pb-6 pt-2"
            style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 16px)' }}
          >
            <button
              type="button"
              disabled={!valid}
              onClick={() => setStep(2)}
              className="tap h-14 w-full rounded-2xl text-base font-semibold tracking-tight transition-opacity"
              style={{
                background: valid ? 'var(--color-primary)' : 'var(--color-gray-200)',
                color: valid ? '#fff' : 'var(--color-text-4)',
                cursor: valid ? 'pointer' : 'not-allowed',
              }}
            >
              다음
            </button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-1 flex-col">
          <section className="px-6 pb-4 pt-3 text-center">
            <p
              className="tnum text-2xl font-bold tracking-tight"
              style={{
                color: type === 'expense' ? 'var(--color-text-1)' : 'var(--color-primary-ink)',
              }}
            >
              {type === 'expense' ? '−' : '+'}
              {fmt(Number(amount) || 0)}원
            </p>
          </section>

          <section className="px-4 pb-3">
            <label
              className="mb-2.5 block text-sm font-medium"
              style={{ color: 'var(--color-text-2)' }}
            >
              계좌
            </label>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {payAccounts.map((a) => {
                const sel = accId === a.id;
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => {
                      setAccId(a.id);
                      setAccTouched(true);
                    }}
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
              })}
            </div>
          </section>

          {savingsAcc && (
            <section className="px-4 pb-3">
              <p className="mb-2.5 text-sm font-medium" style={{ color: 'var(--color-text-2)' }}>
                받는 계좌
              </p>
              <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
                {savingsAccs.map((a) => {
                  const sel = savingsAcc.id === a.id;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      aria-pressed={sel}
                      onClick={() => setSaveTo(a.id)}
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
                })}
              </div>
            </section>
          )}

          {isCard && (
            <section className="px-4 pb-3">
              <label
                className="mb-2.5 block text-sm font-medium"
                style={{ color: 'var(--color-text-2)' }}
              >
                할부
              </label>
              <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-1">
                {INSTALLMENTS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setInstallment(n)}
                    className="tap shrink-0 rounded-full px-3 py-1.5"
                    style={chipStyle(installment === n)}
                  >
                    {n === 1 ? '일시불' : `${n}개월`}
                  </button>
                ))}
              </div>
            </section>
          )}

          {canReimburse && (
            <section className="px-4 pb-3">
              <button
                type="button"
                onClick={() => setReimburse(!reimburse)}
                className="tap inline-flex items-center gap-1.5 rounded-full px-3 py-1.5"
                style={chipStyle(reimburse)}
              >
                {reimburse && <Check size={12} strokeWidth={3} aria-hidden />}
                <span>사업 대납</span>
              </button>
            </section>
          )}

          <section className="px-4 pb-3">
            <label
              className="mb-2.5 block text-sm font-medium"
              style={{ color: 'var(--color-text-2)' }}
            >
              카테고리
            </label>
            <div className="grid grid-cols-4 gap-2">
              {cats.map((c) => {
                const sel = cat === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setCat(c.id);
                      setCatTouched(true);
                    }}
                    className="tap flex flex-col items-center gap-1.5 rounded-2xl px-1 py-3"
                    style={{
                      background: sel ? tint(c.color) : 'var(--color-gray-100)',
                      border: `2px solid ${sel ? c.color : 'transparent'}`,
                    }}
                  >
                    <CategoryIcon catId={c.id} size={32} />
                    <span
                      className="text-xxs font-medium"
                      style={{ color: sel ? c.color : 'var(--color-text-2)' }}
                    >
                      {c.name}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="px-4 pb-3">
            <label
              className="mb-2.5 block text-sm font-medium"
              style={{ color: 'var(--color-text-2)' }}
            >
              {merchantLabel}
            </label>
            <input
              value={merchant}
              onChange={(e) => setMerchant(e.target.value)}
              onKeyDown={submitOnEnter}
              enterKeyHint="done"
              placeholder="이름"
              list="recent-merchants-add"
              autoComplete="off"
              className="h-12 w-full rounded-xl px-4 text-base font-medium outline-none"
              style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
            />
            <datalist id="recent-merchants-add">
              {recentMerchants.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            {!merchant && recentMerchants.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {recentMerchants.slice(0, 6).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMerchant(m)}
                    className="tap rounded-full px-3 py-1"
                    style={{
                      background: 'var(--color-gray-100)',
                      color: 'var(--color-text-2)',
                      fontSize: 'var(--text-xxs)',
                      fontWeight: 500,
                    }}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="px-4 pb-3">
            <div className="mb-2.5 flex items-baseline justify-between">
              <label
                style={{
                  color: 'var(--color-text-2)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 500,
                }}
              >
                메모
              </label>
              <span
                className="tnum"
                style={{
                  color: memo.length > 80 ? 'var(--color-danger-ink)' : 'var(--color-text-3)',
                  fontSize: 'var(--text-xxs)',
                  fontWeight: 500,
                }}
              >
                {memo.length}/100
              </span>
            </div>
            {mode === 'business' && type === 'income' && cat === 'biz_capital' && (
              <div className="mb-2 flex gap-1.5">
                {CAPITAL_PARTIES.map((p) => {
                  const on = memo.trim() === p;
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setMemo(on ? '' : p)}
                      className="tap rounded-full px-3 py-1.5"
                      style={chipStyle(on)}
                    >
                      {p}
                    </button>
                  );
                })}
              </div>
            )}
            <input
              value={memo}
              onChange={(e) => setMemo(e.target.value.slice(0, 100))}
              onKeyDown={submitOnEnter}
              enterKeyHint="done"
              placeholder="메모"
              maxLength={100}
              className="h-12 w-full rounded-xl px-4 outline-none"
              style={{
                background: 'var(--color-gray-100)',
                color: 'var(--color-text-1)',
                fontSize: 'var(--text-base)',
                fontWeight: 500,
              }}
            />
          </section>

          <DatePickerSection
            date={txDate}
            onChange={(d) => {
              setTxDate(d);
              setDateTouched(true);
            }}
          />

          <section className="px-4 pb-3">
            <button
              type="button"
              onClick={() => setContinueAfterSave(!continueAfterSave)}
              className="tap flex w-full items-center justify-between rounded-xl px-4 py-3"
              style={{ background: 'var(--color-gray-100)' }}
            >
              <div>
                <p
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 500,
                  }}
                >
                  저장하고 계속 입력
                </p>
              </div>
              <span
                className="relative inline-flex h-6 w-11 items-center rounded-full transition-colors"
                style={{
                  background: continueAfterSave ? 'var(--color-primary)' : 'var(--color-gray-300)',
                }}
              >
                <span
                  className="absolute h-5 w-5 rounded-full bg-white shadow transition-transform"
                  style={{ transform: continueAfterSave ? 'translateX(22px)' : 'translateX(2px)' }}
                />
              </span>
            </button>
          </section>

          {mode === 'business' && vendors.filter((v) => v.scope === 'business').length > 0 && (
            <section className="px-4 pb-3">
              <label
                className="mb-2.5 block"
                style={{
                  color: 'var(--color-text-2)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 500,
                }}
              >
                거래처
              </label>
              <div className="flex gap-2 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setVendorId('')}
                  className="tap shrink-0 rounded-2xl px-4 py-2"
                  style={{
                    background: !vendorId ? 'var(--color-primary)' : 'var(--color-gray-100)',
                    color: !vendorId ? '#fff' : 'var(--color-text-2)',
                    fontSize: 'var(--text-xs)',
                    fontWeight: 600,
                  }}
                >
                  없음
                </button>
                {vendors
                  .filter((v) => v.scope === 'business')
                  .map((v) => {
                    const sel = vendorId === v.id;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => setVendorId(v.id)}
                        className="tap shrink-0 rounded-2xl px-4 py-2"
                        style={{
                          background: sel ? tint(v.color) : 'var(--color-gray-100)',
                          color: sel ? v.color : 'var(--color-text-2)',
                          border: `1.5px solid ${sel ? v.color : 'transparent'}`,
                          fontSize: 'var(--text-xs)',
                          fontWeight: 600,
                        }}
                      >
                        {v.name}
                      </button>
                    );
                  })}
              </div>
            </section>
          )}

          {cardFee > 0 && (
            <section className="px-4 pb-3">
              <div
                className="rounded-xl px-3 py-2"
                style={{ background: 'var(--color-primary-soft)' }}
              >
                <p
                  style={{
                    color: 'var(--color-primary-ink)',
                    fontSize: 'var(--text-xxs)',
                    fontWeight: 600,
                  }}
                >
                  카드 수수료 추정
                </p>
                <p
                  className="tnum mt-1"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
                  }}
                >
                  약 {fmt(cardFee)}원 ({bizProfile.cardFeeRate}%)
                  <span
                    style={{
                      color: 'var(--color-text-3)',
                      fontSize: 'var(--text-xxs)',
                      fontWeight: 500,
                    }}
                  >
                    {' '}
                    · 메모에 자동 기록
                  </span>
                </p>
              </div>
            </section>
          )}

          <div className="flex-1" />

          {/* Sticky: this step is taller than the screen, and 저장 must not need a scroll. */}
          <div
            className="sticky bottom-0 flex gap-2 px-4 pt-2"
            style={{
              background: 'var(--color-card)',
              paddingBottom: 'calc(env(safe-area-inset-bottom) + 16px)',
            }}
          >
            <button
              type="button"
              onClick={() => setStep(1)}
              className={`tap h-14 rounded-2xl ${canHold ? 'w-14' : 'w-16'}`}
              style={{
                background: 'var(--color-gray-100)',
                color: 'var(--color-text-1)',
                fontSize: 'var(--text-base)',
                fontWeight: 600,
              }}
            >
              이전
            </button>
            {!savingsAcc && (
              <button
                type="button"
                onClick={() => submit(true)}
                className={`tap flex h-14 items-center justify-center rounded-2xl ${canHold ? 'w-14' : 'w-16'}`}
                style={{
                  background: 'var(--color-primary-soft)',
                  color: 'var(--color-primary-ink)',
                }}
                aria-label="즐겨찾기로 저장"
              >
                <Star size={22} strokeWidth={2.2} fill="currentColor" />
              </button>
            )}
            {canHold && (
              <button
                type="button"
                onClick={holdIt}
                className="tap h-14 shrink-0 rounded-2xl px-3"
                style={{
                  background: 'var(--color-gray-100)',
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 700,
                }}
              >
                24시간 보류
              </button>
            )}
            <button
              type="button"
              onClick={() => submit(false)}
              className="tap h-14 flex-1 rounded-2xl"
              style={{
                background: 'var(--color-primary)',
                color: '#fff',
                fontSize: 'var(--text-base)',
                fontWeight: 600,
              }}
            >
              저장하기
            </button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={twin !== null}
        title={twin ? (hold ? '이 결제였나요?' : noticeTwinTitle(twin.rows[0])) : ''}
        description={twin && hold ? noticeTwinTitle(twin.rows[0]) : undefined}
        cancelLabel={hold ? (twin && twin.rows.length > 1 ? '아니에요' : '그래도 추가') : '취소'}
        confirmLabel={hold ? '이 결제예요' : '그래도 추가'}
        onCancel={hold ? addAnyway : () => setTwin(null)}
        onDismiss={() => setTwin(null)}
        onConfirm={hold ? takeTwin : addAnyway}
      />
    </div>
  );
}
