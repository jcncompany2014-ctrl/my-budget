import { useState } from 'react'
import { Ghost, Head, Rise, Seal, stageRect, useLeave, useScene, world } from '../ui/stage'
import { read, say, sound } from '../audio/sound'
import { ease } from '../world/math'
import { questionsFor } from '../data/questions'
import { config } from '../config'

/** 동의서: 꼭 필요한 것과 고를 수 있는 것을 나누어 적고, 어느 낙관을 누르느냐로 고른다 */
export function Consent({ onNext, onBack }: { onNext: (face: boolean) => void; onBack: () => void }) {
  const [stamped, setStamped] = useState<'' | 'face' | 'none'>('')
  /** 앞 화면을 두 번 누른 손이 아직 읽지 못한 동의서에 닿지 않게, 낙관이 보인 뒤에만 받는다 */
  const [ready, setReady] = useState(false)
  const { out, leave, busy } = useLeave()
  const n = questionsFor(config.engine).length
  const items = [
    { k: '필수', t: `기본 정보와 ${n}가지 답`, d: '성별, 나이, 키, 몸무게를 여쭙니다. 땀과 소화, 잠처럼 건강에 관한 답도 받습니다.' },
    { k: '선택', t: '얼굴 비추기', d: '카메라로 얼굴의 비율을 잽니다. 사진은 먹 그림으로 바꾸는 즉시 버립니다. 비추지 않아도 판독할 수 있습니다.' },
    { k: '보관', t: '마치면 지웁니다', d: '체질 경향을 셈하는 데만 쓰고 이 기기 밖으로 보내지 않습니다. 마치거나 자리를 비우면 모두 지웁니다.' + (config.shareBase ? ' QR로 직접 가져가실 때만 휴대폰으로 옮겨집니다.' : '') },
    { k: '참고', t: '의학적 진단이 아닙니다', d: '참고용 건강 정보입니다. 만 14세부터 이용할 수 있고, 동의하지 않으시면 판독하지 않습니다.' },
  ]

  useScene((cue) => {
    const w = world
    w.lampsOff(0.3)
    // 창이 한 장의 문서로 내려온다
    w.to({ px: 540, py: 905, pw: 450, ph: 720, pr: 2, wood: 0, branch: 0.42, floor: 0.55, floorY: 1690, glow: 0.97, beam: 0.9, beamDrop: 0.2, beamW: 0.24, zoom: 1, silk: 0, roll: 0, ring: 0, swallow: 0, bokeh: 0.7, ink: 0, rev: 0, video: 0, flat: 0.5, lattice: 1 }, 1.5, ease.inOut)
    sound.paper()
    cue(2.1, () => setReady(true))
    cue(1.2, () => read(['동의서입니다.', ...items.map((i) => `${i.k}. ${i.t}. ${i.d}`), '얼굴도 비추고 시작하려면 왼쪽 낙관을, 카메라 없이 시작하려면 오른쪽 낙관을 눌러 주세요.']))
  })

  const stamp = (el: HTMLElement, face: boolean) => {
    if (busy.current) return
    const r = stageRect(el.querySelector<HTMLElement>('.s')!), x = r.x + r.w / 2, y = r.y + r.h / 2
    setStamped(face ? 'face' : 'none')
    leave(2, () => onNext(face), () => {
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
    }, 1.12)
    say(face ? '동의하셨습니다. 기본 정보를 맞춰 주세요.' : '카메라 없이 시작합니다. 기본 정보를 맞춰 주세요.')
  }

  return (
    <section className={`screen consent ${out ? 'out' : ''} ${stamped ? 'signed' : ''}`} aria-label="동의서">
      <Head step={0} title="동의" />
      <div className="doc">
        <h2><Rise text="동의서" delay={0.7} step={0.1} /><em lang="zh-Hant">同意書</em></h2>
        <ol>
          {items.map((it, i) => (
            <li key={it.k} style={{ animationDelay: `${1 + i * 0.13}s` }}>
              <i className={it.k === '필수' ? 'must' : it.k === '선택' ? 'may' : ''}>{it.k}</i>
              <div><b>{it.t}</b><p>{it.d}</p></div>
            </li>
          ))}
        </ol>
        <div className="stamps">
          {([['face', '얼굴도 비추고 시작', 210], ['none', '카메라 없이 시작', 150]] as const).map(([k, label, size]) => (
            <button key={k} type="button" className={`stamp ${k} ${stamped === k ? 'on' : ''}`} disabled={!ready} onClick={(e) => stamp(e.currentTarget, k === 'face')} aria-label={`동의하고 ${label}`}>
              <span className="mark" style={{ width: size, height: size }}><Seal chars="同意" size={size} ghost className="g" /><Seal chars="同意" size={size} className="s" /></span>
              <b>{label}</b>
            </button>
          ))}
        </div>
        {(config.operator || config.contact) && <p className="who">운영 {config.operator}{config.contact && ` · 문의 ${config.contact}`}</p>}
      </div>
      <div className="row bottom one"><Ghost disabled={!ready} onPress={() => leave(0.7, onBack)}>동의하지 않고 나가기</Ghost></div>
    </section>
  )
}
