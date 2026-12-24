'use client';

import { History, Search, SlidersHorizontal } from 'lucide-react';
import Link from 'next/link';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import Highlight from '@/components/Highlight';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import { useMode } from '@/components/ModeProvider';
import TopBar from '@/components/TopBar';
import EmptyState from '@/components/ui/EmptyState';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import { useAccounts, useAllAccounts } from '@/lib/accounts';
import { CATEGORIES, expenseCategoriesByScope } from '@/lib/categories';
import { fmt, fmtSigned, isExpense } from '@/lib/format';
import {
  holdSearchView,
  matchesSearch,
  releaseSearchView,
  rememberSearchView,
  type SearchView,
  searchTerms,
  takeSearchView,
  termIn,
} from '@/lib/search-view';
import { useTransactions } from '@/lib/storage';

/** Rows drawn at once — the count and total above the list cover every match. */
const RESULT_LIMIT = 300;

export default function SearchPage() {
  const { tx, allTx, ready } = useTransactions();
  const { accounts } = useAccounts();
  const { accounts: everyAccount } = useAllAccounts();
  const { mode } = useMode();
  // A row's account by id — from every account: a 대납 row is a business row on a
  // personal card, and the account filter brings in rows of both ledgers.
  const accById = useMemo(() => new Map(everyAccount.map((a) => [a.id, a])), [everyAccount]);

  // One object, kept outside the component too: the page remounts when a result
  // is opened and closed, and the stats and wallet screens open it pre-filtered.
  const [view, setView] = useState<SearchView>(takeSearchView);
  useEffect(() => releaseSearchView(), []);
  useEffect(() => rememberSearchView(view), [view]);
  const patch = (p: Partial<SearchView>) => setView((cur) => ({ ...cur, ...p }));
  const { query, minAmount, maxAmount, dateFrom, dateTo, datePreset, showFilters } = view;
  const catFilter = view.cat;
  const accFilter = view.acc;
  const setQuery = (v: string) => patch({ query: v });
  const setMinAmount = (v: string) => patch({ minAmount: v });
  const setMaxAmount = (v: string) => patch({ maxAmount: v });
  const setCatFilter = (v: string | null) => patch({ cat: v });
  const setAccFilter = (v: string | null) => patch({ acc: v });
  const setDateFrom = (v: string) => patch({ dateFrom: v });
  const setDateTo = (v: string) => patch({ dateTo: v });
  const setDatePreset = (v: SearchView['datePreset']) => patch({ datePreset: v });
  const setShowFilters = (v: boolean) => patch({ showFilters: v });
  const deferredQuery = useDeferredValue(query);

  // The scope's spending categories, plus whichever one a preset filtered by.
  const cats = useMemo(() => {
    const list = expenseCategoriesByScope(mode);
    const preset = catFilter ? CATEGORIES[catFilter] : undefined;
    return preset && !list.some((c) => c.id === preset.id) ? [preset, ...list] : list;
  }, [mode, catFilter]);

  const recentMerchants = useMemo(() => {
    const s = new Set<string>();
    tx.slice(0, 100).forEach((t) => s.add(t.merchant));
    return Array.from(s).slice(0, 8);
  }, [tx]);

  // Resolve preset → effective from/to range as YYYY-MM-DD day keys.
  // Comparing day strings (slice 0..10 of ISO date) avoids the UTC vs KST
  // timezone mismatch that would otherwise drop early-morning transactions
  // when filtering "from today".
  const effectiveDateRange = useMemo(() => {
    const ymd = (d: Date) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };
    const today = new Date();
    if (datePreset === '7d') {
      const from = new Date(today);
      from.setDate(today.getDate() - 6);
      return { from: ymd(from), to: ymd(today) };
    }
    if (datePreset === '30d') {
      const from = new Date(today);
      from.setDate(today.getDate() - 29);
      return { from: ymd(from), to: ymd(today) };
    }
    if (datePreset === '3m') {
      const from = new Date(today);
      from.setMonth(today.getMonth() - 3);
      return { from: ymd(from), to: ymd(today) };
    }
    if (datePreset === 'custom') {
      return { from: dateFrom, to: dateTo };
    }
    return { from: '', to: '' };
  }, [datePreset, dateFrom, dateTo]);

  // '|' between words finds any of them (home's 다짐 opens it on every keyword).
  const shownTerms = useMemo(() => searchTerms(query), [query]);

  const results = useMemo(() => {
    if (!ready) return [];
    // An account's history is every row on it, whichever ledger the row counts in.
    let r = accFilter ? allTx : tx;
    const terms = searchTerms(deferredQuery);
    if (terms.length > 0) r = r.filter((t) => matchesSearch(t, terms));
    if (minAmount) {
      const m = Number(minAmount);
      r = r.filter((t) => Math.abs(t.amount) >= m);
    }
    if (maxAmount) {
      const m = Number(maxAmount);
      r = r.filter((t) => Math.abs(t.amount) <= m);
    }
    // A split row belongs to each of its parts' categories, as on the stats screen.
    if (catFilter) {
      r = r.filter((t) =>
        t.splits?.length ? t.splits.some((s) => s.cat === catFilter) : t.cat === catFilter,
      );
    }
    if (accFilter) r = r.filter((t) => t.acc === accFilter);
    if (effectiveDateRange.from || effectiveDateRange.to) {
      // Convert each tx's stored ISO (UTC) to a local-day key so KST early-morning
      // transactions match the user's intuitive "calendar day" expectation.
      const localDay = (iso: string) => {
        const d = new Date(iso);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      };
      r = r.filter((t) => {
        const day = localDay(t.date);
        if (effectiveDateRange.from && day < effectiveDateRange.from) return false;
        if (effectiveDateRange.to && day > effectiveDateRange.to) return false;
        return true;
      });
    }
    // A copy: with no filter `r` is the store's own array.
    return [...r].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }, [
    tx,
    allTx,
    deferredQuery,
    minAmount,
    maxAmount,
    catFilter,
    accFilter,
    effectiveDateRange,
    ready,
  ]);

  const totalFound = useMemo(() => {
    let sum = 0;
    for (const t of results) if (isExpense(t)) sum += Math.abs(t.amount);
    return sum;
  }, [results]);

  return (
    <>
      <TopBar title="검색" back />

      <Section topGap={4} bottomGap={8}>
        <div
          className="flex items-center gap-2 rounded-xl px-3"
          style={{ background: 'var(--color-card)', height: 48 }}
        >
          <svg viewBox="0 0 24 24" width={18} height={18} fill="none">
            <circle cx={11} cy={11} r={7} stroke="var(--color-text-3)" strokeWidth={1.8} />
            <path
              d="M16 16l4 4"
              stroke="var(--color-text-3)"
              strokeWidth={1.8}
              strokeLinecap="round"
            />
          </svg>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="소비처, 카테고리, 메모"
            className="flex-1 bg-transparent outline-none"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)' }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="tap flex h-5 w-5 items-center justify-center rounded-full"
              style={{ background: 'var(--color-gray-300)' }}
            >
              <svg viewBox="0 0 24 24" width={12} height={12} fill="none">
                <path
                  d="M6 6l12 12M18 6l-12 12"
                  stroke="white"
                  strokeWidth={3}
                  strokeLinecap="round"
                />
              </svg>
            </button>
          )}
        </div>
      </Section>

      <Section topGap={0} bottomGap={4}>
        <button
          type="button"
          onClick={() => setShowFilters(!showFilters)}
          className="tap inline-flex items-center gap-1.5 rounded-full px-3 py-1.5"
          style={{
            background:
              showFilters ||
              minAmount ||
              maxAmount ||
              catFilter ||
              accFilter ||
              datePreset !== 'all'
                ? 'var(--color-primary-soft)'
                : 'var(--color-gray-100)',
            color:
              showFilters ||
              minAmount ||
              maxAmount ||
              catFilter ||
              accFilter ||
              datePreset !== 'all'
                ? 'var(--color-primary-ink)'
                : 'var(--color-text-2)',
            fontSize: 'var(--text-xs)',
            fontWeight: 600,
          }}
        >
          <SlidersHorizontal size={13} strokeWidth={2.6} />
          고급 필터
          {(minAmount || maxAmount || catFilter || accFilter || datePreset !== 'all') && (
            <span
              className="rounded-full px-1.5"
              style={{
                background: 'var(--color-primary)',
                color: '#fff',
                fontSize: 'var(--text-xxs)',
                fontWeight: 700,
              }}
            >
              {
                [
                  minAmount,
                  maxAmount,
                  catFilter,
                  accFilter,
                  datePreset !== 'all' ? 'date' : null,
                ].filter(Boolean).length
              }
            </span>
          )}
        </button>
      </Section>

      {showFilters && (
        <Section topGap={4} bottomGap={4}>
          <div className="rounded-2xl p-4" style={{ background: 'var(--color-card)' }}>
            <p
              className="mb-2"
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
            >
              기간
            </p>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['all', '전체'],
                  ['7d', '최근 7일'],
                  ['30d', '최근 30일'],
                  ['3m', '최근 3개월'],
                  ['custom', '직접 선택'],
                ] as const
              ).map(([k, label]) => (
                <Pill
                  key={k}
                  tone="dark"
                  active={datePreset === k}
                  onClick={() => setDatePreset(k)}
                >
                  {label}
                </Pill>
              ))}
            </div>
            {datePreset === 'custom' && (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="h-11 w-full rounded-xl px-3 outline-none"
                  style={{
                    background: 'var(--color-gray-100)',
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                  }}
                />
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="h-11 w-full rounded-xl px-3 outline-none"
                  style={{
                    background: 'var(--color-gray-100)',
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                  }}
                />
              </div>
            )}

            <p
              className="mb-2 mt-3"
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
            >
              금액 범위
            </p>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                inputMode="numeric"
                value={minAmount}
                onChange={(e) => setMinAmount(e.target.value)}
                placeholder="최소"
                className="tnum h-11 w-full rounded-xl px-3 outline-none"
                style={{
                  background: 'var(--color-gray-100)',
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                }}
              />
              <input
                type="number"
                inputMode="numeric"
                value={maxAmount}
                onChange={(e) => setMaxAmount(e.target.value)}
                placeholder="최대"
                className="tnum h-11 w-full rounded-xl px-3 outline-none"
                style={{
                  background: 'var(--color-gray-100)',
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                }}
              />
            </div>

            <p
              className="mb-2 mt-3"
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
            >
              카테고리
            </p>
            <div className="flex flex-wrap gap-1.5">
              <Pill tone="dark" active={!catFilter} onClick={() => setCatFilter(null)}>
                전체
              </Pill>
              {cats.map((c) => (
                <Pill
                  key={c.id}
                  tone="dark"
                  active={catFilter === c.id}
                  onClick={() => setCatFilter(c.id)}
                >
                  {c.name}
                </Pill>
              ))}
            </div>

            <p
              className="mb-2 mt-3"
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
            >
              계좌
            </p>
            <div className="flex flex-wrap gap-1.5">
              <Pill tone="dark" active={!accFilter} onClick={() => setAccFilter(null)}>
                전체
              </Pill>
              {accounts.map((a) => (
                <Pill
                  key={a.id}
                  tone="dark"
                  active={accFilter === a.id}
                  onClick={() => setAccFilter(a.id)}
                >
                  {a.name}
                </Pill>
              ))}
            </div>
          </div>
        </Section>
      )}

      {!query && !minAmount && !maxAmount && !catFilter && !accFilter && datePreset === 'all' && (
        <Section title="최근 소비처">
          <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
            {recentMerchants.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setQuery(m)}
                className="tap flex min-h-12 w-full items-center gap-3 px-5 text-left"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-base)',
                  fontWeight: 500,
                }}
              >
                <History size={18} strokeWidth={2} color="var(--color-text-4)" aria-hidden />
                <span className="min-w-0 truncate">{m}</span>
              </button>
            ))}
          </div>
        </Section>
      )}

      {(query || minAmount || maxAmount || catFilter || accFilter || datePreset !== 'all') && (
        <Section bottomGap={40}>
          <div className="mb-2 flex items-baseline justify-between">
            <span
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
            >
              {results.length}건 검색
            </span>
            {totalFound > 0 && (
              <span
                className="tnum"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                }}
              >
                총 {fmt(totalFound)}원
              </span>
            )}
          </div>
          {results.length === 0 ? (
            <EmptyState icon={Search} title="검색 결과가 없어요" />
          ) : (
            <div
              className="overflow-hidden rounded-2xl"
              style={{ background: 'var(--color-card)' }}
            >
              {results.slice(0, RESULT_LIMIT).map((t, i, arr) => {
                const acc = t.acc ? accById.get(t.acc) : undefined;
                return (
                  <Link
                    key={t.id}
                    href={`/tx?id=${t.id}`}
                    onClick={holdSearchView}
                    className="tap flex items-center gap-3 px-4 py-3"
                    style={{
                      borderBottom: i < arr.length - 1 ? '1px solid var(--color-divider)' : 'none',
                    }}
                  >
                    <MerchantAvatar merchant={t.merchant} catId={t.cat} size={40} badge />
                    <div className="min-w-0 flex-1">
                      <p
                        className="truncate"
                        style={{
                          color: 'var(--color-text-1)',
                          fontSize: 'var(--text-base)',
                          fontWeight: 500,
                        }}
                      >
                        <Highlight text={t.merchant} query={termIn(t.merchant, shownTerms)} />
                      </p>
                      <p
                        className="truncate"
                        style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
                      >
                        {new Date(t.date).toLocaleDateString('ko-KR', {
                          month: 'long',
                          day: 'numeric',
                        })}
                        {acc ? ` · ${acc.bank || acc.name}` : ''}
                        {t.memo ? ' · ' : ''}
                        {t.memo ? (
                          <Highlight text={t.memo} query={termIn(t.memo, shownTerms)} />
                        ) : null}
                      </p>
                    </div>
                    <span
                      className="tnum"
                      style={{
                        color: t.amount > 0 ? 'var(--color-primary-ink)' : 'var(--color-text-1)',
                        fontSize: 'var(--text-base)',
                        fontWeight: 500,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {fmtSigned(t.amount)}
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
        </Section>
      )}
    </>
  );
}
