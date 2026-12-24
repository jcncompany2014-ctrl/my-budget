'use client';

import {
  AlertCircle,
  Ban,
  BellRing,
  Briefcase,
  CalendarClock,
  CopyX,
  Inbox,
  RefreshCw,
  RotateCcw,
  Settings2,
  Undo2,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';
import CaptureHealth, { useCaptureHealth } from '@/components/CaptureHealth';
import CardAsk from '@/components/CardAsk';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import Money from '@/components/Money';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import EmptyState from '@/components/ui/EmptyState';
import Sheet from '@/components/ui/Sheet';
import WonInput from '@/components/ui/WonInput';
import { useAllAccounts } from '@/lib/accounts';
import { useLedgerBudgets } from '@/lib/budgets';
import { CATEGORIES } from '@/lib/categories';
import { useCustomCategories } from '@/lib/customCategories';
import { localDayKey } from '@/lib/dates';
import { fmt } from '@/lib/format';
import { haptics } from '@/lib/haptics';
import {
  describeSync,
  fileAsBusiness,
  forceAddLogEntry,
  handNoticeToQuickAdd,
  pendingCards,
  recategorize,
  recordLogEntry,
  restoreCancelled,
  syncInbox,
  useInboxKey,
  useInboxLog,
  useInboxPaused,
} from '@/lib/inbox';
import { type InboxLogEntry, skipLabel } from '@/lib/inbox-import';
import { canReimburse } from '@/lib/reimburse';
import { useAllTransactions } from '@/lib/storage';
import type { Account, Transaction } from '@/lib/types';

const STATUS_META: Record<
  InboxLogEntry['status'],
  { label: string; color: string; Icon: typeof Inbox }
> = {
  added: { label: '기록됨', color: 'var(--color-primary-ink)', Icon: BellRing },
  duplicate: { label: '이미 있는 거래라 건너뜀', color: 'var(--color-text-3)', Icon: CopyX },
  cancelled: { label: '승인취소 → 기존 거래 삭제', color: 'var(--color-text-2)', Icon: Undo2 },
  refund: {
    label: '취소할 거래가 없어 환불로 기록',
    color: 'var(--color-text-2)',
    Icon: RotateCcw,
  },
  unparsed: { label: '못 읽은 알림', color: 'var(--color-danger-ink)', Icon: AlertCircle },
  skipped: { label: '기록 안 함', color: 'var(--color-text-3)', Icon: Ban },
};
/** A card's bill announcement: no row, but the card now knows its amount and day. */
const BILL_META = {
  label: '카드 결제예정 반영',
  color: 'var(--color-primary-ink)',
  Icon: CalendarClock,
};

/** Rows this fresh can be fixed in place with a tap. */
const FIX_WINDOW_MS = 48 * 3_600_000;
/** Without budgets: the categories a card payment most often needs instead. */
const FALLBACK_CATS = ['food', 'date', 'cafe', 'etc'];
const LONG_PRESS_MS = 420;

function dayLabel(key: string): string {
  const today = localDayKey(new Date());
  const y = new Date();
  y.setDate(y.getDate() - 1);
  if (key === today) return '오늘';
  if (key === localDayKey(y)) return '어제';
  const [yy, mm, dd] = key.split('-').map(Number);
  const d = new Date(yy, mm - 1, dd);
  return d.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' });
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
}

type Fix = {
  accounts: Account[];
  /** Categories offered, most-budgeted first. */
  cats: string[];
  catName: (id: string) => string | undefined;
  /** A long press asks whether a category should stick for the shop. */
  onAlways: (tx: Transaction, cat: string) => void;
};

export default function InboxPage() {
  const router = useRouter();
  const toast = useToast();
  const { items: log, ready, remove } = useInboxLog();
  const { value: key, ready: keyReady } = useInboxKey();
  const { value: paused } = useInboxPaused();
  const { tx } = useAllTransactions();
  const { accounts } = useAllAccounts();
  // The quick categories are my own ledger's, whichever ledger is on screen.
  const { budgets } = useLedgerBudgets('personal');
  const { items: customCats } = useCustomCategories();
  const health = useCaptureHealth();
  const [syncing, setSyncing] = useState(false);
  const [always, setAlways] = useState<{ tx: Transaction; cat: string } | null>(null);
  // A notice 기록 is waiting on the amount it did not say.
  const [asking, setAsking] = useState<InboxLogEntry | null>(null);
  // Entries whose 기록 is under way: their button waits.
  const [recording, setRecording] = useState<ReadonlySet<string>>(() => new Set());

  const txById = useMemo(() => new Map(tx.map((t) => [t.id, t])), [tx]);
  const accountName = useMemo(() => new Map(accounts.map((a) => [a.id, a.name])), [accounts]);
  // Rows a 승인취소 deleted — their own "added" entry should say so, not just "삭제한 거래".
  const cancelledTxIds = useMemo(
    () =>
      new Set(
        log.filter((e) => e.status === 'cancelled' && !e.undone && e.txId).map((e) => e.txId),
      ),
    [log],
  );
  const month = useMemo(() => {
    const now = new Date();
    const rows = tx.filter((t) => {
      if (t.source !== 'notification') return false;
      const d = new Date(t.date);
      return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    });
    return { count: rows.length, spent: rows.reduce((s, t) => s + Math.min(0, t.amount), 0) };
  }, [tx]);

  const pending = useMemo(() => pendingCards(log), [log]);

  const groups = useMemo(() => {
    const out: Array<{ key: string; entries: InboxLogEntry[] }> = [];
    for (const e of log) {
      const k = localDayKey(e.at);
      const last = out[out.length - 1];
      if (last?.key === k) last.entries.push(e);
      else out.push({ key: k, entries: [e] });
    }
    return out;
  }, [log]);

  const fix = useMemo<Fix>(() => {
    const personal = (id: string) =>
      CATEGORIES[id]?.scope === 'personal' ||
      customCats.some((c) => c.id === id && c.scope === 'personal');
    const budgeted = Object.entries(budgets)
      .filter(([id, b]) => personal(id) && b.limit > 0)
      .sort((a, b) => b[1].limit - a[1].limit)
      .map(([id]) => id)
      .slice(0, 4);
    return {
      accounts,
      cats: budgeted.length > 0 ? budgeted : FALLBACK_CATS,
      catName: (id) => CATEGORIES[id]?.name ?? customCats.find((c) => c.id === id)?.name,
      onAlways: (t, cat) => setAlways({ tx: t, cat }),
    };
  }, [accounts, budgets, customCats]);

  const onSync = async () => {
    if (paused) {
      toast.show('자동 기록이 일시정지 중이에요', 'info');
      return;
    }
    setSyncing(true);
    const s = await syncInbox({ force: true });
    setSyncing(false);
    if (!s) toast.show('동기화하지 못했어요 — 연결 상태를 확인해 주세요', 'error');
    else
      toast.show(describeSync(s) ?? '새로 기록할 알림이 없어요', {
        variant: 'info',
        haptic: false,
      });
  };

  /**
   * 기록 on a notice it could not read: read again the way a sync reads it, so
   * the row has the notice's own date and the entry closes. Without an amount
   * to read, the amount is asked for first.
   */
  const record = async (entry: InboxLogEntry, amount?: number) => {
    setRecording((s) => new Set(s).add(entry.id));
    const r = await recordLogEntry(entry, amount).finally(() =>
      setRecording((s) => {
        const next = new Set(s);
        next.delete(entry.id);
        return next;
      }),
    );
    if (r.ok) {
      if (r.entry.status === 'duplicate') toast.show('이미 있는 거래예요', 'info');
      else toast.show('기록했어요', 'success');
      return;
    }
    if (r.reason === 'amount' && amount === undefined) {
      setAsking(entry);
      return;
    }
    if (r.reason === 'account') {
      toast.show('기록할 계좌가 없어요', {
        variant: 'error',
        action: { label: '계좌 추가', onClick: () => router.push('/settings/accounts') },
      });
      return;
    }
    // Nothing for the card reader to take, even with an amount: by hand.
    toast.show(r.reason === 'no-charge' ? '취소할 거래가 없어요' : '알림을 읽지 못했어요', {
      variant: 'error',
      action: {
        label: '직접 입력',
        onClick: () => {
          handNoticeToQuickAdd(entry);
          router.push('/quick-add');
        },
      },
    });
  };

  const broken = health.state !== 'ok' && health.state !== 'off';

  return (
    <>
      <TopBar
        back
        title="자동 기록 내역"
        right={
          <>
            {key && (
              <button
                type="button"
                onClick={onSync}
                disabled={syncing}
                aria-label="지금 동기화"
                className="tap flex h-10 w-10 items-center justify-center rounded-full"
                style={{ color: 'var(--color-text-2)' }}
              >
                <RefreshCw
                  size={19}
                  strokeWidth={2.4}
                  className={syncing ? 'animate-spin' : undefined}
                />
              </button>
            )}
            <Link
              href="/settings/auto-record"
              aria-label="자동 기록 설정"
              className="tap flex h-10 w-10 items-center justify-center rounded-full"
              style={{ color: 'var(--color-text-2)' }}
            >
              <Settings2 size={19} strokeWidth={2.4} />
            </Link>
          </>
        }
      />

      {broken && (
        <section className="px-5 pb-3 pt-1">
          <CaptureHealth health={health} />
        </section>
      )}

      {key && (
        <section className="px-5 pb-3 pt-1">
          <div
            className="flex items-center justify-between rounded-2xl px-4 py-3.5"
            style={{ background: 'var(--color-card)' }}
          >
            <div>
              <p
                style={{
                  color: 'var(--color-text-3)',
                  fontSize: 'var(--text-xxs)',
                  fontWeight: 600,
                }}
              >
                이번 달 자동 기록
              </p>
              <p
                className="tnum mt-0.5"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-xl)',
                  fontWeight: 700,
                }}
              >
                {month.count}건
              </p>
            </div>
            <Money
              value={month.spent}
              style={{
                color: 'var(--color-text-2)',
                fontSize: 'var(--text-base)',
                fontWeight: 700,
              }}
            />
          </div>
        </section>
      )}

      {pending.length > 0 && (
        <section className="space-y-2 px-5 pb-3">
          {pending.map((p) => (
            <CardAsk key={`${p.card.issuer ?? ''}|${p.card.last4 ?? ''}`} pending={p} />
          ))}
        </section>
      )}

      {ready && keyReady && log.length === 0 ? (
        <section className="px-5">
          <EmptyState
            icon={key ? Inbox : BellRing}
            title={key ? '들어온 알림이 없어요' : '자동 기록이 꺼져 있어요'}
          />
        </section>
      ) : (
        groups.map((g) => (
          <section key={g.key} className="px-5 pb-3">
            <h2
              className="mb-1.5 px-1"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
            >
              {dayLabel(g.key)}
            </h2>
            <div
              className="overflow-hidden rounded-2xl"
              style={{ background: 'var(--color-card)' }}
            >
              {g.entries.map((e, i) => {
                const t = e.txId ? txById.get(e.txId) : undefined;
                return (
                  <LogRow
                    key={e.id}
                    entry={e}
                    tx={t}
                    accountName={t ? accountName.get(t.acc) : undefined}
                    cancelledLater={!!e.txId && cancelledTxIds.has(e.txId)}
                    onRemove={() => remove(e.id)}
                    onRecord={() => void record(e)}
                    recording={recording.has(e.id)}
                    fix={fix}
                    last={i === g.entries.length - 1}
                  />
                );
              })}
            </div>
          </section>
        ))
      )}
      {log.length > 0 && (
        <p
          className="px-5 pb-12 pt-1 text-center"
          style={{ color: 'var(--color-text-4)', fontSize: 'var(--text-xxs)' }}
        >
          최근 100건 보관
        </p>
      )}

      <ConfirmDialog
        open={always !== null}
        title={always ? `${always.tx.merchant} · ${fix.catName(always.cat) ?? ''}` : ''}
        description="이 가맹점의 다음 알림부터 이 분류로 기록해요."
        confirmLabel="항상 이렇게"
        onCancel={() => setAlways(null)}
        onConfirm={() => {
          const a = always;
          setAlways(null);
          if (!a) return;
          const undo = recategorize(a.tx.id, a.cat, true);
          if (undo) {
            toast.show('이 가맹점은 항상 이렇게 기록해요', {
              variant: 'success',
              action: { label: '되돌리기', onClick: undo },
            });
          }
        }}
      />
      {asking && <AmountSheet entry={asking} onClose={() => setAsking(null)} onSave={record} />}
    </>
  );
}

/** The amount a notice did not say (or not in won), for its 기록. */
function AmountSheet({
  entry,
  onClose,
  onSave,
}: {
  entry: InboxLogEntry;
  onClose: () => void;
  onSave: (entry: InboxLogEntry, amount: number) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const amount = Number(text);

  const save = async () => {
    if (!(amount > 0) || busy) return;
    setBusy(true);
    await onSave(entry, amount);
    onClose();
  };

  return (
    <Sheet
      open
      onClose={onClose}
      keep={text !== ''}
      title={entry.reason === 'no-rate' ? '원화 금액' : '결제 금액'}
    >
      <p
        className="mb-3 line-clamp-4 whitespace-pre-wrap break-all rounded-xl px-3 py-2.5"
        style={{
          background: 'var(--color-gray-50)',
          color: 'var(--color-text-2)',
          fontSize: 'var(--text-xxs)',
          lineHeight: 1.5,
        }}
      >
        {entry.raw}
      </p>
      <div
        className="flex items-center rounded-xl px-4"
        style={{ background: 'var(--color-gray-100)' }}
      >
        <WonInput
          value={text}
          onValue={setText}
          placeholder="0"
          autoFocus
          className="tnum h-14 w-full min-w-0 bg-transparent outline-none"
          style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xl)', fontWeight: 700 }}
        />
        <span
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-base)', fontWeight: 600 }}
        >
          원
        </span>
      </div>
      <button
        type="button"
        disabled={!(amount > 0) || busy}
        onClick={() => void save()}
        className="tap mt-4 flex h-12 w-full items-center justify-center rounded-2xl"
        style={{
          background: 'var(--color-primary)',
          color: '#fff',
          fontSize: 'var(--text-base)',
          fontWeight: 700,
          opacity: amount > 0 ? 1 : 0.4,
        }}
      >
        기록
      </button>
    </Sheet>
  );
}

function LogRow({
  entry,
  tx,
  accountName,
  cancelledLater,
  onRemove,
  onRecord,
  recording,
  fix,
  last,
}: {
  entry: InboxLogEntry;
  tx?: Transaction;
  accountName?: string;
  /** This entry's row was later deleted by a 승인취소. */
  cancelledLater: boolean;
  onRemove: () => void;
  /** 기록 on a notice it could not read. */
  onRecord: () => void;
  /** That 기록 is under way. */
  recording: boolean;
  fix: Fix;
  last: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [showRaw, setShowRaw] = useState(false);
  const bill = entry.reason === 'bill';
  const meta = bill ? BILL_META : STATUS_META[entry.status];
  const live = (entry.status === 'added' || entry.status === 'refund') && tx;
  const unrecorded = (entry.status === 'unparsed' || entry.status === 'skipped') && !bill;

  const title = live
    ? tx.merchant
    : bill
      ? entry.summary
      : unrecorded
        ? skipLabel(entry.reason)
        : entry.summary;
  const sub = live
    ? [CATEGORIES[tx.cat]?.name ?? fix.catName(tx.cat), accountName, timeLabel(entry.at)]
        .filter(Boolean)
        .join(' · ')
    : bill
      ? `${meta.label} · ${timeLabel(entry.at)}`
      : entry.status === 'added'
        ? `${cancelledLater ? '승인취소로 삭제됨' : '삭제한 거래'} · ${timeLabel(entry.at)}`
        : unrecorded
          ? `${entry.summary} · ${timeLabel(entry.at)}`
          : entry.undone
            ? `승인취소 되돌림 · ${timeLabel(entry.at)}`
            : entry.owedBack
              ? `정산받은 ${fmt(entry.owedBack)}원은 사업에 돌려줄 돈`
              : `${meta.label} · ${timeLabel(entry.at)}`;

  const actions: Array<{ label: string; run: () => void; primary?: boolean; busy?: boolean }> = [];
  if (entry.status === 'duplicate') {
    // The same 승인취소 told twice — or two alike charges, each cancelled.
    const cancel = /취소/.test(entry.raw);
    actions.push({
      label: cancel ? '그래도 취소' : '그래도 추가',
      primary: true,
      run: () => {
        const id = forceAddLogEntry(entry);
        if (id) toast.show(cancel ? '취소를 반영했어요' : '추가했어요', 'success');
        else toast.show(cancel ? '취소할 거래를 못 찾았어요' : '추가하지 못했어요', 'error');
      },
    });
  }
  if (entry.status === 'cancelled' && entry.removed?.length) {
    actions.push({
      label: '되돌리기',
      primary: true,
      run: () => {
        if (restoreCancelled(entry)) toast.show('삭제했던 거래를 되살렸어요', 'success');
      },
    });
  }
  if (entry.status === 'unparsed') {
    actions.push({ label: '기록', primary: true, run: onRecord, busy: recording });
    actions.push({ label: '지우기', run: onRemove });
  } else if (unrecorded) {
    // The card reader says this is no payment at all: a row by hand, from its text.
    actions.push({
      label: '기록',
      run: () => {
        handNoticeToQuickAdd(entry);
        router.push('/quick-add');
      },
    });
  }

  // A card payment recorded in the last two days, still in my own ledger: one
  // tap moves it to the business or to another category.
  const fixable =
    entry.status === 'added' &&
    !!tx &&
    tx.amount < 0 &&
    (tx.scope ?? 'personal') === 'personal' &&
    !tx.transferPairId &&
    !tx.splits?.length &&
    Date.now() - Date.parse(entry.at) < FIX_WINDOW_MS;

  return (
    <div style={{ borderBottom: last ? 'none' : '1px solid var(--color-divider)' }}>
      <div className="flex items-center gap-3 px-4 py-3">
        <button
          type="button"
          onClick={() => (live ? router.push(`/tx?id=${tx.id}`) : setShowRaw((v) => !v))}
          className="tap flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          {live ? (
            <MerchantAvatar merchant={tx.merchant} catId={tx.cat} size={36} badge />
          ) : (
            <span
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
              style={{
                background: `color-mix(in srgb, ${meta.color} 14%, transparent)`,
                color: meta.color,
              }}
            >
              <meta.Icon size={17} strokeWidth={2.4} />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span
              className="block truncate"
              style={{
                color: 'var(--color-text-1)',
                fontSize: 'var(--text-base)',
                fontWeight: 600,
              }}
            >
              {title}
            </span>
            <span
              className="block truncate"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
            >
              {sub}
            </span>
          </span>
        </button>
        {live ? (
          <Money
            value={tx.amount}
            sign={tx.amount > 0 ? 'positive' : 'negative'}
            style={{
              color: tx.amount > 0 ? 'var(--color-primary-ink)' : 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 700,
            }}
          />
        ) : (
          actions.map((a) => (
            <button
              key={a.label}
              type="button"
              onClick={a.run}
              disabled={a.busy}
              className="tap shrink-0 rounded-full px-3 py-1.5"
              style={{
                background: a.primary ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
                color: a.primary ? 'var(--color-primary-ink)' : 'var(--color-text-3)',
                fontSize: 'var(--text-xs)',
                fontWeight: 700,
                opacity: a.busy ? 0.4 : 1,
              }}
            >
              {a.label}
            </button>
          ))
        )}
      </div>
      {fixable && tx && <FixChips tx={tx} fix={fix} />}
      {showRaw && (
        <pre
          className="mx-4 mb-3 whitespace-pre-wrap break-all rounded-xl px-3 py-2.5"
          style={{
            background: 'var(--color-gray-50)',
            color: 'var(--color-text-2)',
            fontSize: 'var(--text-xxs)',
            lineHeight: 1.5,
            fontFamily: 'inherit',
          }}
        >
          {entry.raw}
        </pre>
      )}
    </div>
  );
}

/** 사업 · the budgeted categories. A tap changes this row only; a long press offers "항상 이렇게". */
function FixChips({ tx, fix }: { tx: Transaction; fix: Fix }) {
  const toast = useToast();
  const timer = useRef<number | null>(null);
  const pressed = useRef(false);
  const cats = fix.cats.includes(tx.cat) ? fix.cats : [tx.cat, ...fix.cats];
  const business = canReimburse(tx, fix.accounts);

  const stop = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  const chip = (on: boolean) => ({
    background: on ? 'var(--color-primary-soft)' : 'var(--color-gray-100)',
    color: on ? 'var(--color-primary-ink)' : 'var(--color-text-2)',
    fontSize: 'var(--text-xs)',
    fontWeight: 700,
  });

  return (
    <div className="no-scrollbar -mt-1 flex gap-1.5 overflow-x-auto px-4 pb-3 pl-[64px]">
      {business && (
        <button
          type="button"
          onClick={() => {
            const undo = fileAsBusiness(tx.id);
            if (!undo) return;
            toast.show('사업 대납으로 옮겼어요', {
              variant: 'success',
              action: { label: '되돌리기', onClick: undo },
            });
          }}
          className="tap flex h-8 shrink-0 items-center gap-1 rounded-full px-3"
          style={chip(false)}
        >
          <Briefcase size={12} strokeWidth={2.6} />
          사업
        </button>
      )}
      {cats.map((cat) => {
        const name = fix.catName(cat);
        if (!name) return null;
        const on = cat === tx.cat;
        return (
          <button
            key={cat}
            type="button"
            onPointerDown={() => {
              pressed.current = false;
              stop();
              timer.current = window.setTimeout(() => {
                pressed.current = true;
                haptics.medium();
                fix.onAlways(tx, cat);
              }, LONG_PRESS_MS);
            }}
            onPointerUp={stop}
            onPointerLeave={stop}
            onPointerCancel={stop}
            onContextMenu={(e) => e.preventDefault()}
            onClick={() => {
              if (pressed.current) {
                pressed.current = false;
                return;
              }
              if (on) return;
              const undo = fix.catName(cat) ? recategorize(tx.id, cat) : null;
              if (!undo) return;
              toast.show('분류를 바꿨어요', {
                variant: 'success',
                action: { label: '되돌리기', onClick: undo },
              });
            }}
            className="tap flex h-8 shrink-0 items-center rounded-full px-3"
            style={{
              ...chip(on),
              touchAction: 'manipulation',
              WebkitTouchCallout: 'none',
              WebkitUserSelect: 'none',
              userSelect: 'none',
            }}
          >
            {name}
          </button>
        );
      })}
    </div>
  );
}
