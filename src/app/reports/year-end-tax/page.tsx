import { redirect } from 'next/navigation';

/**
 * 연말정산 is for wage earners; a 개인사업자 settles the year through
 * 종합소득세, so the old helper opens that tab of the 세금 screen — directly,
 * not through /business/income-tax (itself only a redirect now).
 */
export default function YearEndTaxRedirect() {
  redirect('/business/tax?tab=income');
}
