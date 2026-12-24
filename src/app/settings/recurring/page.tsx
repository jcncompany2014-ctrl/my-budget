'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useDeferredValue, useMemo, useState } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import { useMode } from '@/components/ModeProvider';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Sheet from '@/components/ui/Sheet';
import { useAccounts } from '@/lib/accounts';
import { expenseCategoriesByScope } from '@/lib/categories';
import { fmt, fmtShort } from '@/lib/format';
import { fxRateToKRW } from '@/lib/quotes';
import {
  chargeKRW,
  cycleLabel,
  daysUntilItem,
  defaultModeFor,
  editedTransfer,
  FALLBACK_USD_KRW,
  isActiveAt,
  modeOf,
  type RecurringMode,
  recurringTotals,
  resumeCursor,
  savingCat,
  transferWaits,
  usdLabel,
  useRecurring,
} from '@/lib/recurring';
import { sameMerchant } from '@/lib/same-charge';
import { useAllTransactions } from '@/lib/storage';
import type { Account, RecurringItem, Transaction } from '@/lib/types';

/** '7.2만' from 10,000 up, '9,900원' below. */
const won = (n: number) => (Math.abs(n) >= 10_000 ? fmtShort(n) : `${fmt(n)}원`);

const MODE_SHORT: Record<RecurringMode, string> = {
  post: '자동이체',
  card: '카드',
  none: '기록 안 함',
};

export default function RecurringSettingsPage() {
  const router = useRouter();
  const toast = useToast();
  const { mode } = useMode();
  const { items, ready, add, upsert, remove } = useRecurring();
  const { accounts, allAccounts } = useAccounts();
  const { tx } = useAllTransactions();
  const [editing, setEditing] = useState<RecurringItem | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const rate = fxRateToKRW('USD');

  const { list, totals } = useMemo(() => {
    const now = new Date();
    const rows = items.map((r) => ({ r, days: daysUntilItem(r, now), active: isActiveAt(r, now) }));
    // Next charge first; cancelled and ended items last.
    rows.sort(
      (a, b) => Number(b.active) - Number(a.active) || (a.days ?? 9_999) - (b.days ?? 9_999),
    );
    return { list: rows, totals: recurringTotals(items, rate, now) };
  }, [items, rate]);

  if (!ready) return null;

  const accountName = (id?: string) => accounts.find((a) => a.id === id)?.name;

  const close = () => {
    setEditing(null);
    setCreating(false);
  };

  const handleSave = (r: RecurringItem) => {
    if (creating) {
      // Starts from the next due date — past months are not backfilled.
      add({ ...r, postedThrough: new Date().toISOString() });
      toast.show('정기결제를 추가했어요', 'success');
    } else {
      // Recorded again (out of 기록 안 함, or 해지 취소): from the next due date too.
      upsert(editing ? resumeCursor(editing, r) : r);
      toast.show('수정했어요', 'success');
    }
    close();
  };

  const startNew = () => {
    setEditing({
      id: 'r-' + Date.now().toString(36),
      name: '',
      emoji: 'lucide:Repeat',
      amount: 0,
      day: new Date().getDate(),
      cat: mode === 'business' ? 'biz_etc' : 'subs',
      scope: mode,
    });
    setCreating(true);
  };

  return (
    <>
      <TopBar
        title="정기결제"
        right={
          <button
            type="button"
            onClick={() => router.back()}
            className="tap rounded-full px-3 py-2 text-sm font-semibold"
            style={{ color: 'var(--color-text-3)' }}
          >
            완료
          </button>
        }
      />

      <section className="px-5 pb-3 pt-1">
        <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
          <Link href="/subscriptions" className="tap flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: 'var(--color-text-3)' }}>
              구독 월 환산
            </span>
            <span
              className="inline-flex items-center gap-0.5 text-xs font-bold"
              style={{ color: 'var(--color-text-2)' }}
            >
              구독 정리
              <ChevronRight size={14} strokeWidth={2.4} />
            </span>
          </Link>
          <p className="tnum mt-1 text-2xl font-extrabold" style={{ color: 'var(--color-text-1)' }}>
            {won(totals.subsMonthly)}
            <span className="ml-1.5 text-sm font-bold" style={{ color: 'var(--color-text-3)' }}>
              · 연 {won(totals.subsYearly)}
            </span>
          </p>
          <p
            className="tnum mt-1.5 flex flex-wrap gap-x-3 text-xs font-semibold"
            style={{ color: 'var(--color-text-2)' }}
          >
            <span>자동 저축 월 {won(totals.savingMonthly)}</span>
            {totals.otherMonthly > 0 && <span>그 외 월 {won(totals.otherMonthly)}</span>}
            {totals.estimated && <span style={{ color: 'var(--color-text-3)' }}>환율 추정</span>}
          </p>
        </div>
      </section>

      {list.length > 0 && (
        <section className="space-y-2 px-5 pb-3 pt-2">
          {list.map(({ r, days, active }) => {
            const m = modeOf(r);
            // Not posted until it has somewhere to land (see ensureAutoRecurring).
            const waits = active && m === 'post' && transferWaits(r, allAccounts);
            const where = waits
              ? '입금 계좌를 다시 골라 주세요'
              : r.toAcc
                ? `→ ${accountName(r.toAcc) ?? '계좌'}`
                : `${accountName(r.acc) ?? '주거래'} · ${MODE_SHORT[m]}`;
            const urgent = active && days !== null && days <= 3;
            const badge = !active
              ? r.cancelledAt
                ? '해지'
                : '종료'
              : days === null
                ? null
                : days === 0
                  ? '오늘'
                  : `D-${days}`;
            return (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  setEditing(r);
                  setCreating(false);
                }}
                className="tap flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left"
                style={{ background: 'var(--color-card)', opacity: active ? 1 : 0.55 }}
              >
                <MerchantAvatar merchant={r.name} catId={r.cat} size={40} />
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate text-[15px] font-semibold"
                    style={{ color: 'var(--color-text-1)' }}
                  >
                    {r.name}
                  </p>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    <span
                      className="truncate"
                      style={{
                        color: waits ? 'var(--color-danger)' : 'var(--color-text-3)',
                        fontSize: 11,
                      }}
                    >
                      {cycleLabel(r)} · {where}
                    </span>
                    {badge && (
                      <span
                        className="tnum shrink-0 whitespace-nowrap rounded-full px-1.5 py-0.5"
                        style={{
                          background: urgent ? 'var(--color-danger)' : 'var(--color-gray-100)',
                          color: urgent ? '#fff' : 'var(--color-text-3)',
                          fontSize: 10,
                          fontWeight: 800,
                        }}
                      >
                        {badge}
                      </span>
                    )}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <p
                    className="tnum text-[15px] font-bold"
                    style={{ color: 'var(--color-text-1)' }}
                  >
                    {r.usd ? usdLabel(r.usd) : `${fmt(r.amount)}원`}
                  </p>
                  {r.usd ? (
                    <p className="tnum" style={{ color: 'var(--color-text-3)', fontSize: 11 }}>
                      ≈{fmt(chargeKRW(r, rate))}원
                    </p>
                  ) : null}
                </div>
              </button>
            );
          })}
        </section>
      )}

      <section className="px-5 pb-10 pt-2">
        <button
          type="button"
          onClick={startNew}
          className="tap w-full rounded-2xl border-2 border-dashed py-4 text-sm font-bold"
          style={{ borderColor: 'var(--color-gray-300)', color: 'var(--color-text-2)' }}
        >
          + 정기결제 추가
        </button>
      </section>

      {editing && (
        <RecurringEditor
          item={editing}
          isNew={creating}
          accounts={accounts}
          allAccounts={allAccounts}
          tx={tx}
          rate={rate}
          onSave={handleSave}
          onDelete={creating ? undefined : () => setDeleting(true)}
          onCancel={close}
        />
      )}

      <ConfirmDialog
        open={deleting && editing !== null}
        title={`'${editing?.name ?? ''}' 정기결제를 삭제할까요?`}
        confirmLabel="삭제"
        danger
        onCancel={() => setDeleting(false)}
        onConfirm={() => {
          const gone = editing;
          if (gone) remove(gone.id);
          setDeleting(false);
          close();
          if (gone) {
            toast.show('삭제했어요', {
              variant: 'info',
              action: { label: '되돌리기', onClick: () => add(gone) },
            });
          }
        }}
      />
    </>
  );
}

const fieldLabel = 'mb-1.5 block text-[13px] font-semibold';
const inputClass = 'tnum h-12 w-full rounded-xl px-4 text-[15px] font-medium outline-none';
const inputStyle = { background: 'var(--color-gray-100)', color: 'var(--color-text-1)' };

function RecurringEditor({
  item,
  isNew,
  accounts,
  allAccounts,
  tx,
  rate,
  onSave,
  onDelete,
  onCancel,
}: {
  item: RecurringItem;
  isNew: boolean;
  /** This ledger's accounts, to pick from. */
  accounts: Account[];
  /** Both ledgers', as the generator sees them (a 입금 계좌 may be the other ledger's). */
  allAccounts: Account[];
  tx: Transaction[];
  rate: number | null;
  onSave: (r: RecurringItem) => void;
  onDelete?: () => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(item);
  const [dirty, setDirty] = useState(false);
  const [currency, setCurrency] = useState<'KRW' | 'USD'>(item.usd ? 'USD' : 'KRW');
  const [usdText, setUsdText] = useState(item.usd ? String(item.usd) : '');
  // A new item's account and 기록 방식 follow what was typed until picked by hand.
  const [accPick, setAccPick] = useState<{ id?: string } | null>(null);
  const [modePick, setModePick] = useState<RecurringMode | null>(null);
  // The category follows the 입금 계좌 (저축 for savings) until picked by hand.
  const [catPicked, setCatPicked] = useState(false);
  const patch = (p: Partial<RecurringItem>) => {
    setDraft((d) => ({ ...d, ...p }));
    setDirty(true);
  };

  // The latest charge at each shop of this ledger — only a new item needs it.
  const latestByShop = useMemo(() => {
    const map = new Map<string, Transaction>();
    if (!isNew) return map;
    for (const t of tx) {
      if ((t.scope ?? 'personal') !== item.scope || t.amount >= 0 || t.transferPairId) continue;
      const name = t.merchant.trim();
      if (!name) continue;
      const cur = map.get(name);
      if (!cur || t.date > cur.date) map.set(name, t);
    }
    return map;
  }, [isNew, tx, item.scope]);

  const typedName = useDeferredValue(draft.name.trim());
  // Where the last charge at this shop came from; for a 구독 the only card; else 주거래.
  const suggestedAcc = useMemo(() => {
    if (!isNew) return item.acc;
    if (typedName.length >= 2) {
      let best: Transaction | undefined;
      for (const [name, t] of latestByShop) {
        if (sameMerchant(name, typedName) && (!best || t.date > best.date)) best = t;
      }
      if (best && accounts.some((a) => a.id === best.acc)) return best.acc;
    }
    if (draft.cat === 'subs' && !draft.toAcc) {
      const cards = accounts.filter((a) => a.type === 'card');
      if (cards.length === 1) return cards[0].id;
    }
    return undefined;
  }, [isNew, item.acc, typedName, latestByShop, accounts, draft.cat, draft.toAcc]);

  const acc = accPick ? accPick.id : suggestedAcc;
  const payer = accounts.find((a) => a.id === acc) ?? accounts.find((a) => a.main) ?? accounts[0];
  // Money moved within one account is no transfer: 입금 is never the paying account,
  // nor one that is gone — such a transfer waits, and is saved once another is picked.
  const { toAcc, waits } = editedTransfer(draft, payer?.id, allAccounts);
  const target = toAcc ? accounts.find((a) => a.id === toAcc) : undefined;
  const cat = catPicked ? draft.cat : savingCat(draft, target);
  const recMode: RecurringMode = modePick ?? (isNew ? defaultModeFor(payer) : modeOf(draft));

  const yearly = (draft.everyMonths ?? 1) === 12;
  const usd = Number(usdText);
  const usdOk = Number.isFinite(usd) && usd > 0;
  const krwOfUsd = usdOk ? Math.round(usd * (rate ?? FALLBACK_USD_KRW)) : 0;
  const valid =
    draft.name.trim().length > 0 &&
    draft.day >= 1 &&
    draft.day <= 31 &&
    (currency === 'USD' ? usdOk : draft.amount > 0) &&
    (!yearly || (!!draft.month && draft.month >= 1 && draft.month <= 12)) &&
    !waits;

  const save = () => {
    if (!valid) return;
    onSave({
      ...draft,
      name: draft.name.trim(),
      cat,
      acc,
      toAcc,
      // A transfer into savings is always posted by the app.
      mode: toAcc ? undefined : (modePick ?? (isNew ? recMode : draft.mode)),
      usd: currency === 'USD' ? usd : undefined,
      // A dollar item keeps its latest won estimate here.
      amount: currency === 'USD' ? krwOfUsd : draft.amount,
      everyMonths: yearly ? 12 : undefined,
      month: yearly ? draft.month : undefined,
      until: draft.until || undefined,
    });
  };

  const expCats = expenseCategoriesByScope(draft.scope);

  return (
    <Sheet open onClose={onCancel} keep={dirty}>
      <h2 className="mb-4 text-lg font-bold" style={{ color: 'var(--color-text-1)' }}>
        {isNew ? '정기결제 추가' : '정기결제 편집'}
      </h2>

      <div className="mb-3">
        <label className={fieldLabel} style={{ color: 'var(--color-text-2)' }}>
          이름
        </label>
        <input
          value={draft.name}
          onChange={(e) => patch({ name: e.target.value })}
          placeholder="넷플릭스"
          className="h-12 w-full rounded-xl px-4 text-[15px] font-medium outline-none"
          style={inputStyle}
        />
      </div>

      <div className="mb-3 grid grid-cols-2 gap-2">
        <div>
          <label className={fieldLabel} style={{ color: 'var(--color-text-2)' }}>
            주기
          </label>
          <Segmented
            value={yearly ? 'y' : 'm'}
            options={[
              ['m', '매월'],
              ['y', '매년'],
            ]}
            onChange={(v) =>
              patch(
                v === 'y'
                  ? { everyMonths: 12, month: draft.month ?? new Date().getMonth() + 1 }
                  : { everyMonths: undefined, month: undefined },
              )
            }
          />
        </div>
        <div>
          <label className={fieldLabel} style={{ color: 'var(--color-text-2)' }}>
            결제일
          </label>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={31}
            value={draft.day || ''}
            onChange={(e) =>
              // Empty stays empty while retyping; `valid` asks for 1–31 before saving.
              patch({ day: Math.min(31, Math.max(0, Number(e.target.value) || 0)) })
            }
            className={inputClass}
            style={inputStyle}
          />
        </div>
      </div>

      {yearly && (
        <div className="mb-3">
          <label className={fieldLabel} style={{ color: 'var(--color-text-2)' }}>
            결제월
          </label>
          <div className="grid grid-cols-6 gap-1.5">
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
              const on = draft.month === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => patch({ month: m })}
                  className="tap tnum h-9 rounded-lg text-[13px] font-bold"
                  style={{
                    background: on ? 'var(--color-primary)' : 'var(--color-gray-100)',
                    color: on ? '#fff' : 'var(--color-text-2)',
                  }}
                >
                  {m}월
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="mb-3">
        <label className={fieldLabel} style={{ color: 'var(--color-text-2)' }}>
          통화
        </label>
        <Segmented
          value={currency}
          options={[
            ['KRW', '원'],
            ['USD', '달러'],
          ]}
          onChange={(v) => {
            setCurrency(v as 'KRW' | 'USD');
            setDirty(true);
          }}
        />
      </div>

      <div className="mb-3">
        {currency === 'USD' ? (
          <>
            <label className={fieldLabel} style={{ color: 'var(--color-text-2)' }}>
              달러 금액
            </label>
            <input
              inputMode="decimal"
              value={usdText}
              onChange={(e) => {
                setUsdText(e.target.value.replace(/[^\d.]/g, ''));
                setDirty(true);
              }}
              placeholder="0.00"
              className={inputClass}
              style={inputStyle}
            />
            {usdOk && (
              <p className="tnum mt-1.5 text-xs" style={{ color: 'var(--color-text-3)' }}>
                ≈ {fmt(krwOfUsd)}원 · {rate ? '오늘 환율' : '환율 추정'}
              </p>
            )}
          </>
        ) : (
          <>
            <label className={fieldLabel} style={{ color: 'var(--color-text-2)' }}>
              금액
            </label>
            <input
              type="number"
              inputMode="numeric"
              value={draft.amount || ''}
              onChange={(e) => patch({ amount: Number(e.target.value) || 0 })}
              placeholder="0"
              className={inputClass}
              style={inputStyle}
            />
          </>
        )}
      </div>

      <div className="mb-4">
        <label className={fieldLabel} style={{ color: 'var(--color-text-2)' }}>
          카테고리
        </label>
        <div className="grid grid-cols-4 gap-2">
          {expCats.map((c) => {
            const sel = cat === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  setCatPicked(true);
                  patch({ cat: c.id });
                }}
                className="tap flex flex-col items-center gap-1 rounded-2xl px-1 py-2.5"
                style={{
                  background: sel ? `${c.color}22` : 'var(--color-gray-100)',
                  border: `2px solid ${sel ? c.color : 'transparent'}`,
                }}
              >
                <CategoryIcon catId={c.id} bare size={16} />
                <span
                  className="text-[10px] font-semibold"
                  style={{ color: 'var(--color-text-2)' }}
                >
                  {c.name}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {(accounts.length > 1 || waits) && (
        <>
          <AccountChips
            label="출금 계좌"
            none="주거래"
            value={acc}
            options={accounts.filter((a) => a.type !== 'receivable')}
            onChange={(id) => {
              setAccPick({ id });
              // Never drops the 입금 계좌: picked as the payer too, it waits for another.
              setDirty(true);
            }}
          />
          {/* Money that lands in another of my accounts is posted as a transfer, not spending. */}
          <AccountChips
            label="입금 계좌 (적금·이체)"
            none="없음"
            // One it waits on is no chip: nothing reads as picked.
            value={draft.toAcc}
            options={accounts.filter((a) => a.id !== payer?.id && a.type !== 'receivable')}
            onChange={(id) => patch({ toAcc: id })}
          />
          {waits && (
            <p
              className="-mt-2 mb-4"
              style={{ color: 'var(--color-danger)', fontSize: 12, fontWeight: 700 }}
            >
              입금 계좌를 다시 골라 주세요
            </p>
          )}
        </>
      )}

      {!draft.toAcc && (
        <div className="mb-4">
          <label className={fieldLabel} style={{ color: 'var(--color-text-2)' }}>
            기록 방식
          </label>
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                ['post', '통장 자동이체', '앱이 기록'],
                ['card', '카드 결제', '알림이 기록'],
                ['none', '기록 안 함', '합계에만'],
              ] as const
            ).map(([m, title, sub]) => {
              const on = recMode === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setModePick(m);
                    setDirty(true);
                  }}
                  className="tap flex flex-col items-center justify-center rounded-xl px-1 py-2"
                  style={{
                    background: on ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                    boxShadow: on ? 'inset 0 0 0 1.5px var(--color-primary)' : undefined,
                  }}
                >
                  <span
                    className="text-[12px] font-bold"
                    style={{ color: on ? 'var(--color-primary)' : 'var(--color-text-1)' }}
                  >
                    {title}
                  </span>
                  <span className="text-[10px]" style={{ color: 'var(--color-text-3)' }}>
                    {sub}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="mb-4">
        <label className={fieldLabel} style={{ color: 'var(--color-text-2)' }}>
          끝나는 날
        </label>
        <div className="flex gap-2">
          <input
            type="date"
            value={draft.until ?? ''}
            onChange={(e) => patch({ until: e.target.value || undefined })}
            className="h-12 min-w-0 flex-1 rounded-xl px-4 text-[15px] font-medium outline-none"
            style={inputStyle}
          />
          {draft.until && (
            <button
              type="button"
              onClick={() => patch({ until: undefined })}
              className="tap h-12 rounded-xl px-4 text-sm font-bold"
              style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-2)' }}
            >
              없음
            </button>
          )}
        </div>
      </div>

      {draft.cancelledAt && (
        <div
          className="mb-4 flex items-center justify-between rounded-xl px-4 py-3"
          style={{ background: 'var(--color-gray-100)' }}
        >
          <span className="text-[13px] font-semibold" style={{ color: 'var(--color-text-2)' }}>
            {new Date(draft.cancelledAt).toLocaleDateString('ko-KR', {
              month: 'long',
              day: 'numeric',
            })}{' '}
            해지
          </span>
          <button
            type="button"
            onClick={() => patch({ cancelledAt: undefined })}
            className="tap rounded-lg px-3 py-1.5 text-xs font-bold"
            style={{ background: 'var(--color-card)', color: 'var(--color-text-1)' }}
          >
            해지 취소
          </button>
        </div>
      )}

      <div className="mt-2 flex gap-2">
        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            className="tap h-12 rounded-xl px-4 text-sm font-bold"
            style={{ background: 'var(--color-danger-soft)', color: 'var(--color-danger)' }}
          >
            삭제
          </button>
        )}
        <button
          type="button"
          onClick={onCancel}
          className="tap h-12 flex-1 rounded-xl text-sm font-bold"
          style={{ background: 'var(--color-gray-100)', color: 'var(--color-text-1)' }}
        >
          취소
        </button>
        <button
          type="button"
          disabled={!valid}
          onClick={save}
          className="tap h-12 flex-1 rounded-xl text-sm font-bold"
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

function Segmented({
  value,
  options,
  onChange,
}: {
  value: string;
  options: ReadonlyArray<readonly [string, string]>;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex h-12 rounded-xl p-1" style={{ background: 'var(--color-gray-100)' }}>
      {options.map(([v, label]) => {
        const on = v === value;
        return (
          <button
            key={v}
            type="button"
            onClick={() => onChange(v)}
            className="tap flex-1 rounded-lg text-[13px] font-bold"
            style={{
              background: on ? 'var(--color-card)' : 'transparent',
              color: on ? 'var(--color-text-1)' : 'var(--color-text-3)',
              boxShadow: on ? '0 1px 2px rgba(0,0,0,0.08)' : 'none',
            }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

function AccountChips({
  label,
  none,
  value,
  options,
  onChange,
}: {
  label: string;
  /** Label of the "not set" chip. */
  none: string;
  value?: string;
  options: Account[];
  onChange: (id: string | undefined) => void;
}) {
  const chip = (selected: boolean, color: string) => ({
    background: selected ? color : 'var(--color-gray-100)',
    color: selected ? '#fff' : 'var(--color-text-2)',
    fontSize: 12,
    fontWeight: 700,
  });
  return (
    <div className="mb-4">
      <p className="mb-1.5 text-[13px] font-semibold" style={{ color: 'var(--color-text-2)' }}>
        {label}
      </p>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => onChange(undefined)}
          className="tap rounded-lg px-3 py-2"
          style={chip(!value, 'var(--color-text-1)')}
        >
          {none}
        </button>
        {options.map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={() => onChange(a.id)}
            className="tap rounded-lg px-3 py-2"
            style={chip(value === a.id, 'var(--color-primary)')}
          >
            {a.name}
          </button>
        ))}
      </div>
    </div>
  );
}
