import { redirect } from 'next/navigation';

/**
 * 사업장 is switched off — a restaurant feature. The stored locations and the
 * rows' `location` field are kept (and still travel in backups); nothing is
 * deleted.
 */
export default function LocationsRedirect() {
  redirect('/settings');
}
