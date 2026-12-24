'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { isAppPath } from '@/lib/alert-day';

/**
 * Registers /sw.js (offline copy of the app) in production. In development it
 * removes any registration instead — a worker serving saved chunks would fight
 * hot reload. A tapped notification asks the open app, through the worker, for
 * the screen it is about.
 */
export default function ServiceWorker() {
  const router = useRouter();
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type !== 'open' || !isAppPath(e.data.href)) return;
      // Told that it was heard, so the worker does not load the page instead.
      e.ports[0]?.postMessage('ok');
      router.push(e.data.href);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    // Messages sent before the page was ready are held until this.
    navigator.serviceWorker.startMessages();
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [router]);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    if (process.env.NODE_ENV !== 'production') {
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => {
          for (const r of regs) r.unregister();
        })
        .catch(() => {});
      return;
    }
    const register = () => {
      // updateViaCache 'none': the browser must not serve sw.js itself from its HTTP cache.
      navigator.serviceWorker
        .register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .catch(() => {});
    };
    // After load, so it never competes with the first paint.
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }, []);
  return null;
}
