import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { Ghost, Head, Lamp, Rise, useLeave, useScene, world } from '../ui/stage'
import { say, sound } from '../audio/sound'
import { ease } from '../world/math'
import { LENS } from '../lib/tracker'
import { medal } from './Survey'
import type { Profile } from '../lib/scoring'
import { FigureDefs, Man, Woman } from '../ui/Figures'

const FLOOR = 1424
/** cm → 무대 y */
const yOf = (cm: number) => FLOOR - cm * 4.72

export function ProfileScreen({ profile, setProfile, face, onNext, onBack }: { profile: Profile; setProfile: Dispatch<SetStateAction<Profile>>; face: boolean; onNext: () => void; onBack: () => void }) {
  const { out, leave } = useLeave()
  const bmi = profile.weight / (profile.height / 100) ** 2

  useScene(() => {
    const w = world
    w.set({ glow: 0, px: 232, py: 890, pw: 160, ph: 560, pr: 2, branch: 0, wood: 0, lattice: 0, flat: 0.25, beam: 0, floor: 0, ring: 0, ap: 0, glass: 0, tick: 0, ink: 0, video: 0, amber: 0, lat: 0, scan: 0, past: 0, zoom: 1 })
    w.forget()
    w.clearInk(0.01)
    // 먹이 오른쪽으로 물러나며, 그 아래 이미 불 밝힌 긴 한지 자(尺)가 드러난다
    if (w.s.swallow > 0.5) w.set({ swallow: 0.86, swx: 800, swy: 1250 })
    w.to({ swallow: 0 }, 1.4, ease.inOut)
    w.to({ glow: 0.92, wood: 1 }, 0.4, ease.sine)
    w.to({ beam: 0.75, beamX: 232, beamW: 0.15, beamDrop: 0.26, floor: 0.9, floorY: 1492, bokeh: 0.8 }, 1.2, ease.sine)
    say('성별과 나이, 키, 몸무게를 넣어 주세요.')
  })

  const next = () => {
    sound.bell(330, 0.6)
    leave(1.75, onNext, () => {
      const w = world
      if (!face) { // 얼굴을 비추지 않는 길: 자가 곧장 윤도 한가운데의 둥근 한지로 말린다
        const { ring, glass, ap, wood, ...to } = medal()
        w.lampsOff(0.4); w.to({ wood, ring, glass, ap }, 0.45)
        w.to({ ...to, glow: 0.8, beamX: 540, beam: 0.9, beamDrop: 0.5, beamW: 0.24, floor: 0.4 }, 1.3, ease.inOut, 0.1)
        return
      }
      // 한지 자가 빛을 품은 채 둥글게 말리고, 놋쇠 고리가 끼워지고, 조리개가 그 빛을 물며 닫힌다
      w.lampsOff(0.4)
      w.set({ ringR: LENS.r, apOpen: 1 })
      w.to({ wood: 0 }, 0.45)
      w.to({ px: LENS.x, py: LENS.y, pw: LENS.r, ph: LENS.r, pr: LENS.r }, 1, ease.inOut, 0.15)
      w.to({ beamX: LENS.x, beam: 0.85, beamDrop: 0.21, beamW: 0.2, floor: 0.75, floorY: 1500 }, 1.2, ease.inOut, 0.1)
      w.to({ ring: 1, glass: 1 }, 0.5, ease.sine, 0.85)
      w.to({ ap: 1 }, 0.05, ease.lin, 1.05)
      w.to({ apOpen: 0 }, 0.6, ease.inOut, 1.1)
      w.to({ glow: 0 }, 0.5, ease.sine, 1.2)
      w.at(1.1, () => sound.iris(false))
    })
  }

  return (
    <section className={`screen profile ${out ? 'out' : ''}`} aria-label="기본 정보">
      <Head step={1} title="기본 정보" />
      <Rise as="h2" className="q" text="기본 정보를 알려 주세요" delay={0.5} />
      <Figure profile={profile} bmi={bmi} />
      <div className="controls">
        <div className="field" style={{ animationDelay: '.7s' }}>
          <label>성별</label>
          <div className="two" role="radiogroup" aria-label="성별">
            {(['M', 'F'] as const).map((s, i) => (
              <Lamp key={s} i={i} glow={profile.sex === s ? 1 : 0.3} delay={0.8 + i * 0.1} pressed={profile.sex === s} className={profile.sex === s ? 'on' : 'dim'} onPress={() => { sound.drop(0.6); setProfile((p) => ({ ...p, sex: s })) }}>
                {s === 'M' ? '남성' : '여성'}
              </Lamp>
            ))}
          </div>
        </div>
        <Dial label="나이" unit="세" min={14} max={95} value={profile.age} onChange={(age) => setProfile((p) => ({ ...p, age }))} delay={0.85} />
        <Dial label="키" unit="cm" min={120} max={210} value={profile.height} onChange={(height) => setProfile((p) => ({ ...p, height }))} delay={1} />
        <Dial label="몸무게" unit="kg" min={30} max={150} value={profile.weight} onChange={(weight) => setProfile((p) => ({ ...p, weight }))} delay={1.15} />
      </div>
      <div className="row bottom">
        <Ghost onPress={() => leave(0.7, onBack, () => world.lampsOff(0.4))}>이전</Ghost>
        <Lamp i={2} glow={0.95} delay={1.3} className="cta" onPress={next}>{face ? '형상 판독으로' : '문진으로'}</Lamp>
      </div>
    </section>
  )
}

/** 눈금자 다이얼: 끌거나, ± 버튼, 방향키 */
function Dial({ label, unit, min, max, value, onChange, delay }: { label: string; unit: string; min: number; max: number; value: number; onChange: (v: number) => void; delay: number }) {
  const PX = 17 // 한 칸
  const v = useRef(value)
  const cb = useRef(onChange)
  const [pad, setPad] = useState(false)
  // 맞춘 값을 소리로 알려 준다(멈춘 뒤에 한 번)
  const firstV = useRef(true)
  useEffect(() => { if (firstV.current) { firstV.current = false; return } const t = window.setTimeout(() => say(`${label} ${value}${unit === 'cm' ? '센티미터' : unit === 'kg' ? '킬로그램' : unit}`), 700); return () => window.clearTimeout(t) }, [value, label, unit])
  const [pos, setPos] = useState(value)
  const drag = useRef<{ x: number; p: number; vx: number; t: number } | null>(null)
  const raf = useRef(0)
  const posR = useRef(value)
  useEffect(() => { cb.current = onChange })
  useEffect(() => { v.current = value; if (!drag.current && Math.abs(posR.current - value) > 0.5) glide(value) }, [value])
  useEffect(() => () => cancelAnimationFrame(raf.current), [])

  const move = (p: number) => {
    const q = Math.max(min - 0.4, Math.min(max + 0.4, p))
    posR.current = q
    setPos(q)
    const n = Math.max(min, Math.min(max, Math.round(q)))
    if (n !== v.current) { v.current = n; sound.tick(); cb.current(n) }
  }
  const glide = (to: number) => {
    cancelAnimationFrame(raf.current)
    const step = () => { const d = to - posR.current; if (Math.abs(d) < 0.02) { posR.current = to; setPos(to); return } posR.current += d * 0.24; setPos(posR.current); raf.current = requestAnimationFrame(step) }
    step()
  }
  const set = (n: number) => { const q = Math.max(min, Math.min(max, n)); if (q !== v.current) { v.current = q; sound.tick(); cb.current(q) } glide(q) }
  // 누르고 있으면 계속 움직인다
  const hold = useRef(0)
  const press = (d: number) => { set(v.current + d); let n = 0; window.clearInterval(hold.current); hold.current = window.setInterval(() => { if (++n > 4) set(v.current + d * (n > 24 ? 3 : 1)) }, 90) }
  const release = () => window.clearInterval(hold.current)
  useEffect(() => () => window.clearInterval(hold.current), [])

  const ticks: { n: number; x: number }[] = []
  for (let n = Math.max(min, Math.floor(pos - 17)); n <= Math.min(max, Math.ceil(pos + 17)); n++) ticks.push({ n, x: (n - pos) * PX })
  return (
    <div className="field" style={{ animationDelay: `${delay}s` }}>
      <label>{label}</label>
      <div className="dial">
        <button type="button" className="pm" aria-label={`${label} 줄이기`} onPointerDown={() => press(-1)} onPointerUp={release} onPointerLeave={release} onPointerCancel={release} onClick={(e) => { if (!e.detail) set(v.current - 1) }}>−</button>
        <button type="button" className="read" aria-label={`${label} ${value}${unit}. 눌러서 숫자로 넣기`} onClick={() => { cancelAnimationFrame(raf.current); sound.tap(); setPad(true) }}><b>{value}</b><small>{unit}</small></button>
        <button type="button" className="pm" aria-label={`${label} 늘리기`} onPointerDown={() => press(1)} onPointerUp={release} onPointerLeave={release} onPointerCancel={release} onClick={(e) => { if (!e.detail) set(v.current + 1) }}>+</button>
        <div className="rule" role="slider" tabIndex={0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={`${value}${unit}`}
          onKeyDown={(e) => { const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageUp: 10, PageDown: -10 }[e.key]; if (d) { e.preventDefault(); set(v.current + d) } }}
          onPointerDown={(e) => { cancelAnimationFrame(raf.current); e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, p: posR.current, vx: 0, t: performance.now() } }}
          onPointerMove={(e) => {
            const d = drag.current
            if (!d) return
            const dx = (e.clientX - d.x) * world.view.k, now = performance.now()
            d.vx = d.vx * 0.6 + ((dx / Math.max(1, now - d.t)) * 16) * 0.4
            d.x = e.clientX; d.t = now
            move(posR.current - dx / PX)
          }}
          onPointerUp={() => { const d = drag.current; drag.current = null; if (d) set(Math.round(posR.current - ((performance.now() - d.t > 80 ? 0 : d.vx) / PX) * 6)) }}
          onPointerCancel={() => { drag.current = null; set(Math.round(posR.current)) }}>
          {ticks.map(({ n, x }) => <i key={n} className={n % 10 === 0 ? 'x' : n % 5 === 0 ? 'm' : ''} style={{ transform: `translateX(${x}px)`, opacity: 1 - Math.min(1, Math.abs(x) / 290) ** 2 }}>{n % 10 === 0 && <em>{n}</em>}</i>)}
          <s />
        </div>
      </div>
      {pad && <Pad label={label} unit={unit} min={min} max={max} onClose={(n) => { setPad(false); if (n != null) set(n) }} />}
    </div>
  )
}

/** 숫자판: 눈금을 끌기 어려우면 숫자를 눌러 넣는다 */
function Pad({ label, unit, min, max, onClose }: { label: string; unit: string; min: number; max: number; onClose: (n?: number) => void }) {
  const [t, setT] = useState('')
  const n = Number(t), ok = t !== '' && n >= min && n <= max
  const put = (k: string) => { sound.tick(); setT((x) => (k === '←' ? x.slice(0, -1) : (x + k).replace(/^0+/, '').slice(0, 3))) }
  const key = useRef((_: KeyboardEvent) => {})
  useEffect(() => { key.current = (e) => { if (/^\d$/.test(e.key)) put(e.key); else if (e.key === 'Backspace') put('←'); else if (e.key === 'Enter' && ok) onClose(n); else if (e.key === 'Escape') onClose() } })
  useEffect(() => { const f = (e: KeyboardEvent) => { if (/^\d$|Backspace|Enter|Escape/.test(e.key)) { e.preventDefault(); if ((!e.repeat || e.key === 'Backspace') && !document.querySelector('[role=alertdialog]')) key.current(e) } }; window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f) }, [])
  return createPortal(
    <div className="modal" role="dialog" aria-modal="true" aria-label={`${label} 숫자로 넣기`} onClick={() => onClose()}>
      <div className="card pad" onClick={(e) => e.stopPropagation()}>
        <h3>{label}</h3>
        <output className={t && !ok && t.length >= String(min).length ? 'no' : ''}><b>{t || '–'}</b><small>{unit}</small></output>
        <p>{min}부터 {max}까지 넣을 수 있습니다</p>
        <div className="keys">{['1', '2', '3', '4', '5', '6', '7', '8', '9', '←', '0'].map((k) => <button key={k} type="button" aria-label={k === '←' ? '지우기' : k} onClick={() => put(k)}>{k}</button>)}<button type="button" className="go" disabled={!ok} onClick={() => onClose(n)}>확인</button></div>
      </div>
    </div>, document.querySelector('.stage')!)
}

/** 한지 자 위의 먹 그림: 도포·치마 차림의 사람이 키에 맞춰 선다 */
function Figure({ profile, bmi }: { profile: Profile; bmi: number }) {
  // 몸무게만큼 넓어지되 한지 자를 벗어나지 않는다(반폭 110 × 0.95)
  const h = profile.height * 4.72, wide = Math.max(0.7, Math.min(0.95, (0.84 + (bmi - 22) * 0.017) * (0.62 + 0.38 * (profile.height / 165))))
  const y = yOf(profile.height)
  const label = bmi < 18.5 ? '낮은 편' : bmi < 23 ? '보통' : bmi < 25 ? '조금 높은 편' : '높은 편'
  return (
    <div className="figure" aria-hidden="true">
      <svg viewBox="0 0 1080 1920" width="1080" height="1920">
        <defs>
          <FigureDefs />
        </defs>
        {/* 척(尺) 눈금 */}
        {Array.from({ length: 22 }, (_, i) => i * 10).map((cm) => (
          <g key={cm}><line x1={392 - (cm % 50 === 0 ? 42 : 20)} x2={392} y1={yOf(cm)} y2={yOf(cm)} stroke="#2a2119" strokeWidth={cm % 50 === 0 ? 2.4 : 1.4} opacity=".7" />{cm % 50 === 0 && cm > 0 && <text x="342" y={yOf(cm) + 8} textAnchor="end" className="tk">{cm}</text>}</g>
        ))}
        <g style={{ transform: `translate(189px, ${FLOOR}px) scale(1, ${h / 750})`, transition: 'transform .45s cubic-bezier(.2,.8,.2,1)' }}>
          <g filter="url(#f-shade)">{profile.sex === 'M' ? <Man wide={wide} /> : <Woman wide={wide} />}</g>
        </g>
        {/* 앰버 수평선이 정수리를 짚는다 */}
        <g style={{ transform: `translateY(${y}px)`, transition: 'transform .45s cubic-bezier(.2,.8,.2,1)' }}>
          <line x1="72" x2="430" y1="0" y2="0" stroke="#ffb75a" strokeWidth="2.5" /><line x1="72" x2="430" y1="0" y2="0" stroke="#ff9d2e" strokeWidth="12" opacity=".22" />
          <circle cx="430" cy="0" r="5" fill="#ffd08a" />
        </g>
      </svg>
      <div className="bmi"><span>체질량지수</span><b>{bmi.toFixed(1)}</b><em>{label}</em></div>
    </div>
  )
}
