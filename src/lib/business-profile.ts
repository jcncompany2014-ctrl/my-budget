'use client';

import { KEYS } from '@/lib/storage-keys';
import { createValueStore, readStorageValue } from '@/lib/store-factory';

const KEY = KEYS.businessProfile;

export type BusinessProfile = {
  /** 상호명 */
  companyName: string;
  /** 사업자등록번호 */
  registrationNumber: string;
  /** 대표자 이름 */
  ownerName: string;
  /** 업종 */
  industry: string;
  /**
   * @deprecated Kept so stored profiles stay valid. 과세 유형 lives in
   * lib/taxpayer.ts and nothing reads this field.
   */
  taxClass: 'general' | 'simplified' | 'taxFree';
  /** 카드 매출 수수료율 (%) */
  cardFeeRate: number;
  /** 배달앱 수수료율 (%) */
  deliveryFeeRate: number;
  /** 4대보험 비율 (%, 사업주 부담분 추정) */
  socialInsuranceRate: number;
  /** 매월 자동 인건비 거래 발생 */
  autoPayroll: boolean;
  /** 인건비 자동 발생일 (1~31) */
  payrollDay: number;
  /**
   * Paydays at or before this instant (ISO) are settled. Stamped the first time
   * the generator runs with auto payroll on; dropped when it is switched off.
   */
  payrollPostedThrough?: string;
  /**
   * 부가세 예정고지로 이미 낸 돈, per 과세기간 key ('2026-2' — see lib/vat.ts).
   * Subtracted from that period's return.
   */
  vatPrepaid?: Record<string, number>;
  /** 카드매출 세액공제 is taken off the 부가세 (소비자 상대 업종 only — see lib/vat.ts). */
  vatCardCredit?: boolean;
};

const DEFAULT: BusinessProfile = {
  companyName: '',
  registrationNumber: '',
  ownerName: '',
  industry: '',
  taxClass: 'general',
  cardFeeRate: 2.5,
  deliveryFeeRate: 13,
  socialInsuranceRate: 10,
  autoPayroll: false,
  payrollDay: 25,
};

export const useBusinessProfile = createValueStore<BusinessProfile>(KEY, DEFAULT);

/** Current profile for non-React callers. */
export function readBusinessProfile(): BusinessProfile {
  return { ...DEFAULT, ...readStorageValue<Partial<BusinessProfile>>(KEY, {}) };
}

/** Sales that come in through card / PG billing and pay the card fee (정기구독 too). */
export const CARD_FEE_CATS: ReadonlySet<string> = new Set(['biz_sales_card', 'biz_sales_sub']);

/** The card fee taken from a sale of `gross` won (0 for sales that pay none). */
export function cardFeeOf(
  profile: Pick<BusinessProfile, 'cardFeeRate'>,
  cat: string,
  gross: number,
): number {
  const rate = Number(profile.cardFeeRate);
  if (!CARD_FEE_CATS.has(cat) || !Number.isFinite(rate) || rate <= 0) return 0;
  return Math.round((Math.abs(gross) * rate) / 100);
}

/** 4대보험 사업주 부담 (%): the profile's rate, 10 when it is not set. */
export function socialInsuranceRateOf(profile: Pick<BusinessProfile, 'socialInsuranceRate'>) {
  const rate = Number(profile.socialInsuranceRate ?? 10);
  return Number.isFinite(rate) ? rate : 10;
}

/** What one employee costs a month — base pay plus 4대보험, as the 인건비 auto-post takes it. */
export function payrollCostOf(
  profile: Pick<BusinessProfile, 'socialInsuranceRate'>,
  baseSalary: number,
): number {
  return Math.round(baseSalary * (1 + socialInsuranceRateOf(profile) / 100));
}

/** 예정고지 납부액 recorded for a 과세기간 (0 when none). */
export function vatPrepaidFor(profile: Pick<BusinessProfile, 'vatPrepaid'>, key: string): number {
  const v = profile.vatPrepaid?.[key];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
}
