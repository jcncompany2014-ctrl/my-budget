'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { haptics } from '@/lib/haptics';
import { ADD_HREF, WARM_ROUTES } from '@/lib/nav';

type Tab = {
  href: string;
  label: string;
  icon: (active: boolean) => React.ReactNode;
};

/** The open tab is drawn filled, in ink; colour is left to the money on the screen. */
const ink = (active: boolean) => (active ? 'var(--color-text-1)' : 'var(--color-text-3)');

const TABS: Tab[] = [
  {
    href: '/',
    label: '홈',
    icon: (active) => (
      <svg viewBox="0 0 24 24" fill="none" width={26} height={26} aria-hidden>
        <path
          d="M4 10.6 12 4l8 6.6V19a1.6 1.6 0 0 1-1.6 1.6h-3.6V15a1 1 0 0 0-1-1h-3.6a1 1 0 0 0-1 1v5.6H5.6A1.6 1.6 0 0 1 4 19v-8.4Z"
          fill={active ? ink(true) : 'none'}
          stroke={ink(active)}
          strokeWidth={1.8}
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    href: '/list',
    label: '내역',
    icon: (active) => (
      <svg viewBox="0 0 24 24" fill="none" width={26} height={26} aria-hidden>
        <path
          d="M5.5 3.8h13v16.6l-2.2-1.5-2.1 1.5-2.2-1.5-2.2 1.5-2.1-1.5-2.2 1.5V3.8Z"
          fill={active ? ink(true) : 'none'}
          stroke={ink(active)}
          strokeWidth={1.8}
          strokeLinejoin="round"
        />
        <path
          d="M9 8.6h6M9 12.4h6"
          stroke={active ? 'var(--color-card)' : ink(false)}
          strokeWidth={1.8}
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    href: '/stats',
    label: '통계',
    icon: (active) => (
      <svg viewBox="0 0 24 24" fill="none" width={26} height={26} aria-hidden>
        {[
          [4.4, 12],
          [10.1, 4.2],
          [15.8, 8.6],
        ].map(([x, y]) => (
          <rect
            key={x}
            x={x}
            y={y}
            width={3.8}
            height={19.8 - y}
            rx={1.3}
            fill={active ? ink(true) : 'none'}
            stroke={ink(active)}
            strokeWidth={1.8}
          />
        ))}
      </svg>
    ),
  },
  {
    href: '/wallet',
    label: '자산',
    icon: (active) => (
      <svg viewBox="0 0 24 24" fill="none" width={26} height={26} aria-hidden>
        <rect
          x={3.4}
          y={5.6}
          width={17.2}
          height={13.6}
          rx={3}
          fill={active ? ink(true) : 'none'}
          stroke={ink(active)}
          strokeWidth={1.8}
        />
        <path
          d="M15.2 12.4h2"
          stroke={active ? 'var(--color-card)' : ink(false)}
          strokeWidth={2}
          strokeLinecap="round"
        />
      </svg>
    ),
  },
];

const LONG_PRESS_MS = 380;

export default function BottomNav() {
  const pathname = usePathname();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const pressTimer = useRef<number | null>(null);
  const longPressed = useRef(false);

  // router.push() targets are not prefetched the way <Link>s are; without this
  // the first tap on + waited on the network before the screen changed.
  // Prefetched routes expire, so they are warmed again whenever the app comes back.
  useEffect(() => {
    const warm = () => {
      if (document.visibilityState !== 'visible') return;
      for (const href of WARM_ROUTES) router.prefetch(href);
    };
    warm();
    document.addEventListener('visibilitychange', warm);
    return () => document.removeEventListener('visibilitychange', warm);
  }, [router]);

  const endPress = () => {
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };

  const tabs = TABS;
  const left = tabs.slice(0, 2);
  const right = tabs.slice(2);

  return (
    <>
      <nav
        className="sticky bottom-0 z-40 flex items-center justify-around border-t px-2"
        style={{
          borderColor: 'var(--color-divider)',
          background: 'var(--color-card)',
          // The bar itself stays 60px; the home-indicator inset is added below it.
          height: 'calc(60px + env(safe-area-inset-bottom))',
          paddingBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        {left.map((tab) => (
          <NavItem key={tab.href} tab={tab} active={pathname === tab.href} />
        ))}

        {/* Tap goes straight to entering an expense (the everyday case); a long
            press opens the menu with 수입 · 이체 · 빠른 입력. */}
        <button
          type="button"
          onPointerDown={() => {
            longPressed.current = false;
            pressTimer.current = window.setTimeout(() => {
              longPressed.current = true;
              haptics.medium();
              setMenuOpen(true);
            }, LONG_PRESS_MS);
          }}
          onPointerUp={endPress}
          onPointerLeave={endPress}
          onPointerCancel={endPress}
          onContextMenu={(e) => e.preventDefault()}
          onClick={() => {
            if (longPressed.current) return;
            haptics.light();
            router.push(ADD_HREF);
          }}
          // In the bar, not over it: nothing on the page sits under the button.
          className="tap mx-1 flex h-11 w-14 shrink-0 items-center justify-center rounded-xl"
          style={{ background: 'var(--color-primary)' }}
          aria-label="추가"
        >
          <svg viewBox="0 0 24 24" fill="none" width={26} height={26}>
            <path d="M12 5v14M5 12h14" stroke="#fff" strokeWidth={2.6} strokeLinecap="round" />
          </svg>
        </button>

        {right.map((tab) => (
          <NavItem key={tab.href} tab={tab} active={pathname === tab.href} />
        ))}
      </nav>

      {menuOpen && (
        <ActionMenu
          onClose={() => setMenuOpen(false)}
          onPick={(href) => {
            haptics.light();
            setMenuOpen(false);
            router.push(href);
          }}
        />
      )}
    </>
  );
}

function NavItem({ tab, active }: { tab: Tab; active: boolean }) {
  return (
    <Link
      href={tab.href}
      onClick={() => {
        if (!active) haptics.light();
      }}
      className="tap relative flex flex-1 flex-col items-center justify-center gap-0.5"
    >
      {tab.icon(active)}
      <span
        style={{
          fontSize: 'var(--text-xxs)',
          fontWeight: active ? 700 : 500,
          color: active ? 'var(--color-text-1)' : 'var(--color-text-3)',
        }}
      >
        {tab.label}
      </span>
    </Link>
  );
}

function ActionMenu({ onClose, onPick }: { onClose: () => void; onPick: (href: string) => void }) {
  return (
    <div
      className="fixed inset-0 z-[90] flex items-end justify-center"
      style={{ background: 'var(--color-scrim)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-[440px] rounded-t-3xl p-5 pt-4"
        style={{
          background: 'var(--color-elev)',
          paddingBottom: 'calc(env(safe-area-inset-bottom) + 20px)',
          animation: 'slide-up 180ms var(--ease-out)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="mx-auto mb-4 h-1 w-10 rounded-full"
          style={{ background: 'var(--color-gray-200)' }}
        />

        <div className="grid grid-cols-2 gap-2">
          <Action
            icon={<MinusIcon />}
            label="지출"
            tone="danger"
            onClick={() => onPick('/add?type=expense')}
          />
          <Action
            icon={<PlusIcon />}
            label="수입"
            tone="primary"
            onClick={() => onPick('/add?type=income')}
          />
          <Action
            icon={<TransferIcon />}
            label="이체"
            tone="neutral"
            onClick={() => onPick('/transfer')}
          />
          <Action
            icon={<BoltIcon />}
            label="빠른 입력"
            tone="neutral"
            onClick={() => onPick('/quick-add')}
          />
        </div>

        <button
          type="button"
          onClick={onClose}
          className="tap mt-3 h-12 w-full rounded-xl"
          style={{
            background: 'var(--color-gray-100)',
            color: 'var(--color-text-1)',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
          }}
        >
          닫기
        </button>
      </div>
    </div>
  );
}

function Action({
  icon,
  label,
  tone,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  tone: 'primary' | 'danger' | 'neutral';
  onClick: () => void;
}) {
  const mark =
    tone === 'primary'
      ? 'var(--color-primary)'
      : tone === 'danger'
        ? 'var(--color-danger)'
        : 'var(--color-gray-500)';
  return (
    <button
      type="button"
      onClick={onClick}
      className="tap flex flex-col items-center justify-center gap-2 rounded-2xl py-5"
      style={{ background: 'var(--color-gray-100)' }}
    >
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-full"
        style={{
          width: 44,
          height: 44,
          background: mark,
          color: '#fff',
          lineHeight: 1,
        }}
      >
        {icon}
      </span>
      <span style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)', fontWeight: 600 }}>
        {label}
      </span>
    </button>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" width={22} height={22} fill="none" aria-hidden>
      <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" />
    </svg>
  );
}
function MinusIcon() {
  return (
    <svg viewBox="0 0 24 24" width={22} height={22} fill="none" aria-hidden>
      <path d="M5 12h14" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" />
    </svg>
  );
}
function TransferIcon() {
  return (
    <svg viewBox="0 0 24 24" width={22} height={22} fill="none" aria-hidden>
      <path
        d="M7 8h11l-3-3M17 16H6l3 3"
        stroke="currentColor"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
function BoltIcon() {
  return (
    <svg viewBox="0 0 24 24" width={22} height={22} fill="currentColor" aria-hidden>
      <path d="M13 2L4 14h7l-1 8 9-12h-7z" />
    </svg>
  );
}
