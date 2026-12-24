import { useState } from 'react'
import { Head, Rise, useLeave, useScene, world } from '../ui/stage'
import { say, sound } from '../audio/sound'
import { ease } from '../world/math'
import { NEUTRAL_UNIT } from '../world/facekit'
import { CONSTITUTIONS, type TypeKey } from '../data/constitutions'
import { percents, type Result } from '../lib/scoring'
import { METRIC_INFO } from '../lib/face'
import type { ScanResult } from './Scan'

/** 확대경이 한 자리에 머무는 시간 */
const DWELL = 1.9

/** 판독: 확대경이 얼굴을 짚고 → 세 가닥 근거가 한 점으로 모이고 → 빛이 꺼진다 */
export function Reading({ scan, result, onDone }: { scan: ScanResult | null; result: Result; onDone: () => void }) {
  const [stop, setStop] = useState(-1)
  const [weave, setWeave] = useState(false)
  const { out, leave } = useLeave()
  const u = scan?.pose ?? NEUTRAL_UNIT, m = scan?.metrics
  const [fs, fy] = world.photo ? [212, 812] : [262, 800]
  const at = (i: number) => ({ x: 540 + u[i * 3] * fs, y: fy + u[i * 3 + 1] * fs })
  // 빛을 받는 왼쪽 면을 짚는다
  const leftOf = (a: number, b: number) => (at(a).x < at(b).x ? at(a) : at(b))
  const note = (v: number, k: 'faceRatio' | 'jawRatio') => { const z = (v - METRIC_INFO[k].mean) / METRIC_INFO[k].sd; return Math.abs(z) < 0.6 ? '기준과 비슷합니다' : k === 'faceRatio' ? (z > 0 ? '갸름한 편' : '둥근 편') : z > 0 ? '각진 편' : '갸름한 편' }
  const stops = m ? [
    { h: '額', t: '이마와 삼정', v: `${m.upper.toFixed(2)} · ${m.middle.toFixed(2)} · ${m.lower.toFixed(2)}`, d: '위·가운데·아래의 비율', p: { x: 540, y: at(9).y + 24 } },
    { h: '目', t: '눈꼬리 각', v: `${m.canthus >= 0 ? '+' : '−'}${Math.abs(m.canthus).toFixed(1)}°`, d: m.canthus > 10.5 ? '올라간 편' : m.canthus < 3.5 ? '내려간 편' : '보통', p: leftOf(33, 263) },
    { h: '頤', t: '턱 폭', v: m.jawRatio.toFixed(2), d: note(m.jawRatio, 'jawRatio'), p: { x: leftOf(172, 397).x + 74, y: leftOf(172, 397).y - 40 } },
    { h: '面', t: '얼굴 길이비', v: m.faceRatio.toFixed(2), d: note(m.faceRatio, 'faceRatio'), p: { x: 540, y: at(152).y - 112 } },
  ] : []

  useScene((cue) => {
    const w = world
    w.lampsOff(0.3)
    // 초상이 있으면 그 초상이 그대로 진주 가루가 된다. 흉상은 초상이 없을 때만 빚는다
    cue(0.05, () => { if (!w.photo) w.buildBust(scan?.unit ?? NEUTRAL_UNIT) })
    say('형상과 응답을 함께 읽고 있습니다.')
    // 족자가 다시 한 장의 창으로 다가온다
    w.to({ px: 540, py: 800, pw: 400, ph: 560, silk: 0, roll: 0, glow: 0.9, floor: 0.8, floorY: 1500, beam: 0.8, beamDrop: 0.2, beamW: 0.2 }, 1.5, ease.inOut)
    if (scan) w.setFace(scan.pose)
    w.to({ fx: 540, fy, fs, yaw: 0, flat: 0.2 }, 1.5, ease.inOut)
    let t = 1.7
    if (stops.length) {
      w.set({ mx: stops[0].p.x + 260, my: stops[0].p.y - 160, mr: 30, mfoc: 1, mzoom: 2.0, mamb: 1.35 })
      w.to({ mag: 1 }, 0.5, ease.sine, t - 0.3); w.to({ mr: 206 }, 0.9, ease.outQ, t - 0.3)
      stops.forEach((s, i) => {
        const a = t + i * DWELL
        w.to({ mx: s.p.x, my: s.p.y }, 0.72, ease.inOut, a)
        w.to({ mfoc: 0.9 }, 0.2, ease.sine, a); w.to({ mfoc: 0 }, 0.5, ease.sine, a + 0.45)
        w.to({ zoom: 1.02 + i * 0.008 }, 1.4, ease.sine, a)
        cue(a + 0.34, () => { setStop(i); sound.bell([392, 440, 494, 587][i], 0.5); sound.tick() })
      })
      t += stops.length * DWELL + 0.3
      w.to({ mag: 0 }, 0.4, ease.sine, t); w.to({ mr: 20 }, 0.6, ease.in, t)
    }
    // 세 가닥이 한 점으로 모인다
    cue(t + 0.15, () => { setStop(-1); setWeave(true); sound.sweep(3); sound.melody(2.7) })
    w.to({ glow: 0.13, beam: 0.35, zoom: 1, floor: 0.3 }, 1.1, ease.sine, t + 0.1)
    if (scan) w.portrait(0.35, 1, ease.sine, t + 0.1)
    const e = t + 4.4
    w.set({ sx: 540, sy: 960, sk: 5 })
    w.to({ spark: 0.5 }, 1.6, ease.in, t + 1.6)
    // 창이 빛줄기로 접히고, 한 점이 되어 잦아든다
    w.portrait(0, 0.35, ease.sine, e - 0.35); w.to({ glow: 0.6 }, 0.35, ease.sine, e - 0.35)
    w.to({ py: 960, ph: 3, glow: 1.3 }, 0.5, ease.in, e)
    w.to({ pw: 2 }, 0.5, ease.in, e + 0.42)
    w.to({ spark: 1.5, sk: 13 }, 0.32, ease.in, e + 0.4)
    w.to({ glow: 0, beam: 0, floor: 0 }, 0.3, ease.sine, e + 0.8)
    w.to({ spark: 0 }, 0.9, ease.out, e + 0.85)
    cue(e, () => sound.swallow())
    cue(e + 0.1, () => leave(1.75, onDone))
  })

  const pc = percents(result)
  const strands = [
    { k: '설문', d: result.components.survey, w: result.weights.survey, x: 190 },
    { k: '체격', d: result.components.body, w: result.weights.body, x: 540 },
    { k: '안면', d: result.components.face, w: result.weights.face, x: 890 },
  ]
  return (
    <section className={`screen reading ${out ? 'out' : ''}`} aria-label="판독 중" aria-busy="true">
      <Head step={4} title="판독" />
      {stop >= 0 && !weave && (
        <div className="rd-foot" key={stop} role="status">
          <em lang="zh-Hant">{stops[stop].h}</em>
          <div><span>{stops[stop].t}</span><b>{stops[stop].v}</b><p>{stops[stop].d}</p></div>
        </div>
      )}
      {stop < 0 && !weave && <Rise as="p" className="say rd-say" text="형상과 응답을 함께 읽고 있습니다" delay={0.4} step={0.03} />}
      {weave && (
        <div className="weave" role="status" aria-label="설문, 체격, 안면 근거를 합치는 중입니다">
          <svg viewBox="0 0 1080 1920" width="1080" height="1920" aria-hidden="true">
            {strands.map((s, i) => {
              const off = !s.d
              return (
                <g key={s.k} opacity={off ? 0.25 : 1}>
                  <path className="th" pathLength={1} style={{ animationDelay: `${0.5 + i * 0.22}s`, strokeWidth: 2 + s.w * 12 }} d={`M${s.x} 560 C${s.x} 760 ${540 + (s.x - 540) * 0.14} 760 540 960`} />
                  <path className="th hot" pathLength={1} style={{ animationDelay: `${1.3 + i * 0.22}s` }} d={`M${s.x} 560 C${s.x} 760 ${540 + (s.x - 540) * 0.14} 760 540 960`} />
                </g>
              )
            })}
          </svg>
          {strands.map((s, i) => {
            const top = s.d && result.types.reduce((a, b) => (s.d![a] >= s.d![b] ? a : b))
            return (
              <div key={s.k} className="str" style={{ left: s.x, animationDelay: `${0.15 + i * 0.18}s` }}>
                <span>{s.k}</span>
                {s.d ? <div className="mini">{result.types.map((k: TypeKey) => <i key={k} style={{ height: `${8 + s.d![k] * 120}px`, background: CONSTITUTIONS[k].color, opacity: k === top ? 1 : 0.55 }} />)}</div> : <small>생략</small>}
              </div>
            )
          })}
          <Rise as="p" className="say wv-say" text="세 가닥의 근거를 하나로 모읍니다" delay={0.5} step={0.03} />
          <div className="sum">
            {result.types.map((k, i) => <div key={k} style={{ animationDelay: `${2.2 + i * 0.18}s` }}><b lang="zh-Hant">{CONSTITUTIONS[k].hanja.slice(0, 2)}</b><i style={{ background: CONSTITUTIONS[k].color }} /><span>{pc[k]}</span></div>)}
          </div>
        </div>
      )}
    </section>
  )
}
