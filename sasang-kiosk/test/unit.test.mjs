// 판정·공유·자료 점검. npm test  (Node 22 이상, 추가 설치 없음)
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'vite'

const root = new URL('..', import.meta.url).pathname
let vite, S, Q, H, F, K, G, C, T, R, U, face
before(async () => {
  vite = await createServer({ root, configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true }, assetsInclude: ['**/*.bin'] })
  const load = (p) => vite.ssrLoadModule(p)
  S = await load('/src/lib/scoring.ts'); Q = await load('/src/data/questions.ts'); H = await load('/src/lib/share.ts'); F = await load('/src/lib/face.ts'); K = await load('/src/world/facekit.ts'); G = await load('/src/world/quality.ts')
  C = await load('/src/lib/chart.ts'); T = await load('/src/lib/story.ts'); R = await load('/src/lib/care.ts'); U = await load('/src/audio/sound.ts')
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

test('아무렇게나 답하면 설문은 어느 체질로도 기울지 않는다', () => {
  const r = rng(31), n = 6000, avg = { taeeum: 0, soyang: 0, soeum: 0 }, l = Q.questionsFor('evidence')
  for (let i = 0; i < n; i++) { const x = S.computeResult(Object.fromEntries(l.map((q) => [q.id, Math.floor(r() * q.options.length)])), who(), null); for (const k of E3) avg[k] += x.components.survey[k] / n }
  for (const k of E3) assert.ok(Math.abs(avg[k] - 1 / 3) < 0.03, `${k} ${avg[k].toFixed(3)}`)
  // 모두 '뚜렷하지 않다'면 정확히 같다
  const o = S.computeResult(Object.fromEntries(l.map((q) => [q.id, q.options.length - 1])), who(), null).components.survey
  assert.ok(E3.every((k) => Math.abs(o[k] - 1 / 3) < 1e-9))
})

test("'연구에 보고됨'은 답마다 붙는다", () => {
  const l = Q.questionsFor('evidence')
  for (const q of l) for (const o of q.options) for (const k of o.seen ?? []) assert.ok((o.score[k] ?? 0) > 0, `${q.id}: ${o.label}`)
  const pick = (id, i, t) => { const a = lean('evidence', t); a[id] = i; const r = S.computeResult(a, who({ bmi: 23 }), null); assert.equal(r.primary, t); return S.explain(r, a, null).find((f) => f.detail === l.find((q) => q.id === id).options[i].label) }
  assert.equal(pick('sweat', 1, 'soyang').backed, false) // 가슴·얼굴 땀이 소양의 특징이라는 것은 이론뿐이다
  assert.equal(pick('stool', 1, 'soyang').backed, false)
  assert.equal(pick('hands', 2, 'soeum').backed, true)
  // 기존 4체질 방식에는 붙이지 않는다
  const a = lean('classic', 'taeyang'); assert.ok(S.explain(S.computeResult(a, who(), null, 'classic'), a, null).every((f) => !f.backed))
})

test('화질 조절: 느리면 낮추고, 배운 값으로 시작하고, 30Hz 화면에서는 낮추지 않는다', () => {
  // cost: 온전한 화질에서 한 장을 그리는 시간(ms), hz: 화면 주사율
  const run = (g, cost, hz, sec) => { let t = 0, bad = 0; while (t < sec) { const f = 1000 / hz, ms = Math.ceil((cost * g.q ** 2) / f - 1e-9) * f || f; g.tick(t, ms); t += ms / 1000; if (ms > 34) bad += ms / 1000 } return bad }
  const fast = new G.Governor(); run(fast, 8, 60, 30); assert.equal(fast.q, 1)
  const weak = new G.Governor(); run(weak, 60, 60, 60); assert.ok(weak.q < 0.6 && weak.q >= 0.42, `${weak.q}`); assert.equal(weak.cap, 0)
  // 다시 켜면 거의 버벅이지 않는다
  const first = run(new G.Governor(), 60, 60, 20), again = run(new G.Governor(weak.learned), 60, 60, 20); assert.ok(again < first * 0.4, `${first} → ${again}`)
  const slowPanel = new G.Governor(); run(slowPanel, 8, 30, 40); assert.equal(slowPanel.q, 1); assert.ok(Math.abs(slowPanel.cap - 33.3) < 2, `${slowPanel.cap}`)
  const both = new G.Governor(); run(both, 90, 30, 90); assert.ok(both.q < 0.7, `${both.q}`)
  // 화면을 60Hz로 바꾸면 잊는다
  const back = new G.Governor(slowPanel.learned); run(back, 8, 60, 20); assert.equal(back.cap, 0); assert.equal(back.q, 1)
  for (const bad of [null, {}, { q: NaN }, { q: 9, cap: 900 }, { q: 'x', cap: 'y' }]) { const g = new G.Governor(bad); assert.ok(g.q <= 1 && g.q >= 0.42 && g.cap === 0) }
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

test('가져가기: 판 번호가 없는 옛 주소도 펴지고, 이상한 값은 정리한다', () => {
  const old = H.unpack('e~000000000000~F~14~4l~go~~'); assert.equal(old.rules, 1); assert.equal(old.profile.age, 40)
  assert.equal(H.unpack(H.pack({ engine: 'classic', profile: who(), answers: {}, metrics: null, date: new Date() })).rules, H.RULES)
  assert.ok(Math.abs(H.unpack('e2~000000000000~F~14~4l~go~~zzzzzzzzzz').date - Date.now()) < 6e4, '말이 안 되는 날짜는 오늘로')
  assert.equal(H.unpack('e2~900000000000~F~14~4l~go~~').answers.sweat, undefined); assert.equal(H.unpack('e2~000000000000~F~14~4l~go~1.2.3~'), null, '얼굴 값이 모자라면 얼굴만 빼지 않고 거절한다')
  assert.ok(H.unpack(encodeURIComponent('e2~000000000000~F~14~4l~go~~')), '메신저가 주소를 다시 적어도')
})

test('가져가기: 어디서 잘려도 다른 판독으로 펴지지 않는다', () => {
  for (const engine of ['evidence', 'classic']) for (const metrics of [face, null]) {
    const s = H.pack({ engine, profile: who(), answers: lean(engine, 'soeum'), metrics, date: new Date(Date.UTC(2026, 0, 2)) })
    for (let i = 0; i < s.length; i++) assert.equal(H.unpack(s.slice(0, i)), null, `${i}/${s.length}`)
    assert.ok(H.unpack(s + ').'), '메신저가 끝에 문장부호를 붙여도'); assert.ok(H.unpack(encodeURIComponent(s)))
    const k = s.indexOf('~') + 1; assert.equal(H.unpack(s.slice(0, k) + (s[k] === '0' ? '1' : '0') + s.slice(k + 1)), null, '답 하나가 바뀌면')
  }
})

/** 같은 답, 같은 사람의 판독 한 벌 */
const read = (engine, answers, p = who(), m = null) => ({ result: S.computeResult(answers, p, m, engine), answers, metrics: m })
const every = (engine, i) => Object.fromEntries(Q.questionsFor(engine).map((q) => [q.id, Math.min(i, q.options.length - 1)]))

test('기존 4체질: 앞선 둘이 거의 같으면 하나로 말하지 않고, 대소변 답은 옮기지 않는다', () => {
  let near = 0, rnd = 7
  const rand = () => (rnd = (rnd * 48271) % 2147483647) / 2147483647
  for (let n = 0; n < 1500; n++) {
    const a = Object.fromEntries(Q.questionsFor('classic').map((q) => [q.id, Math.floor(rand() * q.options.length)])), r = S.computeResult(a, who(), null, 'classic')
    const lead = r.final[r.primary] - r.final[r.secondary], t = T.story(r, a)
    if (lead < 0.02) { near++; assert.ok(r.mixed || T.flat(r)); assert.ok(!/중묵|농묵/.test(T.tone(r).name) || T.flat(r) || T.lineOf(r).startsWith('답보다'), `${T.tone(r).name}`) }
    for (const id of T.PRIVATE) { const q = Q.questionsFor('classic').find((q) => q.id === id); assert.ok(!t.includes(q.text) && !t.includes(q.options[a[id]].label), t) }
    assert.ok(!/편’라|다’이라/.test(t), t); assert.ok(T.lineOf(r).length > 3)
  }
  assert.ok(near > 20, `${near}`)
})

test('첫 문단은 언제나 앞말부터 시작한다', () => {
  let rnd = 11
  const rand = () => (rnd = (rnd * 48271) % 2147483647) / 2147483647
  for (const engine of ['evidence', 'classic']) for (let n = 0; n < 2500; n++) {
    const a = Object.fromEntries(Q.questionsFor(engine).map((q) => [q.id, Math.floor(rand() * q.options.length)])), p = who({ weight: 42 + rand() * 60 }), r = S.computeResult(a, p, null, engine), t = T.story(r, a)
    assert.ok(!/^(그래서|그런데|다만)/.test(t) && !/^[^.]*고도 하셨/.test(t), t); assert.ok(!/undefined|NaN/.test(t))
    assert.ok(!/(소음|태음|소양|태양)(?!인)/.test(t.replace(/‘[^’]*’/g, '')), t)
  }
  for (const w of [50, 60, 68, 95]) { const a = every('evidence', 3), r = S.computeResult(a, who({ weight: w }), null, 'evidence'); assert.ok(T.flat(r) || /고르신 답만으로는/.test(T.story(r, a)), T.story(r, a)) }
})

test('형상도: 별은 답마다 하나, 결과 체질과 같은 답일수록 가운데에 온다', () => {
  for (const [e, n] of [['evidence', 12], ['classic', 18]]) for (const t of E3) {
    const d = read(e, lean(e, t)), l = C.stars(d); assert.equal(l.length, n)
    for (const s of l) assert.ok(Number.isFinite(s.ang + s.r + s.r0) && s.r >= 0 && s.r <= 1.3 && s.r0 >= -0.2 && s.r0 <= 1.4, `${e} ${s.id} ${s.r} ${s.r0}`)
    if (d.result.primary === t) assert.ok(l.filter((s) => s.type === t).every((s) => s.r < 0.7))
    assert.deepEqual(l, C.stars(d), '같은 답이면 같은 그림')
  }
  assert.ok(C.stars(read('evidence', every('evidence', 9))).every((s) => s.type === null && s.r > 1), '어느 쪽도 아닌 답은 바깥 고리의 빈 별')
  assert.ok(C.stars(read('evidence', {})).every((s) => s.type === null))
})

test('형상도: 얼굴선은 잰 비율을 그대로 옮긴다', () => {
  for (const o of [{}, { faceRatio: face.faceRatio * 1.12, jawRatio: face.jawRatio * 0.92 }, { mouthRatio: face.mouthRatio * 1.2, noseRatio: face.noseRatio * 0.85 }]) {
    const m = { ...face, ...o }, f = C.faceFrom(m), near = (a, b, n) => assert.ok(Math.abs(a - b) < 0.04, `${n} ${a} ≠ ${b}`)
    assert.ok(f.every((p) => Number.isFinite(p.x + p.y)))
    near((f[397].x - f[172].x) / 2, m.jawRatio, '턱'); near((f[291].x - f[61].x) / 2, m.mouthRatio, '입'); near((f[358].x - f[129].x) / 2, m.noseRatio, '코')
    near((f[152].y - f[10].y) / 2, m.faceRatio, '얼굴 길이')
  }
})

test('판독 글: 고른 답만 말하고, 답이 고르면 어느 쪽이라고 적지 않는다', () => {
  const r = rng(11)
  for (let i = 0; i < 600; i++) {
    const e = i % 3 ? 'evidence' : 'classic', a = Object.fromEntries(Q.questionsFor(e).map((q) => [q.id, Math.floor(r() * q.options.length)]))
    const d = read(e, a, who({ bmi: 16 + r() * 18 }), r() < 0.5 ? face : null), s = T.story(d.result, a), w = T.reasons(d.result, a, d.metrics)
    assert.ok(s.length > 20 && !/undefined|null|NaN/.test(s + T.lineOf(d.result) + T.tone(d.result).ko), s)
    assert.ok(!/대변|설사|골격|허리/.test(s.replace(/‘[^’]*’/g, '')), '큰 글씨로 세우지 않기로 한 답: ' + s)
    assert.ok(w.pro.every((f) => f.value > 0) && w.con.every((f) => f.value <= 0)); assert.ok(w.pro.length + w.con.length <= 7)
  }
  for (const p of [who({ bmi: 18 }), who({ bmi: 22 }), who({ bmi: 24 })]) { const d = read('evidence', every('evidence', 9), p); if (T.flat(d.result)) assert.equal(T.tone(d.result).name, '여백') }
  assert.ok(T.flat(read('evidence', every('evidence', 9), who({ bmi: 22 })).result)); assert.ok(!T.flat(read('evidence', lean('evidence', 'taeeum'), who({ bmi: 26 })).result))
})

test('양생: 답과 어긋나는 권유에는 한마디를 붙인다', () => {
  const p = who(); assert.equal(R.fit('soyang', { temp: 1 }, p).length, 1); assert.equal(R.fit('soeum', { temp: 0 }, p).length, 1); assert.equal(R.fit('taeeum', { appetite: 2, digest: 2, sweat: 2 }, p).length, 3)
  assert.equal(R.fit('taeeum', {}, p).length, 0); assert.equal(R.fit('taeeum', {}, who({ age: 74 })).length, 1)
  assert.equal(R.fit('soyang', { temp: 1, digest: 2 }, p, 'classic').length, 0, '4체질 문항은 번호의 뜻이 다르다')
  for (const t of [...E3, 'taeyang']) for (const v of Object.values(R.CARE[t])) assert.ok(v.length > 4 && !/치료|낫|예방|효과가 있/.test(v), v)
})

test('가락: 답하지 않은 자리는 쉬고, 같은 답이면 같은 가락이다', () => {
  const ids = Q.questionsFor('evidence').map((q) => q.id), a = every('evidence', 1), t = U.tuneOf(ids, a)
  assert.equal(t.length, 12); assert.deepEqual(t, U.tuneOf(ids, a)); assert.equal(U.tuneOf(ids, {}).filter((x) => x != null).length, 0)
  for (const i of [0, 1, 2, 3]) for (const e of ['evidence', 'classic']) for (const n of U.tuneOf(Q.questionsFor(e).map((q) => q.id), every(e, i))) assert.ok(Number.isInteger(n) && n >= -1 && n <= 10, String(n))
})

test('화질 조절: 멈칫한 한두 프레임은 넘기고, 긴 프레임이 이어지면 낮춘다. 50Hz 화면에서도 되올린다', () => {
  const run = (g, ms, n, t0 = 3) => { let t = t0; for (let i = 0; i < n; i++) { g.tick(t, ms); t += ms / 1000 } return t }
  const a = new G.Governor(); run(a, 16, 200); a.tick(9, 900); a.tick(10, 900); assert.equal(a.q, 1)
  const b = new G.Governor(); run(b, 500, 40); assert.ok(b.q < 0.8, '정말 느린 기기: ' + b.q)
  const c = new G.Governor({ q: 0.6 }); run(c, 20, 3000); assert.ok(c.q > 0.9, '50Hz: ' + c.q)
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
