import { redirect } from 'next/navigation';

/** 부가세 lives on the 세금 screen now. */
export default function VatRedirect() {
  redirect('/business/tax?tab=vat');
}
