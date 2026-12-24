import { localDayKey } from '@/lib/dates';
import { selfName } from '@/lib/five-selves';
import { budgetLabel, type MoneyCheck, type MoneySnapshot, thinCapture } from '@/lib/money-check';

/**
 * The month's 돈 점검 as markdown, to paste into the vault (its open
 * questions: 자산 숫자 · 빌려준 돈 · 구독 · 가계부 기록). Amounts are rounded
 * to 만원. Nothing that identifies an account or a person goes in: no account
 * names or numbers, no names of the people money was lent to — only counts and
 * totals. Cancelled subscriptions are listed by their service names, with any
 * long digit runs taken out.
 */

const nf = new Intl.NumberFormat('ko-KR');

/** Won as 만원, rounded — '1억 2,000만원' from 1억 up. */
export function man(won: number): string {
  const v = Math.round(Math.abs(won) / 10_000);
  const sign = won < 0 && v > 0 ? '−' : '';
  if (v >= 10_000) {
    const eok = Math.floor(v / 10_000);
    const rest = v % 10_000;
    return `${sign}${nf.format(eok)}억${rest > 0 ? ` ${nf.format(rest)}만` : ''}원`;
  }
  return `${sign}${nf.format(v)}만원`;
}

const signedMan = (won: number) => (Math.round(won / 10_000) > 0 ? `+${man(won)}` : man(won));

/** A service name without anything that looks like an account or phone number. */
const clean = (name: string) =>
  name
    .replace(/\d[\d\s-]{3,}\d/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

type Meta = Pick<MoneyCheck, 'doneAt' | 'auto' | 'checked' | 'total' | 'review'>;

export function moneyCheckMarkdown(s: MoneySnapshot, meta: Meta | null = null): string {
  const [year, month] = s.ym.split('-').map(Number);
  const out: string[] = [`## ${year}년 ${month}월 돈 점검`];

  if (meta) {
    const day = meta.doneAt ? localDayKey(meta.doneAt) : '';
    // A 반기 점검 is kept on an automatic record too (withReview, autoCheckRecord).
    const review = meta.review ? ' · 반기 점검' : '';
    out.push(
      '',
      meta.auto
        ? `- 점검 안 함 (자동 기록 ${day})${review}`
        : `- 점검 ${day} · 잔액 확인 ${meta.checked}/${meta.total}${review}`,
    );
  }

  out.push('', '### 자산 숫자');
  const net = s.netWorth;
  out.push(
    `- 순자산 ${net.end !== null ? man(net.end) : '—'}${net.change !== null ? ` (한 달 ${signedMan(net.change)})` : ''}`,
    `- 바로 쓸 돈 ${man(s.spendable)}`,
    `- 비상금 ${s.emergency.months === null ? '—' : `${s.emergency.months.toFixed(1)}개월`}${s.emergency.estimated ? ' (추정)' : ''}`,
  );

  out.push('', '### 한 달');
  out.push(
    `- 들어온 돈 ${man(s.inflow)} (보수 포함)`,
    `- 쓴 돈 ${man(s.spent)}${thinCapture(s) ? ` (기록 ${s.days.logged}/${s.days.of}일, 실제보다 적을 수 있음)` : ''}`,
    `- 저축 ${man(s.saving)}`,
  );

  if (s.budgets.length > 0) {
    out.push('', '### 예산');
    for (const b of s.budgets) {
      const over = b.used - b.limit;
      out.push(
        `- ${budgetLabel(b.cat)} ${man(b.used)} / ${man(b.limit)}${over > 0 ? ` (초과 ${man(over)})` : ''}`,
      );
    }
  }

  out.push('', '### 빌려준 돈');
  out.push(
    `- ${s.lent.count}건 · ${man(s.lent.total)}`,
    `- 사업이 갚을 돈 ${man(s.owed.total)} (대납 ${man(s.owed.reimburse)} · 대여금 ${man(s.owed.loans)})`,
  );

  out.push('', '### 구독');
  const names = s.subs.cancelled.map(clean).filter(Boolean);
  out.push(
    `- 월 ${man(s.subs.monthly)} · 연 ${man(s.subs.monthly * 12)} (${s.subs.count}개)`,
    `- 해지한 것: ${names.length > 0 ? names.join(', ') : s.subs.cancelled.length > 0 ? `${s.subs.cancelled.length}개` : '없음'}`,
  );

  out.push('', '### 가계부');
  out.push(`- 자동 기록 ${s.notif}건 (전체 ${s.rows}건)`, `- 대납 정산 ${s.settled}건`);
  if (s.pledge > 0) out.push(`- 다짐 ${s.pledge}건`);

  if (s.selves.length > 0) {
    out.push('', '### 자아별');
    for (const x of s.selves) out.push(`- ${selfName(x.id)} ${man(x.amount)}`);
  }

  return `${out.join('\n')}\n`;
}
