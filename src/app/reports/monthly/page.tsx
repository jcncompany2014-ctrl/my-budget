import { redirect } from 'next/navigation';

/**
 * The month report is part of 월말 결산 now — its CSV and print buttons moved
 * there. A month given as ?ym=YYYY-MM is kept; without one the 결산 opens on
 * this month by the device's own clock (the server's may be a day off).
 */
export default async function MonthlyReportRedirect({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { ym } = await searchParams;
  const valid = typeof ym === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(ym);
  redirect(valid ? `/reports/closing?ym=${ym}` : '/reports/closing');
}
