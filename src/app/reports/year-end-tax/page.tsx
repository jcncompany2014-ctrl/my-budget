import { redirect } from 'next/navigation';

/**
 * 연말정산 is for wage earners; a 개인사업자 settles the year through
 * 종합소득세, so the old helper opens that screen instead.
 */
export default function YearEndTaxRedirect() {
  redirect('/business/income-tax');
}
