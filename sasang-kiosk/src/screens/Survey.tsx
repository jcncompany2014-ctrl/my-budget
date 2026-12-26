import { useEffect, useRef, useState } from 'react'
import { Ghost, Head, Lamp, Rise, useLeave, useScene, world } from '../ui/stage'
import { say, sound } from '../audio/sound'
import { questionsFor } from '../data/questions'
import { config } from '../config'
import { ease } from '../world/math'
import { DIAL, Dial, starY } from '../ui/Dial'

/** 물음의 갈래: 제목과, 그동안 가운데 앉은 얼굴에 다가서는 거리 */
const CHAPTER = {
  heat: { t: '더위와 땀', s: 1, y: 0 }, gut: { t: '먹고 비우는 일', s: 2.9, y: -0.56 }, mind: { t: '마음이 가는 쪽', s: 2.95, y: 0.37 }, rest: { t: '잠과 소리와 몸', s: 1, y: 0 },
} as const
type Chapter = keyof typeof CHAPTER
const OF: Record<string, Chapter> = { sweat: 'heat', temp: 'heat', water: 'heat', hands: 'heat', skin: 'heat', appetite: 'gut', digest: 'gut', stool: 'gut', urine: 'gut', first: 'mind', work: 'mind', mind: 'mind', stress: 'mind' }
const chapter = (id: string): Chapter => OF[id] ?? 'rest'

export function Survey({ answers, setAnswers, hasFace, onDone, onBack }: {
  answers: Record<string, number>; setAnswers: (a: Record<string, number>) => void; hasFace: boolean; onDone: (a: Record<string, number>) => void; onBack: () => void
}) {
  const list = questionsFor(config.engine)
  // 되돌아왔을 때는 답하지 않은 첫 문항부터
  const [idx, setIdx] = useState(() => { const i = list.findIndex((q) => answers[q.id] == null); return i < 0 ? list.length - 1 : i })
  const [pick, setPick] = useState<number | null>(null)
  const [closed, setClosed] = useState(false)
  /** 갈래와 갈래 사이 */
  const [gap, setGap] = useState<Chapter | null>(null)
  const [push, setPush] = useState(false)
  const { out, leave } = useLeave()
  const lock = useRef(false)
  const q = list[idx], ch = useRef<Chapter>(chapter(q.id))

  useScene(() => {
    const w = world
    w.to({ ...medal(), ...(hasFace ? medalFace(ch.current) : {}), glow: hasFace ? 0.98 : 0.8, beam: 1.05, beamDrop: 0.62, beamW: 0.24, beamX: 540, bokeh: 1.15, floor: 0.5, floorY: 1676, zoom: 1, swallow: 0 }, 0.8, ease.inOut)
    if (hasFace) {
      w.to({ rev: 1, amber: 0 }, 0.8, ease.inOut)
      w.portrait(1)
    }
    let s = 1
    const sway = () => { if (hasFace) w.to({ yaw: (CHAPTER[ch.current].s > 1 ? 0.07 : 0.16) * (s = -s) }, 4.6, ease.sine); stop = w.at(4.7, sway) }
    let stop = w.at(1.2, sway)
    return () => { stop(); w.to({ yaw: 0 }, 0.6) }
  })
  // 물음이 바뀔 때마다 윤도가 한 칸 돌고, 빛이 한 번 숨을 쉰다
  useEffect(() => {
    if (!idx) return
    world.to({ beam: 1.45 }, 0.35, ease.sine); world.to({ beam: 1.05 }, 1.6, ease.sine, 0.4)
  }, [idx])
  useEffect(() => { if (gap) return; say(`${idx + 1}번. ${q.text} ${q.options.map((o, i) => `${i + 1}, ${o.label}`).join('. ')}`) }, [idx, q, gap])

  const choose = (i: number) => {
    if (lock.current) return
    lock.current = true
    sound.answer(idx, i); sound.drop(0.45)
    setPick(i)
    const next = { ...answers, [q.id]: i }, none = !Object.keys(q.options[i].score).length
    setAnswers(next)
    // 고른 종이에서 불티 하나가 올라가 지금 구역의 별이 된다
    const y = 951 + i * 184 - (none ? 19 : 0), w = world
    w.set({ sx: 540, sy: y, sk: 9 })
    w.to({ spark: none ? 0.22 : 0.5 }, 0.12, ease.sine); w.to({ sy: starY(i, none) }, 0.5, ease.inOut, 0.05); w.to({ spark: 0 }, 0.35, ease.sine, 0.5)
    if (idx < list.length - 1 && chapter(list[idx + 1].id) !== ch.current) w.at(0.72, () => turn(idx + 1))
    else if (idx < list.length - 1) w.at(0.78, () => { lock.current = false; setPick(null); setIdx(idx + 1); sound.ratchet() })
    else leave(2.1, () => onDone(next), () => { // 방금 고른 답까지 넘긴다(바깥의 answers는 아직 이전 값이다)
      w.at(0.7, () => { setClosed(true); sound.bell(293.7, 0.8); sound.bell(440, 0.4, 0.25); w.lampsOff(0.7); w.to({ beam: 1.6 }, 0.5, ease.sine); w.to({ beam: 0.9 }, 0.8, ease.sine, 0.6) })
    }, 2)
  }
  /** 갈래를 넘긴다: 윤도가 다가오고, 조리개가 감겼다 열리면 다른 거리에서 얼굴이 보인다 */
  const turn = (to: number) => {
    const w = world, next = chapter(list[to].id), K = 1.22, r = DIAL.r * K
    const near = (c: Chapter) => { const f = medalFace(c); return { fx: DIAL.x, fy: DIAL.y + (f.fy - DIAL.y) * K, fs: f.fs * K } }
    w.lampsOff(0.3); setGap(next); setPush(true)
    w.to({ pw: r, ph: r, pr: r, ringR: r, ...(hasFace ? near(ch.current) : {}) }, 0.6, ease.inOut)
    w.set({ apOpen: 1 }); w.to({ ap: 1 }, 0.05, ease.lin, 0.24)
    w.to({ apOpen: 0 }, 0.34, ease.inOut, 0.26); w.at(0.2, () => sound.iris(false))
    w.at(0.66, () => { ch.current = next; if (hasFace) w.set(near(next)); setIdx(to); sound.ratchet(); sound.bell(293.7, 0.7) })
    w.to({ apOpen: 1 }, 0.5, ease.inOut, 0.74); w.to({ ap: 0 }, 0.1, ease.lin, 1.3)
    w.at(1.35, () => { setPush(false); w.to({ pw: DIAL.r, ph: DIAL.r, pr: DIAL.r, ringR: DIAL.r, ...(hasFace ? medalFace(next) : {}) }, 0.6, ease.inOut) })
    w.at(1.62, () => { setGap(null); setPick(null); lock.current = false })
  }
  const prev = () => { if (lock.current) return; if (idx === 0) leave(0.6, onBack, () => world.lampsOff(0.4)); else { const c = chapter(list[idx - 1].id); if (c !== ch.current) { ch.current = c; if (hasFace) world.to(medalFace(c), 0.8, ease.inOut) } setIdx(idx - 1); sound.ratchet() } }
  const sel = pick ?? answers[q.id] ?? null
  // 숫자판·점자 키패드: 1~4로 답한다
  const keys = useRef((_: KeyboardEvent) => {})
  useEffect(() => { keys.current = (e) => { if (e.repeat || document.querySelector('.modal')) return; const n = Number(e.key) - 1; if (n >= 0 && n < q.options.length) choose(n); else if (e.key === 'Backspace') prev() } })
  const opts = useRef<HTMLDivElement>(null)
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f) }, [])
  // 물음이 바뀌면 초점이 사라지지 않게 보기 묶음으로 옮긴다
  useEffect(() => { if (document.activeElement === document.body) opts.current?.focus({ preventScroll: true }) }, [idx, gap])

  return (
    <section className={`screen survey ${gap ? 'gap' : ''} ${out ? 'out' : ''} ${closed ? 'done' : ''}`} aria-label="문진">
      <Head step={3} title="문진" />
      <Dial list={list} answers={answers} idx={idx} closed={closed} push={push} />
      {!hasFace && !gap && <div className="yundo-h" key={`${q.id}h`} lang="zh-Hant" aria-hidden="true">{q.categoryHanja}</div>}
      <div className="sv-count" aria-hidden="true"><b>{String(idx + 1).padStart(2, '0')}</b><i /><span>{list.length}</span></div>
      <div className={`sv-cat ${hasFace ? '' : 'solo'}`} key={`${q.id}c`}><b lang="zh-Hant">{q.categoryHanja}</b><span>{q.category}</span></div>
      {gap && <Rise as="p" className="chap" key={gap} text={CHAPTER[gap].t} delay={0.42} step={0.05} />}
      {!gap && <Rise as="h2" className={`q ${q.text.length > 20 ? 'longer' : q.text.length > 17 ? 'long' : ''}`} key={`${q.id}t`} text={q.text} delay={0.1} step={0.028} />}
      {!gap && <div className="opts" role="radiogroup" aria-label={q.text} ref={opts} tabIndex={-1}>
        {q.options.map((o, i) => {
          const neutral = Object.keys(o.score).length === 0
          return (
            <Lamp key={`${q.id}${i}`} i={i} delay={0.16 + i * 0.09} radio pressed={sel === i}
              glow={pick != null ? (pick === i ? 1.08 : 0.08) : sel === i ? 1.02 : neutral ? 0.62 : 0.88}
              className={`opt ${neutral ? 'neutral' : ''} ${pick != null && pick !== i ? 'fade' : ''} ${sel === i ? 'on' : ''}`} onPress={() => choose(i)}>
              <u aria-hidden="true">{i + 1}</u>{o.label}
            </Lamp>
          )
        })}
      </div>}
      <div className="row bottom one">
        <Ghost onPress={prev}>이전</Ghost>
      </div>
    </section>
  )
}

/** 렌즈가 줄어 앉은 자리 */
export const medal = () => ({ px: DIAL.x, py: DIAL.y, pw: DIAL.r, ph: DIAL.r, pr: DIAL.r, ringR: DIAL.r, ring: 0, glass: 0, ap: 0, flat: 0, silk: 0, roll: 0, wood: 0, branch: 0 })
export const medalFace = (c: Chapter = 'heat') => { const { s, y } = CHAPTER[c], fs = (world.photo ? 76 : 87) * s; return { fx: DIAL.x, fy: DIAL.y + (world.photo ? 8 : 4) + y * fs, fs } }
