import { useState } from 'react'
import { Lamp, Rise, Seal, useLeave, useScene, world } from '../ui/stage'
import { say, sound } from '../audio/sound'
import { ease } from '../world/math'
import { CONSTITUTIONS } from '../data/constitutions'
import { percents, type Result } from '../lib/scoring'

/** 현시: 빛기둥 → 진주 가루가 방문자의 얼굴로 → 이름 → 낙관 */
export function Reveal({ result, onNext }: { result: Result; onNext: () => void }) {
  const [n, setN] = useState(0)
  const { out, leave, busy } = useLeave()
  const a = CONSTITUTIONS[result.primary], b = CONSTITUTIONS[result.secondary], pc = percents(result)

  useScene((cue) => {
    const w = world, own = !!w.photo // 방문자의 초상이 있으면 그 얼굴이, 없으면 흉상이 선다
    w.set({ px: 540, py: 960, pw: 2, ph: 2, glow: 0, ink: 0, wood: 0, floor: 0, beam: 0, beamX: 540, beamDrop: 0, beamW: 0.045, pearl: 1, gather: 0, bx: 540, by: own ? 742 : 735, bs: own ? 226 : 196, byaw: -0.62, bpitch: 0.05, rim: 0, foc: 1.6, dof: 0.75, spark: 0, sx: 540, sy: 26, sk: 9, pool: 0, zoom: 1.045, camy: 60, bokeh: 0 })
    w.setTint(a.color)
    w.to({ spark: 1.2 }, 0.28, ease.in, 0.1); w.to({ spark: 0 }, 1.4, ease.out, 0.4)
    // 칼날 같은 빛이 바닥까지 그어지고, 천천히 원뿔로 열린다
    w.to({ beam: 1.25 }, 0.25, ease.sine, 0.3); w.to({ beamDrop: 1 }, 0.75, ease.in, 0.3)
    w.to({ pool: 1 }, 0.9, ease.out, 0.95)
    w.to({ beamW: 0.25, beam: 1 }, 2.6, ease.inOut, 0.95)
    cue(0.25, () => sound.reveal())
    // 가루가 떠올라 흉상이 된다
    w.to({ gather: 1 }, 4.6, ease.sine, 1.35)
    w.to({ byaw: 0.1 }, 6.2, ease.inOut, 1.2)
    w.to({ camy: 0, zoom: 1 }, 5.4, ease.inOut, 0.9)
    w.to({ foc: 0.1, dof: 0.42 }, 3.4, ease.inOut, 2.4)
    w.to({ bokeh: 1.3, rim: 0.95 }, 2.4, ease.sine, 4.2)
    // 비켜서고 이름이 맺힌다
    const t = 6.3
    w.to({ bx: own ? 384 : 392, beamX: own ? 384 : 392, byaw: 0.3 }, 1.8, ease.inOut, t)
    cue(t + 0.7, () => { setN(1); sound.bell(220, 1); sound.bell(330, 0.5, 0.35) })
    cue(t + 2.3, () => setN(2))
    cue(t + 3.4, () => { setN(3); sound.seal(); w.set({ camy: 6 }); w.to({ camy: 0 }, 0.45, ease.back) })
    cue(t + 4.2, () => setN(4))
    cue(t + 1.2, () => say(result.mixed ? `${a.name}과 ${b.name}, 두 경향이 함께 보입니다.` : `${a.name} 경향이 가장 뚜렷합니다.`))
    // 흉상은 아주 천천히 숨 쉰다
    let s = 1
    let stop = w.at(t + 2.4, function sway() { w.to({ byaw: s > 0 ? 0.08 : 0.32 }, 6, ease.sine); s = -s; stop = w.at(6.1, sway) })
    cue(t + 24, () => go())
    return () => stop()
  })
  const go = () => {
    if (busy.current) return
    sound.paper()
    leave(2, onNext, () => {
      const w = world
      w.lampsOff(0.3)
      // 초상이 다시 가루로 흘러내려 바닥의 금빛 선에 고이고, 고개를 숙이면 그 선이 떠올라 족자의 축이 된다
      w.to({ gather: 0 }, 1.25, ease.inOut)
      w.to({ beam: 0, bokeh: 0, rim: 0 }, 1, ease.sine, 0.2)
      w.to({ camy: 1600 - 176 }, 1.25, ease.inOut, 0.7)
      w.set({ px: 540, py: 1600, pw: 492, ph: 8, pr: 2, glow: 0, silk: 0, roll: 0, flat: 0.8 })
      w.to({ roll: 1 }, 0.4, ease.sine, 1.5); w.to({ pearl: 0, pool: 0 }, 0.4, ease.sine, 1.55)
    })
  }

  return (
    <section className={`screen reveal ${out ? 'out' : ''}`} aria-label="판독 결과">
      {n >= 1 && (
        <div className={`name ${result.mixed ? 'mixed' : ''}`}>
          {(result.mixed ? [a, b] : [a]).map((c, j) => (
            <div key={c.key} className="nm" lang="zh-Hant" style={{ ['--c' as string]: c.color }}>
              {[...(result.mixed ? c.hanja.slice(0, 2) : c.hanja)].map((ch, i) => <b key={i} style={{ animationDelay: `${(i + j * 2) * 0.42}s` }}>{ch}</b>)}
            </div>
          ))}
          {n >= 3 && <Seal chars="觀形" size={104} className="press" />}
        </div>
      )}
      {n >= 2 && (
        <div className="rv-foot">
          <Rise as="h1" text={result.mixed ? `${a.name}·${b.name}` : a.name} step={0.09} />
          <p className="rv-sub">{result.mixed ? '두 경향이 함께 보입니다' : pc[a.key] - pc[b.key] < 10 ? '경향이 조금 더 보입니다' : '경향이 가장 뚜렷합니다'}</p>
          <ul>{[...result.types].sort((x, y) => pc[y] - pc[x]).map((k) => <li key={k} className={k === result.primary ? 'on' : ''}><span>{CONSTITUTIONS[k].name.replace('인', '')}</span><b>{pc[k]}</b><i><s style={{ transform: `scaleX(${pc[k] / 100})`, background: CONSTITUTIONS[k].color }} /></i></li>)}</ul>
        </div>
      )}
      {n >= 4 && <div className="row bottom one"><Lamp i={2} glow={0.95} className="cta wide" onPress={go}>판독서 펼치기</Lamp></div>}
    </section>
  )
}
