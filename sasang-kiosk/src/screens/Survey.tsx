import { useEffect, useRef, useState } from 'react'
import { Ghost, Head, Lamp, Rise, useLeave, useScene, world } from '../ui/stage'
import { say, sound } from '../audio/sound'
import { questionsFor } from '../data/questions'
import { config } from '../config'
import { ease } from '../world/math'

export function Survey({ answers, setAnswers, hasFace, onDone, onBack }: {
  answers: Record<string, number>; setAnswers: (a: Record<string, number>) => void; hasFace: boolean; onDone: (a: Record<string, number>) => void; onBack: () => void
}) {
  const list = questionsFor(config.engine)
  // 되돌아왔을 때는 답하지 않은 첫 문항부터
  const [idx, setIdx] = useState(() => { const i = list.findIndex((q) => answers[q.id] == null); return i < 0 ? list.length - 1 : i })
  const [pick, setPick] = useState<number | null>(null)
  const { out, leave } = useLeave()
  const lock = useRef(false)
  const q = list[idx]

  useScene(() => {
    const w = world
    w.to({ px: 540, py: 404, pw: 124, ph: 152, flat: 0, pr: 3, silk: 1, roll: 1, ring: 0, ap: 0, glass: 0, wood: 0, branch: 0, floor: 0.5, floorY: 1676, glow: hasFace ? 0.98 : 0.6, beam: 1.05, beamDrop: 0.62, beamW: 0.24, beamX: 540, bokeh: 1.15, zoom: 1, swallow: 0 }, 0.8, ease.inOut)
    if (hasFace) {
      w.to({ fx: 540, fy: w.photo ? 402 : 408, fs: w.photo ? 62 : 74, rev: 1, amber: 0 }, 0.8, ease.inOut)
      w.portrait(1)
    }
    let s = 1
    const sway = () => { if (hasFace) w.to({ yaw: 0.16 * (s = -s) }, 4.6, ease.sine); stop = w.at(4.7, sway) }
    let stop = w.at(1.2, sway)
    return () => { stop(); w.to({ yaw: 0 }, 0.6) }
  })
  // 물음이 바뀔 때마다 빛이 한 번 숨을 쉬고 조금 옮겨 앉는다
  useEffect(() => {
    if (!idx) return
    world.to({ beam: 1.5 }, 0.35, ease.sine); world.to({ beam: 1.05 }, 1.6, ease.sine, 0.4)
    world.to({ beamX: 540 + (idx % 2 ? 74 : -74) }, 2.4, ease.inOut)
  }, [idx])
  useEffect(() => { say(`${idx + 1}번. ${q.text} ${q.options.map((o, i) => `${i + 1}, ${o.label}`).join('. ')}`) }, [idx, q])

  const choose = (i: number) => {
    if (lock.current) return
    lock.current = true
    sound.answer(idx, i); sound.drop(0.45)
    setPick(i)
    const next = { ...answers, [q.id]: i }
    setAnswers(next)
    if (idx < list.length - 1) world.at(0.62, () => { lock.current = false; setPick(null); setIdx(idx + 1); sound.paper(0.5) })
    else leave(1.35, () => onDone(next), () => { // 방금 고른 답까지 넘긴다(바깥의 answers는 아직 이전 값이다)
      sound.bell(293.7, 0.8, 0.2)
      world.at(0.3, () => world.lampsOff(0.7))
    })
  }
  const prev = () => { if (lock.current) return; if (idx === 0) leave(0.6, onBack, () => { world.lampsOff(0.4); world.to({ silk: 0, roll: 0 }, 0.5) }); else setIdx(idx - 1) }
  const sel = pick ?? answers[q.id] ?? null

  return (
    <section className={`screen survey ${out ? 'out' : ''}`} aria-label="문진">
      <Head step={3} title="문진" />
      <div className="sv-count" aria-hidden="true"><b>{String(idx + 1).padStart(2, '0')}</b><i /><span>{list.length}</span></div>
      <div className="sv-cat" key={`${q.id}c`}><b lang="zh-Hant">{q.categoryHanja}</b><span>{q.category}</span></div>
      <Rise as="h2" className="q" key={`${q.id}t`} text={q.text} delay={0.1} step={0.028} />
      <div className="opts" role="radiogroup" aria-label={q.text}>
        {q.options.map((o, i) => {
          const neutral = Object.keys(o.score).length === 0
          return (
            <Lamp key={`${q.id}${i}`} i={i} delay={0.16 + i * 0.09} pressed={sel === i}
              glow={pick != null ? (pick === i ? 1.08 : 0.08) : sel === i ? 1.02 : neutral ? 0.62 : 0.88}
              className={`opt ${neutral ? 'neutral' : ''} ${pick != null && pick !== i ? 'fade' : ''} ${sel === i ? 'on' : ''}`} onPress={() => choose(i)}>
              {o.label}
            </Lamp>
          )
        })}
      </div>
      <div className="row bottom one">
        <Ghost onPress={prev}>이전</Ghost>
        <ol className="beads" aria-hidden="true">{list.map((x, i) => <li key={x.id} className={i === idx ? 'on' : answers[x.id] != null ? 'done' : ''} />)}</ol>
      </div>
    </section>
  )
}
