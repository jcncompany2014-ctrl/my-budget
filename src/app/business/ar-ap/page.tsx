import { redirect } from 'next/navigation';

/**
 * 외상 (받을 / 줄 돈) is switched off — a restaurant feature. Rows keep their
 * `outstanding` flag; nothing is deleted.
 */
export default function ArApRedirect() {
  redirect('/business/pnl');
}
