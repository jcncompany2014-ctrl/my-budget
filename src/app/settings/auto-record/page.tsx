'use client';

import {
  BellRing,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  CloudOff,
  Copy,
  CreditCard,
  FlaskConical,
  History,
  Send,
  Smartphone,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import CaptureHealth, { useCaptureHealth } from '@/components/CaptureHealth';
import BankIcon from '@/components/icons/BankIcon';
import CardIcon from '@/components/icons/CardIcon';
import MerchantAvatar from '@/components/icons/MerchantAvatar';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Sheet from '@/components/ui/Sheet';
import { useAllAccounts } from '@/lib/accounts';
import { type BackupFile, exportAll, importBackup } from '@/lib/backup';
import { billSummary, noticeSummary } from '@/lib/card-notification';
import { CATEGORIES } from '@/lib/categories';
import {
  checkServerQueues,
  describeSync,
  dryRunNotification,
  fetchInboxBackend,
  generateInboxKey,
  inboxUrl,
  previewNotification,
  retireAddress,
  rotateAddress,
  syncInbox,
  useInboxKey,
  useInboxLog,
  useInboxPaused,
  useInboxStatus,
} from '@/lib/inbox';
import { cardLabel, skipLabel } from '@/lib/inbox-import';
import { extractInboxKey, isInboxAddress } from '@/lib/inbox-key';
import { ledgerIndex, monthAgg, monthKeyOffset } from '@/lib/ledger-index';
import {
  claimServerBackup,
  describeBackup,
  fetchServerBackup,
  isBlankLedger,
  restoreServerBackup,
} from '@/lib/server-backup';
import { useAllTransactions } from '@/lib/storage';
import type { Account } from '@/lib/types';

type Backend = 'checking' | 'ok' | 'missing' | 'offline';

function ago(iso?: string): string {
  if (!iso) return '아직 없음';
  const min = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return '방금';
  if (min < 60) return `${min}분 전`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}시간 전`;
  return `${Math.floor(min / (24 * 60))}일 전`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export default function AutoRecordPageWrap() {
  return (
    <Suspense fallback={null}>
      <AutoRecordPage />
    </Suspense>
  );
}

function AutoRecordPage() {
  const search = useSearchParams();
  // ?paste=1: the home screen's "주소 붙여넣기" — the paste field, focused, with its clipboard button.
  // ?copy=1: "새 주소 복사" — the Shortcut setup opened at the address.
  const pasteParam = search.get('paste') === '1';
  const copyParam = search.get('copy') === '1';
  const toast = useToast();
  const { value: key, ready, set: setKey } = useInboxKey();
  const { value: paused, set: setPaused } = useInboxPaused();
  const { value: status } = useInboxStatus();
  const { items: log } = useInboxLog();
  const { tx } = useAllTransactions();
  const health = useCaptureHealth();
  const [backend, setBackend] = useState<Backend>('checking');
  const [confirm, setConfirm] = useState<null | 'rotate' | 'pause'>(null);
  const [adopting, setAdopting] = useState(pasteParam);
  const [checking, setChecking] = useState(false);
  const [rotating, setRotating] = useState(false);
  // A server backup found under a pasted address, waiting for a yes or no.
  const [offer, setOffer] = useState<{ key: string; data: BackupFile } | null>(null);
  // A pasted address held back: this device is empty and the server has no backup for it.
  const [blank, setBlank] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetchInboxBackend().then((r) =>
      setBackend(r === null ? 'offline' : r.configured ? 'ok' : 'missing'),
    );
  }, []);

  useEffect(() => {
    if (pasteParam) setAdopting(true);
  }, [pasteParam]);

  // Notice rows this month, from the ledger index (one pass per ledger change).
  const monthCount = useMemo(() => {
    const idx = ledgerIndex(tx);
    const ym = monthKeyOffset(0);
    return monthAgg(idx, 'personal', ym).notif + monthAgg(idx, 'business', ym).notif;
  }, [tx]);

  // The address lives only on this device, so re-adding the app to the Home
  // Screen loses it while the Shortcut goes on posting to the old one. Taking
  // that address back also brings in everything queued under it since.
  const connect = async (next: string) => {
    // In use again, if it had been replaced once: its Shortcut replies turn normal.
    // Before the address is taken, so no pull under it races the server's bookkeeping.
    await retireAddress(next, false);
    setKey(next);
    // Whatever is saved under this address, this device's ledger is the one
    // being kept (a backup worth restoring was offered before getting here).
    void claimServerBackup();
    toast.show('쓰던 주소로 연결했어요', 'success');
    const s = await syncInbox({ force: true });
    const msg = s && describeSync(s);
    if (msg) toast.show(msg, 'success');
    void checkServerQueues({ force: true });
  };

  const adopt = async (next: string) => {
    if (next === key) {
      setAdopting(false);
      toast.show('지금 쓰는 주소예요', 'info');
      return;
    }
    // Looked up before the address goes into use: a restore replaces the
    // ledger, so the queued notices must be imported after it, not before.
    setChecking(true);
    const got = await fetchServerBackup(next);
    setChecking(false);
    if (!got.ok) {
      // Not knowing is not "no backup": connecting now could import the queue
      // into an empty app and save that over the real one.
      toast.show('서버에 연결하지 못했어요 — 잠시 후 다시 붙여넣어 주세요', 'error');
      return;
    }
    setAdopting(false);
    const data = got.data;
    const mine = exportAll();
    if (
      data &&
      !isBlankLedger(data) &&
      (isBlankLedger(mine) || data.transactions.length > mine.transactions.length)
    ) {
      setOffer({ key: next, data });
      return;
    }
    // An empty device and nothing on the server: importing the queue now would
    // start a new ledger — and back it up — before a backup file can be restored.
    if (isBlankLedger(mine)) {
      setBlank(next);
      return;
    }
    await connect(next);
  };

  const restoreFileThenConnect = async (file: File) => {
    const next = blank;
    if (!next) return;
    setRestoring(true);
    try {
      const r = await importBackup(file);
      setBlank(null);
      toast.show(`거래 ${r.transactions.toLocaleString('ko-KR')}건 복원했어요`, 'success');
      await connect(next);
      // Every screen reads the restored ledger afresh, as after the other restores.
      setTimeout(() => window.location.reload(), 400);
    } catch (e) {
      toast.show(e instanceof Error ? e.message : '복원하지 못했어요', 'error');
    } finally {
      setRestoring(false);
    }
  };

  const rotate = async () => {
    setConfirm(null);
    setRotating(true);
    const r = await rotateAddress();
    setRotating(false);
    if (!r.ok) {
      toast.show(
        r.reason === 'retire'
          ? '예전 주소를 정리하지 못했어요 — 잠시 후 다시 해 주세요'
          : '서버에 남은 알림을 가져오지 못했어요 — 잠시 후 다시 해 주세요',
        'error',
      );
      return;
    }
    const nextUrl = inboxUrl(r.key);
    toast.show('새 주소를 만들었어요 — 단축어의 URL을 바꿔 주세요', {
      variant: 'info',
      durationMs: 8000,
      action: {
        label: '복사',
        onClick: async () => {
          toast.show((await copyText(nextUrl)) ? '주소를 복사했어요' : '복사하지 못했어요', 'info');
        },
      },
    });
  };

  const resume = () => {
    setPaused(false);
    toast.show('자동 기록을 다시 켰어요', 'success');
    void syncInbox({ force: true }).then((s) => {
      const msg = s && describeSync(s);
      if (msg) toast.show(msg, 'success');
    });
  };

  const url = key ? inboxUrl(key) : '';
  const onCopy = async () => {
    toast.show(
      (await copyText(url)) ? '주소를 복사했어요' : '복사하지 못했어요 — 길게 눌러 복사해 주세요',
      {
        variant: 'info',
      },
    );
  };

  // The hero already says paused; everything else that is wrong is said once, here.
  const broken = health.state !== 'ok' && health.state !== 'off' && health.state !== 'paused';
  const isPaused = !!key && paused === true;

  return (
    <>
      <TopBar back title="카드 알림 자동 기록" />

      {/* Hero */}
      <section className="px-5 pb-3 pt-1">
        <div className="rounded-2xl p-5" style={{ background: 'var(--color-card)' }}>
          <p
            className="flex items-center gap-2.5"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-xl)', fontWeight: 700 }}
          >
            <span
              aria-hidden
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{
                background:
                  key && !isPaused && !broken ? 'var(--color-primary)' : 'var(--color-gray-300)',
              }}
            />
            {!ready
              ? '자동 기록'
              : !key
                ? '자동 기록 꺼짐'
                : isPaused
                  ? '자동 기록 일시정지'
                  : '자동 기록 켜짐'}
          </p>
          {ready && key && (
            <div className="mt-4 flex flex-wrap gap-1.5">
              <HeroChip
                tone={backend === 'ok' ? 'good' : backend === 'checking' ? 'muted' : 'warn'}
                label={
                  backend === 'ok'
                    ? '서버 연결됨'
                    : backend === 'checking'
                      ? '서버 확인 중'
                      : backend === 'missing'
                        ? '서버 저장소 미연결'
                        : '서버 응답 없음'
                }
              />
              <HeroChip
                tone="muted"
                label={`마지막 알림 ${ago(status.lastImportAt ?? log[0]?.at)}`}
              />
              <HeroChip tone="muted" label={`이번 달 ${monthCount}건`} />
            </div>
          )}
          {ready && isPaused && (
            <button
              type="button"
              onClick={resume}
              className="tap mt-4 flex h-12 w-full items-center justify-center gap-1.5 rounded-2xl"
              style={{
                background: 'var(--color-primary)',
                color: '#fff',
                fontSize: 'var(--text-base)',
                fontWeight: 700,
              }}
            >
              다시 켜기
              <ChevronRight size={18} strokeWidth={2.6} />
            </button>
          )}
          {ready && !key && (
            <button
              type="button"
              onClick={() => {
                setKey(generateInboxKey());
                toast.show('자동 기록을 켰어요', 'success');
                void checkServerQueues({ force: true });
              }}
              className="tap mt-4 flex h-12 w-full items-center justify-center gap-1.5 rounded-2xl"
              style={{
                background: 'var(--color-primary)',
                color: '#fff',
                fontSize: 'var(--text-base)',
                fontWeight: 700,
              }}
            >
              자동 기록 켜기
              <ChevronRight size={18} strokeWidth={2.6} />
            </button>
          )}
          {ready && !key && (
            <div className="mt-2.5">
              <AdoptAddress onAdopt={adopt} busy={checking} autoFocus={pasteParam} />
            </div>
          )}
        </div>
      </section>

      {broken && (
        <section className="px-5 pb-3">
          <CaptureHealth health={health} />
        </section>
      )}

      {key && backend === 'missing' && (
        <section className="px-5 pb-3">
          <div
            className="flex gap-3 rounded-2xl px-4 py-3.5"
            style={{ background: 'var(--color-danger-soft)' }}
          >
            <CloudOff
              size={18}
              strokeWidth={2.4}
              color="var(--color-danger-ink)"
              className="mt-0.5 shrink-0"
            />
            <p
              style={{
                color: 'var(--color-danger-ink)',
                fontSize: 'var(--text-sm)',
                fontWeight: 700,
              }}
            >
              서버 저장소(Vercel Blob)가 연결되지 않았어요
            </p>
          </div>
        </section>
      )}

      {key && adopting && (
        <section className="px-5 pb-3">
          <AdoptAddress onAdopt={adopt} busy={checking} autoFocus />
        </section>
      )}

      {key && (
        <>
          <StepCard icon={CreditCard} title="카드 연결">
            <CardLinks />
          </StepCard>

          <section className="px-5 pb-3">
            <Link
              href="/inbox"
              className="tap flex items-center gap-3 rounded-2xl px-4 py-3.5"
              style={{ background: 'var(--color-card)' }}
            >
              <span
                className="flex h-9 w-9 items-center justify-center rounded-xl"
                style={{
                  background: 'var(--color-primary-soft)',
                  color: 'var(--color-primary-ink)',
                }}
              >
                <History size={18} strokeWidth={2.4} />
              </span>
              <span
                className="min-w-0 flex-1"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-base)',
                  fontWeight: 600,
                }}
              >
                자동 기록 내역
              </span>
              <ChevronRight size={18} strokeWidth={2.4} color="var(--color-text-3)" />
            </Link>
          </section>

          <Fold icon={FlaskConical} title="알림 테스트">
            <TestPanel inboxKey={key} />
          </Fold>

          <Fold icon={Smartphone} title="단축어 설정" defaultOpen={copyParam}>
            <button
              type="button"
              onClick={onCopy}
              className="tap flex w-full items-center gap-3 rounded-xl px-3.5 py-3 text-left"
              style={{ background: 'var(--color-gray-100)' }}
            >
              <code
                className="min-w-0 flex-1 break-all leading-snug"
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 500,
                }}
              >
                {url}
              </code>
              <span
                className="flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1.5"
                style={{
                  background: 'var(--color-primary)',
                  color: '#fff',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 700,
                }}
              >
                <Copy size={13} strokeWidth={2.6} />
                복사
              </span>
            </button>
            <div className="mt-3">
              <ShortcutGuide onCopy={onCopy} />
            </div>
          </Fold>

          <section className="flex justify-center gap-4 px-5 pb-12 pt-2">
            <button
              type="button"
              onClick={() => setAdopting((v) => !v)}
              aria-expanded={adopting}
              className="tap px-2 py-2"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
            >
              쓰던 주소 넣기
            </button>
            <button
              type="button"
              onClick={() => setConfirm('rotate')}
              disabled={rotating}
              className="tap px-2 py-2"
              style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)', fontWeight: 600 }}
            >
              {rotating ? '재발급 중…' : '주소 재발급'}
            </button>
            {isPaused ? (
              <button
                type="button"
                onClick={resume}
                className="tap px-2 py-2"
                style={{
                  color: 'var(--color-primary-ink)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                }}
              >
                다시 켜기
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirm('pause')}
                className="tap px-2 py-2"
                style={{
                  color: 'var(--color-danger-ink)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                }}
              >
                일시정지
              </button>
            )}
          </section>
        </>
      )}

      <ConfirmDialog
        open={confirm === 'rotate'}
        title="주소를 새로 만들까요?"
        description="남은 알림을 먼저 가져오고 새 주소를 만들어요. 단축어의 URL을 새 주소로 바꿔야 해요."
        confirmLabel="재발급"
        onCancel={() => setConfirm(null)}
        onConfirm={() => void rotate()}
      />
      <ConfirmDialog
        open={confirm === 'pause'}
        title="자동 기록을 일시정지할까요?"
        description="카드 알림을 가져오지 않아요. 주소와 서버 백업은 그대로예요."
        confirmLabel="일시정지"
        danger
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setPaused(true);
          setConfirm(null);
          toast.show('자동 기록을 일시정지했어요', {
            variant: 'info',
            action: { label: '되돌리기', onClick: () => setPaused(false) },
          });
        }}
      />
      <ConfirmDialog
        open={offer !== null}
        title="서버 백업으로 되돌릴까요?"
        description={
          offer
            ? `${new Date(offer.data.exportedAt).toLocaleString('ko-KR', {
                month: 'long',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              })} · ${describeBackup(offer.data)}`
            : undefined
        }
        confirmLabel="되돌리기"
        cancelLabel="지금 그대로"
        onDismiss={() => {
          // Closed without choosing: the address is not taken into use either.
          setOffer(null);
          toast.show('주소를 연결하지 않았어요', 'info');
        }}
        onCancel={() => {
          const o = offer;
          setOffer(null);
          if (o) void connect(o.key);
        }}
        onConfirm={async () => {
          const o = offer;
          setOffer(null);
          if (!o) return;
          try {
            restoreServerBackup(o.data, o.key);
          } catch (e) {
            // Nothing was taken into use: the address stays unconnected.
            toast.show(e instanceof Error ? e.message : '복원하지 못했어요', 'error');
            return;
          }
          // Taken back into use (if it had been replaced) before the reload cuts requests off.
          await retireAddress(o.key, false);
          window.location.reload();
        }}
      />
      <Sheet
        open={blank !== null}
        keep
        onClose={() => {
          setBlank(null);
          toast.show('주소를 연결하지 않았어요', 'info');
        }}
        title="이 기기는 비어 있어요"
      >
        <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>
          서버에 이 주소의 백업이 없어요
        </p>
        <div className="mt-4 space-y-2">
          <button
            type="button"
            disabled={restoring}
            onClick={() => fileInput.current?.click()}
            className="tap flex h-12 w-full items-center justify-center rounded-2xl"
            style={{
              background: 'var(--color-primary)',
              color: '#fff',
              fontSize: 'var(--text-base)',
              fontWeight: 700,
            }}
          >
            {restoring ? '복원하는 중…' : '백업 파일 먼저 복원'}
          </button>
          <button
            type="button"
            disabled={restoring}
            onClick={() => {
              const next = blank;
              setBlank(null);
              if (next) void connect(next);
            }}
            className="tap flex h-12 w-full items-center justify-center rounded-2xl"
            style={{
              background: 'var(--color-gray-100)',
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 700,
            }}
          >
            빈 장부로 시작
          </button>
          <button
            type="button"
            disabled={restoring}
            onClick={() => {
              setBlank(null);
              toast.show('주소를 연결하지 않았어요', 'info');
            }}
            className="tap flex h-10 w-full items-center justify-center"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
          >
            취소
          </button>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void restoreFileThenConnect(f);
          }}
        />
      </Sheet>
    </>
  );
}

/** Paste the address a Shortcut already posts to. */
function AdoptAddress({
  onAdopt,
  busy,
  autoFocus,
}: {
  onAdopt: (key: string) => void;
  /** The pasted address is being looked up. */
  busy?: boolean;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const bad = text.trim() !== '' && extractInboxKey(text) === null;
  useEffect(() => {
    if (!autoFocus) return;
    input.current?.focus();
    input.current?.scrollIntoView({ block: 'center' });
  }, [autoFocus]);
  const paste = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (!take(clip)) setText(clip.trim().slice(0, 300));
    } catch {
      // No clipboard access (or the permission bubble was dismissed): type or paste by hand.
      input.current?.focus();
    }
  };
  const take = (raw: string) => {
    const key = extractInboxKey(raw);
    if (!key) return false;
    setText('');
    onAdopt(key);
    return true;
  };
  return (
    <form
      className="relative"
      onSubmit={(e) => {
        e.preventDefault();
        take(text);
      }}
    >
      <input
        ref={input}
        disabled={busy}
        value={text}
        onChange={(e) => {
          const v = e.target.value;
          // A pasted address arrives in one go and needs no further tap; one
          // typed by hand is not cut short at the first length that would do.
          const pasted = v.length - text.length > 1;
          if (!(pasted && isInboxAddress(v) && take(v))) setText(v);
        }}
        placeholder={busy ? '확인하는 중…' : '단축어에 넣어둔 주소'}
        aria-label="단축어에 넣어둔 주소"
        aria-invalid={bad}
        inputMode="url"
        enterKeyHint="done"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        className="h-12 w-full min-w-0 rounded-2xl pl-4 pr-[104px] outline-none"
        style={{
          background: 'var(--color-gray-100)',
          color: 'var(--color-text-1)',
          fontSize: 'var(--text-base)',
          fontWeight: 500,
          boxShadow: bad ? 'inset 0 0 0 1.5px var(--color-danger)' : undefined,
        }}
      />
      <button
        type="button"
        onClick={paste}
        disabled={busy}
        className="tap absolute right-1.5 top-1.5 flex h-9 items-center gap-1 rounded-xl px-3"
        style={{
          background: 'var(--color-primary-soft)',
          color: 'var(--color-primary-ink)',
          fontSize: 'var(--text-xs)',
          fontWeight: 700,
        }}
      >
        <ClipboardPaste size={14} strokeWidth={2.6} />
        붙여넣기
      </button>
    </form>
  );
}

function HeroChip({ label, tone }: { label: string; tone: 'good' | 'warn' | 'muted' }) {
  const bg =
    tone === 'good'
      ? 'var(--color-primary-soft)'
      : tone === 'warn'
        ? 'var(--color-danger-soft)'
        : 'var(--color-gray-100)';
  const fg =
    tone === 'good'
      ? 'var(--color-primary-ink)'
      : tone === 'warn'
        ? 'var(--color-danger-ink)'
        : 'var(--color-text-2)';
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2.5 py-1"
      style={{ background: bg, color: fg, fontSize: 'var(--text-xxs)', fontWeight: 600 }}
    >
      {tone === 'good' && <Check size={11} strokeWidth={3} />}
      {label}
    </span>
  );
}

function StepCard({
  n,
  icon: Icon,
  title,
  children,
}: {
  n?: number;
  icon: typeof BellRing;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="px-5 pb-3">
      <div className="rounded-2xl px-4 pb-4 pt-3.5" style={{ background: 'var(--color-card)' }}>
        <div className="mb-3 flex items-center gap-2">
          {n !== undefined ? (
            <span
              className="tnum flex h-6 w-6 items-center justify-center rounded-full"
              style={{
                background: 'var(--color-gray-100)',
                color: 'var(--color-text-2)',
                fontSize: 'var(--text-xs)',
                fontWeight: 700,
              }}
            >
              {n}
            </span>
          ) : (
            <Icon size={17} strokeWidth={2.4} color="var(--color-text-2)" />
          )}
          <h2 style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-lg)', fontWeight: 700 }}>
            {title}
          </h2>
        </div>
        {children}
      </div>
    </section>
  );
}

/** A section only needed now and then, closed until tapped (or opened by a link to it). */
function Fold({
  icon: Icon,
  title,
  defaultOpen = false,
  children,
}: {
  icon: typeof BellRing;
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);
  return (
    <section className="px-5 pb-3">
      <div className="rounded-2xl" style={{ background: 'var(--color-card)' }}>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="tap flex w-full items-center gap-2 px-4 py-3.5 text-left"
        >
          <Icon size={17} strokeWidth={2.4} color="var(--color-text-2)" />
          <span
            className="flex-1"
            style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 700 }}
          >
            {title}
          </span>
          <ChevronDown
            size={18}
            strokeWidth={2.4}
            color="var(--color-text-3)"
            style={{
              transform: open ? 'rotate(180deg)' : undefined,
              transition: 'transform 160ms',
            }}
          />
        </button>
        {open && <div className="px-4 pb-4">{children}</div>}
      </div>
    </section>
  );
}

type Step = { title: string; detail?: string; copy?: boolean };

const GUIDES: Record<
  'notification' | 'sms' | 'applepay',
  { label: string; badge: string; steps: Step[] }
> = {
  notification: {
    label: '카드앱 알림',
    badge: 'iOS 27+',
    steps: [
      { title: '단축어 앱 → 아래 ‘자동화’ 탭 → 오른쪽 위 ＋' },
      {
        title: '‘알림’ 고르고, 앱에서 카드사 앱 선택',
        detail:
          '신한 SOL페이, KB Pay, 현대카드, 토스처럼 결제 알림이 오는 앱. 여러 개 골라도 돼요.',
      },
      {
        title: '필터 추가 → 메시지에 ‘승인’ 포함',
        detail:
          '광고·로그인 알림은 빼고 결제 알림만 보내요. 알림에 ‘승인’ 대신 ‘결제’라고 오면 ‘결제’로.',
      },
      { title: '‘즉시 실행’ 선택, ‘실행 시 알림’ 끄기 → 다음' },
      { title: '‘새로운 빈 자동화’ → 동작 추가 → ‘URL의 콘텐츠 가져오기’' },
      { title: 'URL 칸에 내 전용 주소 붙여넣기', copy: true },
      {
        title: '동작을 펼쳐서 방법 POST, 요청 본문 JSON',
        detail: '‘새로운 필드 추가’ → 텍스트 → 키는 text, 값은 변수 ‘단축어 입력’.',
      },
      {
        title: '(선택) 동작 추가 → ‘알림 보기’ → 내용에 ‘URL의 콘텐츠’',
        detail: '기록될 때마다 “가계부 ✓ 12,500원 · GS25” 배너가 떠요. 조용히 쓰려면 생략.',
      },
      {
        title: '은행 앱은 메시지에 ‘입금’ 하나, ‘출금’ 하나 더 만들기',
        detail: '받은 돈은 수입으로, 내 계좌끼리 옮긴 돈은 이체로 적혀요.',
      },
    ],
  },
  sms: {
    label: '문자',
    badge: 'iOS 17+',
    steps: [
      {
        title: '카드사에 승인 문자(SMS) 알림 신청',
        detail: '앱 푸시만 받고 있다면 필요해요. 보통 월 300원 안팎, 카드사 앱에서 신청해요.',
      },
      { title: '단축어 → 자동화 → ＋ → ‘메시지’' },
      { title: '‘메시지에 포함’에 ‘승인’ 입력', detail: '보낸 사람을 카드사 번호로 정해도 돼요.' },
      { title: '‘즉시 실행’ → 다음 → ‘새로운 빈 자동화’' },
      { title: '동작 ‘URL의 콘텐츠 가져오기’ → URL에 내 전용 주소', copy: true },
      { title: '방법 POST, 요청 본문 JSON, 필드 text = 변수 ‘단축어 입력’' },
      {
        title: '은행 문자는 ‘입금’ 하나, ‘출금’ 하나 더 만들기',
        detail: '받은 돈은 수입으로, 내 계좌끼리 옮긴 돈은 이체로 적혀요.',
      },
    ],
  },
  applepay: {
    label: 'Apple Pay',
    badge: 'iOS 17+',
    steps: [
      {
        title: '단축어 → 자동화 → ＋ → ‘거래’',
        detail: 'Apple Pay로 결제하는 카드일 때만 쓸 수 있어요.',
      },
      { title: '카드 고르고 ‘즉시 실행’ → 다음 → ‘새로운 빈 자동화’' },
      { title: '동작 ‘URL의 콘텐츠 가져오기’ → URL에 내 전용 주소', copy: true },
      {
        title: '방법 POST, 요청 본문 JSON',
        detail:
          '필드 text에 ‘단축어 입력’의 금액, 한 칸 띄우고 가맹점(판매처)을, 필드 title에 카드 이름을 넣어요. 변수를 탭하면 항목을 고를 수 있어요.',
      },
    ],
  },
};

function ShortcutGuide({ onCopy }: { onCopy: () => void }) {
  const [tab, setTab] = useState<keyof typeof GUIDES>('notification');
  const guide = GUIDES[tab];
  return (
    <div>
      <div
        className="grid grid-cols-3 gap-1 rounded-xl p-1"
        style={{ background: 'var(--color-gray-100)' }}
      >
        {(Object.keys(GUIDES) as Array<keyof typeof GUIDES>).map((k) => {
          const on = k === tab;
          return (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className="tap rounded-lg py-2"
              style={{
                background: on ? 'var(--color-thumb)' : 'transparent',
                boxShadow: on ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
              }}
            >
              <span
                className="block"
                style={{
                  color: on ? 'var(--color-text-1)' : 'var(--color-text-3)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 700,
                }}
              >
                {GUIDES[k].label}
              </span>
              <span
                className="block"
                style={{
                  color: 'var(--color-text-3)',
                  fontSize: 'var(--text-xxs)',
                  fontWeight: 500,
                }}
              >
                {GUIDES[k].badge}
              </span>
            </button>
          );
        })}
      </div>
      <ol className="mt-3 space-y-2.5">
        {guide.steps.map((s, i) => (
          <li key={s.title} className="flex gap-2.5">
            <span
              className="tnum mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
              style={{
                background: 'var(--color-primary-soft)',
                color: 'var(--color-primary-ink)',
                fontSize: 'var(--text-xxs)',
                fontWeight: 700,
              }}
            >
              {i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p
                style={{
                  color: 'var(--color-text-1)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 600,
                  lineHeight: 1.45,
                }}
              >
                {s.title}
              </p>
              {s.detail && (
                <p
                  className="mt-0.5"
                  style={{
                    color: 'var(--color-text-3)',
                    fontSize: 'var(--text-xxs)',
                    lineHeight: 1.45,
                  }}
                >
                  {s.detail}
                </p>
              )}
              {s.copy && (
                <button
                  type="button"
                  onClick={onCopy}
                  className="tap mt-1.5 inline-flex items-center gap-1 rounded-full px-3 py-1.5"
                  style={{
                    background: 'var(--color-primary)',
                    color: '#fff',
                    fontSize: 'var(--text-xxs)',
                    fontWeight: 700,
                  }}
                >
                  <Copy size={12} strokeWidth={2.6} />내 전용 주소 복사
                </button>
              )}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function CardLinks() {
  const toast = useToast();
  const { accounts, update } = useAllAccounts();
  const linkable = accounts.filter((a) => a.type === 'card' || a.type === 'bank');
  if (linkable.length === 0) {
    return (
      <p style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}>
        연결할 카드·계좌가 없어요
      </p>
    );
  }
  return (
    <div className="overflow-hidden rounded-xl" style={{ background: 'var(--color-gray-50)' }}>
      {linkable.map((a, i) => (
        <CardLinkRow
          key={a.id}
          account={a}
          last={i === linkable.length - 1}
          onSave={(last4) => {
            // Clearing the digits also forgets what the notices taught about this account.
            update(a.id, last4 ? { last4 } : { last4: undefined, cards: undefined });
            toast.show(last4 ? `${a.name} ****${last4} 연결` : `${a.name} 연결 해제`, 'info');
          }}
        />
      ))}
    </div>
  );
}

function CardLinkRow({
  account,
  last,
  onSave,
}: {
  account: Account;
  last: boolean;
  onSave: (last4: string) => void;
}) {
  const [draft, setDraft] = useState(account.last4 ?? '');
  useEffect(() => setDraft(account.last4 ?? ''), [account.last4]);
  return (
    <div
      className="flex items-center gap-3 px-3 py-2.5"
      style={{ borderBottom: last ? 'none' : '1px solid var(--color-divider)' }}
    >
      {account.type === 'card' ? (
        <CardIcon name={account.bank || account.name} size={30} />
      ) : (
        <BankIcon name={account.bank || account.name} size={32} />
      )}
      <div className="min-w-0 flex-1">
        <p
          className="truncate"
          style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
        >
          {account.name}
        </p>
        <p
          className="truncate"
          style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
        >
          {account.cards?.length
            ? account.cards.map(cardLabel).join(' · ')
            : account.bank || (account.type === 'card' ? '카드' : '계좌')}
        </p>
      </div>
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, '').slice(0, 4))}
        onBlur={() => {
          if (draft !== (account.last4 ?? '') && (draft.length === 4 || draft.length === 0))
            onSave(draft);
        }}
        inputMode="numeric"
        placeholder="끝 4자리"
        aria-label={`${account.name} 카드 끝 4자리`}
        className="tnum h-9 w-[84px] rounded-lg px-2 text-center outline-none"
        style={{
          background: 'var(--color-card)',
          color: 'var(--color-text-1)',
          fontSize: 'var(--text-sm)',
          fontWeight: 600,
          letterSpacing: draft ? '0.12em' : undefined,
        }}
      />
    </div>
  );
}

/**
 * A dry run: what a pasted notice is read as here, and — on request — what the
 * server would answer the Shortcut. Nothing is queued and no row is written.
 */
function TestPanel({ inboxKey }: { inboxKey: string }) {
  const [text, setText] = useState('');
  const [reply, setReply] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const deferred = useDeferredValue(text);
  const preview = useMemo(
    () => (deferred.trim() ? previewNotification(deferred) : null),
    [deferred],
  );

  const edit = (v: string) => {
    setText(v);
    setReply(null);
  };
  const paste = async () => {
    try {
      edit((await navigator.clipboard.readText()).slice(0, 2000));
    } catch {
      /* no clipboard access: paste into the box by hand */
    }
  };
  const send = async () => {
    setSending(true);
    try {
      setReply(await dryRunNotification(inboxKey, text));
    } catch {
      setReply('⚠ 서버에 닿지 못했어요 — 인터넷 연결을 확인해 주세요');
    } finally {
      setSending(false);
    }
  };

  const ok = preview?.result.ok ? preview.result.notice : null;
  const bill =
    preview && !preview.result.ok && preview.result.reason === 'bill' ? preview.result.bill : null;
  return (
    <div>
      <div className="relative">
        <textarea
          value={text}
          onChange={(e) => edit(e.target.value)}
          rows={4}
          placeholder="결제 알림 문구"
          className="w-full resize-none rounded-xl px-3.5 py-3 pr-[96px] outline-none"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-sm)',
            fontWeight: 500,
            lineHeight: 1.5,
          }}
        />
        <button
          type="button"
          onClick={paste}
          className="tap absolute right-2 top-2 flex h-8 items-center gap-1 rounded-lg px-2.5"
          style={{
            background: 'var(--color-primary-soft)',
            color: 'var(--color-primary-ink)',
            fontSize: 'var(--text-xs)',
            fontWeight: 700,
          }}
        >
          <ClipboardPaste size={13} strokeWidth={2.6} />
          붙여넣기
        </button>
      </div>

      {preview && (
        <div
          className="mt-2 rounded-xl px-3.5 py-3"
          style={{ background: ok || bill ? 'var(--color-primary-soft)' : 'var(--color-gray-100)' }}
        >
          {ok ? (
            <>
              <div className="flex items-center gap-2.5">
                {preview.cat && (
                  <MerchantAvatar merchant={ok.merchant} catId={preview.cat} size={32} badge />
                )}
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate"
                    style={{
                      color: 'var(--color-text-1)',
                      fontSize: 'var(--text-sm)',
                      fontWeight: 700,
                    }}
                  >
                    {noticeSummary(ok)}
                  </p>
                  <p
                    className="truncate"
                    style={{
                      color: 'var(--color-text-2)',
                      fontSize: 'var(--text-xxs)',
                      fontWeight: 500,
                    }}
                  >
                    {[
                      ok.kind === 'cancel' ? '승인취소' : CATEGORIES[preview.cat ?? '']?.name,
                      preview.account?.name,
                      ok.issuer ? `${ok.issuer}${ok.last4 ? ` ${ok.last4}` : ''}` : null,
                      ok.installment ? `${ok.installment}개월` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
              </div>
              {ok.date && (
                <p
                  className="mt-1.5"
                  style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xxs)' }}
                >
                  {ok.date.toLocaleString('ko-KR', {
                    month: 'long',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </p>
              )}
            </>
          ) : bill ? (
            <p
              style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
            >
              {billSummary(bill)} — 기록 없이 카드에 반영
            </p>
          ) : (
            <p
              style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-xs)', fontWeight: 500 }}
            >
              {preview.result.ok ? '' : `${skipLabel(preview.result.reason)} — 기록하지 않아요`}
            </p>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={send}
        disabled={!text.trim() || sending}
        className="tap mt-2.5 flex h-11 w-full items-center justify-center gap-1.5 rounded-xl"
        style={{
          background: text.trim() ? 'var(--color-text-1)' : 'var(--color-gray-200)',
          color: text.trim() ? 'var(--color-card)' : 'var(--color-text-4)',
          fontSize: 'var(--text-sm)',
          fontWeight: 700,
        }}
      >
        <Send size={15} strokeWidth={2.6} />
        {sending ? '확인하는 중…' : '서버 답장 보기'}
      </button>
      {reply && (
        <p
          className="mt-2 whitespace-pre-wrap rounded-xl px-3.5 py-3"
          style={{
            background: reply.startsWith('⚠') ? 'var(--color-danger-soft)' : 'var(--color-gray-50)',
            color: reply.startsWith('⚠') ? 'var(--color-danger-ink)' : 'var(--color-text-1)',
            fontSize: 'var(--text-xs)',
            fontWeight: 600,
            lineHeight: 1.5,
          }}
        >
          {reply}
        </p>
      )}
    </div>
  );
}
