import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Account, Loan, Transaction } from '@/lib/types';

/*
 * /reimburse as it first renders: the 대표 차입금 is shown, counted and offered
 * for 대여금 돌려받기 even with no 사업자 대여금 account, and its 만기 has a year.
 */

const data = vi.hoisted(() => ({
  tx: [] as Transaction[],
  accounts: [] as Account[],
  loans: [] as Loan[],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ back: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children?: ReactNode }) =>
    createElement('a', { href, ...rest }, children),
}));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: () => {} }) }));
vi.mock('@/lib/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/storage')>()),
  useAllTransactions: () => ({ tx: data.tx, ready: true }),
}));
vi.mock('@/lib/accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/accounts')>()),
  useAllAccounts: () => ({ accounts: data.accounts, ready: true }),
}));
vi.mock('@/lib/loans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/loans')>()),
  useLoans: () => ({ items: data.loans, ready: true }),
}));
vi.mock('@/lib/recurring', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/recurring')>()),
  useAllRecurring: () => ({ items: [], ready: true }),
}));

const acc = (over: Partial<Account> & Pick<Account, 'id' | 'scope'>): Account => ({
  name: over.id,
  bank: '',
  type: 'bank',
  balance: 0,
  color: '#000',
  ...over,
});
const kb = acc({ id: 'kb', scope: 'personal', name: '주거래', balance: 1_000_000, main: true });
const biz = acc({ id: 'biz', scope: 'business', name: '사업통장', balance: 5_000_000, main: true });
const ownerLoan: Loan = {
  id: 'loan-owner',
  name: '대표 차입금',
  emoji: '',
  scope: 'business',
  lender: '대표',
  principal: 3_000_000,
  remaining: 3_000_000,
  rate: 0,
  termMonths: 12,
  startDate: '2026-07-01',
  dueDate: '2027-06-30',
  color: '#000',
};

async function render() {
  const { default: Page } = await import('@/app/reimburse/page');
  return renderToStaticMarkup(createElement(Page));
}

describe('/reimburse — the 대표 차입금', () => {
  it('with no 사업자 대여금 account: counted, shown with its 만기 year, and offered for 돌려받기', async () => {
    data.accounts = [kb, biz];
    data.loans = [ownerLoan];
    const html = await render();
    expect(html).toContain('3,000,000원');
    expect(html).toMatch(/>대여금<\/p><p[^>]*>3,000,000원</);
    expect(html).toContain('만기 2027/06/30');
    expect(html).toContain('대여금 돌려받기');
  });

  it('beside a 사업자 대여금, the loan line carries the year too', async () => {
    const lent = acc({
      id: 'lent',
      scope: 'personal',
      type: 'receivable',
      name: '사업자 대여금',
      balance: 2_000_000,
    });
    data.accounts = [kb, lent, biz];
    data.loans = [ownerLoan];
    const html = await render();
    expect(html).toContain('2,000,000원');
    expect(html).toContain('대표 차입금 남은 300만 · 만기 2027/06/30');
  });

  it('a 사업자 대여금 paid off keeps the loan out of the count — one sum, never both', async () => {
    const lent = acc({ id: 'lent', scope: 'personal', type: 'receivable', name: '사업자 대여금' });
    data.accounts = [kb, lent, biz];
    data.loans = [ownerLoan];
    const html = await render();
    expect(html).not.toContain('대여금 돌려받기');
    expect(html).toMatch(/>대여금<\/p><p[^>]*>0원</);
  });
});
