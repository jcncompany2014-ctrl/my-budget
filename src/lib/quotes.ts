'use client';

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { Investment } from '@/lib/types';

/**
 * Real-time quote client.
 *
 * Design goals (in order):
 *   1. Never block render — page paints immediately from localStorage cache
 *   2. Background refresh while tab is visible; pause when hidden
 *   3. Coalesce all visible holdings into a single network call
 *   4. Server-side cache (in /api/quotes) absorbs upstream rate limits
 *   5. A poll that brings nothing new re-renders nothing: subscribers redraw
 *      only when one of their own quotes changed price (or went missing)
 *
 * Refresh cadence (visible tab):
 *   • upbit / binance (crypto): 30s
 *   • yahoo (stocks): 90s, FX: 30 min
 *   The cadence is per-id, but a single coalesced fetch fulfills all due ids.
 *   An id the source keeps not knowing is asked again less and less often.
 */

export type QuoteId = `binance:${string}` | `upbit:${string}` | `yahoo:${string}`;

export type Quote = {
  price: number; // native currency
  change: number; // 24h % change
  currency: string; // KRW / USD / JPY / EUR / ...
  name: string;
  ts: number; // when fetched (ms epoch)
};

const CACHE_KEY = 'asset/quotes-cache/v1';

/** Per-id refresh interval while tab visible. */
function refreshMs(id: QuoteId): number {
  if (id.startsWith('binance:')) return 30_000;
  if (id.startsWith('upbit:')) return 30_000;
  // FX Yahoo symbols (USDKRW=X, JPYKRW=X, ...) refresh slower
  if (id.startsWith('yahoo:') && id.endsWith('=X')) return 30 * 60_000; // 30 min
  return 90_000;
}

type CacheShape = Record<QuoteId, Quote>;

function loadCache(): CacheShape {
  if (typeof window === 'undefined') return {} as CacheShape;
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (raw) return JSON.parse(raw) as CacheShape;
  } catch {
    /* ignore */
  }
  return {} as CacheShape;
}

function saveCache(c: CacheShape) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(c));
  } catch {
    /* quota — drop silently */
  }
}

/* ─── Module-level shared state ──────────────────────────────────────── */

// In-memory mirror of the localStorage cache. Lets multiple useQuotes()
// instances share data without thrashing storage.
const memCache: CacheShape = typeof window !== 'undefined' ? loadCache() : ({} as CacheShape);

// Per-id change counter: bumped when an id's price, change or currency moves,
// or when it starts or stops missing. A hook's snapshot is the counters of its
// own ids, so it redraws only for news about what it shows.
const versions = new Map<QuoteId, number>();
const listeners = new Set<() => void>();

function bump(ids: QuoteId[]) {
  if (ids.length === 0) return;
  for (const id of ids) versions.set(id, (versions.get(id) ?? 0) + 1);
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

// Every hook on screen asks for its own ids at the same moment (the home tile
// and the P&L card, say). Requests are gathered for a beat and sent as one.
const pending = new Set<QuoteId>();
let flush: Promise<void> | null = null;
const BATCH_MS = 40;
const FETCH_TIMEOUT_MS = 8000;

/** Ids that came back empty: when, and how many times in a row. */
const misses = new Map<QuoteId, { at: number; count: number }>();
const MISS_BASE_MS = 60_000;
const MISS_MAX_MS = 60 * 60_000;

/** How long to wait before asking again for an id that came back empty `count` times in a row. */
export function missDelay(count: number): number {
  const n = Math.max(1, Math.floor(count));
  return Math.min(MISS_MAX_MS, MISS_BASE_MS * 2 ** Math.min(n - 1, 10));
}

const sameValue = (a: Quote | undefined, b: Quote) =>
  !!a && a.price === b.price && a.change === b.change && a.currency === b.currency;

async function request(ids: QuoteId[]) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const r = await fetch(`/api/quotes?ids=${encodeURIComponent(ids.join(','))}`, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!r.ok) return;
    const j = (await r.json()) as { quotes: Record<string, Quote>; ts: number };
    const now = Date.now();
    const changed: QuoteId[] = [];
    let received = false;
    for (const id of ids) {
      const q = j.quotes[id];
      if (q) {
        if (!sameValue(memCache[id], q) || misses.has(id)) changed.push(id);
        memCache[id] = q;
        misses.delete(id);
        received = true;
      } else {
        const prev = misses.get(id);
        if (!prev) changed.push(id);
        misses.set(id, { at: now, count: (prev?.count ?? 0) + 1 });
      }
    }
    if (received) saveCache(memCache);
    bump(changed);
  } catch {
    /* offline or timed out — keep showing cached values */
  } finally {
    clearTimeout(timer);
  }
}

function fetchQuotes(ids: QuoteId[]): Promise<void> {
  for (const id of ids) pending.add(id);
  if (pending.size === 0) return Promise.resolve();
  flush ??= new Promise<void>((resolve) => {
    setTimeout(() => {
      const batch = [...pending];
      pending.clear();
      flush = null;
      request(batch).then(resolve);
    }, BATCH_MS);
  });
  return flush;
}

/** When `id` should next be asked for (ms epoch). */
function dueAt(id: QuoteId): number {
  const q = memCache[id];
  const miss = misses.get(id);
  if (miss && !q) return miss.at + missDelay(miss.count);
  const fresh = q ? q.ts + refreshMs(id) : 0;
  return miss ? Math.max(fresh, miss.at + missDelay(miss.count)) : fresh;
}

/* ─── Hooks ──────────────────────────────────────────────────────────── */

const serverSnapshot = () => '';

/**
 * Subscribe to live quotes for a set of ids.
 * Returns the latest known quotes (instantly from cache on first render) and
 * the ids the source did not know (`missed`).
 */
export function useQuotes(ids: readonly QuoteId[]): {
  quotes: CacheShape;
  refresh: () => void;
  /** Ids the source came back empty for (and nothing is cached). */
  missed: QuoteId[];
  /** @deprecated Always false — a loading flag redrew every subscriber twice per poll. */
  loading: boolean;
} {
  // Stable serialization so an id list with same contents doesn't re-trigger.
  const key = [...ids].sort().join('|');
  const idsRef = useRef(ids);
  idsRef.current = ids;

  const snapshot = useSyncExternalStore(
    subscribe,
    () => `c${key ? key.split('|').map((id) => versions.get(id as QuoteId) ?? 0) : ''}`,
    serverSnapshot,
  );

  // Initial + visibility-aware polling
  useEffect(() => {
    if (!key) return;

    let stopped = false;
    let timer: number | null = null;

    const tick = async () => {
      if (stopped) return;
      // Hidden: wait for the tab to come back.
      if (typeof document !== 'undefined' && document.hidden) return;
      const now = Date.now();
      const due = idsRef.current.filter((id) => dueAt(id) <= now);
      if (due.length > 0) await fetchQuotes(due);
      if (stopped) return;
      // Next check at the soonest upcoming refresh, between 5 s and a minute away.
      const at = Date.now();
      const next = idsRef.current.reduce(
        (m, id) => Math.min(m, Math.max(5000, dueAt(id) - at)),
        60_000,
      );
      timer = window.setTimeout(tick, next);
    };

    tick();

    const onVis = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        if (timer) {
          window.clearTimeout(timer);
          timer = null;
        }
        tick();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVis);
    }

    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVis);
      }
    };
  }, [key]);

  // Rebuilt only when one of these ids changed (the snapshot), not on every render.
  const { quotes, missed } = useMemo(() => {
    const quotes = {} as CacheShape;
    const missed: QuoteId[] = [];
    // The server render has no cache: hydrate with nothing, then fill in.
    if (snapshot && key) {
      for (const id of key.split('|') as QuoteId[]) {
        const q = memCache[id];
        if (q) quotes[id] = q;
        else if (misses.has(id)) missed.push(id);
      }
    }
    return { quotes, missed };
  }, [key, snapshot]);

  const refresh = () => {
    void fetchQuotes([...idsRef.current]);
  };

  return { quotes, refresh, missed, loading: false };
}

/**
 * Quotes for a set of holdings, with the FX rates they need — and only those.
 * The rate a holding's quote needs is known for sure once the quote says what
 * currency it trades in, so the id list is re-read from the cache on every
 * redraw (and a redraw comes with every quote that changed).
 */
export function useHoldingQuotes(holdings: readonly Investment[]) {
  return useQuotes(quoteIdsFor(holdings));
}

/* ─── Helpers ─────────────────────────────────────────────────────────── */

export type Currency = 'KRW' | 'USD' | 'JPY' | 'USDT' | 'EUR' | 'CNY' | 'HKD';

/** The Yahoo FX id that converts `currency` to won (USDT and the like read as USD); null for KRW. */
export function fxIdOf(currency: string | undefined): QuoteId | null {
  if (!currency) return null;
  const c = currency.toUpperCase();
  if (c === 'KRW') return null;
  const base = c === 'USDT' || c === 'USDC' || c === 'BUSD' ? 'USD' : c;
  return `yahoo:${base}KRW=X` as QuoteId;
}

/**
 * The quote ids a set of holdings needs: each live holding's own quote and the
 * rate of the currency it trades in (from its cached quote, else its product
 * currency), plus the rate of each cost currency in use. No rate for a
 * currency nobody holds.
 */
export function quoteIdsFor(
  holdings: readonly Investment[],
  cache: Partial<CacheShape> = memCache,
): QuoteId[] {
  const ids = new Set<QuoteId>();
  const fx = (c: string | undefined) => {
    const id = fxIdOf(c);
    if (id) ids.add(id);
  };
  for (const i of holdings) {
    if (i.autoQuote && i.quoteId) {
      const id = i.quoteId as QuoteId;
      ids.add(id);
      fx(cache[id]?.currency ?? i.currency);
    }
    if ((i.shares ?? 0) > 0 && (i.avgPrice ?? 0) > 0) fx(i.currency);
  }
  return [...ids];
}

/** Newest fetch time among `ids` (0 when none is cached) — for a "N분 전" label. */
export function latestQuoteTs(ids: readonly QuoteId[]): number {
  return ids.reduce((m, id) => Math.max(m, memCache[id]?.ts ?? 0), 0);
}

/**
 * Heuristically build a QuoteId from a user-typed ticker + kind + currency.
 * Routes to the most authoritative source for that combination.
 *
 *   crypto + USDT → Binance USDT pair (real-time, deepest liquidity)
 *   crypto + KRW  → Upbit (KRW direct, Korean market)
 *   stock  + KRW  → Yahoo with .KS suffix (KOSPI; the server falls back to .KQ)
 *   stock  + JPY  → Yahoo with .T suffix (Tokyo)
 *   stock  + USD  → Yahoo (NYSE/Nasdaq)
 *   stock  + HKD  → Yahoo with .HK suffix
 */
export function tickerToQuoteId(
  ticker: string,
  kind: 'stock' | 'fund' | 'crypto' | 'other',
  currency?: Currency,
): QuoteId | null {
  const t = ticker.trim().toUpperCase();
  if (!t) return null;

  if (kind === 'crypto') {
    if (currency === 'KRW') return `upbit:${t}` as QuoteId;
    // Default crypto: USDT pair on Binance
    return `binance:${t}USDT` as QuoteId;
  }

  if (kind === 'stock') {
    // If user already typed a Yahoo-suffixed symbol, respect it
    if (/\.(KS|KQ|T|HK|L|TO|SS|SZ)$/i.test(t)) return `yahoo:${t}` as QuoteId;
    // 6-digit numeric → KOSPI by default; /api/quotes retries KOSDAQ (.KQ) under the same id
    if (/^\d{6}$/.test(t)) return `yahoo:${t}.KS` as QuoteId;
    // 4-digit numeric + JPY → Tokyo
    if (/^\d{4}$/.test(t) && currency === 'JPY') return `yahoo:${t}.T` as QuoteId;
    if (/^\d{4,5}$/.test(t) && currency === 'HKD') return `yahoo:${t}.HK` as QuoteId;
    // Letters → US (NYSE/Nasdaq)
    if (/^[A-Z][A-Z0-9.-]{0,9}$/.test(t)) return `yahoo:${t}` as QuoteId;
  }
  return null;
}

/** Default currency for a freshly-created investment of given kind. */
export function defaultCurrencyForKind(kind: 'stock' | 'fund' | 'crypto' | 'other'): Currency {
  if (kind === 'crypto') return 'USDT';
  if (kind === 'stock') return 'KRW'; // user changes this if they buy US/JP
  return 'KRW';
}

/**
 * Convert a price in any currency to KRW using the FX cache.
 * @deprecated Returns the price unconverted when the rate is unknown — a
 * foreign price read as won. Use fxRateToKRW and show '환율 대기' instead.
 */
export function toKRW(price: number, currency: string): number {
  const rate = fxRateToKRW(currency);
  return rate !== null ? price * rate : price;
}

/** Get the live FX rate (1 unit of `currency` = N KRW). */
export function fxRateToKRW(currency: string): number | null {
  const id = fxIdOf(currency);
  if (!id) return 1;
  return memCache[id]?.price ?? null;
}

/**
 * Standard FX symbols.
 * @deprecated Subscribe through quoteIdsFor / useHoldingQuotes — only the
 * currencies actually held.
 */
export const FX_IDS: QuoteId[] = [
  'yahoo:USDKRW=X',
  'yahoo:JPYKRW=X',
  'yahoo:EURKRW=X',
  'yahoo:CNYKRW=X',
  'yahoo:HKDKRW=X',
];
