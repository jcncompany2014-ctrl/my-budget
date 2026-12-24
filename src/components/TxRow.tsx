'use client';

import { BellRing } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { memo, useRef } from 'react';
import CategoryIcon from '@/components/icons/CategoryIcon';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import Money from '@/components/Money';
import { findAccount } from '@/lib/accounts';
import { CATEGORIES, isTransferCategory } from '@/lib/categories';
import { localTimeHHMM, rowDate } from '@/lib/dates';
import { haptics } from '@/lib/haptics';
import { splitTransferName } from '@/lib/transfer-rows';
import type { Transaction } from '@/lib/types';

type Props = {
  tx: Transaction;
  showTime?: boolean;
  /** Prefix the date ("11월 8일") — for lists that span multiple days without date headers. */
  showDate?: boolean;
  showAccount?: boolean;
  compact?: boolean;
  /** The arriving half of a transfer, folded into this row (lib/transfer-rows). */
  into?: Transaction;
};

const fmtTime = localTimeHHMM;

const LOAN_HALF: Record<string, string> = {
  loan_payment: '이자',
  biz_interest: '이자',
  loan_principal: '원금',
  biz_loan_principal: '원금',
};

// Long-press threshold — iOS-ish feel
const LONG_PRESS_MS = 420;

export default memo(TxRow);

function TxRow({ tx, showTime, showDate, showAccount, compact, into }: Props) {
  const cat = CATEGORIES[tx.cat];
  const router = useRouter();
  // A plain lookup across both ledgers: a store subscription per row made every
  // balance change re-render the whole list.
  const account = showAccount ? findAccount(tx.acc) : undefined;
  const isTransfer = isTransferCategory(tx.cat) || !!tx.transferPairId;
  // "카드대금 → 아멕스 그린": what it was is the title, where it went goes underneath.
  const halves = isTransfer ? splitTransferName(tx.merchant) : null;
  const way = halves ? `${halves.out ? '→' : '←'} ${halves.other}` : '';
  // A plain "이체 → 토스뱅크" has only the account to say: that is its title.
  const plain = !!halves && (!halves.title || halves.title === '이체');
  const title = halves ? (plain ? way : halves.title) : tx.merchant;

  // "정기결제 (자동)" says one thing here: nobody typed it — so its time says nothing.
  const auto = !!tx.memo?.endsWith('(자동)');
  const when = [
    showDate ? rowDate(tx.date) : null,
    showTime && !auto ? fmtTime(tx.date) : null,
  ].filter(Boolean);
  const subtitleParts: string[] = when.length > 0 ? [when.join(' ')] : [];
  if (!showTime && !showDate && !showAccount) subtitleParts.push(cat?.name ?? '기타');
  // A loan payment is two rows under one name, told apart only here.
  const half = LOAN_HALF[tx.cat];
  if (half) subtitleParts.push(half);
  if (plain) subtitleParts.push('이체');
  else if (halves) {
    // "12/22 → 카카오뱅크": the arrow is separator enough.
    if (subtitleParts.length > 0) subtitleParts[0] += ` ${way}`;
    else subtitleParts.push(way);
  } else if (showAccount && account) subtitleParts.push(account.bank || account.name);
  if (tx.memo) subtitleParts.push(auto ? '자동' : tx.memo);

  // Long-press merchant → drill-down. Short press behaves as Link navigation.
  const pressTimer = useRef<number | null>(null);
  const didLongPress = useRef(false);

  const startPress = () => {
    didLongPress.current = false;
    if (!tx.merchant.trim()) return;
    pressTimer.current = window.setTimeout(() => {
      didLongPress.current = true;
      haptics.medium();
      router.push(`/merchant?name=${encodeURIComponent(tx.merchant.trim())}`);
    }, LONG_PRESS_MS);
  };
  const endPress = () => {
    if (pressTimer.current) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };

  return (
    <Link
      href={`/tx?id=${tx.id}`}
      onClick={(e) => {
        if (didLongPress.current) {
          e.preventDefault();
          didLongPress.current = false;
        }
      }}
      onPointerDown={startPress}
      onPointerUp={endPress}
      onPointerCancel={endPress}
      onPointerLeave={endPress}
      className={`tap flex items-center gap-3 px-5 ${compact ? 'py-2.5' : 'py-3'}`}
      style={{
        touchAction: 'manipulation',
        // Suppress iOS link-preview / text-selection so long-press can open the merchant page
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
        userSelect: 'none',
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Transfers name the counterparty account ("토스뱅크") — keep the transfer icon. */}
      {isTransfer ? (
        <CategoryIcon catId={tx.cat} size={40} />
      ) : (
        <MerchantAvatar merchant={tx.merchant} catId={tx.cat} size={40} badge />
      )}
      <div className="min-w-0 flex-1">
        <p
          className="flex min-w-0 items-center gap-1"
          style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 500 }}
        >
          <span className="truncate">{title}</span>
          {tx.reimburse === 'due' && (
            <span
              className="shrink-0 rounded px-1"
              style={{
                background: 'var(--color-primary-soft)',
                color: 'var(--color-primary-ink)',
                fontSize: 'var(--text-xxs)',
                fontWeight: 700,
                lineHeight: '16px',
              }}
            >
              대납
            </span>
          )}
          {tx.source === 'notification' && (
            <BellRing
              size={11}
              strokeWidth={2.6}
              aria-label="카드 알림으로 자동 기록"
              className="shrink-0"
              color="var(--color-text-4)"
            />
          )}
        </p>
        {subtitleParts.length > 0 && (
          <p
            className="truncate"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
          >
            {subtitleParts.join(' · ')}
          </p>
        )}
      </div>
      <Money
        value={tx.amount}
        // Both halves in one row: the money only changed places.
        sign={into ? 'never' : 'auto'}
        style={{
          color: isTransfer
            ? 'var(--color-text-2)'
            : tx.amount > 0
              ? 'var(--color-primary-ink)'
              : 'var(--color-text-1)',
          fontSize: 'var(--text-base)',
          fontWeight: 600,
        }}
      />
    </Link>
  );
}
