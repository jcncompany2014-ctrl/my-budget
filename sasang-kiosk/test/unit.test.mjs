// 판정·공유·자료 점검. npm test  (Node 22 이상, 추가 설치 없음)
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'vite'

const root = new URL('..', import.meta.url).pathname
let vite, S, Q, H, F, K, face
before(async () => {
  vite = await createServer({ root, configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true }, assetsInclude: ['**/*.bin'] })
  const load = (p) => vite.ssrLoadModule(p)
  S = await load('/src/lib/scoring.ts'); Q = await load('/src/data/questions.ts'); H = await load('/src/lib/share.ts'); F = await load('/src/lib/face.ts'); K = await load('/src/world/facekit.ts')
  face = F.computeMetrics(K.NEUTRAL.map((q) => ({ x: q.x, y: q.y, z: 0, visibility: 1 })), 1000, 1000)
})
after(() => vite?.close())

const E3 = ['taeeum', 'soyang', 'soeum']
const who = (o = {}) => { const { bmi = 22.5, ...r } = o; return { sex: 'F', age: 40, height: 165, weight: bmi * 1.65 ** 2, ...r } }
/** 한 체질 쪽으로만 답한다 */
const lean = (engine, t) => Object.fromEntries(Q.questionsFor(engine).map((q) => {
  const v = q.options.map((o) => (o.score[t] ?? 0) - Math.max(0, ...Object.entries(o.score).filter(([k]) => k !== t).map(([, x]) => x)))
  return [q.id, v.indexOf(Math.max(...v))]
}))
/** 되풀이되는 난수 */
const rng = (s) => () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
const sum = (d) => Object.values(d).reduce((a, b) => a + b, 0)

test('문항: 식별자가 겹치지 않고 모든 선택지에 글과 배점이 있다', () => {
  for (const [e, n] of [['evidence', 12], ['classic', 18]]) {
    const l = Q.questionsFor(e)
    assert.equal(l.length, n); assert.equal(new Set(l.map((q) => q.id)).size, n)
    for (const q of l) { assert.ok(q.text && q.options.length >= 2 && q.options.length <= 9, q.id); for (const o of q.options) assert.ok(o.label && o.score, q.id) }
  }
})

test('근거 기준: 태양인을 내지 않고 70을 넘겨 보여 주지 않는다', () => {
  const r = rng(7)
  for (let i = 0; i < 1500; i++) {
    const a = Object.fromEntries(Q.questionsFor('evidence').map((q) => [q.id, Math.floor(r() * q.options.length)]))
    const x = S.computeResult(a, who({ sex: r() < 0.5 ? 'M' : 'F', bmi: 15 + r() * 25 }), r() < 0.5 ? face : null)
    assert.ok(E3.includes(x.primary) && E3.includes(x.secondary) && x.primary !== x.secondary)
    assert.equal(x.final.taeyang, 0); assert.ok(Math.abs(sum(x.final) - 1) < 1e-9)
    assert.ok(x.shown[x.primary] <= S.SHOW_CAP + 1e-9); assert.ok(Math.abs(sum(x.shown) - 1) < 1e-9)
    assert.ok(x.shown[x.primary] >= x.shown[x.secondary], '표시 순서가 뒤집히지 않는다')
    const p = S.percents(x); assert.equal(sum(p), 100); assert.ok(Object.values(p).every((v) => Number.isInteger(v) && v >= 0))
  }
})

test('한 체질로만 답하면 그 체질이 나온다', () => {
  for (const t of E3) assert.equal(S.computeResult(lean('evidence', t), who({ bmi: { taeeum: 26, soyang: 23, soeum: 20 }[t] }), null).primary, t)
  for (const t of [...E3, 'taeyang']) assert.equal(S.computeResult(lean('classic', t), who(), null, 'classic').primary, t)
})

test('체질량지수가 오르면 태음 쪽으로, 내리면 소음 쪽으로 기운다', () => {
  const a = Object.fromEntries(Q.questionsFor('evidence').map((q) => [q.id, null]))
  let te = -1, se = 2
  for (let bmi = 16; bmi <= 35; bmi++) { const r = S.computeResult(a, who({ bmi }), null); assert.ok(r.final.taeeum > te && r.final.soeum < se, `BMI ${bmi}`); te = r.final.taeeum; se = r.final.soeum }
})

test('얼굴은 태음과 소음 사이만 가르고, 없으면 비중이 0이다', () => {
  const a = lean('evidence', 'soyang'), wide = { ...face, faceRatio: face.faceRatio - 0.12, jawRatio: face.jawRatio + 0.05 }, slim = { ...face, faceRatio: face.faceRatio + 0.12, jawRatio: face.jawRatio - 0.05 }
  const w = S.computeResult(a, who(), wide), s = S.computeResult(a, who(), slim), n = S.computeResult(a, who(), null)
  assert.ok(w.final.taeeum / w.final.soeum > s.final.taeeum / s.final.soeum)
  assert.equal(n.weights.face, 0); assert.equal(n.components.face, null); assert.ok(Math.abs(sum(n.weights) - 1) < 1e-9 && Math.abs(sum(w.weights) - 1) < 1e-9)
  // 사진 한 장이 문진 전체를 뒤집지 못한다
  assert.equal(w.primary, 'soyang'); assert.equal(s.primary, 'soyang')
})

test('판정 근거: 답한 것만 싣고 크기 순이다', () => {
  const a = lean('evidence', 'soeum'), r = S.computeResult(a, who({ bmi: 19 }), face), f = S.explain(r, a, face)
  assert.ok(f.length >= 5); assert.ok(f.every((x) => Number.isFinite(x.value) && x.label && x.detail))
  assert.deepEqual(f.map((x) => Math.abs(x.value)), f.map((x) => Math.abs(x.value)).sort((p, q) => q - p))
  assert.ok(!S.explain(S.computeResult({}, who(), null), {}, null).some((x) => x.source !== '체격'))
})

test('가져가기: 접었다 펴면 같은 판독이 된다', () => {
  for (const engine of ['evidence', 'classic']) for (const metrics of [face, null]) {
    const answers = lean(engine, 'taeeum'); delete answers[Object.keys(answers)[2]]
    const src = { engine, profile: who({ sex: 'M', weight: 71.5 }), answers, metrics, date: new Date(Date.UTC(2026, 0, 2, 3, 4)) }, s = H.pack(src), u = H.unpack(s)
    assert.ok(/^[\w.~-]+$/.test(s) && s.length < 180, s); assert.deepEqual(u.profile, src.profile); assert.deepEqual(u.answers, answers); assert.equal(+u.date, +src.date)
    const a = S.computeResult(answers, src.profile, metrics, engine), b = S.computeResult(u.answers, u.profile, u.metrics, u.engine)
    assert.deepEqual(S.percents(a), S.percents(b)); assert.equal(a.primary, b.primary)
  }
})

test('가져가기: 망가진 주소는 조용히 거절한다', () => {
  for (const s of ['', 'x', 'e~999~M~1~1~1~', 'e~000000000000~X~14~4l~jz~~', 'e~000000000000~M~~~~~', '<script>', '~~~~~~~~~', '%E0%A4%A']) assert.equal(H.unpack(s), null, s)
})

test('준비된 초상: 그림과 얼굴 좌표가 짝이 맞는다', () => {
  const d = JSON.parse(readFileSync(root + 'src/data/models.json', 'utf8'))
  for (const k of ['m', 'a', 'b', 'c']) {
    assert.ok(existsSync(`${root}src/assets/portraits/${k}.webp`), k)
    assert.equal(d[k].unit.length, 468 * 3); assert.ok(d[k].unit.every((v) => Number.isFinite(v) && Math.abs(v) < 2.2)); assert.ok(d[k].expo > 0.4 && d[k].expo < 3)
    for (const [n, v] of Object.entries(d[k].metrics)) assert.ok(Number.isFinite(v), n)
  }
})

test('오프라인: 모델과 엔진이 배포 폴더에 들어 있다', () => {
  for (const f of ['models/face_landmarker.task', 'models/selfie_segmenter.tflite', 'wasm/vision_wasm_internal.js', 'wasm/vision_wasm_internal.wasm']) assert.ok(existsSync(root + 'public/' + f), f)
})

test('약속: 배포본은 바깥으로 아무것도 보내지 않는다', { skip: !existsSync(root + 'dist/index.html') && '먼저 npm run build' }, () => {
  const html = readFileSync(root + 'dist/index.html', 'utf8')
  assert.match(html, /Content-Security-Policy/); assert.match(html, /connect-src &#39;self&#39; data: blob:;|connect-src 'self' data: blob:;/)
  for (const f of readdirSync(root + 'dist/assets').filter((f) => f.endsWith('.js'))) assert.ok(!/https?:\/\/[\w.-]*(googleapis\.com|google-analytics|sentry\.io)/.test(readFileSync(root + 'dist/assets/' + f, 'utf8')), f)
})
