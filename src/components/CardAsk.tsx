'use client';

import { Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import BankIcon from '@/components/icons/BankIcon';
import CardIcon from '@/components/icons/CardIcon';
import { useToast } from '@/components/Toast';
import { editAccountNext, useAllAccounts } from '@/lib/accounts';
import { issuerKind } from '@/lib/card-notification';
import { ignoreCard, linkCard, type PendingCard, pendingAccountId } from '@/lib/inbox';
import { cardLabel } from '@/lib/inbox-import';
import type { Scope } from '@/lib/types';

const LEDGER: Record<Scope, string> = { personal: '개인', business: '사업' };

/**
 * A card a notification named that no account is known to own. One tap says
 * which account it is, or adds it as a new 개인 or 사업 one — the chip names
 * the ledger, whichever is on screen. The account remembers the card and the
 * rows recorded meanwhile move there. 무시 stops asking — the rows stay where they are.
 */
export default function CardAsk({ pending }: { pending: PendingCard }) {
  const toast = useToast();
  const router = useRouter();
  const { accounts } = useAllAccounts();
  const { card, entries } = pending;
  const current = useMemo(() => pendingAccountId(pending), [pending]);
  const isBank = !!card.issuer && issuerKind(card.issuer) === 'bank';
  // Where the rows sit now comes first, then the kind the notice is about
  // (cards for a card company, accounts for a bank).
  const choices = useMemo(() => {
    const rank = (a: { id: string; type: string }) =>
      a.id === current ? 0 : a.type === (isBank ? 'bank' : 'card') ? 1 : 2;
    return accounts
      .filter((a) => a.type === 'card' || a.type === 'bank')
      .sort((a, b) => rank(a) - rank(b));
  }, [accounts, isBank, current]);

  const kind = isBank ? '계좌' : '카드';

  const pick = (target: string, scope: Scope = 'personal') => {
    const r = linkCard(card, target, { scope });
    // A card just added has no payment day yet — its editor is one tap away.
    const setUp = r.created && !isBank;
    const done = r.created ? `${LEDGER[scope]} ${kind}로 추가` : `${r.name}에 연결`;
    toast.show(r.moved > 0 ? `${done} · ${r.moved}건 옮김` : `${done}했어요`, {
      variant: 'success',
      durationMs: setUp ? 7000 : undefined,
      action: setUp
        ? {
            label: '결제일 설정',
            onClick: () => {
              editAccountNext(r.id);
              router.push('/settings/accounts');
            },
          }
        : undefined,
    });
  };

  const ignore = () => {
    const undo = ignoreCard(card);
    toast.show(
      isBank ? '이 계좌 알림은 이제 기록하지 않아요' : '이 카드 알림은 이제 기록하지 않아요',
      {
        variant: 'info',
        action: { label: '되돌리기', onClick: undo },
      },
    );
  };

  // A new one goes in the ledger the chip names — never silently the one on screen.
  const add = (['personal', 'business'] as const).map((scope) => (
    <button
      key={`new-${scope}`}
      type="button"
      onClick={() => pick('new', scope)}
      className="tap flex h-10 shrink-0 items-center gap-1 rounded-full pl-2.5 pr-3.5"
      style={{
        background: 'var(--color-gray-100)',
        color: 'var(--color-text-1)',
        fontSize: 'var(--text-sm)',
        fontWeight: 700,
      }}
    >
      <Plus size={15} strokeWidth={2.8} />
      {`${LEDGER[scope]} ${kind}`}
    </button>
  ));

  return (
    <div className="rounded-2xl px-4 pb-3.5 pt-3.5" style={{ background: 'var(--color-card)' }}>
      <div className="flex items-center gap-3">
        {isBank ? (
          <BankIcon name={card.issuer ?? ''} size={36} />
        ) : (
          <CardIcon name={card.issuer ?? '카드'} size={32} />
        )}
        <div className="min-w-0 flex-1">
          <p
            style={{
              color: 'var(--color-primary-ink)',
              fontSize: 'var(--text-xxs)',
              fontWeight: 700,
            }}
          >
            {isBank ? '처음 보는 계좌' : '처음 보는 카드'}
          </p>
          <p
            className="tnum truncate"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 700 }}
          >
            {cardLabel(card)}
          </p>
        </div>
        <span
          className="tnum shrink-0"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
        >
          {entries.length}건
        </span>
        <button
          type="button"
          onClick={ignore}
          className="tap -mr-1.5 shrink-0 rounded-full px-2.5 py-1.5"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 700 }}
        >
          무시
        </button>
      </div>
      <div className="no-scrollbar -mx-4 mt-3 flex gap-1.5 overflow-x-auto px-4">
        {choices.flatMap((a, i) => {
          const here = a.id === current;
          const chip = (
            <button
              key={a.id}
              type="button"
              onClick={() => pick(a.id)}
              className="tap flex h-10 shrink-0 items-center gap-1.5 rounded-full pl-2 pr-3.5"
              style={{
                background: here ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                color: here ? 'var(--color-primary-ink)' : 'var(--color-text-1)',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              {a.type === 'card' ? (
                <CardIcon name={a.bank || a.name} size={18} />
              ) : (
                <BankIcon name={a.bank || a.name} size={22} />
              )}
              {a.name}
              {a.scope === 'business' && (
                <span
                  className="rounded-full px-1.5 py-px"
                  style={{
                    background: 'var(--color-gray-200)',
                    color: 'var(--color-text-1)',
                    fontSize: 'var(--text-xxs)',
                    fontWeight: 700,
                  }}
                >
                  사업
                </span>
              )}
            </button>
          );
          // Right after the first, so they are on screen without scrolling.
          return i === 0 ? [chip, ...add] : [chip];
        })}
        {choices.length === 0 && add}
      </div>
    </div>
  );
}
