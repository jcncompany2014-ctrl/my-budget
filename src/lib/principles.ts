'use client';

import { KEYS } from '@/lib/storage-keys';
import { createValueStore, readStorageValue } from '@/lib/store-factory';

/**
 * The user's own money rules (돈의 골격), as settings the app measures against.
 * Prefilled from what they wrote down: 비상금 3개월부터 6개월, 투자 계좌 1,000만,
 * 큰 지출은 24시간 + 대안 2개, 보험·세금·고정비 점검 연 2회, 사업 여유비 370만.
 * They are editable on their own — rebuilding a framework never touches the ledger.
 */
export type Principles = {
  /** 비상금: months of personal spending held as spendable cash — first floor, then target. */
  emergency: { floor: number; target: number };
  /** 투자 계좌 목표 (won). */
  investTarget: number;
  /** 개인 지출 상한 (won a month); 0 = none. */
  spendCap: number;
  /** 큰 지출 룰: amounts at or above which a purchase is held for 24 hours. */
  bigSpend: { personal: number; business: number };
  /** Months (1–12) of the twice-a-year 보험·세금·고정비 점검. */
  reviewMonths: number[];
  /** 사업 여유비: business cash always kept on hand (won). */
  bizBuffer: number;
  /** 최소 인건비: what the owner takes from the business a month (won); 0 = not set. */
  minSalary: number;
  /** Day of the month the 돈 점검 is due (1–28). */
  checkDay: number;
};

export const DEFAULT_PRINCIPLES: Principles = {
  emergency: { floor: 3, target: 6 },
  investTarget: 10_000_000,
  spendCap: 0,
  bigSpend: { personal: 300_000, business: 1_000_000 },
  reviewMonths: [6, 12],
  bizBuffer: 3_700_000,
  minSalary: 0,
  checkDay: 1,
};

const num = (v: unknown, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

/** Stored principles over the defaults — a field missing or malformed falls back to its default. */
export function normalizePrinciples(data: unknown): Principles {
  const d = DEFAULT_PRINCIPLES;
  const o = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const em = (o.emergency ?? {}) as Record<string, unknown>;
  const big = (o.bigSpend ?? {}) as Record<string, unknown>;
  const floor = num(em.floor, d.emergency.floor, 0, 36);
  const months = Array.isArray(o.reviewMonths)
    ? [
        ...new Set(
          (o.reviewMonths as unknown[]).filter(
            (m): m is number => typeof m === 'number' && m >= 1 && m <= 12,
          ),
        ),
      ].sort((a, b) => a - b)
    : d.reviewMonths;
  return {
    emergency: { floor, target: Math.max(floor, num(em.target, d.emergency.target, 0, 36)) },
    investTarget: num(o.investTarget, d.investTarget),
    spendCap: num(o.spendCap, d.spendCap),
    bigSpend: {
      personal: num(big.personal, d.bigSpend.personal),
      business: num(big.business, d.bigSpend.business),
    },
    reviewMonths: months.length > 0 ? months : d.reviewMonths,
    bizBuffer: num(o.bizBuffer, d.bizBuffer),
    minSalary: num(o.minSalary, d.minSalary),
    checkDay: Math.round(num(o.checkDay, d.checkDay, 1, 28)),
  };
}

export const usePrinciples = createValueStore<Principles>(KEYS.principles, DEFAULT_PRINCIPLES, {
  validate: (data) => normalizePrinciples(data),
});

/** Current principles for non-React callers. */
export function readPrinciples(): Principles {
  return normalizePrinciples(readStorageValue<unknown>(KEYS.principles, null));
}

const man = (won: number) =>
  won >= 10_000 ? `${Math.round(won / 10_000).toLocaleString('ko-KR')}만원` : `${won}원`;

/**
 * The rules as markdown — to paste into the vault (the 2027 만다라트 '돈' 바닥
 * is still empty). Amounts only; no account names or numbers.
 */
export function principlesMarkdown(p: Principles): string {
  const lines = [
    '## 돈의 골격',
    '',
    '- 개인·사업 자금 분리 — 사업이 갚을 돈은 정산 전까지 따로 본다',
    `- 비상금 ${p.emergency.floor}개월치부터 ${p.emergency.target}개월치까지 (바로 쓸 돈 ÷ 월 지출)`,
    `- 투자 계좌 ${man(p.investTarget)}`,
    '- 저축·투자는 자동이체로',
    p.spendCap > 0 ? `- 개인 지출 상한 월 ${man(p.spendCap)}` : null,
    '- 월 항목별 예산',
    `- 큰 지출 룰 — 개인 ${man(p.bigSpend.personal)} · 사업 ${man(p.bigSpend.business)} 이상은 먼저 적고 24시간 + 대안 2개`,
    `- 보험·세금·고정비 점검 연 2회 (${p.reviewMonths.map((m) => `${m}월`).join(' · ')})`,
    `- 사업 여유비 ${man(p.bizBuffer)} 상시 유지`,
    p.minSalary > 0
      ? `- 매출이 나기 전까지 최소 인건비 월 ${man(p.minSalary)}만 빼고 전부 재투자`
      : '- 매출이 나기 전까지 최소 인건비만 빼고 전부 재투자',
    `- 매달 ${p.checkDay}일 돈 점검 (잔액 확인 · 구독 · 빌려준 돈 · 보류)`,
  ];
  return lines.filter((l): l is string => l !== null).join('\n');
}
