import { describe, expect, it } from 'vitest';
import { isExpense, isIncome } from './format';
import {
  buildTransferLegs,
  findDepositAccount,
  newDepositAccount,
  TRANSFER_KIND_LABEL,
  transferKind,
} from './transfers';
import type { Account } from './types';

const personalBank: Account = {
  id: 'p-bank',
  name: '주거래',
  bank: '토스뱅크',
  type: 'bank',
  balance: 1_000_000,
  color: '#00B956',
  scope: 'personal',
};

const personalSavings: Account = {
  ...personalBank,
  id: 'p-savings',
  name: '저축',
};

const businessBank: Account = {
  id: 'b-bank',
  name: '사업통장',
  bank: '국민은행',
  type: 'bank',
  balance: 5_000_000,
  color: '#3182F6',
  scope: 'business',
};

describe('buildTransferLegs', () => {
  it('always emits exactly two legs sharing a transferPairId', () => {
    const legs = buildTransferLegs({
      fromAcc: personalBank,
      toAcc: personalSavings,
      amount: 100_000,
      date: '2026-04-30T09:00:00.000Z',
    });
    expect(legs).toHaveLength(2);
    expect(legs[0].transferPairId).toBeTruthy();
    expect(legs[0].transferPairId).toBe(legs[1].transferPairId);
  });

  it('signs the from leg negative and the to leg positive', () => {
    const legs = buildTransferLegs({
      fromAcc: personalBank,
      toAcc: personalSavings,
      amount: 100_000,
      date: '2026-04-30T09:00:00.000Z',
    });
    expect(legs[0].amount).toBe(-100_000);
    expect(legs[1].amount).toBe(100_000);
  });

  it('uses negative |amount| even when caller passes a negative number', () => {
    const legs = buildTransferLegs({
      fromAcc: personalBank,
      toAcc: personalSavings,
      amount: -100_000,
      date: '2026-04-30T09:00:00.000Z',
    });
    expect(legs[0].amount).toBe(-100_000);
    expect(legs[1].amount).toBe(100_000);
  });

  it('flags cross-mode when from and to scopes differ', () => {
    const legs = buildTransferLegs({
      fromAcc: businessBank,
      toAcc: personalBank,
      amount: 1_000_000,
      date: '2026-04-30T09:00:00.000Z',
    });
    expect(legs[0].transferCrossMode).toBe(true);
    expect(legs[1].transferCrossMode).toBe(true);
    // business → personal: from = biz_owner_draw, to = owner_pay
    expect(legs[0].cat).toBe('biz_owner_draw');
    expect(legs[1].cat).toBe('owner_pay');
  });

  it('uses plain transfer cats when both legs are same-scope', () => {
    const legs = buildTransferLegs({
      fromAcc: personalBank,
      toAcc: personalSavings,
      amount: 50_000,
      date: '2026-04-30T09:00:00.000Z',
    });
    expect(legs[0].transferCrossMode).toBe(false);
    expect(legs[0].cat).toBe('transfer');
    expect(legs[1].cat).toBe('transfer');
  });

  it('keeps the legs anchored to their respective accounts', () => {
    const legs = buildTransferLegs({
      fromAcc: personalBank,
      toAcc: personalSavings,
      amount: 100_000,
      date: '2026-04-30T09:00:00.000Z',
    });
    expect(legs[0].acc).toBe(personalBank.id);
    expect(legs[1].acc).toBe(personalSavings.id);
    expect(legs[0].transferTo).toBe(personalSavings.id);
    expect(legs[1].transferTo).toBe(personalBank.id);
  });
});

describe('what a business transfer means', () => {
  const deposit = newDepositAccount('dep');
  const date = '2026-12-09T03:00:00.000Z';

  it('names each kind of money between the owner and the business', () => {
    expect(transferKind(personalBank, businessBank)).toBe('capital');
    expect(transferKind(businessBank, personalBank)).toBe('draw');
    expect(transferKind(businessBank, deposit)).toBe('deposit');
    expect(transferKind(deposit, businessBank)).toBe('deposit');
    expect(transferKind(personalBank, personalSavings)).toBe('plain');
    expect(TRANSFER_KIND_LABEL.capital).toBe('출자 (돌려받지 않음)');
    expect(TRANSFER_KIND_LABEL.draw).toBe('대표 보수·인출');
    expect(TRANSFER_KIND_LABEL.deposit).toBe('보증금');
  });

  it('출자: the business leg is 투자·출자금, the personal leg a plain transfer — neither is revenue', () => {
    const [out, into] = buildTransferLegs({
      fromAcc: personalBank,
      toAcc: businessBank,
      amount: 3_000_000,
      date,
      seq: 'c1',
    });
    expect(out).toMatchObject({ cat: 'transfer', scope: 'personal', merchant: '출자 → 사업통장' });
    expect(into).toMatchObject({
      cat: 'biz_capital',
      scope: 'business',
      merchant: '출자 ← 주거래',
    });
    expect([out, into].some((t) => isIncome(t) || isExpense(t))).toBe(false);
    expect(out.id).toBe('tn-c1-a');
    expect(into.transferPairId).toBe('xfer-c1');
  });

  it('대표 보수·인출 keeps its categories', () => {
    const [out, into] = buildTransferLegs({
      fromAcc: businessBank,
      toAcc: personalBank,
      amount: 500_000,
      date,
    });
    expect(out).toMatchObject({ cat: 'biz_owner_draw', merchant: '대표 인출 → 주거래' });
    expect(into).toMatchObject({ cat: 'owner_pay', merchant: '대표 보수 ← 사업통장' });
  });

  it('보증금: the cash side is 보증금 (outside 영업이익), the deposit account side a plain transfer', () => {
    const [out, into] = buildTransferLegs({
      fromAcc: businessBank,
      toAcc: deposit,
      amount: 10_000_000,
      date,
    });
    expect(out).toMatchObject({ cat: 'biz_deposit', acc: 'b-bank', amount: -10_000_000 });
    expect(into).toMatchObject({ cat: 'biz_transfer', acc: 'dep', amount: 10_000_000 });
    expect(isExpense(out)).toBe(false);
    // Coming back at the end of the lease: the cash side again.
    const [back, home] = buildTransferLegs({
      fromAcc: deposit,
      toAcc: businessBank,
      amount: 10_000_000,
      date,
    });
    expect(back.cat).toBe('biz_transfer');
    expect(home).toMatchObject({ cat: 'biz_deposit', acc: 'b-bank', amount: 10_000_000 });
  });

  it('the deposit account is made once and found again by name', () => {
    expect(findDepositAccount([businessBank])).toBeUndefined();
    expect(findDepositAccount([businessBank, deposit])?.id).toBe('dep');
    expect(deposit).toMatchObject({
      name: '임차보증금',
      type: 'receivable',
      scope: 'business',
      balance: 0,
    });
  });
});
