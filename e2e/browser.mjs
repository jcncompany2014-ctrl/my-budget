// A small driver over the Chrome DevTools Protocol: the installed Edge or
// Chrome, headless, with a throwaway profile. No test framework to install.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BROWSERS = [
  process.env.E2E_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
];

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Starts the browser. `close()` ends it and removes its profile. */
export async function launch() {
  const exe = BROWSERS.find((p) => p && fs.existsSync(p));
  if (!exe) throw new Error('No Edge or Chrome found — set E2E_BROWSER');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-e2e-'));
  const child = spawn(
    exe,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      // Several pages run at once, none of them in front.
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  process.once('exit', () => child.kill());
  const portFile = path.join(profile, 'DevToolsActivePort');
  let address = '';
  for (let i = 0; i < 100 && !address; i++) {
    await sleep(100);
    const lines = fs.existsSync(portFile) ? fs.readFileSync(portFile, 'utf8').split('\n') : [];
    if (lines.length > 1) address = `ws://127.0.0.1:${lines[0].trim()}${lines[1].trim()}`;
  }
  if (!address) {
    child.kill();
    throw new Error('The browser did not start');
  }
  const ws = new WebSocket(address);
  await new Promise((ok, no) => {
    ws.onopen = ok;
    ws.onerror = no;
  });

  let seq = 0;
  const waiting = new Map();
  const listeners = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) {
      const w = waiting.get(d.id);
      waiting.delete(d.id);
      if (d.error) w?.no(new Error(`${w.method}: ${d.error.message}`));
      else w?.ok(d.result);
    } else listeners.get(d.sessionId)?.(d.method, d.params);
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((ok, no) => {
      const id = ++seq;
      waiting.set(id, { ok, no, method });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });

  return {
    /**
     * A page with its own storage, on a phone-sized screen. With `permissions`
     * it is the profile's one shared page instead: a private one is refused them.
     */
    async newPage(opts = {}) {
      const { browserContextId } = opts.permissions
        ? {}
        : await send('Target.createBrowserContext');
      if (opts.permissions) {
        const { origin, permissions } = opts;
        await send('Browser.grantPermissions', { origin, permissions });
      }
      const { targetId } = await send('Target.createTarget', {
        url: 'about:blank',
        browserContextId,
      });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const page = await openPage(
        (m, p) => send(m, p, sessionId),
        (fn) => listeners.set(sessionId, fn),
        opts,
      );
      /** Runs `fn` in this page's own service worker: every other page has one too. */
      page.inWorker = async (fn, ...args) => {
        const { targetInfos } = await send('Target.getTargets');
        const mine = targetInfos.find((t) => t.targetId === targetId);
        const worker = targetInfos.find(
          (t) =>
            t.type === 'service_worker' &&
            t.url.startsWith(opts.origin) &&
            t.browserContextId === mine.browserContextId,
        );
        if (!worker) throw new Error('No service worker is running');
        const at = await send('Target.attachToTarget', {
          targetId: worker.targetId,
          flatten: true,
        });
        const r = await send(
          'Runtime.evaluate',
          {
            expression: `(${fn})(...${JSON.stringify(args)})`,
            awaitPromise: true,
            returnByValue: true,
          },
          at.sessionId,
        );
        await send('Target.detachFromTarget', { sessionId: at.sessionId });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
        return r.result.value;
      };
      page.close = () => {
        listeners.delete(sessionId);
        return send('Target.closeTarget', { targetId });
      };
      return page;
    },
    async close() {
      const gone = new Promise((r) => child.once('exit', r));
      await send('Browser.close').catch(() => {});
      await Promise.race([gone, sleep(3000)]);
      child.kill();
      for (let i = 0; i < 10; i++) {
        try {
          fs.rmSync(profile, { recursive: true, force: true });
          break;
        } catch {
          await sleep(200);
        }
      }
    },
  };
}

/** The page's clock starts at `now` and runs on from there. */
const fakeClock = (now) => `(() => {
  const Real = Date, shift = ${now} - Real.now();
  class Fake extends Real {
    constructor(...a) { if (a.length) super(...a); else super(Real.now() + shift); }
    static now() { return Real.now() + shift; }
  }
  window.Date = Fake;
})();`;

async function openPage(cdp, onEvent, opts) {
  const { origin, now, dark = false, width = 390, height = 844 } = opts;
  const errors = [];
  let loaded = () => {};
  onEvent((method, p) => {
    if (method === 'Page.loadEventFired') loaded();
    if (method === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails;
      errors.push(d.exception?.description ?? d.text);
    }
    if (method === 'Runtime.consoleAPICalled' && p.type === 'error') {
      errors.push(p.args.map((a) => a.description ?? a.value).join(' '));
    }
    if (method === 'ServiceWorker.workerRegistrationUpdated') {
      const mine = p.registrations.find((r) => r.scopeURL.startsWith(origin) && !r.isDeleted);
      if (mine) page.registrationId = mine.registrationId;
    }
    // Nothing leaves the machine: only the app under test may answer.
    if (method === 'Fetch.requestPaused') {
      const ok = p.request.url.startsWith(origin) || /^(data|blob|about):/.test(p.request.url);
      cdp(ok ? 'Fetch.continueRequest' : 'Fetch.failRequest', {
        requestId: p.requestId,
        ...(ok ? {} : { errorReason: 'BlockedByClient' }),
      }).catch(() => {});
    }
  });
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  await cdp('Network.enable');
  await cdp('Network.setBypassServiceWorker', { bypass: !opts.permissions });
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await cdp('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true });
  await cdp('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Seoul' });
  await cdp('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }],
  });
  if (now) await cdp('Page.addScriptToEvaluateOnNewDocument', { source: fakeClock(now) });

  const page = {
    cdp,
    errors,
    async run(fn, ...args) {
      const r = await cdp('Runtime.evaluate', {
        expression: `(${fn})(...${JSON.stringify(args)})`,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      }
      return r.result.value;
    },
    async goto(url) {
      const done = new Promise((r) => {
        loaded = r;
      });
      await cdp('Page.navigate', { url: origin + url });
      await Promise.race([done, sleep(15_000)]);
      await page.settle();
    },
    /**
     * Runs `fn` in the page until it no longer answers `{ failed }`: on a busy
     * machine a screen can come well after the tap that opened it.
     */
    async until(fn, ...args) {
      for (let i = 0; ; i++) {
        const got = await page.run(fn, ...args).catch((e) => {
          if (/navigated|context|null/.test(e.message)) return { failed: e.message };
          throw e;
        });
        if (!got.failed) return got;
        if (i === 50) throw new Error(got.failed);
        await sleep(100);
      }
    },
    /** Waits until the screen has stopped changing — through a page load, if one starts. */
    async settle() {
      const still = async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        let last = '';
        for (let i = 0, same = 0; i < 120 && same < 4; i++) {
          await wait(25);
          const now = `${location.href}${document.body.innerText}${document.body.scrollHeight}`;
          same = now === last ? same + 1 : 0;
          last = now;
        }
      };
      for (let tries = 0; ; tries++) {
        try {
          return await page.run(still);
        } catch (e) {
          if (tries === 5 || !/navigated|context|null/.test(e.message)) throw e;
          await sleep(100);
        }
      }
    },
    /** Replaces the app's saved data. Values that are not strings are stored as JSON. */
    async seed(data) {
      await page.run((d) => {
        localStorage.clear();
        for (const [k, v] of Object.entries(d)) {
          localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
        }
      }, data);
    },
    /** One saved value, parsed. */
    saved(key) {
      return page.run((k) => {
        const v = localStorage.getItem(k);
        try {
          return JSON.parse(v);
        } catch {
          return v;
        }
      }, key);
    },
    text: () => page.run(() => document.body.innerText),
    path: () => page.run(() => location.pathname + location.search),
    async waitFor(what, ms = 5000) {
      const until = Date.now() + ms;
      while (Date.now() < until) {
        if ((await page.text()).includes(what)) return;
        await sleep(50);
      }
      throw new Error(`"${what}" never appeared on ${await page.path()}:\n${await page.text()}`);
    },
    /** A real finger tap on the visible control with that name. */
    async tap(name, { nth = 0 } = {}) {
      const at = await page.until(
        (n, i) => {
          const label = (e) =>
            (e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\s+/g, ' ').trim();
          const all = [...document.querySelectorAll('button,a,[role=button],[role=tab],label')];
          const shown = all.filter((e) => e.getClientRects().length > 0 && !e.disabled);
          const hits = shown.filter((e) => label(e) === n);
          // A digit is a key of the number pad, never a part of some amount.
          const near = /^\d+$/.test(n) ? [] : shown.filter((e) => label(e).includes(n));
          const el = (hits.length ? hits : near)[i];
          if (!el) {
            const there = shown.map(label).filter(Boolean).slice(0, 80);
            return { failed: `No "${n}" to tap. There is: ${there.join(' | ')}` };
          }
          el.scrollIntoView({ block: 'center' });
          const r = el.getBoundingClientRect();
          const x = r.x + r.width / 2;
          const y = r.y + r.height / 2;
          const top = document.elementFromPoint(x, y);
          if (!top || !(el.contains(top) || top.contains(el))) {
            return { failed: `"${n}" is covered by ${top?.outerHTML.slice(0, 200) ?? 'nothing'}` };
          }
          const to = el.closest('a[href]');
          return { x, y, to: to && to.origin === location.origin ? to.pathname + to.search : null };
        },
        name,
        nth,
      );
      await page.tapAt(at.x, at.y);
      // A link has done its work only when its screen is there.
      for (let i = 0; at.to && i < 100 && (await page.path().catch(() => '')) !== at.to; i++) {
        await sleep(50);
      }
      await page.settle();
    },
    async tapAt(x, y) {
      // Both at once: a gap between them on a busy machine would be a long press.
      await Promise.all([
        cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }),
        cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
      ]);
    },
    /** Types into the field with that label, placeholder or name, replacing what was there. */
    async fill(field, value) {
      await page.until((f) => {
        const all = [...document.querySelectorAll('input,textarea')];
        const names = (e) => [
          e.getAttribute('aria-label'),
          e.placeholder,
          e.name,
          e.labels?.[0]?.innerText,
        ];
        const el =
          all.find((e) => names(e).some((n) => n?.trim() === f)) ??
          all.find((e) => names(e).some((n) => n?.includes(f)));
        if (!el) {
          const there = all.map((e) => names(e).filter(Boolean).join('/'));
          return { failed: `No field "${f}". There is: ${there.join(' | ')}` };
        }
        el.scrollIntoView({ block: 'center' });
        el.focus();
        el.select?.();
        return {};
      }, field);
      await cdp('Input.insertText', { text: value });
      await page.settle();
    },
    /** Hands the app's worker a push message, as the phone's push service would. */
    async push(message) {
      if (!page.registrationId) {
        await cdp('ServiceWorker.enable');
        for (let i = 0; i < 100 && !page.registrationId; i++) await sleep(50);
      }
      await cdp('ServiceWorker.deliverPushMessage', {
        origin,
        registrationId: page.registrationId,
        data: JSON.stringify(message),
      });
    },
    /** The whole screen as a PNG (base64), at most `max` px tall. */
    async shot(max = 4000) {
      const h = await page.run(() => document.documentElement.scrollHeight);
      const clip = { x: 0, y: 0, width, height: Math.min(Math.max(h, height), max), scale: 1 };
      const r = await cdp('Page.captureScreenshot', {
        format: 'png',
        clip,
        captureBeyondViewport: true,
      });
      return { data: r.data, height: clip.height };
    },
  };
  await page.goto('/');
  return page;
}
