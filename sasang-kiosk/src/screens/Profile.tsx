import { useEffect, useRef, useState } from 'react'
import { Ghost, Head, Lamp, Rise, useLeave, useScene, world } from '../ui/stage'
import { say, sound } from '../audio/sound'
import { ease } from '../world/math'
import type { Profile } from '../lib/scoring'

const FLOOR = 1424
/** cm → 무대 y */
const yOf = (cm: number) => FLOOR - cm * 4.72

export function ProfileScreen({ profile, setProfile, onNext, onBack }: { profile: Profile; setProfile: (p: Profile) => void; onNext: () => void; onBack: () => void }) {
  const { out, leave } = useLeave()
  const bmi = profile.weight / (profile.height / 100) ** 2

  useScene(() => {
    const w = world
    w.set({ glow: 0, px: 232, py: 890, pw: 160, ph: 560, pr: 2, branch: 0, wood: 0, lattice: 0, flat: 0.25, beam: 0, floor: 0, ring: 0, ap: 0, glass: 0, tick: 0, ink: 0, video: 0, amber: 0, lat: 0, scan: 0, past: 0, zoom: 1 })
    w.forget()
    w.clearInk(0.01)
    // 먹이 걷히며 왼쪽에 긴 한지 자(尺)가 선다
    w.to({ swallow: 0 }, 1.5, ease.inOut, 0.1)
    w.to({ glow: 0.92, wood: 1 }, 1.6, ease.sine, 0.35)
    w.to({ beam: 0.75, beamX: 232, beamW: 0.15, beamDrop: 0.26, floor: 0.9, floorY: 1492, bokeh: 0.8 }, 1.6, ease.sine, 0.4)
    say('성별과 나이, 키, 몸무게를 맞춰 주세요.')
  })

  const next = () => {
    sound.bell(330, 0.6)
    leave(1.35, onNext, () => {
      const w = world
      // 자가 둥근 렌즈로 말려 든다
      w.lampsOff(0.4)
      w.to({ glow: 0, wood: 0 }, 0.7)
      w.to({ px: 540, py: 790, pw: 400, ph: 400, pr: 400 }, 0.05, ease.lin, 0.8)
      w.to({ beamX: 540, beam: 0.8, beamDrop: 0.2, beamW: 0.2, floor: 0.5, floorY: 1500 }, 1.4, ease.inOut)
    })
  }

  return (
    <section className={`screen profile ${out ? 'out' : ''}`} aria-label="기본 정보">
      <Head step={1} title="신상" />
      <Rise as="h2" className="q" text="몸을 재어 보겠습니다" delay={0.5} />
      <Figure profile={profile} bmi={bmi} />
      <div className="controls">
        <div className="field" style={{ animationDelay: '.7s' }}>
          <label>성별</label>
          <div className="two" role="radiogroup" aria-label="성별">
            {(['M', 'F'] as const).map((s, i) => (
              <Lamp key={s} i={i} glow={profile.sex === s ? 1 : 0.3} delay={0.8 + i * 0.1} pressed={profile.sex === s} className={profile.sex === s ? 'on' : 'dim'} onPress={() => { sound.drop(0.6); setProfile({ ...profile, sex: s }) }}>
                {s === 'M' ? '남성' : '여성'}
              </Lamp>
            ))}
          </div>
        </div>
        <Dial label="나이" unit="세" min={10} max={95} value={profile.age} onChange={(age) => setProfile({ ...profile, age })} delay={0.85} />
        <Dial label="키" unit="cm" min={120} max={210} value={profile.height} onChange={(height) => setProfile({ ...profile, height })} delay={1} />
        <Dial label="몸무게" unit="kg" min={30} max={150} value={profile.weight} onChange={(weight) => setProfile({ ...profile, weight })} delay={1.15} />
      </div>
      <div className="row bottom">
        <Ghost onPress={() => leave(0.7, onBack, () => world.lampsOff(0.4))}>이전</Ghost>
        <Lamp i={2} glow={0.95} delay={1.3} className="cta" onPress={next}>형상 판독으로</Lamp>
      </div>
    </section>
  )
}

/** 눈금자 다이얼: 끌거나, ± 버튼, 방향키 */
function Dial({ label, unit, min, max, value, onChange, delay }: { label: string; unit: string; min: number; max: number; value: number; onChange: (v: number) => void; delay: number }) {
  const PX = 17 // 한 칸
  const v = useRef(value)
  const cb = useRef(onChange)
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
        <div className="read"><b>{value}</b><small>{unit}</small></div>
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
    </div>
  )
}

/** 한지 자 위의 먹 그림: 도포·치마 차림의 사람이 키에 맞춰 선다 */
function Figure({ profile, bmi }: { profile: Profile; bmi: number }) {
  const h = profile.height * 4.72, w = Math.max(0.86, Math.min(1.24, 0.72 + bmi / 80 + (bmi - 22) * 0.012))
  const y = yOf(profile.height)
  const label = bmi < 18.5 ? '적은 편' : bmi < 23 ? '보통' : bmi < 25 ? '조금 많은 편' : '많은 편'
  return (
    <div className="figure" aria-hidden="true">
      <svg viewBox="0 0 1080 1920" width="1080" height="1920">
        <defs>
          <filter id="ink" x="-20%" y="-5%" width="140%" height="110%"><feTurbulence type="fractalNoise" baseFrequency=".035" numOctaves="3" seed="4" result="n" /><feDisplacementMap in="SourceGraphic" in2="n" scale="9" /></filter>
          <linearGradient id="wash" x1="0" y1="0" x2="1" y2="0.2"><stop offset="0" stopColor="#1a1714" stopOpacity=".5" /><stop offset=".45" stopColor="#1a1714" stopOpacity=".72" /><stop offset="1" stopColor="#0c0b0a" stopOpacity=".95" /></linearGradient>
        </defs>
        {/* 척(尺) 눈금 */}
        {Array.from({ length: 22 }, (_, i) => i * 10).map((cm) => (
          <g key={cm}><line x1={392 - (cm % 50 === 0 ? 42 : 20)} x2={392} y1={yOf(cm)} y2={yOf(cm)} stroke="#2a2119" strokeWidth={cm % 50 === 0 ? 2.4 : 1.4} opacity=".7" />{cm % 50 === 0 && cm > 0 && <text x="342" y={yOf(cm) + 8} textAnchor="end" className="tk">{cm}</text>}</g>
        ))}
        <g filter="url(#ink)" style={{ transform: `translate(196px, ${FLOOR}px) scale(${(h / 800) * w * 0.9}, ${h / 800})`, transition: 'transform .45s cubic-bezier(.2,.8,.2,1)' }}>
          {profile.sex === 'M' ? <Man /> : <Woman />}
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
// 키 800, 발끝 y=0 기준의 먹 실루엣
const Man = () => (
  <g fill="url(#wash)">
    <path d="M-74 -712 C-40 -724 40 -724 74 -712 C60 -700 -60 -700 -74 -712Z" fill="#100e0c" />
    <path d="M-27 -716 L-24 -778 C-12 -786 12 -786 24 -778 L27 -716Z" fill="#14110f" opacity=".9" />
    <path d="M-25 -706 C-29 -672 -16 -640 0 -634 C16 -640 29 -672 25 -706Z" fill="#4a3a2b" opacity=".5" /><path d="M-26 -706 C-27 -690 -24 -676 -20 -668 L-19 -706Z M26 -706 C27 -690 24 -676 20 -668 L19 -706Z" fill="#14110f" opacity=".85" /><path d="M-24 -704 C-27 -660 -12 -612 -4 -566 M24 -704 C27 -660 12 -612 4 -566" fill="none" stroke="#14110f" strokeWidth="2.4" opacity=".7" />
    <path d="M-16 -640 L16 -640 L22 -618 L-22 -618Z" opacity=".6" />
    <path d="M-24 -622 C-70 -610 -92 -590 -100 -548 C-118 -470 -138 -400 -148 -338 C-128 -318 -100 -316 -82 -326 L-70 -420 C-72 -300 -86 -160 -98 -44 C-50 -26 50 -26 98 -44 C86 -160 72 -300 70 -420 L82 -326 C100 -316 128 -318 148 -338 C138 -400 118 -470 100 -548 C92 -590 70 -610 24 -622 L0 -588Z" />
    <path d="M-24 -622 L4 -520 L34 -470 M24 -622 L0 -566 M2 -500 C-10 -400 -14 -280 -20 -40 M8 -500 C22 -420 40 -380 36 -330" fill="none" stroke="#e9dcc0" strokeWidth="3.4" opacity=".5" strokeLinecap="round" />
    <path d="M-46 -36 L-54 -4 C-40 4 -20 4 -14 -4 L-14 -34Z M14 -34 L14 -4 C20 4 40 4 54 -4 L46 -36Z" fill="#12100e" />
  </g>
)
const Woman = () => (
  <g fill="url(#wash)">
    <path d="M-31 -722 C-33 -762 -18 -786 0 -787 C18 -786 33 -762 31 -722 C31 -700 27 -686 20 -676 L-20 -676 C-27 -686 -31 -700 -31 -722Z" fill="#100e0c" />
    <path d="M-23 -726 C-20 -752 -8 -764 0 -768 C8 -764 20 -752 23 -726 C25 -690 13 -654 0 -648 C-13 -654 -25 -690 -23 -726Z" fill="#8a7258" opacity=".78" />
    <path d="M-46 -684 L46 -692" stroke="#100e0c" strokeWidth="5" strokeLinecap="round" /><circle cx="46" cy="-692" r="6.5" fill="#100e0c" />
    <path d="M-13 -648 L13 -648 L20 -624 L-20 -624Z" opacity=".55" />
    <path d="M-22 -628 C-62 -616 -82 -598 -90 -560 C-102 -500 -116 -450 -124 -404 C-108 -386 -84 -386 -68 -396 L-56 -470 L-52 -516 L52 -516 L56 -470 L68 -396 C84 -386 108 -386 124 -404 C116 -450 102 -500 90 -560 C82 -598 62 -616 22 -628 L0 -596Z" opacity=".8" />
    <path d="M-52 -520 C-92 -420 -136 -200 -150 -22 C-90 2 90 2 150 -22 C136 -200 92 -420 52 -520Z" />
    <path d="M-22 -628 L6 -540 M22 -628 L0 -580 M6 -540 C-2 -500 -14 -450 -10 -400 M10 -540 C22 -500 26 -460 40 -430 M-40 -480 C-62 -330 -84 -160 -92 -30 M0 -500 C-4 -340 -8 -170 -6 -20 M42 -480 C62 -330 82 -160 94 -30" fill="none" stroke="#e9dcc0" strokeWidth="3.2" opacity=".42" strokeLinecap="round" />
  </g>
)
