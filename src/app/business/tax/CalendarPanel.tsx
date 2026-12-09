'use client';

import { CircleDollarSign, type LucideIcon, Receipt, Users } from 'lucide-react';
import { useMemo } from 'react';
import IconCircle from '@/components/ui/IconCircle';
import Pill from '@/components/ui/Pill';
import { todayKey } from '@/lib/dates';
import { useEmployees } from '@/lib/employees';
import { useTaxpayerType } from '@/lib/taxpayer';
import { dDay, type TaxDue, taxCalendar } from '@/lib/vat';

const ICON: Record<TaxDue['kind'], { Icon: LucideIcon; color: string }> = {
  vat: { Icon: Receipt, color: '#F59E0B' },
  income: { Icon: CircleDollarSign, color: '#00B956' },
  payroll: { Icon: Users, color: '#3182F6' },
};

/** 세무 일정 — weekends rolled; 원천세·4대보험·지급명세서 only with employees. */
export default function CalendarPanel() {
  const { value: taxpayer } = useTaxpayerType();
  const { items: employees } = useEmployees();
  const hasEmployees = employees.some((e) => e.active);
  const day = todayKey();
  const items = useMemo(
    () => taxCalendar(new Date(), { taxpayer, employees: hasEmployees }),
    [taxpayer, hasEmployees, day],
  );

  return (
    <section className="px-5 pb-10">
      <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
        {items.map((it, i) => {
          const urgent = it.daysUntil <= 14;
          const soon = it.daysUntil <= 30;
          const { Icon, color } = ICON[it.kind];
          return (
            <div
              key={it.id}
              className="flex items-center gap-3 px-4 py-3"
              style={{
                borderBottom: i < items.length - 1 ? '1px solid var(--color-divider)' : 'none',
              }}
            >
              <IconCircle size={36} background={urgent ? 'var(--color-danger-soft)' : `${color}1f`}>
                <Icon size={18} strokeWidth={2.2} color={urgent ? 'var(--color-danger)' : color} />
              </IconCircle>
              <div className="min-w-0 flex-1">
                <p
                  className="truncate"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 700,
                  }}
                >
                  {it.title}
                </p>
                <p
                  className="tnum truncate"
                  style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
                >
                  {it.date.getMonth() + 1}/{it.date.getDate()} · {it.detail}
                </p>
              </div>
              <Pill tone={urgent ? 'danger' : soon ? 'warn' : 'neutral'}>{dDay(it.daysUntil)}</Pill>
            </div>
          );
        })}
      </div>
    </section>
  );
}
