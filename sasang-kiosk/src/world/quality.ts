/**
 * 화질 조절기 — 프레임이 밀리면 내부 해상도를 낮추고, 여유가 있으면 되돌린다.
 *
 *  · 배운 화질은 저장해 두고 다음에 켤 때 그 화질로 시작한다(켤 때마다 버벅이며 다시 배우지 않는다)
 *  · 화질을 낮춰도 빨라지지 않으면 그래픽이 아니라 화면 주사율(30Hz 패널 등)이 한계다. 화질을 되돌리고 그 간격을 기준으로 삼는다
 */
export interface Learned { q: number; cap: number }
const MIN = 0.42

export class Governor {
  q = 1
  /** 화면이 낼 수 있는 가장 짧은 간격(ms). 0 = 60Hz 이상 */
  cap = 0
  /** 매끄럽게 이은 프레임 간격(ms) */
  ema = 16
  private hold = 2.5
  private ceil = 1
  private raised = -99
  private before = 0
  private from = 1
  private stuck = 0
  private long = 0
  private best = 99

  constructor(l?: Partial<Learned> | null) {
    if (l && Number.isFinite(l.q)) this.q = Math.min(1, Math.max(MIN, l.q!))
    if (l && Number.isFinite(l.cap) && l.cap! > 17 && l.cap! < 60) this.cap = l.cap!
  }
  /** 한때의 끊김으로 낮아진 천장을 푼다 */
  fresh() { this.ceil = 1; this.raised = -99 }
  get learned(): Learned { return { q: Math.round(this.q * 1000) / 1000, cap: Math.round(this.cap * 10) / 10 } }

  /** t: 무대 시계(초), ms: 이번 프레임 간격. 배운 것이 바뀌면 true */
  tick(t: number, ms: number): boolean {
    // 탭을 떠났다 온 한두 번의 긴 틈은 버리고, 긴 프레임이 이어지면 정말 느린 기기다
    if (ms > 400) { if (++this.long < 3) return false } else this.long = 0
    this.ema += (ms - this.ema) * 0.06
    // 이 화면이 내 본 가장 빠른 간격. 50Hz 화면에서도 여유를 알아보게 한다
    this.best = Math.min(this.best * 1.0003, this.ema)
    if (t < this.hold) return false
    const slow = Math.max(24, this.cap * 1.25), fast = Math.max(17.8, this.cap * 1.06, Math.min(24, this.best * 1.06))
    // 알고 있던 한계보다 훨씬 빨리 돈다: 한계가 아니었다
    if (this.cap && this.ema < this.cap * 0.8) { this.cap = 0; this.stuck = 0; return true }
    if (this.ema > slow) {
      this.stuck = this.before && this.ema > this.before * 0.92 ? this.stuck + 1 : 0
      if (!this.before) this.from = this.q
      if (this.stuck >= 3) {
        this.cap = Math.min(59, this.ema); this.q = this.from; this.before = 0; this.stuck = 0; this.hold = t + 2
        return true
      }
      if (this.q <= MIN) { this.before = 0; return false }
      // 올려 본 직후에 밀리면 그 화질은 이 기기의 천장이다
      if (t - this.raised < 8) this.ceil = this.q * 0.9
      this.before = this.ema
      this.q = Math.max(MIN, this.q * 0.86); this.hold = t + 1.4; this.ema = Math.max(17, this.cap)
      return true
    }
    this.before = 0; this.stuck = 0
    if (this.ema < fast && this.q < this.ceil - 0.01) {
      this.q = Math.min(this.ceil, this.q * 1.1); this.raised = t; this.hold = t + 6
      return true
    }
    return false
  }
}
