'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useMemo } from 'react';
import CaptureHealth, { useCaptureHealth } from '@/components/CaptureHealth';
import CardAsk from '@/components/CardAsk';
import { pendingCards, unreadLabels, useInboxLog } from '@/lib/inbox';

/**
 * What auto-record needs from the user, on the home screen: first whether it
 * works at all (with or without an address on this device), then a card it has
 * not seen before, then notices it could not record, each kind in its own
 * words ('취소할 거래 없음 1건'). Nothing when all is well.
 */
export default function InboxPrompt() {
  const health = useCaptureHealth();
  const { items: log } = useInboxLog();
  const cards = useMemo(() => pendingCards(log), [log]);
  const unread = useMemo(() => unreadLabels(log), [log]);
  const broken = health.state !== 'ok' && health.state !== 'off';
  if (!broken && cards.length === 0 && unread.length === 0) return null;

  return (
    <section className="space-y-2 px-5 pb-3 pt-1">
      {broken && <CaptureHealth health={health} />}
      {cards.slice(0, 1).map((p) => (
        <CardAsk key={`${p.card.issuer ?? ''}|${p.card.last4 ?? ''}`} pending={p} />
      ))}
      {(unread.length > 0 || cards.length > 1) && (
        <Link
          href="/inbox"
          className="tap flex items-center justify-between gap-2 rounded-2xl px-4 py-3"
          style={{ background: 'var(--color-card)' }}
        >
          <span
            className="min-w-0 truncate"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
          >
            {[cards.length > 1 ? `새 카드 ${cards.length - 1}장 더` : null, ...unread]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <ChevronRight
            size={18}
            strokeWidth={2.4}
            color="var(--color-text-3)"
            className="shrink-0"
          />
        </Link>
      )}
    </section>
  );
}
