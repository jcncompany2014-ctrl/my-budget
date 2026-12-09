'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import Money from '@/components/Money';
import { useToast } from '@/components/Toast';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Pill from '@/components/ui/Pill';
import { useBusinessProfile, vatPrepaidFor } from '@/lib/business-profile';
import { todayKey } from '@/lib/dates';
import { fmt } from '@/lib/format';
import { useAllTransactions } from '@/lib/storage';
import { TAXPAYER_LABEL, type TaxpayerType, useTaxpayerType } from '@/lib/taxpayer';
import {
  dDay,
  estimateVat,
  shiftVatPeriod,
  upcomingVatPeriod,
  type VatPeriod,
  vatByMonth,
} from '@/lib/vat';

const md = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;

const daysTo = (d: Date) => {
  const now = new Date();
  const a = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const b = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((b - a) / 86_400_000);
};

/** 부가세 for one 과세기간: signed estimate, 예정고지, 과세 유형. */
export default function VatPanel() {
  const toast = useToast();
  const { tx } = useAllTransactions();
  const { value: taxpayer, set: setTaxpayer } = useTaxpayerType();
  const { value: profile, set: setProfile } = useBusinessProfile();
  const [offset, setOffset] = useState(0);
  const [switching, setSwitching] = useState(false);
  const day = todayKey();

  // `day`: left open past a due date, the screen moves on to the next return.
  const period: VatPeriod = useMemo(
    () => shiftVatPeriod(upcomingVatPeriod(new Date(), taxpayer), offset),
    [taxpayer, offset, day],
  );
  const prepaid = vatPrepaidFor(profile, period.key);
  // 일반과세자 get a 예정고지 (4/25 · 10/25), 간이과세자 a 예정부과 (7/25).
  const noticeWord = taxpayer === 'simplified' ? '예정부과' : '예정고지';
  const est = useMemo(
    () => estimateVat(vatByMonth(tx), period, { taxpayer, prepaid }),
    [tx, period, taxpayer, prepaid],
  );

  const [prepaidText, setPrepaidText] = useState(prepaid ? String(prepaid) : '');
  useEffect(() => setPrepaidText(prepaid ? String(prepaid) : ''), [prepaid, period.key]);

  const savePrepaid = () => {
    const next = Math.max(0, Math.round(Number(prepaidText) || 0));
    if (next === prepaid) return;
    const before = profile.vatPrepaid ?? {};
    const map = { ...before };
    if (next > 0) map[period.key] = next;
    else delete map[period.key];
    setProfile({ ...profile, vatPrepaid: map });
    toast.show(`${period.short} ${noticeWord} ${fmt(next)}원`, {
      variant: 'success',
      action: {
        label: '되돌리기',
        onClick: () => setProfile({ ...profile, vatPrepaid: before }),
      },
    });
  };

  const other: TaxpayerType = taxpayer === 'general' ? 'simplified' : 'general';
  const refund = est.payable < 0;
  // What is left once the 부가세 recorded as paid is taken off.
  const left = est.payable > 0 ? Math.max(0, est.payable - est.paid) : est.payable;
  const settled = est.payable > 0 && left === 0;
  const days = daysTo(period.due);
  const first = period.from;
  const last = period.to;

  return (
    <>
      <section className="px-5 pb-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setOffset(offset - 1)}
            className="tap flex h-10 w-10 items-center justify-center rounded-full"
            style={{ background: 'var(--color-card)', color: 'var(--color-text-1)' }}
            aria-label="이전 기간"
          >
            <ChevronLeft size={20} strokeWidth={2.4} />
          </button>
          <div className="flex-1 text-center">
            <p style={{ color: 'var(--color-text-1)', fontSize: 15, fontWeight: 800 }}>
              {period.label}
            </p>
            <p
              className="tnum"
              style={{ color: 'var(--color-text-3)', fontSize: 11, fontWeight: 600, marginTop: 2 }}
            >
              {first.getMonth() + 1}.{first.getDate()}–{last.getMonth() + 1}.{last.getDate()} · 신고{' '}
              {md(period.due)}
              {days >= 0 ? ` (${dDay(days)})` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setOffset(offset + 1)}
            disabled={offset >= 1}
            className="tap flex h-10 w-10 items-center justify-center rounded-full disabled:opacity-30"
            style={{ background: 'var(--color-card)', color: 'var(--color-text-1)' }}
            aria-label="다음 기간"
          >
            <ChevronRight size={20} strokeWidth={2.4} />
          </button>
        </div>
      </section>

      <section className="px-5 pb-3">
        <div
          className="relative overflow-hidden rounded-2xl px-5 py-5"
          style={{
            background: refund
              ? 'linear-gradient(135deg, var(--color-primary-grad-from) 0%, var(--color-primary-grad-to) 100%)'
              : 'linear-gradient(135deg, #3B4451 0%, #1F2630 100%)',
            boxShadow: '0 4px 18px rgba(0,0,0,0.16)',
          }}
        >
          <div className="flex items-center justify-between">
            <p
              style={{
                color: 'rgba(255,255,255,0.9)',
                fontSize: 11,
                fontWeight: 800,
                letterSpacing: '0.04em',
              }}
            >
              {est.exempt
                ? refund
                  ? '납부 면제 · 예정부과 환급'
                  : '납부 면제'
                : refund
                  ? '환급 예상'
                  : settled
                    ? '납부 완료'
                    : '납부 예상'}
            </p>
            <span
              style={{
                padding: '3px 8px',
                borderRadius: 999,
                background: 'rgba(255,255,255,0.2)',
                color: '#fff',
                fontSize: 10,
                fontWeight: 800,
              }}
            >
              추정
            </span>
          </div>
          <p
            className="tnum mt-1.5 tracking-tight"
            style={{ color: '#fff', fontSize: 30, fontWeight: 900, letterSpacing: '-0.025em' }}
          >
            {fmt(Math.abs(settled ? est.payable : left))}원
          </p>
          <p
            className="tnum mt-1"
            style={{ color: 'rgba(255,255,255,0.85)', fontSize: 11, fontWeight: 600 }}
          >
            매출세액 {fmt(est.output)} · 매입세액 {fmt(est.input)}
            {est.deemed > 0 ? ` · 의제매입 ${fmt(est.deemed)}` : ''}
            {est.prepaid > 0 ? ` · ${noticeWord} ${fmt(est.prepaid)}` : ''}
            {est.paid > 0 && est.payable > 0 && !settled ? ` · 납부 ${fmt(est.paid)}` : ''}
          </p>
        </div>
        {est.capexRows > 0 && !est.simplified && (
          <div className="mt-2">
            <Pill tone="primary">설비투자 조기환급 대상 · {est.capexRows}건</Pill>
          </div>
        )}
      </section>

      <section className="px-5 pb-3">
        <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
          <Row label="매출 (공급대가)" value={est.sales} />
          <Row
            label={est.simplified ? '납부세액 (부가가치율 15% 가정)' : '매출세액 (1/11)'}
            value={est.output}
            tone="var(--color-primary)"
          />
          <Row label="공제 매입 (설비 포함)" value={est.purchases} />
          <Row
            label={est.simplified ? '매입 공제 (0.5%)' : '매입세액 (1/11)'}
            value={est.input}
            tone="var(--color-primary)"
          />
          {est.raw !== 0 && (
            <>
              <Row
                label={est.deemedBase < est.raw ? '면세 원재료 (한도 적용)' : '면세 원재료'}
                value={est.raw}
              />
              <Row label="의제매입세액 (4/104)" value={est.deemed} tone="var(--color-primary)" />
            </>
          )}
          <div
            className="flex items-center justify-between gap-3 px-4 py-2.5"
            style={{ borderBottom: '1px solid var(--color-divider)' }}
          >
            <span
              className="tnum"
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}
            >
              {noticeWord} 납부액 · {md(period.notice)}
            </span>
            <input
              type="number"
              inputMode="numeric"
              value={prepaidText}
              onChange={(e) => setPrepaidText(e.target.value)}
              onBlur={savePrepaid}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
              }}
              placeholder={!prepaid && est.prepaid > 0 ? String(est.prepaid) : '0'}
              className="tnum h-9 w-36 rounded-lg px-3 text-right outline-none"
              style={{
                background: 'var(--color-gray-100)',
                color: 'var(--color-text-1)',
                fontSize: 'var(--text-sm)',
                fontWeight: 700,
              }}
            />
          </div>
          {est.paid > 0 && est.payable > 0 && <Row label="납부한 금액" value={est.paid} />}
          <div className="flex items-center justify-between px-4 py-3">
            <span
              style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
            >
              {refund
                ? '환급 예상'
                : settled
                  ? '납부 완료'
                  : est.paid > 0
                    ? '남은 납부'
                    : '납부 예상'}
            </span>
            <Money
              value={settled ? est.payable : left}
              sign="never"
              style={{
                color: refund ? 'var(--color-primary)' : 'var(--color-text-1)',
                fontSize: 'var(--text-base)',
                fontWeight: 800,
              }}
            />
          </div>
        </div>
      </section>

      <section className="px-5 pb-10">
        <button
          type="button"
          onClick={() => setSwitching(true)}
          className="tap flex w-full items-center justify-between rounded-2xl px-4 py-3.5"
          style={{ background: 'var(--color-card)' }}
        >
          <span
            style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
          >
            과세 유형
          </span>
          <span
            className="flex items-center gap-1"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 700 }}
          >
            {TAXPAYER_LABEL[taxpayer]}
            <ChevronRight size={16} color="var(--color-text-4)" />
          </span>
        </button>
      </section>

      <ConfirmDialog
        open={switching}
        title={`${TAXPAYER_LABEL[other]}로 바꿀까요?`}
        description={
          other === 'simplified'
            ? '간이: 1년 단위 신고, 환급 없음, 연 매출 4,800만 미만 납부 면제'
            : '일반: 반기 신고, 매입세액 환급 가능'
        }
        confirmLabel="바꾸기"
        onCancel={() => setSwitching(false)}
        onConfirm={() => {
          const before = taxpayer;
          setTaxpayer(other);
          setOffset(0);
          setSwitching(false);
          toast.show(`${TAXPAYER_LABEL[other]}로 바꿨어요`, {
            variant: 'success',
            action: { label: '되돌리기', onClick: () => setTaxpayer(before) },
          });
        }}
      />
    </>
  );
}

function Row({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div
      className="flex items-center justify-between px-4 py-3"
      style={{ borderBottom: '1px solid var(--color-divider)' }}
    >
      <span style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>
        {label}
      </span>
      <Money
        value={value}
        sign="auto"
        style={{
          color: tone ?? 'var(--color-text-1)',
          fontSize: 'var(--text-base)',
          fontWeight: 700,
        }}
      />
    </div>
  );
}
