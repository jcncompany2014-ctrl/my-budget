import { redirect } from 'next/navigation';

/** 종합소득세 lives on the 세금 screen now. */
export default function IncomeTaxRedirect() {
  redirect('/business/tax?tab=income');
}
