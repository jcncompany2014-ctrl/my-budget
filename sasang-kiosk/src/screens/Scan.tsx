import { medal, medalFace } from './Survey'
import { useEffect, useRef, useState } from 'react'
import { Ghost, Head, Lamp, useLeave, useScene, world } from '../ui/stage'
import { say, sound } from '../audio/sound'
import { SHOWCASE, config } from '../config'
import { LENS, cameraMessage, openCamera, openDemo, type Pose, type Tracker } from '../lib/tracker'
import { stand } from '../lib/models'
import { dropModels, medianMetrics, type FaceMetrics } from '../lib/face'
import { clamp, ease, lerp, smooth } from '../world/math'

export interface ScanResult {
  metrics: FaceMetrics
  /** 여러 장면을 평균 낸 얼굴(흉상용) */
  unit: Float32Array
  /** 채록한 초상과 꼭 맞는 얼굴(확대경·격자용) */
  pose: Float32Array
  portrait: string
}
type Phase = 'open' | 'error' | 'search' | 'align' | 'lock' | 'scan' | 'measure' | 'done'
const SCAN_S = 4.2

interface Hud { msg: string; size: number; off: number; turn: number; found: boolean; points: number; pct: number }
const HUD: Hud = { msg: '', size: 0, off: 1, turn: 0, found: false, points: 0, pct: 0 }

export function Scan({ sex, onNext, onBack, onSkip }: { sex: 'M' | 'F'; onNext: (r: ScanResult) => void; onBack: () => void; onSkip: () => void }) {
  const [phase, setPhase] = useState<Phase>('open')
  const [err, setErr] = useState('')
  const [hud, setHud] = useState(HUD)
  const [result, setResult] = useState<ScanResult | null>(null)
  const [tryN, setTry] = useState(0)
  const [forceDemo, setForceDemo] = useState(false)
  const [slow, setSlow] = useState(false)
  const over = useRef<HTMLCanvasElement>(null)
  const { out, leave, busy } = useLeave()
  const demo = config.demo || forceDemo

  useScene(() => { world.lampsOff(0.3); lensStage() })

  useEffect(() => {
    const w = world, cv = over.current
    let tr: Tracker | null = null, dead = false
    let ph: Phase = 'open'
    let okFor = 0, softFor = 0, offFor = 0, t0 = 0, prev = w.time, scanned = 0, lostFor = 0, hudAt = 0, nSum = 0, seekT = -1, saidAt = 0, saidMsg = ''
    const samples: FaceMetrics[] = [], sum = new Float64Array(468 * 3)
    let pose: Pose | null = null
    const cancels: (() => void)[] = []
    const cue = (d: number, f: () => void) => cancels.push(w.at(d, f))
    const go = (p: Phase) => { ph = p; t0 = w.time; setPhase(p) }
    // 재는 도중 자리를 비우면 다른 사람이 설 수도 있다. 잰 값을 모두 버리고 처음부터 다시 잰다
    const restart = () => {
      samples.length = 0; sum.fill(0); nSum = 0; scanned = 0; okFor = 0; lostFor = 0; pose = null
      w.to({ scan: 0, past: 0, amber: 0, lat: 0, tick: 0, zoom: 1 }, 0.4)
      go('search')
      say('렌즈 가운데에 얼굴을 맞춰 주세요.')
    }
    setPhase('open'); setResult(null); setHud(HUD); setSlow(false)
    w.forget()
    lensStage()
    w.set({ persp: 0, ink: 0, rev: 1, amber: 0, lat: 0, video: 0, past: 0, scan: 0, tick: 0, scanY: 300, yaw: 0, pitch: 0, mSx: 1, mTp: 0, mSy: 1, fblur: 0 })

    ;(demo ? Promise.resolve(openDemo(stand(sex))) : openCamera()).then((x) => {
      if (dead) { x.stop(); return }
      tr = x
      if (x.video) { x.onMask = (d, a, b) => w.setSeg(d, a, b); w.setVideo(x.video, x.map) } else { const m = stand(sex); if (m) w.hang(m) }
      // 조리개가 열린다
      sound.iris(true)
      w.to({ apOpen: 1 }, 1.7, ease.inOut, 0.15)
      w.to({ glow: 0.98 }, 1.4, ease.sine, 0.2)
      w.to(x.video || w.photo ? { video: 1 } : { ink: 1 }, 1.2, ease.sine, 0.4)
      cue(1.5, () => { if (ph === 'open') { go('search'); say('렌즈 가운데에 얼굴을 맞춰 주세요. 마스크와 모자는 잠시 벗어 주세요.') } })
    }).catch((e: unknown) => {
      if (dead) return
      console.warn('[scan]', e)
      setErr(cameraMessage(e)); go('error')
      say('카메라를 쓸 수 없습니다. 문진으로만 진행할 수 있습니다.')
    })

    const tick = (t: number) => {
      const dt = Math.min(0.1, t - prev)
      prev = t
      // 화면을 떠나는 중이면 다음 장면의 상태를 건드리지 않는다
      if (busy.current) return
      if (!tr || ph === 'open' || ph === 'error' || ph === 'done') { if (ph === 'done') overlay(over.current, pose, ph, 1, t - t0); return }
      let p: Pose | null
      try { const seen = tr.read(t); lostFor = seen ? 0 : lostFor + dt; p = seen ?? (ph === 'measure' ? pose : null) } catch (e) {
        const gone = (e as { name?: string }).name === 'CameraGone'
        console.warn('[tracker]', e)
        tr.stop(); tr = null
        if (!gone) dropModels()
        w.setVideo(null)
        w.to({ apOpen: 0, scan: 0, past: 0, amber: 0, lat: 0, video: 0, ink: 0 }, 0.5)
        setErr(gone ? '카메라 연결이 끊겼습니다' : '형상 판독기가 잠시 멈췄습니다'); go('error')
        return
      }
      // 재는 동안 얼굴이 훌쩍 건너뛰면 다른 사람이 들어온 것이다. 두 사람의 얼굴이 섞이지 않게 처음부터 잰다
      if (p && pose && p !== pose && (ph === 'lock' || ph === 'scan' || ph === 'measure') && (Math.hypot(p.x - pose.x, p.y - pose.y) > pose.s || Math.max(p.s / pose.s, pose.s / p.s) > 1.35)) { restart(); return }
      if (p) {
        pose = p
        w.setFace(p.unit)
        w.s.fx = p.x; w.s.fy = p.y; w.s.fs = p.s
        if (tr.demo) w.s.yaw = w.photo ? p.yaw ?? 0 : 0
      }
      if ((ph === 'scan' || ph === 'measure') && lostFor > 1.2) { restart(); return }
      const q = p?.quality
      offFor = ph === 'align' && q && q.off >= 1 ? offFor + dt : 0
      softFor = q?.soft ? softFor + dt : q?.ok ? softFor : 0
      const good = !!q && (q.ok || (q.soft && softFor > 6))
      if (ph === 'search' && p) go('align')
      if (ph === 'align') {
        if (!p && lostFor > 0.6) go('search')
        okFor = good ? okFor + dt : Math.max(0, okFor - dt * 2)
        w.s.tick += (clamp(okFor / 0.8) * 0.18 - w.s.tick) * 0.2
        if (okFor > 0.8) {
          go('lock')
          sound.bell(440, 0.8); sound.tap()
          w.to({ tick: 1 }, 1.0, ease.inOut); w.to({ lat: 0.8 }, 0.5); w.to({ lat: 0.35 }, 0.8, ease.sine, 0.6)
          w.to({ zoom: 1.03 }, 1.2, ease.inOut)
          say('좋습니다. 그대로 계세요.')
        }
      }
      if (ph === 'lock' && t - t0 > 1.15) {
        go('scan'); scanned = 0
        w.to({ scan: 1, amber: 1 }, 0.35); w.set({ past: 1 })
        sound.sweep(SCAN_S)
      }
      if (ph === 'scan') {
        // 얼굴이 벗어나면 빛도 그 자리에서 기다린다
        if (good && p) { scanned = Math.min(1, scanned + dt / SCAN_S); samples.push({ ...p.metrics }); for (let i = 0; i < sum.length; i++) sum[i] += p.unit[i]; nSum++ }
        const a = pose ? pose.px[10 * 2 + 1] - 90 : 480, b = pose ? pose.px[152 * 2 + 1] + 80 : 1120
        w.s.scanY = lerp(a, b, ease.sine(scanned))
        if (scanned >= 1) {
          go('measure')
          w.to({ scan: 0 }, 0.5); w.to({ scanY: LENS.y + 460 }, 0.6)
          sound.bell(587, 0.5)
          cue(2.6, () => {
            // 건너뛰기나 이전을 누른 뒤에는 담지 않는다. 얼굴이 보이지 않아도 담지 않는다
            if (busy.current || ph !== 'measure') return
            if (lostFor > 0.2) { restart(); return }
            const metrics = medianMetrics(samples), unit = new Float32Array(468 * 3)
            for (let i = 0; i < unit.length; i++) unit[i] = sum[i] / Math.max(1, nSum)
            frontal(unit)
            relax(unit)
            const still0 = pose, facing = new Float32Array(still0?.unit ?? unit)
            frontal(facing)
            // 셔터: 빛이 한 번 번지고, 한지 위에 채록된 먹 초상만 남는다(사진은 이때 버려진다)
            sound.shutter()
            w.set({ expo: 1.9 }); w.to({ expo: 1 }, 0.9, ease.out)
            w.setFace(facing)
            const still = w.freeze(still0?.roll ?? 0)
            tr?.stop()
            if (!still) w.setFace(unit)
            w.set({ past: 0, amber: 0, lat: 0, rev: 0.3, video: still ? 1 : 0, ink: still ? 0 : 1 })
            w.to({ rev: 1 }, 1.5, ease.sine); w.to({ tick: 0, zoom: 1 }, 1.4, ease.inOut)
            w.to({ persp: still ? 0 : 0.07, yaw: 0, fx: 540, fy: still ? 812 : 800, fs: still ? 206 : 236 }, 1.2, ease.inOut)
            setResult({ metrics, unit, pose: still ? facing : unit, portrait: '' })
            go('done')
            say('형상을 담았습니다.')
          })
        }
      }
      if (ph === 'search' || ph === 'align') {
        if (seekT < 0) seekT = t
        // 오래 맞지 않으면 얼굴 없이 가는 길을 먼저 권한다
        if (t - seekT > 22) { seekT = Infinity; setSlow(true); say('잘 맞지 않으면 얼굴 없이 문진만 하셔도 됩니다. 아래 단추를 눌러 주세요.'); saidAt = t + 6 }
        const m = ph === 'align' && q && !q.ok ? q.message : ''
        if (m && t > saidAt && (m !== saidMsg || t > saidAt + 5)) { say(m); saidMsg = m; saidAt = t + 4 }
      }
      if (t > hudAt) {
        hudAt = t + 0.09
        setHud({
          msg: ph === 'search' ? '렌즈 가운데에 얼굴을 비춰 주세요' : ph === 'align' ? (offFor > 5 ? '한 분만 렌즈 앞에 서 주세요' : q?.message ?? '얼굴을 찾고 있습니다') : ph === 'scan' ? (good ? '빛이 얼굴을 지나갑니다' : q?.message ?? '얼굴이 보이지 않습니다') : ph === 'lock' ? '그대로 계세요' : '형상을 재고 있습니다',
          size: q?.size ?? 0, off: q?.off ?? 1.6, turn: q ? Math.max(Math.abs(q.yaw) / 0.14, q.tilt / 9) : 1.6, found: !!p,
          points: Math.round(478 * (ph === 'scan' ? scanned : ph === 'measure' ? 1 : 0)), pct: scanned,
        })
      }
      overlay(over.current, pose, ph, scanned, t - t0)
    }
    w.ticks.add(tick)
    return () => { dead = true; w.ticks.delete(tick); cancels.forEach((c) => c()); tr?.stop(); if (!w.photo) w.setVideo(null); w.to({ scan: 0, past: 0, amber: 0, lat: 0, tick: 0 }, 0.3); overlay(cv, null, 'open', 0, 0) }
  }, [tryN, demo, busy, sex])

  const next = () => result && (sound.paper(), leave(1.2, () => onNext(result), () => {
    result.portrait = world.print() || world.capture(LENS.x, LENS.y, LENS.r - 14)
    // 렌즈가 줄어들어 윤도의 한가운데에 앉는다
    world.lampsOff(0.4)
    const { ring, glass, ap, ...to } = medal()
    world.to({ ring, glass, ap }, 0.7, ease.sine, 0.3)
    world.to({ ...to, ...medalFace() }, 1.25, ease.inOut, 0.1)
    world.to({ beam: 0.9, beamDrop: 0.5, beamW: 0.24, floor: 0.3, glow: 0.95 }, 1.2)
  }))
  const m = result?.metrics

  return (
    <section className={`screen scan ${out ? 'out' : ''}`} aria-label="얼굴 형상 판독">
      <Head step={2} title="형상" />
      <canvas ref={over} width={1080} height={1920} className="over" aria-hidden="true" />
      {(phase === 'search' || phase === 'align') && <div className="eye" aria-hidden="true"><i />이곳을 바라보세요</div>}

      <div className="sc-foot">
        {phase === 'open' && <><p className="say" key="o">조리개를 여는 중입니다</p><p className="sub">마스크와 모자는 잠시 벗어 주세요</p></>}
        {phase !== 'open' && phase !== 'error' && phase !== 'done' && <p className="say" key={hud.msg} role="status">{hud.msg}</p>}
        {(phase === 'search' || phase === 'align') && (
          <div className="gauges" aria-hidden="true">
            <Gauge label="거리" v={hud.found ? clamp((hud.size - 0.16) / 0.74) : 0} lo={0.16} hi={0.84} ok={hud.found && hud.size >= 0.28 && hud.size <= 0.78} text={hud.found ? (hud.size < 0.28 ? '멉니다' : hud.size > 0.78 ? '가깝습니다' : '알맞음') : '—'} />
            <Gauge label="가운데" v={hud.found ? 1 - clamp(hud.off / 2.4) : 0} lo={0.58} hi={1} ok={hud.found && hud.off < 1} text={hud.found ? (hud.off < 1 ? '알맞음' : '벗어남') : '—'} />
            <Gauge label="정면" v={hud.found ? 1 - clamp(hud.turn / 2.4) : 0} lo={0.58} hi={1} ok={hud.found && hud.turn < 1} text={hud.found ? (hud.turn < 1 ? '알맞음' : '돌아감') : '—'} />
          </div>
        )}
        {phase === 'search' && <p className="sub">{slow ? '잘 맞지 않으면 얼굴 없이 문진만 하셔도 됩니다' : '마스크와 모자는 잠시 벗어 주세요'}</p>}
        {phase === 'lock' && <p className="big" key="l"><em>고정</em></p>}
        {(phase === 'scan' || phase === 'measure') && (
          <div className="count" aria-hidden="true"><b>{hud.points}</b><span>/ 478점 판독</span><i><s style={{ transform: `scaleX(${phase === 'measure' ? 1 : hud.pct})` }} /></i></div>
        )}
        {phase === 'done' && m && (
          <>
            <p className="say" key="d" role="status">형상을 담았습니다</p>
            <dl className="marks">
              <div><dt>얼굴 길이비</dt><dd>{m.faceRatio.toFixed(2)}</dd></div>
              <div><dt>턱 폭</dt><dd>{m.jawRatio.toFixed(2)}</dd></div>
              <div><dt>눈꼬리</dt><dd>{m.canthus >= 0 ? '+' : '−'}{Math.abs(m.canthus).toFixed(1)}°</dd></div>
            </dl>
          </>
        )}
        {phase === 'error' && <><p className="say" key="e" role="alert">{err}</p><p className="sub">문진과 신상만으로도 판독할 수 있습니다</p></>}
      </div>

      <div className="row bottom">
        {phase === 'done' ? (
          <><Ghost onPress={() => setTry((n) => n + 1)}>다시 담기</Ghost><Lamp i={2} glow={0.95} className="cta" onPress={next}>문진으로</Lamp></>
        ) : phase === 'error' ? (
          <><Ghost onPress={() => { setTry((n) => n + 1) }}>다시 시도</Ghost>{SHOWCASE && <Ghost onPress={() => { config.demo = true; setForceDemo(true) }}>시연 얼굴로 보기</Ghost>}<Lamp i={2} glow={0.95} className="cta" onPress={() => leave(1, onSkip, toDial)}>문진만 하기</Lamp></>
        ) : (
          <><Ghost onPress={() => leave(0.6, onBack)}>이전</Ghost>{slow && (phase === 'search' || phase === 'align') ? <Lamp i={2} glow={0.95} className="cta" onPress={() => leave(1, onSkip, toDial)}>얼굴 없이 하기</Lamp> : <Ghost onPress={() => leave(1, onSkip, toDial)}>얼굴 없이 하기</Ghost>}</>
        )}
      </div>
    </section>
  )
}

/** 렌즈 무대(조리개는 닫힌 채) */
function lensStage() {
  world.set({ px: LENS.x, py: LENS.y, pw: LENS.r, ph: LENS.r, pr: LENS.r, ringR: LENS.r, apOpen: 0, wood: 0, branch: 0, silk: 0, roll: 0, flat: 0 })
  world.to({ ring: 1, ap: 1, glass: 1, floor: 0.75, floorY: 1500, beam: 0.85, beamDrop: 0.21, beamW: 0.2, beamX: 540, bokeh: 0.8, zoom: 1, expo: 1, swallow: 0 }, 0.9)
}
function toDial() {
  world.lampsOff(0.4)
  world.forget()
  const { ring, glass, ap, ...to } = medal()
  world.to({ ring, glass, ap, ink: 0, video: 0, amber: 0, lat: 0, scan: 0, past: 0 }, 0.6)
  world.to({ ...to, glow: 0.6, floor: 0.3, beam: 0.8, beamDrop: 0.5 }, 1, ease.inOut)
}
/** 벌어진 입을 다문다(흉상이 웃는 가면처럼 굳지 않게). 윗입술은 조금 내려오고 아랫입술·턱은 따라 올라온다 */
function relax(u: Float32Array) {
  const y = (i: number) => u[i * 3 + 1], gap = y(14) - y(13)
  if (gap < 0.02) return
  const line = y(13) + gap * 0.35, cx = (u[61 * 3] + u[291 * 3]) / 2, hw = Math.abs(u[61 * 3] - u[291 * 3]) / 2
  const upIn = new Set([191, 80, 81, 82, 13, 312, 311, 310, 415]), loIn = new Set([95, 88, 178, 87, 14, 317, 402, 318, 324])
  for (let i = 0; i < 468; i++) {
    const X = (u[i * 3] - cx) / hw, Y = y(i), wx = Math.max(0, 1 - X * X * 0.72)
    if (upIn.has(i)) u[i * 3 + 1] = lerp(Y, line, 0.96)
    else if (loIn.has(i)) u[i * 3 + 1] = lerp(Y, line + 0.004, 0.96)
    else if (Y < line) u[i * 3 + 1] += gap * 0.33 * wx * Math.exp(-(((Y - y(13)) / 0.16) ** 2))
    else u[i * 3 + 1] -= gap * 0.62 * wx * Math.exp(-((Math.max(0, Y - y(14)) / 0.42) ** 2))
  }
}
/** 평균 얼굴에서 기울임을 뺀다 */
function frontal(u: Float32Array) {
  const roll = Math.atan2(u[454 * 3 + 1] - u[234 * 3 + 1], u[454 * 3] - u[234 * 3]), a = Math.abs(roll) > Math.PI / 2 ? roll - Math.sign(roll) * Math.PI : roll
  const c = Math.cos(-a), s = Math.sin(-a)
  for (let i = 0; i < u.length; i += 3) { const x = u[i], y = u[i + 1]; u[i] = c * x - s * y; u[i + 1] = s * x + c * y }
}

function Gauge({ label, v, lo, hi, ok, text }: { label: string; v: number; lo: number; hi: number; ok: boolean; text: string }) {
  const A = (k: number) => Math.PI * (1.14 + 0.72 * k), P = (k: number, r: number) => `${100 + Math.cos(A(k)) * r},${112 + Math.sin(A(k)) * r}`
  return (
    <div className={`gauge ${ok ? 'ok' : ''}`}>
      <svg viewBox="0 0 200 124" width="250" height="155">
        {Array.from({ length: 25 }, (_, i) => i / 24).map((k) => <path key={k} d={`M${P(k, 88)} L${P(k, k * 24 % 6 === 0 ? 74 : 81)}`} stroke={k >= lo && k <= hi ? '#9CC3B2' : 'rgba(214,190,150,.4)'} strokeWidth={k * 24 % 6 === 0 ? 2 : 1.2} />)}
        <path d={`M${P(lo, 94)} A94 94 0 0 1 ${P(hi, 94)}`} fill="none" stroke="#9CC3B2" strokeWidth="2.4" opacity={ok ? 1 : 0.4} />
        <g style={{ transform: `rotate(${(1.14 + 0.72 * v) * 180}deg)`, transformOrigin: '100px 112px', transition: 'transform .3s cubic-bezier(.2,.9,.3,1.2)' }}><path d="M108 112 L176 112" stroke={ok ? '#FFD08A' : '#E9DCC0'} strokeWidth="2.6" strokeLinecap="round" /></g>
        <circle cx="100" cy="112" r="7" fill="#1b1410" stroke="#B98F58" strokeWidth="2.4" />
      </svg>
      <b>{text}</b><span>{label}</span>
    </div>
  )
}

/* ───── 렌즈 위 계측선 ───── */
function overlay(cv: HTMLCanvasElement | null, p: Pose | null, ph: Phase, k: number, t: number) {
  const x = cv?.getContext('2d')
  if (!x) return
  x.setTransform(1, 0, 0, 1, 0, 0)
  x.clearRect(0, 0, 1080, 1920)
  // 월드의 카메라 배율을 그대로 따라간다
  const z = world.s.zoom
  x.setTransform(z, 0, 0, z, 540 * (1 - z), 960 * (1 - z))
  if (!p || ph === 'open' || ph === 'error' || ph === 'search') return
  const P = (i: number) => [p.px[i * 2], p.px[i * 2 + 1]] as const
  const [, top] = P(10), [, brow] = P(9), [, base] = P(2), [, chin] = P(152), [l] = P(234), [r] = P(454)
  const x0 = Math.min(l, r), x1 = Math.max(l, r)
  const cel = '#E4C48C', amb = '#FFC774'
  x.lineCap = 'butt'
  const line = (a: number, b: number, c: number, d: number, col: string, w = 1.5, al = 1) => { x.globalAlpha = al; x.strokeStyle = col; x.lineWidth = w; x.beginPath(); x.moveTo(a, b); x.lineTo(c, d); x.stroke(); x.globalAlpha = 1 }
  const text = (s: string, a: number, b: number, f: string, col: string, al = 1, align: CanvasTextAlign = 'left') => { x.globalAlpha = al; x.font = f; x.textAlign = align; x.textBaseline = 'middle'; x.shadowColor = 'rgba(0,0,0,.85)'; x.shadowBlur = 10; x.fillStyle = col; x.fillText(s, a, b); x.shadowBlur = 0; x.globalAlpha = 1 }
  // 얼굴을 따라다니는 네 모서리
  if (ph === 'align' || ph === 'lock') {
    const e = ph === 'lock' ? ease.outQ(clamp(t / 0.5)) : 0, g = lerp(46, 18, e), L = 38
    const col = ph === 'lock' ? amb : cel, al = ph === 'lock' ? 1 - smooth(0.8, 1.15, t) : 0.85
    for (const [a, b, sx, sy] of [[x0 - g, top - g - 10, 1, 1], [x1 + g, top - g - 10, -1, 1], [x0 - g, chin + g, 1, -1], [x1 + g, chin + g, -1, -1]]) {
      x.globalAlpha = al; x.strokeStyle = col; x.lineWidth = 3; x.beginPath(); x.moveTo(a, b + sy * L); x.lineTo(a, b); x.lineTo(a + sx * L, b); x.stroke(); x.globalAlpha = 1
    }
  }
  if (ph === 'scan' || ph === 'measure') {
    const al = ph === 'measure' ? 1 - smooth(2.35, 2.6, t) : 1
    const y = lerp(top - 90, chin + 80, ease.sine(k)), chord = (yy: number) => Math.sqrt(Math.max(0, LENS.r ** 2 - (yy - LENS.y) ** 2)) - 16
    // 빛이 지난 경계마다 삼정선이 그어진다
    const rows: [number, string][] = [[top, ''], [brow, '上停'], [base, '中停'], [chin, '下停']]
    rows.forEach(([yy, lab], i) => {
      const g = ph === 'measure' ? 1 : clamp((y - yy) / 60)
      if (g <= 0) return
      const c = chord(yy)
      line(LENS.x - c, yy, LENS.x - c + 2 * c * ease.out(g), yy, cel, 1.4, 0.75 * al)
      if (lab) {
        const prev = rows[i - 1][0], mid = (prev + yy) / 2, xx = LENS.x - chord(mid) + 34
        text(lab, xx, mid, '400 27px "Noto Serif KR"', cel, al * smooth(0.5, 1, g))
      }
    })
    if (ph === 'measure') {
      const v = p.metrics, a = ease.out(clamp((t - 0.25) / 0.7)), b = ease.out(clamp((t - 0.6) / 0.7)), c = ease.out(clamp((t - 0.95) / 0.7))
      const zs = [v.upper, v.middle, v.lower]
      ;[(top + brow) / 2, (brow + base) / 2, (base + chin) / 2].forEach((yy, i) => text(zs[i].toFixed(2), LENS.x + chord(yy) - 28, yy, 'italic 400 42px "Cormorant Garamond"', amb, al * a, 'right'))
      const span = (i: number, j: number, q: number) => { const [ax, ay] = P(i), [bx, by] = P(j), mx = (ax + bx) / 2, my = (ay + by) / 2; line(lerp(mx, ax, q), lerp(my, ay, q), lerp(mx, bx, q), lerp(my, by, q), amb, 2, al); for (const [ex, ey] of [[ax, ay], [bx, by]]) line(lerp(mx, ex, q), lerp(my, ey, q) - 9, lerp(mx, ex, q), lerp(my, ey, q) + 9, amb, 2, al) }
      if (b > 0) span(234, 454, b)
      if (c > 0) { span(172, 397, c); const [ax, ay] = P(263), [bx, by] = P(362); line(ax, ay, bx, by, amb, 2, al * c); const [cx, cy] = P(33), [dx, dy] = P(133); line(cx, cy, dx, dy, amb, 2, al * c) }
    }
  }
}
