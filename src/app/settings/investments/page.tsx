'use client';

import { LineChart } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import AssetIcon from '@/components/icons/AssetIcon';
import { useMode } from '@/components/ModeProvider';
import Money from '@/components/Money';
import { SkeletonList } from '@/components/Skeleton';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import DecimalInput from '@/components/ui/DecimalInput';
import EmptyState from '@/components/ui/EmptyState';
import Sheet from '@/components/ui/Sheet';
import WonInput from '@/components/ui/WonInput';
import { updateAccount, useAccounts } from '@/lib/accounts';
import { fmt, fmtShort } from '@/lib/format';
import {
  holdingAccounts,
  type Trade,
  tradeOf,
  tradeRow,
  useInvestments,
  valueTradeOf,
} from '@/lib/investments';
import { countsDeposit, valueInvestment } from '@/lib/net-worth';
import {
  type Currency,
  defaultCurrencyForKind,
  fxRateToKRW,
  latestQuoteTs,
  type QuoteId,
  quoteIdsFor,
  tickerToQuoteId,
  useHoldingQuotes,
} from '@/lib/quotes';
import { addTransactions, removeTransaction } from '@/lib/storage';
import type { Account, Investment } from '@/lib/types';

const COLORS = ['#3182F6', '#00B956', '#F472B6', '#FF8A1F', '#8B5CF6', '#14B8A6'];
const KIND_LABEL: Record<Investment['kind'], string> = {
  stock: '주식',
  fund: '펀드',
  crypto: '암호화폐',
  other: '기타',
};
/** Offered for a new holding; any other currency only once a holding already uses it. */
const BASE_CURRENCIES: Currency[] = ['KRW', 'USD', 'JPY'];
const ALL_CURRENCIES: Currency[] = ['KRW', 'USD', 'JPY', 'USDT', 'EUR', 'CNY', 'HKD'];
const CURRENCY_LABEL: Record<Currency, string> = {
  KRW: '원 (KRW)',
  USD: '달러 (USD)',
  JPY: '엔 (JPY)',
  USDT: '테더 (USDT)',
  EUR: '유로 (EUR)',
  CNY: '위안 (CNY)',
  HKD: '홍콩달러 (HKD)',
};

/** Fund and other holdings have no live quote: their value is typed. */
const isManualKind = (kind: Investment['kind']) => kind === 'fund' || kind === 'other';

function formatNative(price: number, currency: string): string {
  const c = currency.toUpperCase();
  if (c === 'KRW') return Math.round(price).toLocaleString('ko-KR') + '원';
  if (c === 'JPY') return '¥' + Math.round(price).toLocaleString('ja-JP');
  if (c === 'USD')
    return (
      '$' + price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    );
  if (c === 'USDT' || c === 'USDC') {
    return (
      price.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: price < 1 ? 4 : 2,
      }) +
      ' ' +
      c
    );
  }
  if (c === 'EUR')
    return (
      '€' + price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    );
  if (c === 'CNY')
    return (
      '¥' + price.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    );
  if (c === 'HKD')
    return (
      'HK$' + price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    );
  return price.toString() + ' ' + c;
}

export default function InvestmentsPage() {
  const toast = useToast();
  const { mode } = useMode();
  const { items, ready, add, update, remove } = useInvestments();
  const { accounts } = useAccounts();
  const [editing, setEditing] = useState<Investment | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const list = useMemo(() => items.filter((i) => i.scope === mode), [items, mode]);
  const usedCurrencies = useMemo(
    () => new Set(items.map((i) => i.currency).filter((c): c is Currency => !!c)),
    [items],
  );

  if (!ready) {
    return (
      <>
        <TopBar back title="투자" />
        <SkeletonList rows={4} />
      </>
    );
  }

  const startNew = () => {
    setEditing({
      id: 'inv-' + Date.now().toString(36),
      name: '',
      scope: mode,
      kind: 'stock',
      currentValue: 0,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
      autoQuote: true,
      currency: 'KRW',
    });
    setCreating(true);
  };

  return (
    <>
      <TopBar title="투자" back />

      <Holdings
        list={list}
        onEdit={(i) => {
          setEditing(i);
          setCreating(false);
        }}
      />

      <section className="px-5 pb-10 pt-2">
        <button
          type="button"
          onClick={startNew}
          className="tap w-full rounded-2xl border-2 border-dashed py-4"
          style={{
            borderColor: 'var(--color-gray-300)',
            color: 'var(--color-text-2)',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
          }}
        >
          + 투자 추가
        </button>
      </section>

      {editing && (
        <Editor
          i={editing}
          isNew={creating}
          usedCurrencies={usedCurrencies}
          // Net worth counts a holding inside an investment account only.
          accounts={holdingAccounts(accounts, mode)}
          onSave={(i, trade) => {
            if (creating) add(i);
            else update(i.id, i);
            const account = accounts.find((a) => a.id === i.linkedAccountId);
            if (account && trade) {
              // The buy is paid from 예수금, a sell's proceeds wait there.
              const row = tradeRow(account, i, trade);
              addTransactions([row]);
              // Undo takes only the money back; the holding stays as edited.
              toast.show(
                `${trade.kind === 'buy' ? '예수금에서 뺐어요' : '예수금에 넣었어요'} (${fmt(trade.amount)}원)`,
                {
                  variant: 'success',
                  action: { label: '되돌리기', onClick: () => removeTransaction(row.id) },
                },
              );
            } else {
              if (account && !countsDeposit(account) && account.balance === 0) {
                // Nothing kept from before the holdings: whatever comes in from now on is 예수금.
                updateAccount(account.id, { depositConfirmed: true });
              }
              toast.show(creating ? '투자 추가 완료' : '수정 완료', 'success');
            }
            setEditing(null);
            setCreating(false);
          }}
          onDelete={creating ? undefined : () => setDeleting(true)}
          onCancel={() => {
            setEditing(null);
            setCreating(false);
          }}
        />
      )}

      <ConfirmDialog
        open={deleting && editing !== null}
        title={`'${editing?.name ?? ''}' 투자를 삭제할까요?`}
        confirmLabel="삭제"
        danger
        onCancel={() => setDeleting(false)}
        onConfirm={() => {
          if (editing) {
            const removed = editing;
            remove(removed.id);
            toast.show('삭제 완료', {
              variant: 'info',
              action: { label: '되돌리기', onClick: () => add(removed) },
            });
          }
          setDeleting(false);
          setEditing(null);
        }}
      />
    </>
  );
}

/**
 * The holdings and their total, valued live. The only part of the screen that
 * follows the quotes — a price tick redraws this, not the page.
 */
function Holdings({ list, onEdit }: { list: Investment[]; onEdit: (i: Investment) => void }) {
  const { quotes, refresh } = useHoldingQuotes(list);
  const rows = list.map((i) => ({ i, ...valueInvestment(i, quotes) }));
  const total = rows.reduce((s, r) => s + r.valueKRW, 0);
  const waiting = rows.some((r) => r.fxWaiting);
  // The gain is over holdings with a cost; one whose cost can't be converted yet blanks it.
  let gainValue = 0;
  let gainCost: number | null = 0;
  for (const r of rows) {
    if (r.costKRW === null) gainCost = null;
    else if (r.costKRW > 0 && gainCost !== null) {
      gainValue += r.valueKRW;
      gainCost += r.costKRW;
    }
  }
  const gain = gainCost !== null && gainCost > 0 && !waiting ? gainValue - gainCost : null;
  const gainPct = gain !== null && gainCost ? (gain / gainCost) * 100 : 0;

  return (
    <>
      <section className="px-5 pb-3 pt-1">
        <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
          <div className="flex items-baseline justify-between">
            <p
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
            >
              평가액
            </p>
            <LiveBadge ids={quoteIdsFor(list)} onRefresh={refresh} />
          </div>
          <p
            className="tnum mt-1"
            style={{
              fontSize: 34,
              fontWeight: 700,
              letterSpacing: '-0.03em',
              lineHeight: 1.2,
              color: 'var(--color-text-1)',
            }}
          >
            {fmt(total)}
            <span className="ml-0.5" style={{ fontSize: 'var(--text-lg)', letterSpacing: 0 }}>
              원
            </span>
          </p>
          {waiting ? (
            <p
              className="mt-1"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
            >
              환율 대기 · 일부는 마지막 평가액
            </p>
          ) : (
            gain !== null && (
              <p
                className="tnum mt-1"
                style={{
                  fontSize: 'var(--text-xs)',
                  color: gain >= 0 ? 'var(--color-primary-ink)' : 'var(--color-danger-ink)',
                  fontWeight: 600,
                }}
              >
                {gain >= 0 ? '+' : '−'}
                {fmt(gain)}원 ({gain >= 0 ? '+' : '−'}
                {Math.abs(gainPct).toFixed(2)}%)
              </p>
            )
          )}
        </div>
      </section>

      <section className="px-5 pb-3 pt-2">
        {list.length === 0 ? (
          <EmptyState icon={LineChart} title="투자 자산이 없어요" />
        ) : (
          <div
            className="overflow-hidden rounded-2xl py-1"
            style={{ background: 'var(--color-card)' }}
          >
            {rows.map(({ i, live, rate, valueKRW, costKRW, fxWaiting }) => {
              const _productCcy = (i.currency ?? 'KRW') as Currency;
              const shares = i.shares ?? 0;
              const pnl = costKRW !== null && costKRW > 0 && !fxWaiting ? valueKRW - costKRW : null;
              const pct = pnl !== null && costKRW ? (pnl / costKRW) * 100 : 0;
              const lev = i.leverage ?? 1;
              return (
                <button
                  key={i.id}
                  type="button"
                  onClick={() => onEdit(i)}
                  className="tap w-full px-5 py-3 text-left"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <AssetIcon investment={i} size={40} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p
                            className="line-clamp-2"
                            style={{
                              color: 'var(--color-text-1)',
                              fontSize: 'var(--text-base)',
                              lineHeight: 1.35,
                              fontWeight: 500,
                            }}
                          >
                            {i.name}
                          </p>
                          {lev > 1 && (
                            <span
                              className="shrink-0 rounded px-1.5 py-0.5"
                              style={{
                                background: 'var(--color-gray-100)',
                                color: 'var(--color-text-2)',
                                fontSize: 'var(--text-xxs)',
                                fontWeight: 700,
                              }}
                            >
                              {lev}x
                            </span>
                          )}
                          {i.autoQuote && i.quoteId && (
                            <span
                              title="실시간 시세 연동"
                              style={{
                                display: 'inline-block',
                                width: 6,
                                height: 6,
                                borderRadius: 3,
                                background: live ? 'var(--color-primary)' : 'var(--color-gray-300)',
                              }}
                            />
                          )}
                        </div>
                        <p
                          className="truncate"
                          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
                        >
                          {i.ticker || KIND_LABEL[i.kind]}
                          {live && (
                            <span className="tnum">
                              {' '}
                              · {live.change >= 0 ? '+' : ''}
                              {live.change}%
                            </span>
                          )}
                        </p>
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <Money
                        value={valueKRW}
                        sign="never"
                        style={{
                          color: fxWaiting ? 'var(--color-text-3)' : 'var(--color-text-1)',
                          fontSize: 'var(--text-base)',
                          fontWeight: 600,
                        }}
                      />
                      {fxWaiting ? (
                        <p
                          style={{
                            color: 'var(--color-text-3)',
                            fontSize: 'var(--text-xxs)',
                            fontWeight: 600,
                          }}
                        >
                          환율 대기
                        </p>
                      ) : (
                        live &&
                        live.currency !== 'KRW' &&
                        rate !== null &&
                        shares > 0 && (
                          <p
                            className="tnum"
                            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                          >
                            {formatNative(live.price * shares, live.currency)}
                          </p>
                        )
                      )}
                      {pnl !== null && Math.abs(pnl) > 0.5 && (
                        <p
                          className="tnum mt-0.5"
                          style={{
                            fontSize: 'var(--text-xxs)',
                            color:
                              pnl >= 0 ? 'var(--color-primary-ink)' : 'var(--color-danger-ink)',
                            fontWeight: 600,
                          }}
                        >
                          {pnl >= 0 ? '+' : '−'}
                          {fmtShort(Math.abs(pnl))} ({pnl >= 0 ? '+' : '−'}
                          {Math.abs(pct).toFixed(1)}%)
                        </p>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}

/** How fresh the quotes are — re-read from the cache on its own 30-second tick. */
function LiveBadge({ ids, onRefresh }: { ids: QuoteId[]; onRefresh: () => void }) {
  const [, force] = useState(0);
  useEffect(() => {
    const t = setInterval(() => force((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const ts = latestQuoteTs(ids);
  const label = !ts
    ? '시세 대기 중'
    : (() => {
        const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
        if (sec < 30) return '실시간';
        if (sec < 60) return '방금';
        const min = Math.floor(sec / 60);
        if (min < 60) return `${min}분 전`;
        return `${Math.floor(min / 60)}시간 전`;
      })();
  return (
    <button
      type="button"
      onClick={onRefresh}
      className="tap -my-1 inline-flex h-9 items-center gap-1 rounded-full px-3"
      style={{
        background: 'var(--color-gray-100)',
        color: 'var(--color-text-3)',
        fontSize: 'var(--text-xxs)',
        fontWeight: 600,
      }}
      aria-label="새로고침"
    >
      <span
        style={{
          display: 'inline-block',
          width: 6,
          height: 6,
          borderRadius: 3,
          background: ts ? 'var(--color-primary)' : 'var(--color-gray-300)',
        }}
      />
      {label}
    </button>
  );
}

function Editor({
  i,
  isNew,
  accounts,
  usedCurrencies,
  onSave,
  onDelete,
  onCancel,
}: {
  i: Investment;
  isNew: boolean;
  /** The investment accounts a holding can be kept in. */
  accounts: Account[];
  /** Currencies some holding already uses — offered beyond KRW/USD/JPY. */
  usedCurrencies: ReadonlySet<Currency>;
  /** `trade`: what the account's 예수금 pays for the edit, or gets from it. */
  onSave: (i: Investment, trade: Trade | null) => void;
  onDelete?: () => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(i);
  // Unset: the suggestion below stands.
  const [tradeOn, setTradeOn] = useState<boolean | null>(null);
  const productCcy = (draft.currency ?? defaultCurrencyForKind(draft.kind)) as Currency;
  const manual = isManualKind(draft.kind);
  const auto = !manual && !!draft.autoQuote;
  // The quote the preview shows follows the ticker as it is typed.
  const quoteId =
    auto && draft.ticker ? tickerToQuoteId(draft.ticker, draft.kind, productCcy) : null;
  const probe: Investment = {
    ...draft,
    currency: productCcy,
    autoQuote: auto,
    quoteId: quoteId ?? undefined,
  };
  const { quotes, missed } = useHoldingQuotes([probe]);
  const v = valueInvestment(probe, quotes);
  const live = v.live;
  const shares = draft.shares ?? 0;
  const miss = !!quoteId && !live && missed.includes(quoteId);

  const currencies = ALL_CURRENCIES.filter(
    (c) => BASE_CURRENCIES.includes(c) || usedCurrencies.has(c) || c === productCcy,
  );
  const fxRate = fxRateToKRW(productCcy);

  const valid = draft.name.trim().length > 0 && (auto ? !!quoteId : draft.currentValue >= 0);

  // A link to anything but an offered account (a bank, a deleted one) is no link.
  const account = accounts.find((a) => a.id === draft.linkedAccountId);
  // More or fewer shares in an account whose 예수금 counts: a buy is paid from
  // it, a sell's proceeds wait in it.
  const kept = !!account && countsDeposit(account) && (isNew || i.linkedAccountId === account.id);
  const shareTrade = kept
    ? tradeOf(isNew ? null : i, draft, {
        costRate: fxRateToKRW(productCcy),
        priceKRW: live && v.rate !== null ? live.price * v.rate : null,
      })
    : null;
  // 펀드 · 기타 have no price: a new 평가액 may be money put in or taken out.
  const valueTrade =
    kept && manual && !shareTrade
      ? valueTradeOf(isNew ? 0 : i.currentValue, draft.currentValue)
      : null;
  const trade = shareTrade ?? valueTrade;
  // On by itself only for more of a holding the 예수금 can pay for. A new
  // holding is mostly one already owned, a sale's money may not be in yet, a
  // new 평가액 may be the market — those wait to be switched on.
  const takeTrade =
    trade !== null &&
    (tradeOn ??
      (!isNew && !valueTrade && trade.kind === 'buy' && (account?.balance ?? 0) >= trade.amount));

  const handleSave = () => {
    onSave(
      {
        ...draft,
        linkedAccountId: account?.id,
        currency: productCcy,
        autoQuote: auto,
        quoteId: auto ? (quoteId ?? undefined) : draft.quoteId,
        // Only a figure converted at a real rate is kept; without one the last value stays.
        currentValue:
          auto && live && v.rate !== null && shares > 0
            ? Math.round(v.valueKRW)
            : draft.currentValue,
      },
      takeTrade ? trade : null,
    );
  };

  return (
    <Sheet open onClose={onCancel} keep={draft !== i}>
      <h2
        className="mb-4"
        style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xl)', fontWeight: 700 }}
      >
        {isNew ? '투자 추가' : '투자 편집'}
      </h2>

      <Field label="종목명 *">
        <input
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          placeholder="예) 삼성전자, Apple, 토요타"
          className="h-12 w-full rounded-xl px-4 outline-none"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-base)',
            fontWeight: 500,
          }}
        />
      </Field>

      <Field label="종류">
        <div className="flex gap-2">
          {(['stock', 'fund', 'crypto', 'other'] as const).map((k) => {
            const sel = draft.kind === k;
            return (
              <button
                key={k}
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    kind: k,
                    currency: defaultCurrencyForKind(k),
                    // Fund and other are valued by hand; stock and crypto follow a quote.
                    autoQuote: isManualKind(k) ? false : manual ? true : draft.autoQuote,
                  })
                }
                className="tap flex-1 rounded-xl py-3"
                style={{
                  background: sel ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                  color: sel ? 'var(--color-primary-ink)' : 'var(--color-text-2)',
                  boxShadow: sel ? 'inset 0 0 0 1.5px var(--color-primary)' : 'none',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                }}
              >
                {KIND_LABEL[k]}
              </button>
            );
          })}
        </div>
      </Field>

      <Field label="주 통화">
        <div className="flex flex-wrap gap-1.5">
          {currencies.map((c) => {
            const sel = productCcy === c;
            return (
              <button
                key={c}
                type="button"
                onClick={() => setDraft({ ...draft, currency: c })}
                className="tap rounded-lg px-3 py-2"
                style={{
                  background: sel ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                  color: sel ? 'var(--color-primary-ink)' : 'var(--color-text-2)',
                  boxShadow: sel ? 'inset 0 0 0 1.5px var(--color-primary)' : 'none',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                }}
              >
                {c}
              </button>
            );
          })}
        </div>
        <p className="mt-1.5" style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}>
          {CURRENCY_LABEL[productCcy]}
          {productCcy !== 'KRW' && (
            <span className="tnum">
              {' '}
              ·{' '}
              {fxRate
                ? `1 ${productCcy} ≈ ${Math.round(fxRate).toLocaleString('ko-KR')}원`
                : '환율 대기'}
            </span>
          )}
        </p>
      </Field>

      <Field
        label={
          draft.kind === 'crypto'
            ? '티커 (Binance USDT 페어)'
            : draft.kind === 'stock'
              ? '티커'
              : '티커 (선택)'
        }
      >
        <input
          value={draft.ticker ?? ''}
          onChange={(e) => setDraft({ ...draft, ticker: e.target.value.toUpperCase() })}
          placeholder={
            draft.kind === 'crypto' ? 'BTC' : draft.kind === 'stock' ? '005930 / AAPL / 7203.T' : ''
          }
          className="h-12 w-full rounded-xl px-4 outline-none"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-base)',
            fontWeight: 500,
          }}
        />
      </Field>

      {!manual && (
        <Field label="실시간 시세">
          <button
            type="button"
            onClick={() => setDraft({ ...draft, autoQuote: !draft.autoQuote })}
            className="tap flex w-full items-center justify-between rounded-xl px-4 py-3"
            style={{ background: 'var(--color-gray-100)' }}
          >
            <div className="text-left">
              <p
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 600,
                }}
              >
                자동 시세
              </p>
              <p
                style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', marginTop: 2 }}
              >
                {auto ? (quoteId ? sourceName(quoteId) : '티커 없음') : '꺼짐 · 평가액 직접 입력'}
              </p>
            </div>
            <Switch on={auto} />
          </button>
          {auto && quoteId && (
            <div
              className="mt-2 rounded-xl px-4 py-3"
              style={{ background: live ? 'var(--color-primary-soft)' : 'var(--color-gray-100)' }}
            >
              <p
                style={{
                  color: 'var(--color-text-3)',
                  fontSize: 'var(--text-xxs)',
                  fontWeight: 600,
                }}
              >
                현재가
              </p>
              {live ? (
                <>
                  <p
                    className="tnum mt-0.5"
                    style={{
                      color: 'var(--color-text-1)',
                      fontSize: 'var(--text-base)',
                      fontWeight: 700,
                    }}
                  >
                    {formatNative(live.price, live.currency)}
                    <span
                      className="ml-2"
                      style={{
                        color:
                          live.change >= 0 ? 'var(--color-primary-ink)' : 'var(--color-danger-ink)',
                        fontSize: 'var(--text-xs)',
                      }}
                    >
                      {live.change >= 0 ? '+' : ''}
                      {live.change}%
                    </span>
                  </p>
                  {live.currency !== 'KRW' && (
                    <p
                      className="tnum mt-0.5"
                      style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                    >
                      {v.rate !== null ? `≈ ${fmt(live.price * v.rate)}원` : '환율 대기'}
                    </p>
                  )}
                </>
              ) : (
                <p
                  className="mt-0.5"
                  style={{
                    color: 'var(--color-text-2)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
                  }}
                >
                  {miss ? '시세 없음' : '불러오는 중'}
                </p>
              )}
            </div>
          )}
        </Field>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Field label={`평균 매수가 (${productCcy})`}>
          <DecimalInput
            value={draft.avgPrice ?? 0}
            onChange={(n) => setDraft({ ...draft, avgPrice: n })}
            className="tnum h-12 w-full rounded-xl px-4 outline-none"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 500,
            }}
          />
        </Field>
        <Field
          label={
            draft.kind === 'crypto' ? '수량 (개)' : draft.kind === 'stock' ? '수량 (주)' : '수량'
          }
        >
          <DecimalInput
            value={draft.shares ?? 0}
            onChange={(n) => setDraft({ ...draft, shares: n })}
            className="tnum h-12 w-full rounded-xl px-4 outline-none"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 500,
            }}
          />
        </Field>
      </div>

      {accounts.length > 0 && (
        <Field label="연동 계좌 (선택)">
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setDraft({ ...draft, linkedAccountId: undefined })}
              className="tap rounded-lg px-3 py-2"
              style={{
                background: !account ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                color: !account ? 'var(--color-primary-ink)' : 'var(--color-text-2)',
                boxShadow: !account ? 'inset 0 0 0 1.5px var(--color-primary)' : 'none',
                fontSize: 'var(--text-xs)',
                fontWeight: 600,
              }}
            >
              없음
            </button>
            {accounts.map((a) => {
              const sel = draft.linkedAccountId === a.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setDraft({ ...draft, linkedAccountId: a.id })}
                  className="tap rounded-lg px-3 py-2"
                  style={{
                    background: sel ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                    color: sel ? 'var(--color-primary-ink)' : 'var(--color-text-2)',
                    fontSize: 'var(--text-xs)',
                    fontWeight: 600,
                  }}
                >
                  {a.name}
                </button>
              );
            })}
          </div>
        </Field>
      )}

      {trade && (
        <button
          type="button"
          onClick={() => setTradeOn(!takeTrade)}
          className="tap mb-3 flex w-full items-center justify-between rounded-xl px-4 py-3"
          style={{ background: 'var(--color-gray-100)' }}
        >
          <div className="text-left">
            <p
              style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
            >
              {trade.kind === 'buy' ? '예수금에서 빼기' : '예수금에 넣기'}
            </p>
            <p
              className="tnum"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', marginTop: 2 }}
            >
              {valueTrade
                ? `평가액 ${trade.kind === 'buy' ? '+' : '−'}`
                : trade.kind === 'buy'
                  ? '매수 '
                  : '매도 '}
              {fmt(trade.amount)}원 · 예수금 {(account?.balance ?? 0) < 0 ? '−' : ''}
              {fmt(account?.balance ?? 0)}원
            </p>
          </div>
          <Switch on={takeTrade} />
        </button>
      )}

      {!auto && (
        <Field label="현재 평가액 (KRW) *">
          <WonInput
            value={draft.currentValue}
            onValue={(v) => setDraft({ ...draft, currentValue: Number(v) })}
            placeholder="0"
            className="tnum h-12 w-full rounded-xl px-4 outline-none"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 500,
            }}
          />
        </Field>
      )}

      {auto && live && shares > 0 && (
        <div className="mb-3 rounded-xl px-4 py-3" style={{ background: 'var(--color-gray-100)' }}>
          <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)', fontWeight: 600 }}>
            자동 평가액
          </p>
          {v.rate !== null ? (
            <>
              <p
                className="tnum mt-0.5"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-lg)',
                  fontWeight: 700,
                }}
              >
                {fmt(v.valueKRW)}원
              </p>
              {live.currency !== 'KRW' && (
                <p
                  className="tnum mt-0.5"
                  style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                >
                  = {formatNative(live.price * shares, live.currency)}
                </p>
              )}
              {v.costKRW !== null && v.costKRW > 0 && (
                <p
                  className="tnum mt-1"
                  style={{
                    color:
                      v.valueKRW >= v.costKRW
                        ? 'var(--color-primary-ink)'
                        : 'var(--color-danger-ink)',
                    fontSize: 'var(--text-xs)',
                    fontWeight: 600,
                  }}
                >
                  {v.valueKRW >= v.costKRW ? '+' : '−'}
                  {fmt(v.valueKRW - v.costKRW)}원 ({v.valueKRW >= v.costKRW ? '+' : '−'}
                  {Math.abs(((v.valueKRW - v.costKRW) / v.costKRW) * 100).toFixed(2)}%)
                </p>
              )}
            </>
          ) : (
            <p
              className="mt-0.5"
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
            >
              환율 대기
            </p>
          )}
        </div>
      )}

      <div className="flex gap-2">
        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            className="tap h-12 rounded-xl px-4"
            style={{
              background: 'var(--color-danger-soft)',
              color: 'var(--color-danger-ink)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            삭제
          </button>
        )}
        <button
          type="button"
          onClick={onCancel}
          className="tap h-12 flex-1 rounded-xl"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
          }}
        >
          취소
        </button>
        <button
          type="button"
          disabled={!valid}
          onClick={handleSave}
          className="tap h-12 flex-1 rounded-xl"
          style={{
            background: valid ? 'var(--color-primary)' : 'var(--color-gray-200)',
            color: valid ? '#fff' : 'var(--color-text-4)',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
          }}
        >
          저장
        </button>
      </div>
    </Sheet>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-3">
      <label
        className="mb-1.5 block"
        style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
      >
        {label}
      </label>
      {children}
    </div>
  );
}

function Switch({ on }: { on: boolean }) {
  return (
    <span
      className="relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors"
      style={{ background: on ? 'var(--color-primary)' : 'var(--color-gray-300)' }}
    >
      <span
        className="absolute h-6 w-6 rounded-full bg-white shadow transition-transform"
        style={{ transform: on ? 'translateX(22px)' : 'translateX(2px)' }}
      />
    </span>
  );
}

/** Where a price comes from, by name. */
const sourceName = (quoteId: string) =>
  quoteId.startsWith('upbit:')
    ? '업비트'
    : quoteId.startsWith('binance:')
      ? '바이낸스'
      : '야후 파이낸스';
