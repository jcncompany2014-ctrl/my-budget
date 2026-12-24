import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildOwnerLoanRepayment,
  overdrawMessage,
  ownerLoanDebt,
  ownerLoanReceivable,
  ownerRepaymentId,
  ownerRepaymentProblem,
} from '@/lib/owner-ledger';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Loan, Scope, Transaction } from '@/lib/types';

const acc = (over: Partial<Account> & { id: string; scope: Scope }): Account => ({
  name: over.id,
  bank: '',
  type: 'bank',
  balance: 0,
  color: '#000',
  ...over,
});

const lent = acc({
  id: 'lent',
  scope: 'personal',
  type: 'receivable',
  name: '사업자 대여금',
  balance: 3_150_000,
});
const friend = acc({
  id: 'friend',
  scope: 'personal',
  type: 'receivable',
  name: '친구',
  balance: 5_000_000,
});
const kb = acc({ id: 'kb', scope: 'personal', name: '국민', balance: 1_000_000 });
const ibk = acc({ id: 'ibk', scope: 'business', name: '기업은행', balance: 5_000_000 });
const loan: Loan = {
  id: 'loan-owner',
  name: '대표 차입금',
  emoji: '',
  scope: 'business',
  lender: '대표',
  principal: 3_150_000,
  remaining: 3_150_000,
  rate: 0,
  termMonths: 12,
  startDate: '2026-10-01',
  dueDate: '2026-12-31',
  color: '#000',
};
const bankLoan: Loan = {
  ...loan,
  id: 'loan-nh',
  name: 'NH 사업자대출',
  lender: 'NH',
  remaining: 40_000_000,
};

describe('owner loan', () => {
  it('finds both sides of the loan', () => {
    expect(ownerLoanReceivable([friend, lent, kb])?.id).toBe('lent');
    expect(ownerLoanReceivable([friend, { ...lent, balance: 0 }])).toBeUndefined();
    expect(ownerLoanDebt([bankLoan, loan])?.id).toBe('loan-owner');
    expect(ownerLoanDebt([bankLoan])).toBeUndefined();
  });

  it('a repayment is a personal transfer pair plus a business 원금 row tx-effects can match', () => {
    const rows = buildOwnerLoanRepayment({
      amount: 1_000_000,
      receivable: lent,
      personal: kb,
      business: ibk,
      loan,
      date: '2026-12-20T03:00:00.000Z',
      seq: 'r1',
    });
    expect(rows).toHaveLength(3);
    const [out, into, biz] = rows;
    expect(out).toMatchObject({
      acc: 'lent',
      amount: -1_000_000,
      cat: 'transfer',
      scope: 'personal',
    });
    expect(into).toMatchObject({
      acc: 'kb',
      amount: 1_000_000,
      cat: 'transfer',
      scope: 'personal',
    });
    expect(out.transferPairId).toBe(into.transferPairId);
    expect(biz).toMatchObject({
      id: ownerRepaymentId('r1', 'loan-owner'),
      acc: 'ibk',
      amount: -1_000_000,
      cat: 'biz_loan_principal',
      merchant: '대표 차입금 상환',
      scope: 'business',
    });
    expect(biz.transferPairId).toBeUndefined();
    // The id rule tx-effects' movePrincipal matches on.
    expect(biz.id.startsWith('loan-') && biz.id.endsWith(`-${loan.id}`)).toBe(true);
  });

  it('says why a repayment cannot be recorded', () => {
    const base = { receivable: lent, loan, business: ibk, personal: kb };
    expect(ownerRepaymentProblem({ ...base, amount: 1_000_000 })).toBeNull();
    expect(ownerRepaymentProblem({ ...base, amount: 4_000_000 })).toBe('대여금 315만보다 많아요');
    expect(
      ownerRepaymentProblem({
        ...base,
        amount: 3_000_000,
        loan: { ...loan, remaining: 2_000_000 },
      }),
    ).toBe('대표 차입금 남은 200만보다 많아요');
    // The money has already moved: a business balance the app has behind is said, not a block.
    expect(
      ownerRepaymentProblem({
        ...base,
        amount: 3_000_000,
        business: { ...ibk, balance: 1_700_000 },
      }),
    ).toBeNull();
    expect(overdrawMessage({ ...ibk, balance: 1_700_000 }, 3_000_000)).toBe(
      '정산 후 기업은행 잔액 −130만',
    );
    expect(ownerRepaymentProblem({ ...base, loan: undefined, amount: 1 })).toBe(
      '사업 쪽 대표 차입금 미등록',
    );
    expect(overdrawMessage(ibk, 5_000_000)).toBeNull();
  });
});

const put = (key: string, value: unknown) =>
  window.localStorage.setItem(key, JSON.stringify(value));
const get = <T>(key: string): T => JSON.parse(window.localStorage.getItem(key) ?? 'null') as T;

describe('대여금 돌려받기, recorded', () => {
  beforeEach(() => vi.resetModules());

  it('moves both ledgers, keeps both net worths, lowers the owner loan — and undo puts it all back', async () => {
    put(KEYS.accounts, [lent, kb, ibk]);
    put(KEYS.loans, [loan, bankLoan]);
    const old: Transaction = {
      id: 'old',
      date: '2026-11-01T03:00:00.000Z',
      amount: -10_000,
      cat: 'food',
      merchant: '식당',
      acc: 'kb',
      scope: 'personal',
    };
    put(KEYS.transactions, [old]);
    const { repayOwnerLoan } = await import('@/lib/use-reimburse');
    const { computeNetWorth } = await import('@/lib/net-worth');

    const net = (scope: Scope) =>
      computeNetWorth({
        accounts: get<Account[]>(KEYS.accounts).filter((a) => a.scope === scope),
        investments: [],
        loans: get<Loan[]>(KEYS.loans).filter((l) => l.scope === scope),
        creditLines: [],
        quotes: {},
      }).net;
    const before = { personal: net('personal'), business: net('business') };
    const balance = (id: string) => get<Account[]>(KEYS.accounts).find((a) => a.id === id)?.balance;
    const remaining = (id: string) => get<Loan[]>(KEYS.loans).find((l) => l.id === id)?.remaining;

    const done = repayOwnerLoan({
      amount: 1_000_000,
      receivable: lent,
      personal: kb,
      business: ibk,
      loan,
      date: '2026-12-20T03:00:00.000Z',
      seq: 'r2',
    });
    expect(done?.rows).toHaveLength(3);
    const rows = get<Transaction[]>(KEYS.transactions);
    expect(rows.filter((t) => t.scope === 'personal' && t.transferPairId)).toHaveLength(2);
    expect(rows.filter((t) => t.scope === 'business')).toHaveLength(1);
    expect(balance('lent')).toBe(2_150_000);
    expect(balance('kb')).toBe(2_000_000);
    expect(balance('ibk')).toBe(4_000_000);
    expect(remaining('loan-owner')).toBe(2_150_000);
    expect(remaining('loan-nh')).toBe(40_000_000);
    expect(net('personal')).toBe(before.personal);
    expect(net('business')).toBe(before.business);

    done?.undo();
    expect(get<Transaction[]>(KEYS.transactions).map((t) => t.id)).toEqual(['old']);
    expect(balance('lent')).toBe(3_150_000);
    expect(balance('kb')).toBe(1_000_000);
    expect(balance('ibk')).toBe(5_000_000);
    expect(remaining('loan-owner')).toBe(3_150_000);
  });
});
