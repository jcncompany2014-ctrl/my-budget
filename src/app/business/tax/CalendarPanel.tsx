'use client';

import { CircleDollarSign, type LucideIcon, Receipt, Users } from 'lucide-react';
import { useMemo } from 'react';
import IconCircle from '@/components/ui/IconCircle';
import Pill from '@/components/ui/Pill';
import { todayKey } from '@/lib/dates';
import { useEmployees } from '@/lib/employees';
import { useTaxpayerType } from '@/lib/taxpayer';
import { dDay, type TaxDue, taxCalendar } from '@/lib/vat';

const ICON: Record<TaxDue['kind'], LucideIcon> = {
  vat: Receipt,
  income: CircleDollarSign,
  payroll: Users,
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
        {items.map((it) => {
          const urgent = it.daysUntil <= 14;
          const soon = it.daysUntil <= 30;
          const Icon = ICON[it.kind];
          return (
            <div key={it.id} className="flex items-center gap-3 px-5 py-3">
              <IconCircle
                size={36}
                background={urgent ? 'var(--color-danger-soft)' : 'var(--color-gray-100)'}
              >
                <Icon
                  size={18}
                  strokeWidth={2.2}
                  color={urgent ? 'var(--color-danger-ink)' : 'var(--color-text-2)'}
                />
              </IconCircle>
              <div className="min-w-0 flex-1">
                <p
                  className="truncate"
                  style={{
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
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
