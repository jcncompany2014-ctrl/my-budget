import { useEffect, useRef, useState } from 'react'
import { Rise, Seal, pointAt, useLeave, useScene, world } from '../ui/stage'
import { say, sound } from '../audio/sound'
import { NEUTRAL_UNIT } from '../world/facekit'
import { ease } from '../world/math'
import { SHOWCASE, config } from '../config'
import { cameraMessage } from '../lib/tracker'
import { MODELS } from '../lib/models'

const ARCH = [
  { h: '太陰', k: '태음', d: '넓고 듬직한 형상', m: [1.1, -0.05, 1.01], p: 'a' },
  { h: '少陽', k: '소양', d: '위가 넓고 날렵한 형상', m: [1.02, 0.12, 0.99], p: 'b' },
  { h: '少陰', k: '소음', d: '좁고 단정한 형상', m: [0.89, 0.0, 1.0], p: 'c' },
] as const
/** 한 바퀴(초): 먹 한 방울 → 얼굴 → 세 형상 → 다시 한지 */
const LOOP = 27

export function Attract({ onStart }: { onStart: () => void }) {
  const [arch, setArch] = useState(-1)
  /** 첫 먹 방울 속에서 이름이 켜진다 */
  const [title, setTitle] = useState(false)
  const { out, leave, busy } = useLeave()
  const loops = useRef(0)
  const [cam, setCam] = useState('')

  useScene((cue) => {
    const w = world
    w.setFace(NEUTRAL_UNIT)
    w.lampsOff(0.5)
    w.forget()
    config.demo = SHOWCASE || config.demo
    // 한지 창이 켜지고 빛기둥이 창 위에 닿는다
    w.to({ px: 540, py: 770, pw: 390, ph: 600, pr: 3, wood: 1, branch: 1, silk: 0, roll: 0, ring: 0, ap: 0, mag: 0, pearl: 0, gather: 0, pool: 0, spark: 0, scan: 0, past: 0, video: 0, amber: 0, lat: 0, tick: 0, glass: 0, lattice: 1, flat: 0, persp: 0.07 }, 1.6, ease.inOut)
    w.fresh()
    w.to({ floor: 1, floorY: 1462, room: 1, beamX: 540, beamW: 0.2, expo: 1, vig: 0.62, blur: 0, black: 0, bokeh: 1, dust: 1, bloom: 0.16 }, 1.8)
    w.to({ beam: 1, beamDrop: 0.25 }, 2.4, ease.inOut, 0.2)
    w.to({ glow: 1, swallow: 0 }, 2.8, ease.sine, 0.5)
    const ember = w.s.spark > 0.1 // 작별 장면에서 불씨가 넘어왔다
    if (ember) w.set({ sx: 540, sy: 770 })
    let name = () => {}
    const run = () => {
      if (busy.current) return // 떠나는 중에는 새 바퀴를 시작하지 않는다
      const first = loops.current++ === 0
      const s = !first ? 0.4 : ember ? 1.5 : 2.6
      // 준비된 초상이 있으면 그 사람이, 없으면 메시 얼굴이 먹에서 맺힌다
      const pic = !!MODELS.m
      if (MODELS.m) w.hang(MODELS.m)
      w.set({ rev: 0, ink: 0, video: 0, fx: 540, fy: pic ? 776 : 792, fs: pic ? 196 : 236, fblur: 0, yaw: -0.24, pitch: 0, mSx: 1, mTp: 0, mSy: 1, zoom: 1 })
      w.to({ zoom: 1.035 }, LOOP - 2, ease.sine, s)
      cue(s, () => sound.drop(0.8))
      w.bloomInk(540, 770, 330, { delay: s, dur: 3.2, dens: 2.3, core: 0.42, out: 3.3, outDur: 1.7 })
      cue(s + 1.25, () => setTitle(true)); cue(s + 3.05, () => setTitle(false))
      // 번진 먹이 얼굴로 거두어진다
      w.portrait(1, 1.4, ease.sine, s + 2.5)
      w.to({ rev: 1 }, 3.2, ease.sine, s + 2.4)
      w.to({ yaw: 0.2 }, 6.4, ease.inOut, s + 3)
      w.to({ yaw: 0 }, 2, ease.inOut, s + 9.4)
      ARCH.forEach((a, i) => {
        const t = s + 9.6 + i * 3.9
        if (pic) {
          // 초상은 뒤에서 읽어 들인다. 걸 차례에 아직이면 이름표도 달지 않는다(다른 얼굴에 이름이 붙지 않게)
          cue(t, () => { setArch(-1); const who = MODELS[a.p]; if (who) { w.hang(who, 2.1); name = w.at(1.15, () => setArch(i)) } }) // 새 얼굴이 자리를 잡은 뒤에 이름을 단다
        } else {
          cue(t, () => setArch(i))
          w.to({ mSx: a.m[0], mTp: a.m[1], mSy: a.m[2] }, 1.7, ease.inOut, t)
        }
        w.to({ yaw: [-0.17, 0.17, -0.1][i] }, 3.4, ease.inOut, t + 0.2)
      })
      const e = s + 9.6 + 3 * 3.9
      cue(e, () => setArch(-1))
      w.to({ mSx: 1, mTp: 0, mSy: 1, yaw: 0 }, 1.4, ease.inOut, e)
      w.to({ rev: 0 }, 2.2, ease.sine, e + 0.9)
      w.portrait(0, 1.2, ease.sine, e + 2)
      w.to({ zoom: 1 }, 1.8, ease.inOut, LOOP - 1.8)
      cue(LOOP, run)
    }
    run()
    return () => { name(); sound.ambience(true) }
  })
  useEffect(() => { document.title = '묵광 — 사상체질 형상 판독' }, [])

  const start = (x: number, y: number) => {
    sound.unlock(); sound.ambience(true); sound.drop(); sound.bell(293.7, 0.7, 0.12)
    world.ripple(x, y, 1.3)
    if (y < 1370) world.bloomInk(x, y, 150, { dens: 0.9, dur: 1.4, out: 0.8, outDur: 0.7 })
    leave(1.15, onStart, () => {
      const w = world
      w.clearInk(0.7, 0.2)
      w.to({ rev: 0 }, 1.0, ease.sine, 0.1); w.to({ ink: 0 }, 0.6, ease.sine, 0.6)
      w.to({ zoom: 1 }, 1.2, ease.inOut)
    })
    say('묵광에 오신 것을 환영합니다. 동의서를 확인해 주세요.')
  }

  /** 시연판: 내 카메라로 해 보기. 권한만 먼저 확인하고 바로 끈다 */
  const tryCamera = async () => {
    setCam('카메라를 확인하고 있습니다')
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true })
      s.getTracks().forEach((t) => t.stop())
      config.demo = false
      start(540, 1700)
    } catch (e) { setCam(`${cameraMessage(e)}. 화면이 새로 열렸다면 한 번 더 눌러 주세요`) }
  }

  return (
    <>
    <button type="button" className={`screen attract ${out ? 'out' : ''}`} aria-label="화면을 터치하면 시작합니다"
      onClick={(e) => { const p = e.detail ? pointAt(e) : { x: 540, y: 1700 }; start(p.x, p.y) }}>
      <div className="at-top"><Seal chars="墨光" size={64} /><b>묵광</b><span>墨光</span></div>
      {!out && <div className={`at-title ${title ? 'on' : ''}`} lang="zh-Hant" aria-hidden="true"><b>墨</b><b>光</b></div>}
      {arch >= 0 && !out && (
        <div className="at-arch" key={arch}>
          <Rise text={ARCH[arch].h} step={0.22} className="v" />
          <p><b>{ARCH[arch].k}</b>{ARCH[arch].d}</p>
        </div>
      )}
      <div className="at-foot">
        <Rise as="h1" text={'얼굴과 몸으로\n읽는 체질'} delay={1.6} step={0.07} />
        <div className="at-cta"><span className="touch" aria-hidden="true"><i /><i /><i /></span><b>화면을 터치하세요</b></div>
        {!SHOWCASE && <p className="at-meta">약 3분 · 동의 전에는 카메라가 켜지지 않습니다</p>}
      </div>
    </button>
    {SHOWCASE && !out && <div className="at-cam"><button type="button" onClick={() => void tryCamera()}>내 카메라로 해 보기</button><p role="status">{cam || '그냥 터치하면 준비된 초상으로 시연합니다'}</p></div>}
    </>
  )
}
