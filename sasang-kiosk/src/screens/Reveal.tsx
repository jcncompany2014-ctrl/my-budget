import { useRef, useState } from 'react'
import { Ghost, Lamp, Rise, Seal, useLeave, useScene, world } from '../ui/stage'
import { say, sound } from '../audio/sound'
import { ease } from '../world/math'
import { CONSTITUTIONS } from '../data/constitutions'
import { flat, lineOf, titleOf, tone } from '../lib/story'
import type { Result } from '../lib/scoring'

/** 현시: 불티가 바닥에 떨어지고 → 어둠 속에서 눈이 먼저 이쪽을 보고 → 얼굴이 서고 → 이름과 낙관 */
export function Reveal({ result, calm, onNext }: { result: Result; calm: boolean; onNext: () => void }) {
  const [n, setN] = useState(0)
  /** 사진으로 담는 동안: 단추를 걷는다 */
  const [frame, setFrame] = useState(false)
  /** 단추가 걷힌 직후 잠깐, 어떻게 돌아오는지 적는다 */
  const [hint, setHint] = useState(false)
  const wait = useRef<(() => void) | null>(null), hintOff = useRef<(() => void) | null>(null)
  const { out, leave, busy } = useLeave()
  const a = CONSTITUTIONS[result.primary], b = CONSTITUTIONS[result.secondary]
  const line = lineOf(result), mark = tone(result), none = flat(result), mixed = result.mixed && !none
  const names = none ? [{ key: 'none', hanja: '餘白', name: '치우침 없음', color: a.color }] : mixed ? [a, b] : [a]

  useScene((cue) => {
    const w = world, own = !!w.photo // 방문자의 초상이 있으면 그 얼굴이, 없으면 흉상이 선다
    w.set({ px: 540, py: 960, pw: 2, ph: 2, glow: 0, ink: 0, wood: 0, floor: 0, beam: 0, beamX: 540, beamDrop: 0, beamW: 0.045, pearl: 0, gather: 0, bx: 540, by: own ? 742 : 735, bs: own ? 226 : 196, byaw: -0.5, bpitch: 0.05, rim: 0, foc: 1.6, dof: 0.75, spark: 0.8, sx: 540, sy: 960, sk: 8, pool: 0, zoom: 1.06, camy: 0, bokeh: 0, floorY: 1600, flat: 0, video: 0, wind: 0, wound: 0 })
    w.setTint(a.color)
    // 불티가 바닥에 떨어져 번진다
    w.to({ sy: 1600 }, 0.5, ease.in, 0.05)
    cue(0.55, () => { w.ripple(540, 1600, 1.1); sound.drop(0.8) })
    w.to({ spark: 0 }, 0.7, ease.out, 0.55); w.to({ pool: 0.55 }, 0.8, ease.out, 0.55); w.to({ pearl: 1 }, 0.7, ease.sine, 0.55)
    // 칼날 같은 빛이 바닥까지 그어진다
    cue(0.8, () => sound.reveal())
    w.to({ beam: 1.1 }, 0.3, ease.sine, 0.85); w.to({ beamDrop: 1 }, 0.7, ease.in, 0.85)
    // 눈이 먼저다. 잠시 그 눈만 이쪽을 본다
    w.to({ gather: 0.37 }, 1.5, ease.out, 1.3)
    w.to({ foc: 0.1, dof: 0.42 }, 2.2, ease.inOut, 1.3)
    w.to({ byaw: 0.02 }, 2.2, ease.out, 1.2)
    // 빛이 열리며 얼굴과 머리와 어깨가 선다
    w.to({ gather: 1 }, 2.7, ease.inOut, 3.3)
    w.to({ pool: 1 }, 1.4, ease.sine, 3.3); w.to({ beamW: 0.25, beam: 1 }, 2.6, ease.inOut, 3.2)
    w.to({ zoom: 1 }, 3, ease.inOut, 3.3)
    w.to({ bokeh: 1.2, rim: 0.95 }, 2.2, ease.sine, 4.4)
    // 비켜서고 이름이 맺힌다
    const t = 6.5
    w.to({ bx: own ? 384 : 392, beamX: own ? 384 : 392, byaw: 0.3 }, 1.8, ease.inOut, t)
    cue(t + 0.7, () => { setN(1); sound.bell(220, 1); sound.bell(330, 0.5, 0.35) })
    cue(t + 2.3, () => setN(2))
    cue(t + 3.4, () => { setN(3); sound.seal(); w.set({ camy: 6 }); w.to({ camy: 0 }, 0.45, ease.back) })
    cue(t + 5.4, () => setN(4))
    cue(t + 1.2, () => say(`${none ? '어느 쪽으로도 뚜렷하게 기울지 않았습니다.' : mixed ? `${a.name}과 ${b.name}, 두 경향이 함께 보입니다.` : `${a.name} 경향에 가장 가깝습니다.`} ${none ? '' : `${line}.`} ${calm ? '판독서를 펼치려면 아래 단추를 눌러 주세요.' : ''}`))
    // 흉상은 아주 천천히 숨 쉰다
    let s = 1
    let stop = w.at(t + 2.4, function sway() { w.to({ byaw: s > 0 ? 0.08 : 0.32 }, 6, ease.sine); s = -s; stop = w.at(6.1, sway) })
    cue(t + (calm ? 75 : 26), () => { if (!wait.current) go() })
    return () => { stop(); wait.current?.(); hintOff.current?.() }
  })
  const go = () => {
    if (busy.current) return
    sound.paper()
    leave(2, onNext, () => {
      const w = world
      w.lampsOff(0.3)
      // 어깨부터 가루로 흘러내리고 눈이 마지막까지 남는다. 바닥의 금빛 선이 떠올라 족자의 축이 된다
      w.to({ gather: 0 }, 1.25, ease.inOut)
      w.to({ beam: 0, bokeh: 0, rim: 0 }, 1, ease.sine, 0.2)
      w.to({ camy: 1600 - 176 }, 1.25, ease.inOut, 0.7)
      w.set({ px: 540, py: 1600, pw: 492, ph: 8, pr: 2, glow: 0, silk: 0, roll: 0, flat: 0.8 })
      w.to({ roll: 1 }, 0.4, ease.sine, 1.5); w.to({ pearl: 0, pool: 0 }, 0.4, ease.sine, 1.55)
    })
  }
  const shoot = () => {
    if (busy.current) return
    sound.tap(); setFrame(true)
    say('휴대폰으로 이 화면을 찍으세요. 아래 글을 누르면 단추가 다시 나옵니다.')
    setHint(true); hintOff.current?.(); hintOff.current = world.at(3.6, () => setHint(false))
    wait.current?.()
    wait.current = world.at(17, () => { setFrame(false); wait.current = world.at(calm ? 60 : 16, go) })
  }

  return (
    <section className={`screen reveal ${out ? 'out' : ''}`} aria-label="판독 결과">
      {n >= 1 && (
        <div className={`name ${mixed ? 'mixed' : ''}`}>
          {names.map((c, j) => (
            <div key={c.key} className="nm" lang="zh-Hant" style={{ ['--c' as string]: c.color }}>
              {[...(mixed ? c.hanja.slice(0, 2) : c.hanja)].map((ch, i) => <b key={i} style={{ animationDelay: `${(i + j * 2) * 0.42}s` }}>{ch}</b>)}
            </div>
          ))}
          {n >= 3 && <Seal chars="觀形" size={104} className="press" />}
        </div>
      )}
      {n >= 2 && (
        <div className="rv-foot">
          <Rise as="h1" text={none ? '치우침 없음' : mixed ? titleOf(result).replace(' 혼합', '') : titleOf(result)} step={0.09} />
          <p className="rv-line">{line}</p>
          <p className="rv-sub">{mark.name}<em lang="zh-Hant">{mark.hanja}</em>{mark.ko}</p>
          {!frame && <p className="rv-note">사상의학 이론으로 본 경향이며 진단이 아닙니다</p>}
        </div>
      )}
      {n >= 4 && !frame && <div className="row bottom"><Ghost onPress={shoot}>휴대폰으로 찍기</Ghost><Lamp i={2} glow={0.95} className="cta" onPress={go}>판독서 펼치기</Lamp></div>}
      {frame && <button type="button" className="rv-date" onClick={() => setFrame(false)}>{hint ? <>휴대폰으로 이 화면을 찍으세요<br />이 글을 누르면 단추가 다시 나옵니다</> : <>{new Intl.DateTimeFormat('ko-KR', { dateStyle: 'long' }).format(new Date())}, 묵광에서<br />사상의학 이론으로 본 경향이며 진단이 아닙니다</>}</button>}
    </section>
  )
}
