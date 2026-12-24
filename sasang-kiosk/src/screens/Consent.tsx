import { useState } from 'react'
import { Ghost, Head, Rise, Seal, stageRect, useLeave, useScene, world } from '../ui/stage'
import { say, sound } from '../audio/sound'
import { ease } from '../world/math'
import { questionsFor } from '../data/questions'
import { config } from '../config'

export function Consent({ onNext, onBack }: { onNext: () => void; onBack: () => void }) {
  const [stamped, setStamped] = useState(false)
  const { out, leave, busy } = useLeave()
  const n = questionsFor(config.engine).length
  const items = [
    { h: '一', t: '얼굴을 비춥니다', d: '카메라로 얼굴의 비율을 잽니다. 사진은 먹 그림으로 바꾸는 즉시 버리고, 그림도 마치면 지웁니다. 둘 다 이 기기 밖으로 보내지 않습니다. 원하지 않으면 다음 화면에서 건너뛸 수 있습니다.' },
    { h: '二', t: `${n}가지를 여쭙니다`, d: '땀과 소화, 기질처럼 평소 모습을 묻습니다. 키와 몸무게도 함께 봅니다. 만 14세부터 이용할 수 있습니다.' },
    { h: '三', t: '참고용 정보입니다', d: '결과는 사상의학 이론에 바탕한 경향이며 의학적 진단이 아닙니다. 정확한 판단은 한의사와 상의하세요.' },
  ]

  useScene(() => {
    const w = world
    w.lampsOff(0.3)
    // 창이 한 장의 문서로 내려온다
    w.to({ px: 540, py: 905, pw: 450, ph: 720, pr: 2, wood: 0, branch: 0.42, floor: 0.55, floorY: 1690, glow: 0.97, beam: 0.9, beamDrop: 0.2, beamW: 0.24, zoom: 1, silk: 0, roll: 0, ring: 0, swallow: 0, bokeh: 0.7, ink: 0, flat: 0.5, lattice: 1 }, 1.5, ease.inOut)
    sound.paper()
  })

  const stamp = (el: HTMLElement) => {
    if (busy.current) return
    const r = stageRect(el), x = r.x + r.w / 2, y = r.y + 110
    setStamped(true)
    leave(2.35, onNext, () => {
      const w = world
      w.at(0.2, () => {
        sound.seal()
        w.ripple(x, y, 1.6)
        w.set({ camy: 7, zoom: 1.006 })
        w.to({ camy: 0, zoom: 1 }, 0.5, ease.back)
        w.set({ sx: x, sy: y, sk: 16, spark: 0.55 })
        w.to({ spark: 0 }, 0.7)
      })
      w.at(0.95, () => sound.swallow())
      w.set({ swx: x, swy: y })
      w.to({ swallow: 1 }, 1.45, ease.inOut, 0.95)
    }, 1.35)
    say('동의하셨습니다. 기본 정보를 맞춰 주세요.')
  }

  return (
    <section className={`screen consent ${out ? 'out' : ''}`} aria-label="동의서">
      <Head step={0} title="동의" />
      <div className="doc">
        <h2><Rise text="동의서" delay={0.7} step={0.1} /><em lang="zh-Hant">同意書</em></h2>
        <ol>
          {items.map((it, i) => (
            <li key={it.h} style={{ animationDelay: `${1 + i * 0.16}s` }}>
              <i aria-hidden="true">{it.h}</i>
              <div><b>{it.t}</b><p>{it.d}</p></div>
            </li>
          ))}
        </ol>
        <button type="button" className={`stamp ${stamped ? 'on' : ''}`} onClick={(e) => stamp(e.currentTarget)} aria-label="동의합니다. 낙관을 찍고 다음으로 넘어갑니다">
          <Seal chars="同意" size={220} ghost className="g" />
          <Seal chars="同意" size={220} className="s" />
          <span>낙관을 눌러 동의합니다</span>
        </button>
      </div>
      <div className="row bottom one"><Ghost onPress={() => leave(0.7, onBack)}>처음으로</Ghost></div>
    </section>
  )
}
