// What both test files start from: the built app served on a free port, and a
// browser. E2E_URL uses a server that is already running instead.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './browser.mjs';
import { NOW, seed } from './seed.mjs';

export const WEB = fileURLToPath(new URL('..', import.meta.url));
let origin = process.env.E2E_URL ?? '';
let server;
let browser;

const freePort = () =>
  new Promise((ok) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

before(async () => {
  if (!origin) {
    const port = await freePort();
    origin = `http://localhost:${port}`;
    server = spawn(
      process.execPath,
      ['node_modules/next/dist/bin/next', 'start', '-p', String(port)],
      { cwd: WEB, stdio: 'ignore' },
    );
    process.once('exit', () => server.kill());
    for (let i = 0; i < 100; i++) {
      if (
        await fetch(origin).then(
          () => true,
          () => false,
        )
      )
        break;
      await sleep(100);
    }
  }
  browser = await launch();
});
after(async () => {
  await browser?.close();
  server?.kill();
});

export const ACC = 'asset/accounts/v2';
export const TX = 'asset/transactions/v2';

/** A phone with nothing in the app yet. */
export const newPhone = (opts) => browser.newPage({ origin, now: NOW, ...opts });

/** Runs `fn` in the app's service worker. */
export const inWorker = (fn, ...args) => browser.inWorker(origin, fn, ...args);

/** The app opened at `path` with the seed (and `more`) saved. */
export async function open(path, { more = {}, now = NOW, ...opts } = {}) {
  const page = await newPhone({ now, ...opts });
  await page.seed({ ...seed(), ...more });
  await page.goto(path);
  page.balance = async (id) => (await page.saved(ACC)).find((a) => a.id === id).balance;
  page.rows = () => page.saved(TX);
  page.key = async (...keys) => {
    for (const k of keys) await page.tap(k);
  };
  return page;
}

/** The end of a path: no screen error on the way. */
export async function clean(page) {
  assert.deepEqual(page.errors, []);
  await page.close();
}
