import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { World } from '../world/world'
import { sound } from '../audio/sound'
import { config, params } from '../config'

/** 무대는 하나뿐 — 화면이 바뀌어도 같은 월드가 이어진다 */
export let world: World

export function mountWorld(canvas: HTMLCanvasElement) {
  world = new World(canvas)
  const q = Number(params.get('q'))
  if (q > 0) world.fixed = q
  if (import.meta.env.DEV || params.has('debug')) (window as unknown as { world: World }).world = world
  let raf = 0
  let bad = 0
  const loop = (ms: number) => {
    // 다음 프레임을 먼저 예약한다: 한 프레임이 실패해도 무인 키오스크가 멈추지 않게
    raf = requestAnimationFrame(loop)
    try { world.frame(ms / 1000) } catch (e) { if (bad++ < 5) console.error('[world]', e) }
  }
  if (!params.has('manual')) raf = requestAnimationFrame(loop)
  return () => cancelAnimationFrame(raf)
}

/** 1080×1920 논리 화면을 창에 맞춘다 */
export function Stage({ children, className = '' }: { children: ReactNode; className?: string }) {
  const [k, setK] = useState(1)
  useLayoutEffect(() => {
    const fit = () => setK(Math.min(window.innerWidth / 1080, window.innerHeight / 1920))
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  return <div className={`stage ${className}`} style={{ transform: `translate(-50%, -50%) scale(${k})` }}>{children}</div>
}

/** 화면 퇴장: DOM은 out 클래스로 사라지고, 월드는 다음 장면으로 변형된다 */
export function useLeave() {
  const [out, setOut] = useState(false)
  const busy = useRef(false)
  const cancels = useRef<(() => void)[]>([])
  useEffect(() => () => { cancels.current.forEach((c) => c()) }, [])
  const leave = useCallback((seconds: number, next: () => void, move?: () => void, hold = 0) => {
    if (busy.current) return
    busy.current = true
    if (hold > 0) cancels.current.push(world.at(hold, () => setOut(true))); else setOut(true)
    move?.()
    cancels.current.push(world.at(seconds, next))
  }, [])
  return { out, leave, busy }
}

/** 마운트 때 한 번 실행되는 연출. 반환된 정리 함수와 등록한 큐는 화면을 떠날 때 거둔다 */
export function useScene(fn: (cue: (t: number, f: () => void) => void) => void | (() => void)) {
  const f = useRef(fn)
  useEffect(() => {
    const cancels: (() => void)[] = []
    const end = f.current((t, g) => cancels.push(world.at(t, g)))
    return () => { cancels.forEach((c) => c()); end?.() }
  }, [])
}

/** 요소의 무대 안 위치(변형·스크롤과 무관한 레이아웃 좌표) */
export function stageRect(el: HTMLElement) {
  let x = 0, y = 0
  let e: HTMLElement | null = el
  while (e && !e.classList.contains('stage')) { x += e.offsetLeft; y += e.offsetTop; e = e.offsetParent as HTMLElement | null }
  return { x, y, w: el.offsetWidth, h: el.offsetHeight }
}
export const pointAt = (e: { clientX: number; clientY: number }) => world.toLogical(e.clientX, e.clientY)

/** 한지 등불 위의 버튼 — 면은 WebGL이 그리고, 글자와 접근성만 DOM이 맡는다 */
export function Lamp({ i, glow = 0.8, delay = 0, children, onPress, className = '', disabled, ink = true, label, pressed, innerRef }: {
  i: number; glow?: number; delay?: number; children: ReactNode; onPress?: () => void; className?: string; disabled?: boolean; ink?: boolean; label?: string; pressed?: boolean; innerRef?: Ref<HTMLButtonElement>
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const first = useRef(true)
  useLayoutEffect(() => {
    const place = () => { if (ref.current) { const r = stageRect(ref.current); world.placeLamp(i, r.x, r.y, r.w, r.h) } }
    place()
    const o = new ResizeObserver(place)
    if (ref.current) o.observe(ref.current)
    return () => o.disconnect()
  }, [i])
  useEffect(() => {
    world.lamp(i, disabled ? 0.2 : glow, first.current ? 0.9 : 0.35, first.current ? delay : 0)
    first.current = false
  }, [i, glow, delay, disabled])
  useEffect(() => () => { world.lamp(i, 0, 0.35) }, [i])
  return (
    <button ref={(n) => { ref.current = n; if (typeof innerRef === 'function') innerRef(n) }} type="button" className={`lamp ${className}`} disabled={disabled} aria-label={label} aria-pressed={pressed}
      style={{ transitionDelay: `${delay}s`, animationDelay: `${delay}s` }}
      onClick={(e) => {
        const r = stageRect(ref.current!)
        // 키보드·보조기기 클릭은 좌표가 없으므로 가운데에서 번진다
        const p = e.detail === 0 ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : pointAt(e)
        if (ink) world.bloomInk(p.x, p.y, 120, { dens: 0.7, dur: 1.1, out: 0.5, outDur: 0.8 })
        world.ripple(p.x, p.y, 0.8)
        onPress?.()
      }}>
      {children}
    </button>
  )
}

export function Ghost({ children, onPress, className = '', label }: { children: ReactNode; onPress: () => void; className?: string; label?: string }) {
  return (
    <button type="button" className={`ghost ${className}`} aria-label={label} onClick={(e) => { const p = pointAt(e); if (e.detail) world.ripple(p.x, p.y, 0.5); sound.tap(); onPress() }}>
      {children}
    </button>
  )
}

export const STEPS = ['동의', '신상', '형상', '문진', '판독'] as const
/** 상단: 표제와 다섯 단계 */
export function Head({ step, title, hanja }: { step?: number; title?: string; hanja?: string }) {
  return (
    <header className="head">
      <div className="brand"><Seal chars="墨光" size={52} /><span>묵광</span><small>사상체질 형상 판독</small></div>
      {step != null && (
        <ol className="steps" aria-label={`전체 5단계 중 ${step + 1}단계, ${title ?? STEPS[step]}`}>
          {STEPS.map((s, i) => <li key={s} className={i === step ? 'on' : i < step ? 'done' : ''}><i /><span>{s}</span></li>)}
        </ol>
      )}
      {hanja && step == null && <div className="head-r">{hanja}</div>}
    </header>
  )
}

/** 주사 낙관: 인주가 고르지 않게 묻은 도장 */
const sealCache = new Map<string, string>()
export function sealImage(chars: string, size: number, ghost = false) {
  const key = `${chars}|${size}|${ghost}`
  const hit = sealCache.get(key)
  if (hit) return hit
  const S = size * 2, c = document.createElement('canvas')
  c.width = c.height = S
  const x = c.getContext('2d')!
  let s = 41
  const r = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646
  const col = '#C5311D', pad = S * 0.045
  x.fillStyle = col; x.strokeStyle = col
  // 살짝 닳은 네모
  x.beginPath()
  const n = 26
  for (let i = 0; i < n * 4; i++) {
    const e = Math.floor(i / n), t = (i % n) / n, w = (r() - 0.5) * S * 0.012, a = pad + (S - 2 * pad) * t
    const p = [[a, pad + w], [S - pad + w, a], [S - a, S - pad + w], [pad + w, S - a]][e]
    if (i) x.lineTo(p[0], p[1]); else x.moveTo(p[0], p[1])
  }
  x.closePath()
  if (ghost) { x.globalAlpha = 0.8; x.lineWidth = S * 0.012; x.setLineDash([S * 0.05, S * 0.035]); x.stroke(); x.setLineDash([]) } else x.fill()
  const cs = [...chars]
  x.fillStyle = ghost ? col : '#fff'
  if (!ghost) x.globalCompositeOperation = 'destination-out'
  else x.globalAlpha = 0.75
  x.textAlign = 'center'; x.textBaseline = 'middle'
  const f = cs.length > 2 ? 0.36 : cs.length === 2 ? 0.4 : 0.62
  x.font = `900 ${S * f}px "Noto Serif KR", serif`
  const pos = cs.length === 1 ? [[0.5, 0.5]] : cs.length === 2 ? [[0.5, 0.29], [0.5, 0.7]] : [[0.7, 0.3], [0.7, 0.7], [0.3, 0.3], [0.3, 0.7]]
  cs.forEach((ch, i) => { x.save(); x.translate(pos[i][0] * S, pos[i][1] * S + S * 0.012); x.scale(cs.length === 2 ? 1.45 : 1.12, 1); x.fillText(ch, 0, 0); x.restore() })
  if (!ghost) {
    x.lineWidth = S * 0.016; x.globalAlpha = 0.9; x.strokeRect(pad + S * 0.045, pad + S * 0.045, S - 2 * pad - S * 0.09, S - 2 * pad - S * 0.09)
    for (let i = 0; i < 420; i++) { x.globalAlpha = 0.15 + r() * 0.55; x.beginPath(); x.arc(r() * S, r() * S, r() * r() * S * 0.011 + 0.4, 0, 6.283); x.fill() }
  }
  const url = c.toDataURL()
  sealCache.set(key, url)
  return url
}
export function Seal({ chars, size, className = '', ghost }: { chars: string; size: number; className?: string; ghost?: boolean }) {
  const [u, setU] = useState('')
  useEffect(() => {
    let on = true
    // 전각 글자가 대체 글꼴로 새겨지지 않게 글꼴을 기다린다
    void document.fonts.load('900 40px "Noto Serif KR"', chars).catch(() => {}).then(() => { if (on) setU(sealImage(chars, size, ghost)) })
    return () => { on = false }
  }, [chars, size, ghost])
  return <span className={`seal ${className}`} role="img" aria-label={`낙관 ${chars}`} style={{ width: size, height: size, backgroundImage: u ? `url(${u})` : undefined }} />
}

/** 글자가 붓끝처럼 하나씩 맺힌다 */
export function Rise({ text, className = '', delay = 0, step = 0.045, as: T = 'span' }: { text: string; className?: string; delay?: number; step?: number; as?: 'span' | 'h1' | 'h2' | 'p' }) {
  let n = 0
  return (
    <T className={`rise ${className}`} aria-label={text.replace(/\n/g, ' ')}>
      {text.split('\n').map((ln, i) => <span key={i} className="ln" aria-hidden="true">{[...ln].map((ch, j) => <i key={j} style={{ animationDelay: `${delay + n++ * step}s` }}>{ch === ' ' ? '\u00a0' : ch}</i>)}</span>)}
    </T>
  )
}
export { config }
