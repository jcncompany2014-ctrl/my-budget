// Every screen opened once on a narrow phone: no error, no broken figure,
// nothing past the edge.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { newPhone, WEB } from './app.mjs';
import { odd } from './odd.mjs';
import { seed } from './seed.mjs';

/** Every screen, from the app's own folders. A screen that needs one row gets it. */
const ROUTES = fs
  .readdirSync(`${WEB}src/app`, { recursive: true })
  .map((f) => String(f).replaceAll('\\', '/'))
  .filter((f) => /(^|\/)page\.tsx$/.test(f) && !f.includes('['))
  .map((f) => `/${f.replace(/\/?page\.tsx$/, '')}`)
  .map((r) =>
    /^\/tx(\/edit)?$/.test(r) ? `${r}?id=t1` : r === '/merchant' ? '/merchant?name=김밥집' : r,
  );

describe('모든 화면', { concurrency: 4 }, () => {
  // Opened as a page load once; the other times moved to inside the app, as in use.
  const kinds = [
    ['개인, 새로 열기', 'personal', seed(), true],
    ['사업, 앱 안에서 이동', 'business', seed(), false],
    ['빈 앱, 앱 안에서 이동', 'personal', {}, false],
    // One the unit tests also run through every automatic posting (odd-ledger.test.ts).
    ['이상한 장부, 앱 안에서 이동', 'business', odd(4), false],
  ];
  for (const [name, mode, data, load] of kinds) {
    it(`${name}: 오류 없이 열리고 화면 밖으로 넘치지 않는다`, async () => {
      assert.ok(ROUTES.length > 40, `only ${ROUTES.length} screens found`);
      const p = await newPhone({ width: 360 });
      await p.seed({ ...data, 'asset/mode/v1': mode });
      await p.goto('/');
      const bad = [];
      for (const route of ROUTES) {
        if (load) await p.goto(route);
        else {
          await p.run((r) => window.next.router.push(r), route);
          await p.settle();
        }
        const { text, wide } = await p.run(() => ({
          text: document.body.innerText,
          wide: document.documentElement.scrollWidth,
        }));
        const at = `${route} (${await p.path()})`;
        if (/NaN|undefined|Infinity|\[object|[−-]0원/.test(text))
          bad.push(`${at}: ${text.slice(0, 200)}`);
        if (wide > 360) bad.push(`${at}: ${wide}px wide`);
        if (text.trim().length < 2) bad.push(`${at}: empty`);
        for (const e of p.errors.splice(0)) bad.push(`${at}: ${e}`);
      }
      assert.deepEqual(bad, []);
      await p.close();
    });
  }
});
