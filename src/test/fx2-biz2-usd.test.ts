import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, RecurringItem } from '@/lib/types';

// What the stores and the quote cache hold for each test.
const h = vi.hoisted(() => ({
  live: null as number | null,
  fallback: null as number | null,
  subscribed: [] as string[][],
  recurring: [] as unknown[],
  accounts: [] as unknown[],
}));

vi.mock('@/lib/quotes', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/quotes')>();
  const usd = real.fxIdOf('USD') as string;
  return {
    ...real,
    useQuotes: (ids: readonly string[]) => {
      h.subscribed.push([...ids]);
      const quotes = h.live !== null && ids.includes(usd) ? { [usd]: { price: h.live } } : {};
      return { quotes, refresh: () => {}, missed: [], loading: false };
    },
    fxRateToKRW: (currency: string) => (currency === 'USD' ? h.fallback : 1),
  };
});
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) =>
    createElement('a', { href }, children),
}));
vi.mock('@/components/ModeProvider', () => ({
  useMode: () => ({ mode: 'business', setMode: () => {} }),
}));
vi.mock('@/lib/recurring', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/recurring')>()),
  useRecurring: () => ({ items: h.recurring, ready: true }),
  useAllRecurring: () => ({ items: h.recurring, ready: true }),
}));
vi.mock('@/lib/loans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/loans')>()),
  useLoans: () => ({ items: [], ready: true }),
}));
vi.mock('@/lib/accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/accounts')>()),
  useAllAccounts: () => ({ accounts: h.accounts, ready: true }),
}));
vi.mock('@/lib/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/storage')>()),
  useAllTransactions: () => ({ tx: [], ready: true }),
}));
vi.mock('@/lib/employees', () => ({ useEmployees: () => ({ items: [], ready: true }) }));
vi.mock('@/lib/principles', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/principles')>()),
  usePrinciples: () => ({ value: { bizBuffer: 3_700_000 } }),
}));
vi.mock('@/lib/taxpayer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/taxpayer')>()),
  useTaxpayerType: () => ({ value: 'general' }),
}));
vi.mock('@/lib/business-profile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/business-profile')>()),
  useBusinessProfile: () => ({
    value: { autoPayroll: false, payrollDay: 25, socialInsuranceRate: 10 },
  }),
}));

const { fxIdOf } = await import('@/lib/quotes');
const USD = fxIdOf('USD') as string;

// A $20 business 정기결제 charged tomorrow (amount: the last won estimate).
const gpt = (): RecurringItem => ({
  id: 'gpt',
  name: 'ChatGPT',
  emoji: '',
  amount: 28_000,
  usd: 20,
  day: new Date(Date.now() + 86_400_000).getDate(),
  cat: 'biz_cloud',
  scope: 'business',
});

const bank: Account = {
  id: 'ibk',
  name: '기업은행',
  bank: '',
  type: 'bank',
  balance: 10_000_000,
  color: '#000',
  scope: 'business',
  main: true,
};

beforeEach(() => {
  h.live = null;
  h.fallback = null;
  h.subscribed = [];
  h.recurring = [];
  h.accounts = [];
});

describe('B7: dollar 정기결제 at the subscribed USD rate', () => {
  it('useUsdKrw subscribes to USD only while watching; the live rate wins', async () => {
    const { useUsdKrw } = await import('@/components/UpcomingRecurring');
    const Probe = ({ watch }: { watch: boolean }) =>
      createElement('i', null, String(useUsdKrw(watch)));
    const read = (watch: boolean) => renderToStaticMarkup(createElement(Probe, { watch }));

    h.live = 1_500;
    h.fallback = 1_390;
    expect(read(true)).toBe('<i>1500</i>');
    expect(h.subscribed.at(-1)).toEqual([USD]);
    // No live quote yet: the cached rate.
    h.live = null;
    expect(read(true)).toBe('<i>1390</i>');
    // Not watching: nothing fetched, no rate.
    expect(read(false)).toBe('<i>null</i>');
    expect(h.subscribed.at(-1)).toEqual([]);
  });

  it('곧 빠져나갈 돈 prices a dollar 정기결제 at that rate', async () => {
    const { default: UpcomingRecurring } = await import('@/components/UpcomingRecurring');
    h.recurring = [gpt()];
    h.live = 1_500;
    h.fallback = 1_390;
    const html = renderToStaticMarkup(createElement(UpcomingRecurring));
    expect(h.subscribed.at(-1)).toEqual([USD]);
    expect(html).toContain('ChatGPT');
    expect(html).toContain('30,000');
    expect(html).not.toContain('28,000');
    expect(html).not.toContain('27,800');
  });

  it('the business cash forecast takes it out at that rate too', async () => {
    const { useBusinessForecast } = await import('@/components/BusinessHome');
    h.recurring = [gpt()];
    h.accounts = [bank];
    h.live = 1_500;
    const Probe = () =>
      createElement(
        'i',
        null,
        useBusinessForecast()
          .forecast.events.filter((e) => e.id.startsWith('r-gpt-'))
          .map((e) => e.amount)
          .join(','),
      );
    const out = renderToStaticMarkup(createElement(Probe));
    expect(h.subscribed.at(-1)).toEqual([USD]);
    const amounts = out
      .replace(/<\/?i>/g, '')
      .split(',')
      .map(Number);
    expect(amounts.length).toBeGreaterThan(0);
    for (const a of amounts) expect(a).toBe(-30_000);
  });
});
