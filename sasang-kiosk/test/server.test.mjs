// 키오스크용 작은 서버 점검
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve } from '../kiosk/serve.mjs'

let dir, srv, port
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mukgwang-')); mkdirSync(join(dir, 'app/assets'), { recursive: true })
  writeFileSync(join(dir, 'app/index.html'), '<!doctype html>묵광'); writeFileSync(join(dir, 'app/assets/a-1.js'), '1'); writeFileSync(join(dir, 'app/x.wasm'), 'w'); writeFileSync(join(dir, 'secret.txt'), 'TOPSECRET')
  srv = await serve(join(dir, 'app'), 0); port = srv.address().port
})
after(() => { srv.close(); rmSync(dir, { recursive: true, force: true }) })
// fetch는 ../ 를 미리 접어 버리므로 있는 그대로 보낸다
const raw = (path, method = 'GET') => new Promise((ok, no) => request({ port, host: '127.0.0.1', path, method }, (r) => { let t = ''; r.on('data', (d) => (t += d)).on('end', () => ok({ s: r.statusCode, h: r.headers, t })) }).on('error', no).end())

test('파일과 형식', async () => {
  const i = await raw('/?debug'); assert.equal(i.s, 200); assert.match(i.h['content-type'], /text\/html/); assert.match(i.t, /묵광/); assert.equal(i.h['cache-control'], 'no-cache')
  const j = await raw('/assets/a-1.js'); assert.match(j.h['content-type'], /javascript/); assert.match(j.h['cache-control'], /immutable/)
  assert.equal((await raw('/x.wasm')).h['content-type'], 'application/wasm')
  const h = await raw('/', 'HEAD'); assert.equal(h.s, 200); assert.equal(h.t, '')
})
test('폴더 밖은 내주지 않는다', async () => {
  for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets/../../secret.txt', '/assets%2f..%2f..%2fsecret.txt', '/%00', '/..\\secret.txt']) { const r = await raw(p); assert.ok([400, 403, 404].includes(r.s), `${p} ${r.s}`); assert.ok(!r.t.includes('TOPSECRET'), p) }
  assert.equal((await raw('/%E0%A4%A')).s, 400); assert.equal((await raw('/none')).s, 404); assert.equal((await raw('/assets')).s, 404); assert.equal((await raw('/', 'POST')).s, 405)
})
test('이 기기 안에서만 듣는다', () => assert.equal(srv.address().address, '127.0.0.1'))
