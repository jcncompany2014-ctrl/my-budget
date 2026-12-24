import { redirect } from 'next/navigation';

/** 일일 마감 is switched off — a restaurant feature. */
export default function DailyCloseRedirect() {
  redirect('/business/pnl');
}
