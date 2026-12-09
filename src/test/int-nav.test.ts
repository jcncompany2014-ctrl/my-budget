import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ArApRedirect from '@/app/business/ar-ap/page';
import ChannelsRedirect from '@/app/business/channels/page';
import DailyCloseRedirect from '@/app/business/daily-close/page';
import IncomeTaxRedirect from '@/app/business/income-tax/page';
import TaxCalendarRedirect from '@/app/business/tax-calendar/page';
import VatRedirect from '@/app/business/vat/page';
import MonthlyReportRedirect from '@/app/reports/monthly/page';
import YearEndTaxRedirect from '@/app/reports/year-end-tax/page';
import ChallengesRedirect from '@/app/settings/challenges/page';
import LocationsRedirect from '@/app/settings/locations/page';
import { ADD_HREF, isFullscreenRoute, WARM_ROUTES } from '@/lib/nav';

/* ─── The app's routes, read from the source tree ──────────────────── */

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SRC = path.join(ROOT, 'src');
const APP = path.join(SRC, 'app');
const TESTS = path.join(SRC, 'test');
const NAV = path.join(SRC, 'lib', 'nav.ts');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const routeOfDir = (dir: string) => {
  const rel = path.relative(APP, dir).split(path.sep).join('/');
  return rel ? `/${rel}` : '/';
};

const PAGE_SOURCE = new Map(
  walk(APP)
    .filter((f) => path.basename(f) === 'page.tsx')
    .map((f) => [routeOfDir(path.dirname(f)), readFileSync(f, 'utf8')] as const),
);

/** A page that only sends the visitor on: it imports redirect and renders nothing. */
const isRedirectOnly = (src: string) =>
  src.includes("import { redirect } from 'next/navigation';") && !/<\/|\/>/.test(src);

const REDIRECT_ONLY = new Set(
  [...PAGE_SOURCE].filter(([, src]) => isRedirectOnly(src)).map(([route]) => route),
);
const REAL = new Set([...PAGE_SOURCE.keys()].filter((r) => !REDIRECT_ONLY.has(r)));
const pathOf = (href: string) => href.split(/[?#]/)[0];

/** Route literals: '/x', "/x/y", `/x?q=${v}` — a quote, a path, then a quote, ? or #. */
const ROUTE_LITERAL = /['"`](\/[a-z0-9][a-z0-9/-]*)(?=['"`?#])/g;
const routesIn = (text: string) => new Set([...text.matchAll(ROUTE_LITERAL)].map((m) => m[1]));

/**
 * The screen a file under src/app belongs to; null for shared code, which is
 * shown wherever it is used.
 */
function ownerOf(file: string): string | null {
  if (!file.startsWith(APP + path.sep)) return null;
  for (let dir = path.dirname(file); dir.startsWith(APP); dir = path.dirname(dir)) {
    const route = routeOfDir(dir);
    if (PAGE_SOURCE.has(route)) return route;
  }
  return null;
}

const SOURCE_TEXT = new Map(
  walk(SRC)
    .filter((f) => /\.tsx?$/.test(f) && !f.startsWith(TESTS + path.sep))
    .map((f) => [f, readFileSync(f, 'utf8')] as const),
);

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether another file imports this one — a left-over component nobody imports shows nothing. */
function isImported(file: string): boolean {
  const id = path
    .relative(SRC, file)
    .replace(/\.tsx?$/, '')
    .split(path.sep)
    .join('/');
  const spec = new RegExp(
    `['"](?:@/${escapeRegExp(id)}|\\.{1,2}/(?:[^'"]*/)?${escapeRegExp(path.basename(id))})['"]`,
  );
  for (const [other, text] of SOURCE_TEXT) if (other !== file && spec.test(text)) return true;
  return false;
}

/** Who links where. nav.ts only lists routes to prefetch, so it links nothing. */
const LINKS = (() => {
  const byFile = new Map<string, Set<string>>();
  for (const [f, text] of SOURCE_TEXT) {
    if (f === NAV || (ownerOf(f) === null && !isImported(f))) continue;
    byFile.set(f, routesIn(text));
  }
  return byFile;
})();

/** From the home screen: shared code counts as shown, a screen's own files once it is reached. */
function reachableRoutes(): Set<string> {
  const edges = new Map<string, Set<string>>();
  const seen = new Set<string>();
  const queue: string[] = [];
  const visit = (route: string) => {
    if (seen.has(route)) return;
    seen.add(route);
    queue.push(route);
  };
  visit('/');
  for (const [file, links] of LINKS) {
    const owner = ownerOf(file);
    if (owner === null) {
      links.forEach(visit);
      continue;
    }
    const set = edges.get(owner) ?? new Set<string>();
    for (const l of links) set.add(l);
    edges.set(owner, set);
  }
  for (let i = 0; i < queue.length; i += 1) edges.get(queue[i])?.forEach(visit);
  return seen;
}

describe('every screen can be reached', () => {
  it('finds the route tree and the files that link', () => {
    expect(REAL.size).toBeGreaterThan(30);
    for (const r of ['/', '/stats', '/settings', '/business/tax', '/reports/closing']) {
      expect(REAL.has(r), r).toBe(true);
    }
    expect(isImported(path.join(SRC, 'components', 'BottomNav.tsx'))).toBe(true);
    expect(isImported(path.join(SRC, 'app', 'business', 'tax', 'VatPanel.tsx'))).toBe(true);
    // Left over and imported by nothing: its links show nowhere.
    expect(LINKS.has(path.join(SRC, 'components', 'home', 'HeroCard.tsx'))).toBe(false);
  });

  it('links to every real page from somewhere reachable', () => {
    const reachable = reachableRoutes();
    expect([...REAL].filter((r) => !reachable.has(r))).toEqual([]);
  });

  it('opens the screens that had no way in', () => {
    const settings = PAGE_SOURCE.get('/settings') ?? '';
    for (const r of ['/goals', '/business/tax', '/business/pnl', '/budget', '/reimburse']) {
      expect(routesIn(settings).has(r), r).toBe(true);
    }
    const stats = PAGE_SOURCE.get('/stats') ?? '';
    for (const r of ['/reports/closing', '/reports/yearly', '/business/vendors']) {
      expect(routesIn(stats).has(r), r).toBe(true);
    }
  });

  it('puts each business screen on the business home once', () => {
    const src = readFileSync(path.join(SRC, 'components', 'BusinessHome.tsx'), 'utf8');
    const tiles = [...src.matchAll(/<BizTile href="([^"]+)"/g)].map((m) => m[1]);
    expect(tiles.sort()).toEqual(
      ['/budget', '/business/cashflow', '/business/pnl', '/business/tax', '/reimburse'].sort(),
    );
    expect(src).toContain('<NetWorthCard />');
  });

  it('keeps links off redirect-only routes', () => {
    // MonthLine (home) still points at /reports/monthly — noted for its owner.
    const known = new Set([
      `/reports/monthly|${path.join(SRC, 'components', 'home', 'MonthLine.tsx')}`,
    ]);
    const stray: string[] = [];
    for (const [file, links] of LINKS) {
      const owner = ownerOf(file);
      if (owner !== null && REDIRECT_ONLY.has(owner)) continue;
      for (const l of links) {
        if (REDIRECT_ONLY.has(l) && !known.has(`${l}|${file}`)) {
          stray.push(`${l} in ${path.relative(ROOT, file)}`);
        }
      }
    }
    expect(stray).toEqual([]);
  });

  it('warms only real screens, the + target first', () => {
    expect(WARM_ROUTES[0]).toBe(ADD_HREF);
    for (const href of WARM_ROUTES) expect(REAL.has(pathOf(href)), href).toBe(true);
    expect(new Set(WARM_ROUTES).size).toBe(WARM_ROUTES.length);
  });

  it('runs the entry flows full screen and nothing else', () => {
    for (const p of ['/add', '/tx', '/tx/edit', '/transfer', '/quick-add', pathOf(ADD_HREF)]) {
      expect(isFullscreenRoute(p), p).toBe(true);
    }
    for (const p of ['/', '/stats', '/settings', '/address', '/txn', '/reports/closing']) {
      expect(isFullscreenRoute(p), p).toBe(false);
    }
  });
});

/* ─── Redirect-only routes ─────────────────────────────────────────── */

type Redirect = { url: string; status: string };

async function redirectOf(run: () => unknown): Promise<Redirect> {
  try {
    await run();
  } catch (e) {
    const digest = (e as { digest?: unknown }).digest;
    if (typeof digest === 'string' && digest.startsWith('NEXT_REDIRECT;')) {
      const parts = digest.split(';');
      return { url: parts.slice(2, -2).join(';'), status: parts[parts.length - 2] };
    }
    throw e;
  }
  throw new Error('did not redirect');
}

const noParams = { searchParams: Promise.resolve({}) };

const REDIRECTS: { route: string; run: () => unknown; to: string }[] = [
  { route: '/business/ar-ap', run: () => ArApRedirect(), to: '/business/pnl' },
  { route: '/business/channels', run: () => ChannelsRedirect(), to: '/business/pnl' },
  { route: '/business/daily-close', run: () => DailyCloseRedirect(), to: '/business/pnl' },
  { route: '/business/income-tax', run: () => IncomeTaxRedirect(), to: '/business/tax?tab=income' },
  {
    route: '/business/tax-calendar',
    run: () => TaxCalendarRedirect(),
    to: '/business/tax?tab=calendar',
  },
  { route: '/business/vat', run: () => VatRedirect(), to: '/business/tax?tab=vat' },
  { route: '/reports/monthly', run: () => MonthlyReportRedirect(noParams), to: '/reports/closing' },
  {
    route: '/reports/year-end-tax',
    run: () => YearEndTaxRedirect(),
    to: '/business/tax?tab=income',
  },
  { route: '/settings/challenges', run: () => ChallengesRedirect(), to: '/settings' },
  { route: '/settings/locations', run: () => LocationsRedirect(), to: '/settings' },
];

describe('redirect-only routes', () => {
  it('covers every redirect-only page', () => {
    expect([...REDIRECT_ONLY].sort()).toEqual(REDIRECTS.map((r) => r.route).sort());
  });

  it.each(REDIRECTS)('$route → $to, temporary, in one hop', async ({ run, to }) => {
    const r = await redirectOf(run);
    expect(r).toEqual({ url: to, status: '307' });
    // Straight to a real screen, never to another redirect.
    expect(REAL.has(pathOf(to))).toBe(true);
  });

  it('keeps a valid month for 결산 and drops anything else', async () => {
    const monthly = (ym: string | string[]) =>
      MonthlyReportRedirect({ searchParams: Promise.resolve({ ym }) });
    expect((await redirectOf(() => monthly('2026-11'))).url).toBe('/reports/closing?ym=2026-11');
    expect((await redirectOf(() => monthly('2026-13'))).url).toBe('/reports/closing');
    expect((await redirectOf(() => monthly(['2026-11']))).url).toBe('/reports/closing');
    expect((await redirectOf(() => monthly('2026-11&x=1'))).url).toBe('/reports/closing');
  });
});

/* ─── The service worker, run against fake caches and a fake network ─ */

const ORIGIN = 'https://app.test';
const SW_SOURCE = readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');

const urlOf = (input: unknown): URL => {
  if (typeof input === 'string') return new URL(input, ORIGIN);
  const o = input as { href?: string; url?: string };
  return new URL(o.href ?? o.url ?? '', ORIGIN);
};

/** A response as fetch gives it in a page's own origin. */
function net(body: string, init: { status?: number; redirected?: boolean } = {}): Response {
  const res = new Response(body, { status: init.status ?? 200 });
  Object.defineProperty(res, 'type', { value: 'basic' });
  Object.defineProperty(res, 'redirected', { value: init.redirected ?? false });
  return res;
}

type Stored = { body: ArrayBuffer; status: number };

class FakeCache {
  readonly entries = new Map<string, Stored>();
  constructor(private readonly fetcher: (input: unknown) => Promise<Response>) {}
  async match(input: unknown) {
    const e = this.entries.get(urlOf(input).href);
    return e ? new Response(e.body.slice(0), { status: e.status }) : undefined;
  }
  async put(input: unknown, res: Response) {
    const key = urlOf(input).href;
    const body = await res.arrayBuffer();
    // As in a browser: a put replaces the entry and moves it to the end.
    this.entries.delete(key);
    this.entries.set(key, { body, status: res.status });
  }
  async add(input: unknown) {
    const res = await this.fetcher(input);
    if (!res.ok) throw new TypeError('add failed');
    await this.put(input, res);
  }
  async keys() {
    return [...this.entries.keys()].map((url) => ({ url }));
  }
  async delete(input: unknown) {
    return this.entries.delete(urlOf(input).href);
  }
  has(pathname: string) {
    return this.entries.has(`${ORIGIN}${pathname}`);
  }
}

class FakeCaches {
  readonly stores = new Map<string, FakeCache>();
  constructor(private readonly fetcher: (input: unknown) => Promise<Response>) {}
  async open(name: string) {
    const c = this.stores.get(name) ?? new FakeCache(this.fetcher);
    this.stores.set(name, c);
    return c;
  }
  async keys() {
    return [...this.stores.keys()];
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
}

type FakeRequest = { url: string; method: string; mode: string };

/** An ExtendableEvent: waitUntil after everything it waited for has settled throws, as in a browser. */
class FakeEvent {
  response: Promise<Response> | undefined;
  lateWaitUntil = 0;
  dispatching = true;
  private pending = 0;
  private readonly lifetimes: Promise<unknown>[] = [];
  constructor(readonly request?: FakeRequest) {}
  private extend(p: Promise<unknown>) {
    this.pending += 1;
    this.lifetimes.push(p);
    p.then(
      () => queueMicrotask(() => (this.pending -= 1)),
      () => queueMicrotask(() => (this.pending -= 1)),
    );
  }
  waitUntil(p: Promise<unknown>) {
    if (!this.dispatching && this.pending === 0) {
      this.lateWaitUntil += 1;
      throw new DOMException('The event has finished', 'InvalidStateError');
    }
    this.extend(p);
  }
  respondWith(p: Promise<Response>) {
    this.response = p;
    this.extend(p);
  }
  /** Waits for every promise the worker asked to be kept alive for, later ones too. */
  async settled() {
    for (let i = 0; i < this.lifetimes.length; i += 1) {
      await this.lifetimes[i].catch(() => {});
    }
  }
}

function loadWorker(respond: (pathname: string) => Response | Promise<Response> | undefined) {
  const listeners = new Map<string, (e: FakeEvent) => void>();
  const fetched: string[] = [];
  const fetcher = async (input: unknown): Promise<Response> => {
    const url = urlOf(input);
    fetched.push(url.pathname);
    return (await respond(url.pathname)) ?? net('', { status: 404 });
  };
  const caches = new FakeCaches(fetcher);
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: (e: FakeEvent) => void) => listeners.set(type, fn),
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn(async () => {}) },
  };
  const context = vm.createContext({
    self,
    caches,
    fetch: fetcher,
    URL,
    Response,
    // Looked up on each call, so fake timers apply.
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  });
  vm.runInContext(SW_SOURCE, context);
  return {
    caches,
    fetched,
    self,
    core: [...(vm.runInContext('CORE', context) as string[])],
    dispatch(type: string, request?: FakeRequest) {
      const e = new FakeEvent(request);
      listeners.get(type)?.(e);
      e.dispatching = false;
      return e;
    },
  };
}

const navigation = (pathname: string): FakeRequest => ({
  url: `${ORIGIN}${pathname}`,
  method: 'GET',
  mode: 'navigate',
});
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

describe('service worker', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps real screens offline, the 돈의 골격 and business ones included', () => {
    const { core } = loadWorker(() => undefined);
    expect(core).toEqual(
      expect.arrayContaining([
        '/',
        '/check',
        '/business/tax',
        '/holds',
        '/subscriptions',
        '/receivables',
        '/reimburse',
      ]),
    );
    for (const r of core) expect(REAL.has(r), r).toBe(true);
    expect(new Set(core).size).toBe(core.length);
  });

  it('saves the screens and their files while installing; activating fetches nothing', async () => {
    const page = (p: string) =>
      `<!doctype html><link rel="stylesheet" href="/_next/static/css/app.css"><script src="/_next/static/chunks/main.js"></script><script src="/_next/static/chunks/p${p.replace(/\//g, '-')}.js"></script>`;
    const w = loadWorker((p) => {
      if (p.startsWith('/_next/static/')) return net(`/* ${p} */`);
      // A route that answers with a redirect is not kept.
      if (p === '/settings') return net('moved', { redirected: true });
      return net(page(p));
    });

    const install = w.dispatch('install');
    expect(w.self.skipWaiting).toHaveBeenCalled();
    await install.settled();

    const pages = await w.caches.open('pages-v1');
    const statics = await w.caches.open('static-v1');
    const saved = [...pages.entries.keys()].map((k) => new URL(k).pathname);
    expect(saved).toEqual(w.core.filter((p) => p !== '/settings'));
    expect(statics.has('/_next/static/css/app.css')).toBe(true);
    expect(statics.has('/_next/static/chunks/main.js')).toBe(true);
    expect(statics.has('/_next/static/chunks/p-business-tax.js')).toBe(true);

    await w.caches.open('pages-v0'); // left behind by an older worker
    const before = w.fetched.length;
    const activate = w.dispatch('activate');
    await activate.settled();
    expect(w.fetched.length).toBe(before);
    expect((await w.caches.keys()).sort()).toEqual(['pages-v1', 'static-v1']);
    expect(w.self.clients.claim).toHaveBeenCalled();
  });

  it('answers with the saved copy on a slow line and still saves the late answer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let answer: (r: Response) => void = () => {};
    const w = loadWorker((p) => {
      if (p === '/tx') return new Promise<Response>((resolve) => (answer = resolve));
      if (p.startsWith('/_next/static/')) return net('js');
      return undefined;
    });
    const pages = await w.caches.open('pages-v1');
    await pages.put(`${ORIGIN}/tx`, net('<p>old</p>'));

    const e = w.dispatch('fetch', navigation('/tx?id=a'));
    await nextTurn();
    await vi.advanceTimersByTimeAsync(2500);
    const shown = await e.response;
    expect(await shown?.text()).toBe('<p>old</p>');

    answer(net('<p>new</p><script src="/_next/static/chunks/new.js"></script>'));
    await e.settled();
    expect(e.lateWaitUntil).toBe(0);
    expect(await (await pages.match(`${ORIGIN}/tx`))?.text()).toContain('new');
    expect((await w.caches.open('static-v1')).has('/_next/static/chunks/new.js')).toBe(true);
  });

  it('answers from the network when it is quick, and offline with nothing saved', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let online = true;
    const w = loadWorker((p) => {
      if (!online) return Promise.reject(new TypeError('offline'));
      return p === '/stats' ? net('<p>stats</p>') : undefined;
    });
    const quick = w.dispatch('fetch', navigation('/stats'));
    expect(await (await quick.response)?.text()).toBe('<p>stats</p>');
    await quick.settled();
    expect((await w.caches.open('pages-v1')).has('/stats')).toBe(true);

    online = false;
    const offline = w.dispatch('fetch', navigation('/goals'));
    const res = await offline.response;
    expect(res?.status).toBe(503);
    expect(await res?.text()).toContain('오프라인이에요');

    const saved = w.dispatch('fetch', navigation('/stats?x=1'));
    expect(await (await saved.response)?.text()).toBe('<p>stats</p>');
  });

  it('leaves the API, other sites and writes to the network', () => {
    const w = loadWorker(() => undefined);
    const requests: FakeRequest[] = [
      { url: `${ORIGIN}/api/inbox`, method: 'GET', mode: 'navigate' },
      { url: 'https://other.test/', method: 'GET', mode: 'navigate' },
      { url: `${ORIGIN}/settings`, method: 'POST', mode: 'navigate' },
    ];
    for (const r of requests) expect(w.dispatch('fetch', r).response).toBeUndefined();
  });

  it('drops the oldest files past the limit, never one a saved page loads', async () => {
    const w = loadWorker(() => undefined);
    const pages = await w.caches.open('pages-v1');
    const statics = await w.caches.open('static-v1');
    // Every screen is saved already, so installing fetches nothing and only trims.
    for (const p of w.core) {
      const html =
        p === '/'
          ? '<link href="/_next/static/css/app.css"><script src="/_next/static/chunks/framework.js"></script>'
          : '<p></p>';
      await pages.put(`${ORIGIN}${p}`, net(html));
    }
    // The files the home screen loads never changed name, so they are the oldest.
    await statics.put(`${ORIGIN}/_next/static/chunks/framework.js`, net('fw'));
    await statics.put(`${ORIGIN}/_next/static/css/app.css`, net('css'));
    for (let i = 0; i < 400; i += 1) {
      await statics.put(`${ORIGIN}/_next/static/chunks/old-${i}.js`, net('x'));
    }

    // A new worker installs, then activates.
    await w.dispatch('install').settled();
    await w.dispatch('activate').settled();

    expect(w.fetched).toEqual([]);
    expect(statics.entries.size).toBe(400);
    expect(statics.has('/_next/static/chunks/framework.js')).toBe(true);
    expect(statics.has('/_next/static/css/app.css')).toBe(true);
    expect(statics.has('/_next/static/chunks/old-0.js')).toBe(false);
    expect(statics.has('/_next/static/chunks/old-1.js')).toBe(false);
    expect(statics.has('/_next/static/chunks/old-2.js')).toBe(true);
  });
});
