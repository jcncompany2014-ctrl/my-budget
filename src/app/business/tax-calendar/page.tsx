import { redirect } from 'next/navigation';

/** 세무 일정 lives on the 세금 screen now. */
export default function TaxCalendarRedirect() {
  redirect('/business/tax?tab=calendar');
}
