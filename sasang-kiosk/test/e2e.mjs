#!/usr/bin/env node
// 배포본을 실제 브라우저로 처음부터 끝까지 눌러 본다.
//   npm run build && npm run test:e2e              (모두, 차례로)
//   npm run test:e2e full deny                     (고른 것만)
//   CAM=얼굴영상.y4m npm run test:e2e camera       (준비된 가상 초상 대신 다른 영상을 가짜 카메라로)
// Playwright는 의존성에 넣지 않았다: npm i --no-save playwright 로 잠깐 깔아 쓴다.
import { createRequire } from 'node:module'
import { existsSync, readdirSync } from 'node:fs'
import { serve } from '../kiosk/serve.mjs'

const need = createRequire(import.meta.url)
let chromium
try { ({ chromium } = need('playwright')) } catch { console.error('Playwright가 없습니다:  npm i --no-save playwright && npx playwright install chromium'); process.exit(2) }
const root = process.env.DIST ?? new URL('../dist', import.meta.url).pathname, CAM = process.env.CAM
if (!existsSync(root + '/index.html')) { console.error('먼저 npm run build 를 실행하세요.'); process.exit(2) }

const CONF = 'mukgwang.config.v1'
class Case {
  constructor(name, page, base) { this.name = name; this.p = page; this.base = base; this.bad = 0; this.t0 = Date.now() }
  ok(what, v, more = '') { if (!v) this.bad++; console.log(`  ${v ? '✓' : '✗'} [${this.name}] ${what}${more !== '' ? `  ${more}` : ''}`) }
  wait(sel, t = 30000) { return this.p.waitForSelector(sel, { timeout: t }) }
  conf(o) { return this.p.addInitScript(([k, v]) => localStorage.setItem(k, v), [CONF, JSON.stringify(o)]) }
  /** 가짜 카메라: 준비된 가상 초상을 비춘다. window.__cam 으로 사람을 치우거나 선을 뽑는다 */
  camera() {
    if (CAM) return
    return this.p.addInitScript((src) => {
      const cv = document.createElement('canvas'), g = cv.getContext('2d'), im = new Image(), cam = (window.__cam = { on: true, track: null }); cv.width = 640; cv.height = 480; im.src = src
      setInterval(() => { g.fillStyle = '#8b8f94'; g.fillRect(0, 0, 640, 480); if (cam.on && im.complete && im.naturalWidth) { const h = 460, w = (h * im.naturalWidth) / im.naturalHeight; g.drawImage(im, 320 - w / 2, 20, w, h) } }, 60)
      navigator.mediaDevices.getUserMedia = async () => { const s = cv.captureStream(15); cam.track = s.getVideoTracks()[0]; return s }
    }, './assets/' + readdirSync(root + '/assets').find((f) => /^m-.*\.webp$/.test(f)))
  }
  async consent(x = '&demo') { await this.p.goto(`${this.base}?debug&q=0.12${x}`, { waitUntil: 'commit' }); await this.wait('.attract'); await this.p.waitForTimeout(1200); await this.p.touchscreen.tap(270, 850); await this.wait('.consent:not(.out)'); await this.p.waitForTimeout(700) }
  async profile(x) { await this.consent(x); await this.p.locator('.stamp').tap(); await this.wait('.profile:not(.out)') }
  async survey() {
    const { p } = this; let n = 0
    while (await p.locator('.survey:not(.out)').count()) {
      const o = p.locator('.survey:not(.out) .opt')
      if (await o.count()) {
        const t = await p.locator('.survey .q').getAttribute('aria-label', { timeout: 500 }).catch(() => null)
        await o.nth(n % 3).click({ timeout: 4000 }).catch(() => {})
        for (let i = 0; i < 50; i++) { await p.waitForTimeout(80); const u = await p.locator('.survey .q').getAttribute('aria-label', { timeout: 300 }).catch(() => null); if (u !== t) break }
        n++
      }
      if (n > 40) throw new Error('문진이 넘어가지 않는다')
    }
    return n
  }
  state(...k) { return this.p.evaluate((k) => Object.fromEntries(k.map((x) => [x, +window.world.s[x].toFixed(3)])), k) }
  text(sel) { return this.p.locator(sel).first().innerText().then((t) => t.replace(/\s+/g, ' ').trim()) }
  async toReport() { await this.wait('.reading'); await this.wait('.reveal .cta', 70000); const t = await this.text('.rv-foot'); await this.p.locator('.reveal .cta').tap(); await this.wait('.report .sheet.open', 20000); await this.p.waitForTimeout(1500); return t }
}

const CASES = {
  /** 시연 얼굴로 처음부터 끝까지 */
  async full(c, x = '&demo') {
    const { p } = c
    await c.conf({ shareBase: c.base })
    await c.profile(x); await p.locator('.profile .cta').tap(); await c.wait('.marks', x ? 80000 : 260000) // 그래픽카드가 없는 시험 기기에서는 카메라 판독이 초당 두세 장으로 돈다
    c.ok('형상을 읽었다', /\d/.test(await c.text('.marks')), await c.text('.marks'))
    c.ok('초상이 걸렸다', await p.evaluate(() => !!window.world.photo), await p.evaluate(() => window.world.photo))
    await p.locator('.scan .cta').tap(); await c.wait('.survey:not(.out)'); c.ok('열두 문항', (await c.survey()) === 12)
    const t = await c.toReport(); c.ok('체질이 나왔다', /태음|소양|소음/.test(t) && !/태양인/.test(t), t)
    c.ok('판독서에 초상이 있다', (await p.locator('.fc img').count()) === 1)
    c.ok('옆으로 넘치지 않는다', (await p.evaluate(() => { const e = document.querySelector('.sheet'); return e.scrollWidth - e.clientWidth })) <= 0)
    // 휴대폰에서 다시 계산해도 같은 결과여야 한다(마지막 답까지 빠짐없이 반영됐는지)
    const rows = (q) => q.locator('.report li:has(strong), .is-share li:has(strong)').allInnerTexts().then((a) => a.map((t) => t.replace(/\s+/g, '')).join(' '))
    await p.locator('.report .cta').tap(); const url = await p.locator('svg.qr').getAttribute('data-url'), phone = await p.context().newPage(); await phone.goto(url); await phone.waitForSelector('li strong'); const [k1, k2] = [await rows(p), await rows(phone)]; await phone.close()
    c.ok('휴대폰에서 펴도 같은 판독이다', k1.length > 10 && k1 === k2, `${k1} | ${k2}`); await p.locator('.modal .solid').tap()
    await p.locator('.report .ghost').tap(); await c.wait('.farewell'); await c.wait('.attract', 25000)
    c.ok('처음으로 돌아왔고 방문자 초상이 남지 않았다', await p.evaluate(() => window.world.photo !== 'visitor' && !window.world.bustData), `${((Date.now() - c.t0) / 1000).toFixed(0)}초`)
  },
  async camera(c) { await c.camera(); await CASES.full(c, '') },
  /** 초상 파일이 늦게 와도 대기 화면의 이름표가 다른 얼굴에 붙지 않는다 */
  async late(c) {
    const { p } = c
    await p.route(/assets\/[abc]-[^/]*\.webp$/, async (r) => { await new Promise((f) => setTimeout(f, 6000)); await r.continue().catch(() => {}) })
    await p.goto(`${c.base}?debug&manual&q=0.12`, { waitUntil: 'commit' }); await c.wait('.attract')
    const seen = await p.evaluate(async () => {
      const w = window.world, seen = {}
      while (!w.hung) await new Promise((r) => setTimeout(r, 50))
      for (let i = 0; i < 32 * 8; i++) { w.time += 1 / 8; w.step(); await new Promise((r) => setTimeout(r, i < 60 ? 100 : 8)); const e = document.querySelector('.at-arch p b'); if (e) seen[e.innerText] = w.hung.image.src.match(/([a-z])-[^/]*$/)[1] }
      return seen
    })
    c.ok('이름표와 초상이 맞는다', seen['태음'] === 'a' && seen['소양'] === 'b' && seen['소음'] === 'c', JSON.stringify(seen))
  },
  /** 운영자 패널의 기기 점검: 항목을 모두 살피고, 보이던 장면과 카메라를 제자리로 돌려놓는다 */
  async check(c) {
    const { p } = c; await c.camera(); await p.goto(`${c.base}?debug&q=0.12`, { waitUntil: 'commit' }); await c.wait('.attract'); await p.waitForTimeout(1500)
    const b = await p.locator('.corner').boundingBox(); await p.mouse.move(b.x + 20, b.y + 20); await p.mouse.down(); await c.wait('.admin', 9000); await p.mouse.up()
    await p.locator('.admin .line').tap(); await c.wait('.checks .verdict', 100000)
    const l = await p.locator('.checks li:not(.verdict)').evaluateAll((a) => a.map((e) => ({ n: e.querySelector('b').innerText, c: e.className, t: e.querySelector('p').innerText.replace(/\s+/g, ' ') })))
    c.ok('여덟 항목을 살폈다', ['그래픽', '그리는 속도', '화면', '카메라', '얼굴 찾기', '소리', '터치', '설정 저장'].every((n) => l.some((x) => x.n === n)), l.map((x) => `${x.n}:${x.c}`).join(' '))
    c.ok('그래픽 칩을 쓰지 않는 기기를 알아본다', l.find((x) => x.n === '그래픽').c === 'bad'); c.ok('카메라에서 얼굴을 찾는다', /얼굴이 보입니다/.test(l.find((x) => x.n === '얼굴 찾기').t), l.find((x) => x.n === '얼굴 찾기').t)
    const s = await p.evaluate(() => ({ fixed: window.world.fixed, pearl: window.world.s.pearl, cam: window.__cam?.track?.readyState ?? 'ended', keep: Object.keys(localStorage).join() }))
    c.ok('장면과 카메라를 되돌리고 잰 값을 남기지 않는다', s.fixed === 0.12 && s.pearl === 0 && s.cam === 'ended' && !/probe/.test(s.keep), JSON.stringify(s))
    await p.locator('.admin .solid').tap(); await c.wait('.attract'); c.ok('닫으면 대기 화면으로', !(await p.locator('.admin').count()))
  },
  /** 재는 도중 사람이 자리를 비우면 처음부터 다시 재고, 카메라가 뽑히면 알려 준다 */
  async away(c) {
    const { p } = c, say = (t, ms) => p.waitForFunction((t) => document.querySelector('.sc-foot')?.innerText.includes(t), t, { timeout: ms })
    await c.camera(); await c.profile(''); await p.locator('.profile .cta').tap()
    await p.waitForFunction(() => +(document.querySelector('.count b')?.textContent ?? 0) > 60, null, { timeout: 200000 }); await p.evaluate(() => { window.__cam.on = false })
    await say('렌즈 가운데에 얼굴을', 60000); c.ok('자리를 비우면 잰 값을 버리고 다시 찾는다', (await p.locator('.count').count()) === 0)
    await p.evaluate(() => { window.__cam.on = true }); await p.waitForFunction(() => { const b = document.querySelector('.count b'); return b && +b.textContent < 60 }, null, { timeout: 120000 }); c.ok('돌아오면 처음부터 잰다', true)
    await p.evaluate(() => window.__cam.track.dispatchEvent(new Event('ended'))); await say('카메라 연결이 끊겼습니다', 20000); c.ok('카메라가 뽑히면 알려 준다', (await p.locator('.scan .cta').count()) === 1)
  },
  /** 거의 다 잰 순간에 건너뛰어도 얼굴을 담지 않는다 */
  async skip(c) {
    const { p } = c
    await c.profile(); await p.locator('.two .lamp', { hasText: '남성' }).tap(); await p.waitForTimeout(600); await p.locator('.profile .cta').tap(); await p.waitForFunction(() => document.querySelector('.count b')?.textContent === '478', null, { timeout: 80000 })
    c.ok('남성을 고르면 시연 초상도 남성이다', await p.evaluate(() => /\/b-[^/]+$/.test(window.world.hung?.image.src ?? '')))
    const t = await p.evaluate(() => window.world.time); await p.waitForFunction((t) => window.world.time > t + 1.3, t); await p.locator('.scan .ghost', { hasText: '건너뛰기' }).tap(); await c.wait('.survey:not(.out)'); await p.waitForTimeout(2500)
    const s = await p.evaluate(() => ({ photo: window.world.photo, ink: window.world.s.ink, video: window.world.s.video })); c.ok('건너뛰면 초상이 걸리지 않는다', !s.photo && s.ink < 0.02 && s.video < 0.02, JSON.stringify(s))
    await c.survey(); await c.toReport(); c.ok('얼굴 항목은 싣지 않는다', (await p.locator('.rp-face').count()) === 0)
  },
  /** 카메라를 못 쓰면 문진과 신상만으로 */
  async deny(c) {
    const { p } = c
    await c.profile(''); await p.locator('.profile .cta').tap(); await c.wait('.scan [role=alert]'); c.ok('까닭을 알려 준다', (await c.text('.scan [role=alert]')).length > 5, await c.text('.scan [role=alert]'))
    await p.locator('.scan .cta').tap(); await c.wait('.survey:not(.out)'); await c.survey(); c.ok('체질이 나왔다', /태음|소양|소음/.test(await c.toReport())); c.ok('얼굴 항목은 싣지 않는다', (await p.locator('.rp-face').count()) === 0)
  },
  /** 앞뒤로 오가기 · 운영자 설정 · 기존 4체질 */
  async nav(c) {
    const { p } = c
    await c.profile(); await p.locator('.profile .ghost').tap(); await c.wait('.consent:not(.out)'); await p.locator('.consent .ghost').tap(); await c.wait('.attract'); c.ok('뒤로 두 번이면 대기 화면', true)
    await p.waitForTimeout(500); await p.mouse.move(30, 30); await p.mouse.down(); await p.waitForTimeout(3200); await p.mouse.up(); await c.wait('.admin'); c.ok('낙관 3초로 운영자 설정', true)
    for (const t of ['기존 4체질', '45초', '시연 얼굴']) await p.locator('.segm button', { hasText: t }).click(); await p.locator('.admin .solid').click()
    await c.wait('.attract'); await p.waitForTimeout(700); await p.touchscreen.tap(270, 850); await c.wait('.consent:not(.out)'); await p.waitForTimeout(700); await p.locator('.stamp').tap(); await c.wait('.profile:not(.out)')
    const v = () => p.locator('.read b').nth(1).innerText(), a = await v(); await p.locator('.rule').nth(1).focus(); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(300); c.ok('방향키로 눈금이 움직인다', +(await v()) !== +a, `${a} → ${await v()}`)
    await p.locator('.profile .cta').tap(); await c.wait('.scan'); await p.waitForTimeout(2500); await p.locator('.scan .ghost', { hasText: '이전' }).tap(); await c.wait('.profile:not(.out)'); await p.waitForTimeout(1900)
    const s = await c.state('ring', 'ap', 'glass', 'ink', 'video', 'amber', 'past'); c.ok('되돌아오면 렌즈가 걷힌다', Object.values(s).every((x) => x < 0.02), JSON.stringify(s))
    await p.locator('.profile .cta').tap(); await c.wait('.scan'); await p.locator('.scan .ghost', { hasText: '건너뛰기' }).tap(); await c.wait('.survey:not(.out)'); c.ok('기존 방식은 열여덟 문항', (await c.survey()) === 18); c.ok('체질이 나왔다', /인/.test(await c.toReport()))
  },
  /** 자리를 비우면 처음으로 */
  async idle(c) {
    const { p } = c
    await c.conf({ idle: 4 }); await c.consent(); await c.wait('.idle'); const r = await p.locator('.idle button').first().boundingBox(); await p.mouse.move(r.x + r.width / 2, r.y + r.height / 2); await p.mouse.down(); await p.waitForTimeout(1300)
    c.ok('누르고 있는 동안 창이 사라지지 않는다', (await p.locator('.idle').count()) === 1); await p.mouse.up(); await p.waitForTimeout(900)
    c.ok('계속하기를 누르면 알림만 닫힌다', !(await p.locator('.idle').count()) && (await p.locator('.consent:not(.out)').count()) === 1); await c.wait('.idle', 20000); await c.wait('.attract', 30000); c.ok('답이 없으면 대기 화면', true)
  },
  /** 그래픽이 끊겼다 돌아와도 이어진다 */
  async context(c) {
    const { p } = c
    await c.profile(); await p.evaluate(() => { let n = 0; window.world.ticks.add(() => { if (n++ < 3) throw new Error('일부러 낸 오류') }) }); const a = await p.evaluate(() => window.world.time); await p.waitForTimeout(700); c.ok('한 프레임의 오류로 멈추지 않는다', (await p.evaluate(() => window.world.time)) > a + 0.2)
    await p.evaluate(() => { window.__x = window.world.gl.getExtension('WEBGL_lose_context'); window.__x.loseContext() }); await p.waitForTimeout(600); c.ok('끊긴 동안 바탕을 대신 깐다', (await p.locator('.stage.flat').count()) === 1)
    await p.evaluate(() => window.__x.restoreContext()); await p.waitForTimeout(3500); c.ok('되살아난다', (await p.evaluate(() => window.world.ok && !window.world.gl.isContextLost())) && (await p.locator('.stage.flat').count()) === 0)
    await p.locator('.profile .cta').tap(); await c.wait('.marks', 80000); c.ok('이어서 형상을 읽는다', true); c.ok('그래픽 오류가 없다', (await p.evaluate(() => window.world.gl.getError())) === 0)
  },
  /** 방문자의 얼굴이 메모리에 남지 않는다 */
  async forget(c) {
    const { p } = c
    await c.camera(); await c.profile(''); await p.locator('.profile .cta').tap(); await c.wait('.marks', 260000)
    const look = () => p.evaluate(() => {
      const w = window.world, gl = w.gl, f = gl.createFramebuffer(), sum = (tex, W, H) => { if (!tex) return 0; gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0); if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return -1; const o = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, o); let q = 0; for (let i = 0; i < o.length; i += 4) q += o[i] + o[i + 1] + o[i + 2]; return q }
      const r = { photo: w.photo, bust: !!w.bustData, video: !!w.video, ink: sum(w.ink?.t.tex, 576, 672), prev: sum(w.inkPrev?.t.tex, 576, 672), live: sum(w.inkLive?.t.tex, 576, 672) }
      r.mesh = sum(w.faceT.tex, w.faceT.w, w.faceT.h); r.mid = 0; for (const q of w.engine.sets.values()) for (const t of [q.a, q.b]) r.mid += sum(t.tex, t.w, t.h)
      gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, w.T.video, 0); const o = new Uint8Array(32); gl.readPixels(0, 0, 4, 2, gl.RGBA, gl.UNSIGNED_BYTE, o); r.raw = [o[0], o[4]]; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(f); return r
    })
    const a = await look(); c.ok('채록하면 먹 그림만 남고 원본 사진은 없다', a.photo === 'visitor' && a.ink > 0 && a.live === 0 && a.mid === 0 && a.raw[0] === 200 && a.raw[1] === 0, JSON.stringify(a))
    await p.evaluate(() => window.world.forget()); const z = await look(); c.ok('마치면 먹 그림까지 지운다', !z.photo && !z.bust && !z.video && z.ink + z.prev + z.live + z.mid + z.mesh === 0, JSON.stringify(z))
  },
}

const names = process.argv.slice(2), run = names.length ? names : Object.keys(CASES)
const srv = await serve(root, 0), base = `http://localhost:${srv.address().port}/`
let failed = 0
for (const n of run) {
  if (!CASES[n]) { console.error(`없는 시험: ${n}  (${Object.keys(CASES).join(' ')})`); process.exit(2) }
  const cam = CAM && ['camera', 'forget', 'away', 'check'].includes(n)
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', ...(cam ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${CAM}`] : [])] })
  const ctx = await b.newContext({ viewport: { width: 540, height: 960 }, permissions: cam ? ['camera'] : [], hasTouch: true }), p = await ctx.newPage(), c = new Case(n, p, base), errs = []
  p.on('pageerror', (e) => { if (!/일부러/.test(e.message)) errs.push(e.message) }); p.on('requestfailed', (r) => { if (!r.url().startsWith(base) && !r.url().startsWith('blob:') && !r.url().startsWith('data:')) errs.push('외부 요청 ' + r.url()) })
  p.on('request', (r) => { if (!/^(http:\/\/localhost|blob:|data:)/.test(r.url())) errs.push('외부 요청 ' + r.url()) })
  try { await CASES[n](c) } catch (e) { c.ok(e.message.split('\n')[0], false) }
  c.ok('화면 오류와 외부 요청이 없다', !errs.length, errs.slice(0, 3).join(' | ')); failed += c.bad; await b.close()
}
srv.close(); console.log(failed ? `실패 ${failed}건` : '모두 통과'); process.exit(failed ? 1 : 0)
