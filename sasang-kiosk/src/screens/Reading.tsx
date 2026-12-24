import { useEffect, useRef, useState } from 'react'
import { Head, Rise, useLeave, useScene, world } from '../ui/stage'
import { say, sound } from '../audio/sound'
import { ease } from '../world/math'
import { NEUTRAL_UNIT } from '../world/facekit'
import { questionsFor } from '../data/questions'
import type { Profile, Result } from '../lib/scoring'
import { METRIC_INFO, type FaceMetrics } from '../lib/face'
import { INK, drawFace, faceFrom } from '../lib/chart'
import { dialStars } from '../ui/Dial'
import type { ScanResult } from './Scan'

type P = { x: number; y: number }
/** 턱선을 따라가는 점(왼쪽 귀밑 → 턱 끝 → 오른쪽 귀밑) */
const JAW = [172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397]

/** 판독: 확대경이 얼굴을 재고 → 답과 몸과 얼굴에서 내려온 먹 실이 한 점에 모이고 → 불티 하나로 떨어진다 */
export function Reading({ scan, result, answers, profile, onDone }: { scan: ScanResult | null; result: Result; answers: Record<string, number>; profile: Profile; onDone: () => void }) {
  const [stop, setStop] = useState(-1)
  const [weave, setWeave] = useState(false)
  const { out, leave } = useLeave()
  const u = scan?.pose ?? NEUTRAL_UNIT, m = scan?.metrics
  const [fs, fy] = world.photo ? [212, 812] : [262, 800]
  const at = (i: number): P => ({ x: 540 + u[i * 3] * fs, y: fy + u[i * 3 + 1] * fs })
  const mid = (a: P, b: P) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
  // 빛을 받는 왼쪽 눈을 짚는다
  const [eo, ei] = at(33).x < at(263).x ? [at(33), at(133)] : [at(263), at(362)]
  const jaw = at(172).x < at(397).x ? JAW : [...JAW].reverse()
  const note = (v: number, k: 'faceRatio' | 'jawRatio') => { const z = (v - METRIC_INFO[k].mean) / METRIC_INFO[k].sd; return Math.abs(z) < 0.6 ? '기준과 비슷함' : k === 'faceRatio' ? (z > 0 ? '갸름한 편' : '둥근 편') : z > 0 ? '넓은 편' : '좁은 편' }
  const stops = m ? [
    { h: '額', t: '이마와 삼정', v: `${m.upper.toFixed(2)} · ${m.middle.toFixed(2)} · ${m.lower.toFixed(2)}`, d: '위·가운데·아래의 비율', p: { x: 540, y: at(9).y - 62 }, r: 176, z: 1.5, dur: 2.1 },
    { h: '目', t: '눈꼬리 각', v: `${m.canthus >= 0 ? '+' : '−'}${Math.abs(m.canthus).toFixed(1)}°`, d: m.canthus > 10.5 ? '올라간 편' : m.canthus < 3.5 ? '내려간 편' : '보통', p: mid(eo, ei), r: 168, z: 2.4, dur: 1.9 },
    { h: '頤', t: '턱 폭', v: m.jawRatio.toFixed(2), d: note(m.jawRatio, 'jawRatio'), p: at(jaw[0]), r: 150, z: 1.6, dur: 2.5 },
    { h: '面', t: '얼굴 길이비', v: m.faceRatio.toFixed(2), d: note(m.faceRatio, 'faceRatio'), p: { x: 540, y: fy }, r: 520, z: 1, dur: 2 },
  ] : []

  useScene((cue) => {
    const w = world
    w.lampsOff(0.3)
    // 초상이 있으면 그 초상이 그대로 진주 가루가 된다. 흉상은 초상이 없을 때만 빚는다
    cue(0.05, () => { if (!w.photo) w.buildBust(scan?.unit ?? NEUTRAL_UNIT) })
    say(`${scan ? '얼굴' : '몸'}과 답을 함께 읽고 있습니다.`)
    // 윤도에 앉았던 얼굴이 다시 한 장의 창으로 다가온다
    w.to({ px: 540, py: 800, pw: 400, ph: 560, pr: 3, silk: 0, roll: 0, glow: 0.9, floor: 0.8, floorY: 1500, beam: 0.8, beamDrop: 0.2, beamW: 0.2 }, 1.5, ease.inOut)
    if (scan) w.setFace(scan.pose)
    w.to({ fx: 540, fy, fs, yaw: 0, flat: 0.2 }, 1.5, ease.inOut)
    let t = 1.7
    if (stops.length) {
      w.set({ mx: stops[0].p.x + 260, my: stops[0].p.y - 160, mr: 30, mfoc: 1, mzoom: 2.0, mamb: 1.35 })
      w.to({ mag: 1 }, 0.5, ease.sine, t - 0.3)
      w.to({ zoom: 1.03 }, 1, ease.sine, t - 0.6)
      let a = t
      stops.forEach((s, i) => {
        const last = i === stops.length - 1
        w.to({ mx: s.p.x, my: s.p.y }, 0.7, ease.inOut, a)
        w.to({ mr: s.r, mzoom: s.z }, last ? 1.1 : 0.7, ease.inOut, a)
        w.to({ mfoc: 0.9 }, 0.2, ease.sine, a); w.to({ mfoc: 0 }, 0.45, ease.sine, a + 0.4)
        cue(a + 0.42, () => { setStop(i); sound.bell([392, 440, 494, 587][i], 0.5); sound.tick() })
        if (i === 2) { // 확대경이 턱선을 따라 돈다
          const pts = jaw.map(at), d = 1.4 / (pts.length - 1)
          pts.slice(1).forEach((p, j) => w.to({ mx: p.x, my: p.y }, d, ease.lin, a + 0.72 + j * d))
        }
        if (last) w.to({ mag: 0 }, 0.8, ease.sine, a + 0.25) // 마지막에는 렌즈가 얼굴보다 크게 열리며 사라진다
        a += s.dur
      })
      t = a + 0.1
    }
    // 답과 몸과 얼굴이 한 점으로 모인다. 결과는 아직 말하지 않는다
    cue(t + 0.1, () => { setStop(-1); setWeave(true); sound.sweep(2.6); sound.melody(2.7) })
    w.to({ glow: 0.74, beam: 0.42, zoom: 1, floor: 0.5, ph: 606 }, 0.9, ease.sine, t)
    if (scan) { w.portrait(0.26, 1, ease.sine, t); w.to({ fy: 905, fs: fs * 0.78 }, 1.3, ease.inOut, t) }
    const W = result.weights
    w.weave = scan ? [W.survey, W.body, W.face] : [W.survey, 0, W.body]
    w.set({ wv0: 0, wv1: 0, wv2: 0, wv: 1 })
    w.to({ wv0: 1 }, 1.45, ease.sine, t + 0.55); if (scan) w.to({ wv1: 1 }, 1.85, ease.sine, t + 0.6); w.to({ wv2: 1 }, 2.25, ease.sine, t + 0.7)
    const e = t + 3.55
    w.set({ sx: 540, sy: 960, sk: 5, spark: 0 })
    w.to({ spark: 0.5 }, 1.3, ease.in, t + 1.7)
    // 창이 빛줄기로 접히고, 한 점이 된다. 그 불티는 꺼지지 않고 다음 장면으로 떨어진다
    w.portrait(0, 0.35, ease.sine, e - 0.35); w.to({ wv: 0 }, 0.3, ease.sine, e - 0.1); w.to({ glow: 0.7 }, 0.35, ease.sine, e - 0.35)
    w.to({ py: 960, ph: 3, glow: 1.3 }, 0.5, ease.in, e)
    w.to({ pw: 2 }, 0.5, ease.in, e + 0.42)
    w.to({ spark: 1.5, sk: 13 }, 0.32, ease.in, e + 0.4)
    w.to({ glow: 0, beam: 0, floor: 0 }, 0.3, ease.sine, e + 0.8)
    w.to({ spark: 0.8, sk: 8 }, 0.45, ease.out, e + 0.8)
    cue(e, () => sound.swallow())
    cue(e - 0.15, () => leave(1.5, onDone))
    return () => { w.set({ wv: 0 }) }
  })

  const n = questionsFor(result.engine).length
  return (
    <section className={`screen reading ${out ? 'out' : ''}`} aria-label="판독 중" aria-busy="true">
      <Head step={4} title="판독" />
      {stop >= 0 && !weave && <Lines key={`l${stop}`} i={stop} at={at} eye={[eo, ei]} jaw={jaw.map(at)} c={stops[stop].p} z={stops[stop].z} />}
      {stop >= 0 && !weave && (
        <div className="rd-foot" key={stop} role="status">
          <em lang="zh-Hant">{stops[stop].h}</em>
          <div><span>{stops[stop].t}</span><b>{stops[stop].v}</b><p>{stops[stop].d}</p></div>
        </div>
      )}
      {stop < 0 && !weave && <Rise as="p" className="say rd-say" text={`${scan ? '얼굴' : '몸'}과 답을 함께 읽고 있습니다`} delay={0.4} step={0.03} />}
      {weave && (
        <div className="weave" role="status" aria-label={`답과 몸${scan ? '과 얼굴' : ''}의 근거를 합치는 중입니다`}>
          <Gist engine={result.engine} answers={answers} profile={profile} metrics={m ?? null} />
          {(scan ? [[250, n === 12 ? '열두 답' : '열여덟 답'], [540, '몸'], [830, '얼굴']] as const : [[250, n === 12 ? '열두 답' : '열여덟 답'], [830, '몸']] as const).map(([x, t], i) => <b key={t} className="wv-l" style={{ left: x, animationDelay: `${0.1 + i * 0.12}s` }}>{t}</b>)}
          <Rise as="p" className="say wv-say" text={scan ? '세 가닥의 근거를 하나로 모읍니다' : '두 가닥의 근거를 하나로 모읍니다'} delay={0.5} step={0.03} />
        </div>
      )}
    </section>
  )
}

/** 재는 자리마다 긋는 붉은 줄 */
function Lines({ i, at, eye: [o, n], jaw, c, z }: { i: number; at: (i: number) => P; eye: [P, P]; jaw: P[]; c: P; z: number }) {
  const H = (y: number, w: number) => `M${540 - w} ${y}H${540 + w}`
  const L = (a: P, b: P) => `M${a.x} ${a.y}L${b.x} ${b.y}`
  const big = (p: P) => ({ x: c.x + (p.x - c.x) * z, y: c.y + (p.y - c.y) * z })
  let red: string[] = [], amb: string[] = [], tags: [number, number, string][] = []
  if (i === 0) {
    const y = [at(10).y, (at(105).y + at(334).y) / 2, at(2).y, at(152).y]
    red = y.map((v) => H(v, 306)); tags = ['上', '中', '下'].map((t, k) => [540 + 346, (y[k] + y[k + 1]) / 2, t])
  } else if (i === 1) {
    const a = big(n), b = big(o), len = Math.hypot(b.x - a.x, b.y - a.y), s = Math.sign(b.x - a.x), k = 1.16, R = len * 0.82, th = Math.atan2(b.y - a.y, Math.abs(b.x - a.x))
    amb = [`M${a.x} ${a.y}L${a.x + (b.x - a.x) * k} ${a.y + (b.y - a.y) * k}`, `M${a.x} ${a.y}h${s * len * k}`, `M${a.x + s * R} ${a.y}A${R} ${R} 0 0 ${(th < 0 ? 0 : 1) ^ (s < 0 ? 1 : 0)} ${a.x + s * R * Math.cos(th)} ${a.y + R * Math.sin(th)}`]
  } else if (i === 2) {
    red = [jaw.map((p, k) => `${k ? 'L' : 'M'}${p.x} ${p.y}`).join('')]; amb = []
    red.push(L(jaw[0], jaw[jaw.length - 1]))
  } else red = [L(at(10), at(152)), L(at(234), at(454))]
  return (
    <svg className={`rd-lines s${i}`} viewBox="0 0 1080 1920" width="1080" height="1920" aria-hidden="true">
      {red.map((d, k) => <path key={k} className="red" pathLength={1} d={d} style={{ animationDelay: `${i === 2 ? (k ? 1.45 : 0.15) : k * 0.12}s`, animationDuration: i === 2 && !k ? '1.4s' : undefined }} />)}
      {amb.map((d, k) => <path key={k} className="amb" pathLength={1} d={d} style={{ animationDelay: `${0.25 + k * 0.18}s` }} />)}
      {tags.map(([x, y, t]) => <text key={t} x={x} y={y + 14} textAnchor="middle">{t}</text>)}
    </svg>
  )
}

/** 방문자가 건넨 세 가지: 답으로 이은 별자리, 키를 짚은 자(尺), 잰 비율로 그린 얼굴선 */
function Gist({ engine, answers, profile, metrics }: { engine: Result['engine']; answers: Record<string, number>; profile: Profile; metrics: FaceMetrics | null }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const x = ref.current!.getContext('2d')!
    x.setTransform(2, 0, 0, 2, 0, 0); x.clearRect(0, 0, 900, 200)
    x.lineCap = x.lineJoin = 'round'; x.strokeStyle = x.fillStyle = INK.line
    const st = dialStars(questionsFor(engine), answers)
    x.save(); x.translate(160, 100); x.scale(0.34, 0.34)
    x.globalAlpha = 0.5; x.lineWidth = 3; for (const r of [172, 281]) { x.beginPath(); x.arc(0, 0, r, 0, 7); x.stroke() }
    x.globalAlpha = 0.9; x.lineWidth = 5; x.beginPath(); st.forEach((s, i) => { if (i) x.lineTo(s.x, s.y); else x.moveTo(s.x, s.y) }); x.closePath(); x.stroke()
    st.forEach((s) => { x.beginPath(); x.arc(s.x, s.y, 13, 0, 7); x.fillStyle = s.none ? INK.paper : '#b5341c'; x.fill(); x.lineWidth = 3; x.stroke() })
    x.restore()
    // 자
    const rx = metrics ? 450 : 740, y0 = 188, y1 = 12, yy = (cm: number) => y0 + ((y1 - y0) * (cm - 120)) / 90
    x.lineWidth = 2; x.beginPath(); x.moveTo(rx - 22, y1); x.lineTo(rx - 22, y0); x.stroke()
    for (let cm = 120; cm <= 210; cm += 5) { x.lineWidth = cm % 10 ? 1 : 1.8; x.beginPath(); x.moveTo(rx - 22, yy(cm)); x.lineTo(rx - (cm % 10 ? 8 : 0), yy(cm)); x.stroke() }
    x.strokeStyle = '#b5341c'; x.lineWidth = 3; x.beginPath(); x.moveTo(rx - 32, yy(profile.height)); x.lineTo(rx + 30, yy(profile.height)); x.stroke()
    if (metrics) { x.save(); x.translate(740, 100); drawFace(x, faceFrom(metrics), 66, INK); x.restore() }
  }, [engine, answers, profile, metrics])
  return <canvas ref={ref} className="gist" width={1800} height={400} aria-hidden="true" />
}
