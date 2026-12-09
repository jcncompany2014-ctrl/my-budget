'use client';

import {
  ArrowDownLeft,
  ArrowLeftRight,
  BadgeCheck,
  Banknote,
  BarChart3,
  BellRing,
  CalendarClock,
  ChartPie,
  ClipboardCheck,
  CloudDownload,
  CloudUpload,
  CreditCard,
  FileInput,
  FileSpreadsheet,
  Gauge,
  HandCoins,
  Hourglass,
  LayoutGrid,
  type LucideIcon,
  Receipt,
  RefreshCw,
  Repeat,
  ScrollText,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Target,
  TrendingUp,
  TriangleAlert,
  Upload,
  User as UserIcon,
  Users,
  Wallet,
  WandSparkles,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMode } from '@/components/ModeProvider';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Sheet from '@/components/ui/Sheet';
import { lastAutoBackupAt, restoreLastAutoBackup } from '@/lib/auto-backup';
import { clearAll, downloadBackup, importBackup, unreadableRows } from '@/lib/backup';
import { cloudSyncConfigured } from '@/lib/cloud-sync';
import { downloadCSV, transactionsToCSV } from '@/lib/csv';
import { parseTransactionsCSV } from '@/lib/csv-import';
import { localDayKey } from '@/lib/dates';
import { useFavorites } from '@/lib/favorites';
import { holdsReady, useHolds } from '@/lib/holds';
import { useInboxKey } from '@/lib/inbox';
import {
  claimServerBackup,
  describeBackup,
  fetchServerBackup,
  listServerBackups,
  restoreServerBackup,
  type ServerBackupMeta,
  serverBackupFresh,
  setServerBackupOff,
  useServerBackup,
} from '@/lib/server-backup';
import { addTransactions, allTransactions } from '@/lib/storage';
import { KEYS, localStorageBytes, STORAGE_LIMIT_BYTES } from '@/lib/storage-keys';
import { readStorageValue } from '@/lib/store-factory';
import type { Account, CustomCategory } from '@/lib/types';

export default function SettingsPage() {
  const router = useRouter();
  const toast = useToast();
  const { mode } = useMode();
  const go = (href: string) => () => router.push(href);
  const { value: inboxKey } = useInboxKey();
  const inboxOn = !!inboxKey;
  const fileInput = useRef<HTMLInputElement>(null);
  const csvInput = useRef<HTMLInputElement>(null);
  const [confirming, setConfirming] = useState<null | 'reset' | 'restore-auto'>(null);
  // A backup file waiting for the user to confirm that it may replace current data.
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [storageBytes, setStorageBytes] = useState(0);
  // Read after mount — the prerendered HTML can't know it ("아직 없음" vs a date
  // was a hydration mismatch on every visit once a backup existed).
  const [lastBackup, setLastBackup] = useState<Date | null>(null);
  const { value: serverBackup } = useServerBackup();
  // null while the list is loading.
  const [serverDays, setServerDays] = useState<ServerBackupMeta[] | null>(null);
  const [serverOpen, setServerOpen] = useState(false);
  const [serverPick, setServerPick] = useState<ServerBackupMeta | null>(null);
  const [heldOpen, setHeldOpen] = useState(false);
  const [offOpen, setOffOpen] = useState(false);

  const { items: favorites } = useFavorites();
  const { items: holds } = useHolds();
  const holdsWaiting = useMemo(() => holdsReady(holds).length, [holds]);
  // A server copy saved within three days replaces the weekly local one (lib/auto-backup.ts).
  const serverActive = useMemo(
    () => serverBackupFresh(serverBackup, inboxKey),
    [serverBackup, inboxKey],
  );

  useEffect(() => {
    setStorageBytes(localStorageBytes());
    setLastBackup(lastAutoBackupAt());
  }, []);

  const openServerBackups = async () => {
    if (!inboxKey) return;
    setServerOpen(true);
    setServerDays(null);
    const list = await listServerBackups(inboxKey);
    if (!list) {
      setServerOpen(false);
      toast.show('서버에 연결하지 못했어요', 'error');
      return;
    }
    setServerDays(list);
  };

  /**
   * After a restore: what came back — with the rows left out because they
   * could not be read, if any, and then time to read that — and a reload, so
   * every screen starts from the restored data.
   */
  const restored = (message: string, unreadable: number) => {
    const left = unreadable > 0;
    toast.show(
      left ? `${message} · ${unreadable.toLocaleString('ko-KR')}건은 읽지 못해 뺐어요` : message,
      left ? 'info' : 'success',
    );
    // Long enough for the toast to be seen.
    setTimeout(() => window.location.reload(), left ? 1800 : 400);
  };

  const onServerRestore = async (id: string) => {
    if (!inboxKey) return;
    const got = await fetchServerBackup(inboxKey, id);
    const data = got.ok ? got.data : null;
    if (!data) {
      toast.show('백업을 가져오지 못했어요', 'error');
      return;
    }
    const unreadable = unreadableRows(data);
    try {
      restoreServerBackup(data, inboxKey);
    } catch {
      toast.show('백업으로 복원하지 못했어요', 'error');
      return;
    }
    restored(
      unreadable > 0
        ? `거래 ${(data.transactions.length - unreadable).toLocaleString('ko-KR')}건 복원 완료`
        : `${describeBackup(data)} 복원 완료`,
      unreadable,
    );
  };

  const onImport = async (file: File) => {
    try {
      const r = await importBackup(file);
      restored(`거래 ${r.transactions.toLocaleString('ko-KR')}건 복원 완료`, r.unreadable);
    } catch (e) {
      toast.show(e instanceof Error ? e.message : '복원 실패', 'error');
    }
  };

  // Statement rows are history: the balances typed in already include them (imp- ids).
  const importCSV = async (file: File) => {
    try {
      const { rows, skipped } = parseTransactionsCSV(await file.text(), {
        accounts: readStorageValue<Account[]>(KEYS.accounts, []).map((a) =>
          a.scope ? a : { ...a, scope: 'personal' as const },
        ),
        scope: mode,
        existing: allTransactions(),
        customCategories: readStorageValue<CustomCategory[]>(KEYS.customCategories, []),
      });
      if (rows.length === 0) {
        toast.show(
          skipped > 0 ? '새로 가져올 내역이 없어요' : 'CSV에서 거래를 찾지 못했어요',
          'error',
        );
        return;
      }
      addTransactions(rows);
      toast.show(
        skipped > 0 ? `${rows.length}건 가져옴 · ${skipped}건 건너뜀` : `${rows.length}건 가져옴`,
        'success',
      );
    } catch {
      toast.show('CSV를 읽지 못했어요', 'error');
    }
  };

  const exportCSV = async () => {
    const rows = allTransactions().filter((t) => (t.scope ?? 'personal') === mode);
    if (rows.length === 0) {
      toast.show('내보낼 거래가 없어요', 'info');
      return;
    }
    const names = Object.fromEntries(
      readStorageValue<Account[]>(KEYS.accounts, []).map((a) => [a.id, { name: a.name }]),
    );
    const label = mode === 'business' ? '사업' : '개인';
    if (await downloadCSV(`가계부-${label}-${localDayKey()}.csv`, transactionsToCSV(rows, names))) {
      toast.show(`${rows.length.toLocaleString('ko-KR')}건을 저장했어요`, 'success');
    }
  };

  const full = storageBytes / STORAGE_LIMIT_BYTES;

  return (
    <>
      <TopBar
        title="설정"
        right={
          <button
            type="button"
            onClick={() => router.back()}
            className="tap rounded-full px-3 py-2 text-sm font-semibold"
            style={{ color: 'var(--color-text-3)' }}
          >
            완료
          </button>
        }
      />

      <Section title="돈의 골격">
        <Row
          icon={ScrollText}
          iconBg="#2E3561"
          label="내 돈 원칙"
          onClick={go('/settings/principles')}
        />
        <Row icon={Target} iconBg="#F43F5E" label="목표" onClick={go('/goals')} />
        <Row icon={ClipboardCheck} iconBg="#00B956" label="돈 점검" onClick={go('/check')} />
        <Row
          icon={Hourglass}
          iconBg="#F59E0B"
          label="보류함"
          onClick={go('/holds')}
          right={holdsWaiting > 0 ? <Count n={holdsWaiting} /> : undefined}
        />
        <Row icon={Repeat} iconBg="#0EA5E9" label="구독 정리" onClick={go('/subscriptions')} />
        <Row icon={HandCoins} iconBg="#8B5CF6" label="빌려준 돈" onClick={go('/receivables')} />
      </Section>

      <Section title="계좌·자산">
        <Row icon={Wallet} iconBg="#3182F6" label="계좌" onClick={go('/settings/accounts')} />
        <Row icon={Banknote} iconBg="#EF4444" label="대출" onClick={go('/settings/loans')} />
        <Row
          icon={TrendingUp}
          iconBg="#00B956"
          label="투자"
          onClick={go('/settings/investments')}
        />
        {/* Always here: it is the only way to add the first one. */}
        <Row
          icon={CreditCard}
          iconBg="#BE185D"
          label="마이너스 통장"
          onClick={go('/settings/credit-line')}
        />
      </Section>

      <Section title="기록">
        <Row
          icon={BellRing}
          iconBg="#2E3561"
          label="카드 알림 자동 기록"
          onClick={go('/settings/auto-record')}
          right={<State text={inboxOn ? '켜짐' : '꺼짐'} on={inboxOn} />}
        />
        <Row
          icon={WandSparkles}
          iconBg="#EC4899"
          label="자동 분류 규칙"
          onClick={go('/settings/category-rules')}
        />
        <Row
          icon={LayoutGrid}
          iconBg="#8B5CF6"
          label="카테고리"
          onClick={go('/settings/categories')}
        />
        <Row icon={ChartPie} iconBg="#FF8A1F" label="예산" onClick={go('/settings/budgets')} />
        <Row
          icon={CalendarClock}
          iconBg="#0EA5E9"
          label="정기결제"
          onClick={go('/settings/recurring')}
        />
        {/* Favorites are made on the entry screen; this is the only place to remove one. */}
        {favorites.length > 0 && (
          <Row
            icon={Star}
            iconBg="#F59E0B"
            label="즐겨찾기 거래"
            onClick={go('/settings/favorites')}
          />
        )}
      </Section>

      <Section
        title="데이터"
        aside={
          storageBytes > 0 ? (
            <span
              className="tnum"
              style={{
                color: full > 0.8 ? 'var(--color-danger)' : 'var(--color-text-3)',
                fontSize: 'var(--text-xxs)',
                fontWeight: 700,
              }}
            >
              {(storageBytes / 1024 / 1024).toFixed(1)}MB /{' '}
              {(STORAGE_LIMIT_BYTES / 1024 / 1024).toFixed(0)}MB
            </span>
          ) : undefined
        }
      >
        {inboxOn && (
          <Row
            icon={CloudUpload}
            iconBg="#2E3561"
            label="서버 백업"
            subtitle={
              serverBackup.off
                ? '꺼짐'
                : serverBackup.held
                  ? '다른 기기의 백업이 더 새로워요 · 눌러서 선택'
                  : serverBackup.lastError
                    ? '올리지 못했어요'
                    : serverBackup.lastAt
                      ? `최근 ${shortDateTime(serverBackup.lastAt)}`
                      : '아직 없음'
            }
            right={<MiniSwitch on={!serverBackup.off} />}
            onClick={() =>
              serverBackup.off
                ? setServerBackupOff(false)
                : serverBackup.held
                  ? setHeldOpen(true)
                  : setOffOpen(true)
            }
          />
        )}
        {inboxOn && (
          <Row
            icon={CloudDownload}
            iconBg="#0EA5E9"
            label="서버 백업에서 복원"
            onClick={openServerBackups}
          />
        )}
        {serverActive && serverBackup.lastAt ? (
          <Row
            icon={RefreshCw}
            iconBg="#00B956"
            label="자동 백업"
            subtitle={`서버 · 최근 ${shortDateTime(serverBackup.lastAt)}`}
            right={<State text="변경 시" on />}
          />
        ) : (
          <Row
            icon={RefreshCw}
            iconBg="#00B956"
            label="자동 백업"
            subtitle={
              lastBackup ? `이 기기 · 최근 ${lastBackup.toLocaleDateString('ko-KR')}` : '아직 없음'
            }
            right={<State text="매주" on />}
            onClick={lastBackup ? () => setConfirming('restore-auto') : undefined}
          />
        )}
        <Row
          icon={Upload}
          iconBg="#3182F6"
          label="백업 파일 저장"
          onClick={async () => {
            if (await downloadBackup()) toast.show('백업 파일을 저장했어요', 'success');
          }}
        />
        <Row
          icon={ArrowDownLeft}
          iconBg="#0EA5E9"
          label="백업 파일로 복원"
          onClick={() => fileInput.current?.click()}
        />
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) setPendingFile(f);
            e.target.value = '';
          }}
        />
        <Row
          icon={FileSpreadsheet}
          iconBg="#8B5CF6"
          label="CSV 내보내기"
          onClick={() => void exportCSV()}
        />
        <Row
          icon={FileInput}
          iconBg="#94A3B8"
          label="CSV 가져오기"
          onClick={() => csvInput.current?.click()}
        />
        <input
          ref={csvInput}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importCSV(f);
            e.target.value = '';
          }}
        />
        <Row
          icon={ShieldCheck}
          iconBg="#14B8A6"
          label="데이터 점검"
          onClick={go('/settings/data-check')}
        />
        <Row
          icon={TriangleAlert}
          iconBg="#F04452"
          label="모든 데이터 초기화"
          danger
          onClick={() => setConfirming('reset')}
        />
      </Section>

      {mode === 'business' && (
        <Section title="사업">
          <Row icon={Receipt} iconBg="#EF4444" label="세금" onClick={go('/business/tax')} />
          <Row icon={BarChart3} iconBg="#8B5CF6" label="손익" onClick={go('/business/pnl')} />
          <Row icon={Gauge} iconBg="#FF8A1F" label="예산 · 고정비" onClick={go('/budget')} />
          <Row
            icon={ArrowLeftRight}
            iconBg="#3182F6"
            label="대표 ↔ 사업 정산"
            onClick={go('/reimburse')}
          />
          <Row
            icon={BadgeCheck}
            iconBg="#3182F6"
            label="수수료 · 인건비"
            onClick={go('/business/profile')}
          />
          <Row icon={Users} iconBg="#0EA5E9" label="거래처" onClick={go('/settings/vendors')} />
          {/* Always here: it is the only way to add the first one. */}
          <Row icon={UserIcon} iconBg="#3182F6" label="직원" onClick={go('/settings/employees')} />
        </Section>
      )}

      <Section title="앱">
        {cloudSyncConfigured() && (
          <Row
            icon={Sparkles}
            iconBg="#D97757"
            label="Claude 연결"
            onClick={go('/settings/claude')}
          />
        )}
        <Row icon={Search} iconBg="#94A3B8" label="검색" onClick={go('/search')} />
      </Section>
      <div className="h-6" />

      <ConfirmDialog
        open={confirming === 'reset'}
        title="모든 데이터를 초기화할까요?"
        description="저장된 모든 거래·계좌·예산이 사라져요. 백업 파일이 있으면 복원할 수 있어요."
        confirmLabel="초기화"
        danger
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          clearAll();
          toast.show('초기화 완료', 'info');
          setConfirming(null);
          window.location.replace('/');
        }}
      />
      <ConfirmDialog
        open={confirming === 'restore-auto'}
        title="자동 백업으로 되돌릴까요?"
        description={`${lastBackup?.toLocaleDateString('ko-KR') ?? ''} 백업으로 바뀌어요. 그 뒤에 기록한 내용은 사라져요.`}
        confirmLabel="되돌리기"
        danger
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          setConfirming(null);
          const r = restoreLastAutoBackup();
          if (typeof r === 'object') {
            restored('자동 백업으로 복원 완료', r.unreadable);
          } else if (r === 'none') {
            toast.show('자동 백업이 없어요', 'info');
          } else {
            toast.show(
              r === 'unreadable' ? '자동 백업을 읽지 못했어요' : '자동 백업으로 복원하지 못했어요',
              'error',
            );
          }
        }}
      />
      <Sheet open={serverOpen} onClose={() => setServerOpen(false)} title="서버 백업">
        {serverDays === null ? (
          <p className="py-8 text-center text-sm" style={{ color: 'var(--color-text-3)' }}>
            불러오는 중…
          </p>
        ) : serverDays.length === 0 ? (
          <p className="py-8 text-center text-sm" style={{ color: 'var(--color-text-3)' }}>
            저장된 백업이 없어요
          </p>
        ) : (
          <div
            className="mb-2 overflow-hidden rounded-2xl"
            style={{ background: 'var(--color-gray-50)' }}
          >
            {serverDays.map((b, i) => {
              // A copy that never uploaded has no id yet: every backup is another one's.
              const mine = !!serverBackup.device && b.device === serverBackup.device;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setServerPick(b)}
                  className="tap flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left"
                  style={{
                    borderBottom:
                      i === serverDays.length - 1 ? 'none' : '1px solid var(--color-divider)',
                  }}
                >
                  <span className="min-w-0">
                    <span style={{ color: 'var(--color-text-1)', fontSize: 15, fontWeight: 700 }}>
                      {shortDateTime(b.at)}
                    </span>
                    <span
                      className="ml-2"
                      style={{
                        color: mine ? 'var(--color-primary)' : 'var(--color-text-3)',
                        fontSize: 12,
                        fontWeight: 700,
                      }}
                    >
                      {mine ? '이 기기' : '다른 기기'}
                    </span>
                  </span>
                  <span className="tnum" style={{ color: 'var(--color-text-3)', fontSize: 12 }}>
                    {Math.max(1, Math.round(b.size / 1024)).toLocaleString('ko-KR')}KB
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </Sheet>
      <ConfirmDialog
        open={serverPick !== null}
        title={`${serverPick ? shortDateTime(serverPick.at) : ''} 백업으로 되돌릴까요?`}
        description={
          serverPick && !(serverBackup.device && serverPick.device === serverBackup.device)
            ? '이 기기 내용 전체가 다른 기기의 백업으로 바뀌어요.'
            : '그 뒤에 기록한 내용은 사라져요.'
        }
        confirmLabel="되돌리기"
        danger
        onCancel={() => setServerPick(null)}
        onConfirm={() => {
          const b = serverPick;
          setServerPick(null);
          setServerOpen(false);
          if (b) void onServerRestore(b.id);
        }}
      />
      <ConfirmDialog
        open={offOpen}
        title="서버 백업을 끌까요?"
        description="이 기기 내용이 서버에 올라가지 않아요. 앱을 다시 추가하면 끈 뒤 기록은 복원되지 않아요."
        confirmLabel="끄기"
        danger
        onCancel={() => setOffOpen(false)}
        onConfirm={() => {
          setOffOpen(false);
          setServerBackupOff(true);
          toast.show('서버 백업을 껐어요', {
            variant: 'info',
            action: { label: '되돌리기', onClick: () => setServerBackupOff(false) },
          });
        }}
      />
      {/* Held: keep this copy's ledger, or switch backup off (asked again first). */}
      <ConfirmDialog
        open={heldOpen}
        title="서버에 더 새 백업이 있어요"
        description="다른 기기나 예전에 쓰던 앱에서 올린 백업이에요. 이 기기 내용으로 계속 백업하거나, '서버 백업에서 복원'으로 그 백업을 가져올 수 있어요."
        confirmLabel="이 기기로 계속"
        cancelLabel="백업 끄기"
        onCancel={() => {
          setHeldOpen(false);
          setOffOpen(true);
        }}
        onDismiss={() => setHeldOpen(false)}
        onConfirm={() => {
          setHeldOpen(false);
          void claimServerBackup().then((r) =>
            toast.show(
              r === 'saved' || r === 'current'
                ? '이 기기 내용으로 백업했어요'
                : '백업하지 못했어요',
              r === 'saved' || r === 'current' ? 'success' : 'error',
            ),
          );
        }}
      />
      <ConfirmDialog
        open={pendingFile !== null}
        title="백업 파일로 복원할까요?"
        description="파일에 들어 있는 항목이 지금 데이터를 대신해요."
        confirmLabel="복원"
        danger
        onCancel={() => setPendingFile(null)}
        onConfirm={() => {
          const f = pendingFile;
          setPendingFile(null);
          if (f) void onImport(f);
        }}
      />
    </>
  );
}

/** "11월 17일 오후 7:02" */
function shortDateTime(iso: string): string {
  return new Date(iso).toLocaleString('ko-KR', {
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function MiniSwitch({ on }: { on: boolean }) {
  return (
    <span
      className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors"
      style={{ background: on ? 'var(--color-primary)' : 'var(--color-gray-300)' }}
    >
      <span
        className="absolute h-5 w-5 rounded-full bg-white shadow transition-transform"
        style={{ transform: on ? 'translateX(22px)' : 'translateX(2px)' }}
      />
    </span>
  );
}

/** A short state word on the right of a row. */
function State({ text, on }: { text: string; on?: boolean }) {
  return (
    <span
      style={{
        color: on ? 'var(--color-primary)' : 'var(--color-text-3)',
        fontSize: 'var(--text-xs)',
        fontWeight: 700,
      }}
    >
      {text}
    </span>
  );
}

/** How many things are waiting — a number, nothing else. */
function Count({ n }: { n: number }) {
  return (
    <span
      className="tnum inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5"
      style={{
        background: 'var(--color-primary)',
        color: '#fff',
        fontSize: 'var(--text-xxs)',
        fontWeight: 800,
      }}
    >
      {n}
    </span>
  );
}

function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="px-5 pb-2 pt-4">
      <div className="mb-2 flex items-center justify-between">
        <h2
          className="text-xs font-bold uppercase tracking-wider"
          style={{ color: 'var(--color-text-3)' }}
        >
          {title}
        </h2>
        {aside}
      </div>
      <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--color-card)' }}>
        {children}
      </div>
    </section>
  );
}

function RowIcon({ icon: Icon, tint }: { icon: LucideIcon; tint: string }) {
  return (
    <span
      aria-hidden
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 32,
        height: 32,
        borderRadius: 8,
        background: `${tint}1f`,
        color: tint,
        flexShrink: 0,
      }}
    >
      <Icon size={18} strokeWidth={2.2} />
    </span>
  );
}

function Row({
  label,
  subtitle,
  onClick,
  right,
  danger,
  icon,
  iconBg,
}: {
  label: string;
  subtitle?: string;
  onClick?: () => void;
  right?: React.ReactNode;
  danger?: boolean;
  icon?: LucideIcon;
  iconBg?: string;
}) {
  const Component = onClick ? 'button' : 'div';
  const tint = iconBg ?? (danger ? 'var(--color-danger)' : 'var(--color-text-2)');
  return (
    <Component
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`${onClick ? 'tap ' : ''}flex w-full items-center gap-3 px-4 py-3.5 text-left`}
      style={{ borderBottom: '1px solid var(--color-divider)' }}
    >
      {icon && <RowIcon icon={icon} tint={tint} />}
      <div className="min-w-0 flex-1">
        <p
          className="text-[15px] font-semibold"
          style={{ color: danger ? 'var(--color-danger)' : 'var(--color-text-1)' }}
        >
          {label}
        </p>
        {subtitle && (
          <p className="mt-0.5 truncate text-xs" style={{ color: 'var(--color-text-3)' }}>
            {subtitle}
          </p>
        )}
      </div>
      {right}
      {onClick && !right && (
        <svg viewBox="0 0 24 24" width={18} height={18} fill="none" aria-hidden>
          <path
            d="M9 6l6 6-6 6"
            stroke="var(--color-text-3)"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </Component>
  );
}
