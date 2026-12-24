/*
 * Service worker: makes the installed app open and work without a connection.
 * All data lives in the browser, so the only thing the network is needed for
 * is the app itself — this keeps a copy of it.
 *
 *   /_next/static/*   cache-first   (file names carry a content hash)
 *   page navigations  network-first, the saved copy when offline, on a 5xx or after 2.5 s
 *   /api/*, other origins, non-GET   untouched
 *
 * It also shows the morning notification (api/push) and opens the screen it
 * is about when it is tapped.
 *
 * Plain JS on purpose: it is served as-is from /public, outside the bundler.
 */
const VERSION = 'v3';
const PAGES = `pages-${VERSION}`;
const STATIC = `static-${VERSION}`;
const MAX_STATIC = 400;
const NAV_TIMEOUT_MS = 2500;

// Screens worth having offline even if they were never opened while online.
// Real screens only — a redirect-only route is never saved (see savePage).
const CORE = [
  '/',
  '/list',
  '/stats',
  '/wallet',
  '/add',
  '/quick-add',
  '/transfer',
  '/tx',
  '/tx/edit',
  '/calendar',
  '/inbox',
  '/budget',
  '/reimburse',
  '/search',
  '/merchant',
  '/settings',
  // 돈의 골격: the monthly check and what it opens.
  '/check',
  '/holds',
  '/subscriptions',
  '/receivables',
  '/settings/principles',
  '/reports/closing',
  // 사업: the screens the business home opens.
  '/business/tax',
  '/business/pnl',
  '/business/cashflow',
];

// The copy is made while installing: the open page keeps using the network
// (and any older worker) meanwhile, and the worker that takes over has it.
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(precache());
});

// Fetches wait while a worker activates, so activation only clears old caches
// and takes over the open pages — nothing slow.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n !== PAGES && n !== STATIC).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

async function precache() {
  // One at a time — never competes with the page for bandwidth.
  for (const path of CORE) await savePage(path).catch(() => {});
  await trim().catch(() => {});
}

/** One saved shell per route: /tx?id=a and /tx?id=b are the same page. */
const pageKey = (url) => url.origin + url.pathname;

/** The hashed files a page's HTML refers to. */
const assetPaths = (html) =>
  new Set(html.match(/\/_next\/static\/[^"'\\\s<>)]+\.(?:js|css|woff2)/g) ?? []);

/** Save every hashed asset a page's HTML refers to, so the page runs offline. */
async function saveAssets(html) {
  const cache = await caches.open(STATIC);
  for (const path of assetPaths(html)) {
    if (await cache.match(path)) continue;
    await cache.add(path).catch(() => {});
  }
}

async function savePage(path) {
  const cache = await caches.open(PAGES);
  const url = new URL(path, self.location.origin);
  if (await cache.match(pageKey(url))) return;
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok || res.redirected) return;
  await cache.put(pageKey(url), res.clone());
  await saveAssets(await res.text());
}

/**
 * Old builds leave their files behind: past MAX_STATIC the oldest go — but never
 * one a saved page still loads. Age alone would drop exactly those: a file that
 * does not change keeps its name from build to build, so it is the oldest entry.
 */
async function trim() {
  const statics = await caches.open(STATIC);
  const keys = await statics.keys();
  let extra = keys.length - MAX_STATIC;
  if (extra <= 0) return;
  const pages = await caches.open(PAGES);
  const needed = new Set();
  for (const req of await pages.keys()) {
    const res = await pages.match(req);
    if (res) for (const path of assetPaths(await res.text())) needed.add(path);
  }
  for (const req of keys) {
    if (extra <= 0) break;
    if (needed.has(new URL(req.url).pathname)) continue;
    await statics.delete(req);
    extra -= 1;
  }
}

function offlinePage() {
  return new Response(
    '<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>가계부</title>' +
      '<body style="margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#F2F4F6;color:#191F28">' +
      '<div style="text-align:center"><p style="font-size:17px;font-weight:700;margin:0 0 16px">오프라인이에요</p>' +
      '<a href="/" style="display:inline-block;padding:12px 20px;border-radius:14px;background:#00B956;color:#fff;font-weight:700;text-decoration:none">홈으로</a></div>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}

/** Keeps the saved copy of a page the network answered, with the files it needs. */
function keepFresh(fresh, url) {
  return fresh
    .then(async (res) => {
      if (!res.ok || res.redirected || res.type !== 'basic') return;
      // Cloned at once, before the page starts reading the body.
      const copy = res.clone();
      const cache = await caches.open(PAGES);
      await cache.put(pageKey(url), copy.clone());
      await saveAssets(await copy.text());
    })
    .catch(() => {});
}

async function navigate(event) {
  const url = new URL(event.request.url);
  // The request goes out before the cache is even opened.
  const fresh = fetch(event.request);
  // Registered now, while the answer is still pending: once the saved copy has
  // answered, a later waitUntil throws and the update would be lost.
  event.waitUntil(keepFresh(fresh, url));

  const saved = await (await caches.open(PAGES)).match(pageKey(url));
  if (!saved) return fresh.catch(() => offlinePage());
  // Online, the network answers long before the timer. On a dead or crawling
  // connection, or a server answering with an error of its own (5xx), the
  // saved copy opens instead of a blank or broken screen.
  return Promise.race([
    fresh.then((res) => (res.status >= 500 ? saved : res)).catch(() => saved),
    new Promise((resolve) => setTimeout(() => resolve(saved), NAV_TIMEOUT_MS)),
  ]);
}

async function staticAsset(event) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(event.request);
  if (hit) return hit;
  const res = await fetch(event.request);
  if (res.ok) event.waitUntil(cache.put(event.request, res.clone()).catch(() => {}));
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(staticAsset(event));
    return;
  }
  // Real page loads only. Client-side route fetches (RSC) go to the network;
  // when they fail the router falls back to a page load, which lands here.
  if (req.mode === 'navigate') {
    event.respondWith(navigate(event));
  }
});

// ─── Notifications ───

// Every message must show something: a phone that sees silent ones stops delivering.
self.addEventListener('push', (event) => {
  let m = {};
  try {
    m = event.data?.json() ?? {};
  } catch {
    // Shown with the app's name alone.
  }
  event.waitUntil(
    self.registration.showNotification(m.title || '가계부', {
      body: m.body || '',
      icon: '/icon-192.png',
      // The same day's message sent twice replaces itself.
      tag: m.tag || 'budget',
      data: { href: m.href },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const href = event.notification.data?.href;
  // Only a screen of this app.
  const url = new URL(typeof href === 'string' ? href : '/', self.location.origin);
  const path = url.origin === self.location.origin ? url.pathname + url.search : '/';
  event.waitUntil(openScreen(path));
});

/** In the app that is already open when it answers, else by loading the screen. */
async function openScreen(path) {
  const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (!open) return self.clients.openWindow(path);
  await open.focus().catch(() => {});
  const heard = await new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => resolve(true);
    open.postMessage({ type: 'open', href: path }, [channel.port2]);
    setTimeout(() => resolve(false), 1500);
  });
  if (!heard) await open.navigate(path).catch(() => self.clients.openWindow(path));
}
