import { Rise, useScene, world } from '../ui/stage'
import { say, sound } from '../audio/sound'
import { ease } from '../world/math'
import { NEUTRAL_UNIT } from '../world/facekit'

/** 작별: 먹이 모든 기록을 덮고, 어둠 속에서 창이 다시 희미하게 켜진다 */
export function Farewell({ line, onDone }: { line: string; onDone: () => void }) {
  useScene((cue) => {
    const w = world
    w.lampsOff(0.2)
    w.set({ swallow: 1, roll: 0, silk: 0, glow: 0, beam: 0, floor: 0, pearl: 0, ink: 0, sx: 540, sy: 690, sk: 7, px: 540, py: 770, pw: 390, ph: 600, camy: 0, zoom: 1, pool: 0 })
    w.setFace(NEUTRAL_UNIT)
    w.to({ swallow: 0 }, 0.8, ease.sine, 0.5)
    w.to({ spark: 0.55 }, 1.2, ease.sine, 0.3); w.to({ sy: 770, sk: 4 }, 1.5, ease.inOut, 3.9) // 남은 불씨가 다음 손님의 먹 한 방울 자리로 내려앉는다
    cue(0.5, () => sound.bell(220, 0.9))
    w.to({ glow: 0.16, floor: 0.6, floorY: 1462 }, 1.8, ease.sine, 3.6)
    say('기록을 지웁니다. 결과와 영상은 이 기기에 남지 않습니다. 찾아 주셔서 감사합니다.')
    cue(5.4, onDone)
  })
  return (
    <section className="screen farewell" role="status">
      <Rise as="h2" text="기록을 먹으로 지웁니다" delay={0.9} step={0.06} />
      {line && <p className="fw-line">{line}</p>}
      <p>결과와 영상은 이 기기에 남지 않습니다</p>
    </section>
  )
}
