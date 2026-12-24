/**
 * 소리 — 전부 WebAudio로 합성(파일 없음, 오프라인).
 * 방의 울림(드론)·먹방울·낙관·편종·종이·빛 상승음. 첫 터치 뒤에만 켜진다(브라우저 자동재생 정책).
 */
import { rng } from '../world/math'

class Sound {
  private c: AudioContext | null = null
  private out!: GainNode
  private wet!: GainNode
  private drone: GainNode | null = null
  private noise!: AudioBuffer
  volume = 0.7

  unlock() {
    if (this.c) { if (this.c.state === 'suspended') void this.c.resume().catch(() => {}); return }
    try {
      const c = new AudioContext()
      this.c = c
      this.out = c.createGain()
      this.out.gain.value = this.volume
      const lim = c.createDynamicsCompressor()
      lim.threshold.value = -12; lim.ratio.value = 6
      this.out.connect(lim).connect(c.destination)
      // 큰 방의 울림: 지수 감쇠 노이즈
      const len = Math.floor(c.sampleRate * 3.4), ir = c.createBuffer(2, len, c.sampleRate), r = rng(9)
      for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); let lp = 0; for (let i = 0; i < len; i++) { const k = i / len; lp += ((r() * 2 - 1) - lp) * (0.55 - 0.45 * k); d[i] = lp * (1 - k) ** 3.2 } }
      const cv = c.createConvolver(); cv.buffer = ir
      this.wet = c.createGain(); this.wet.gain.value = 0.9
      this.wet.connect(cv).connect(this.out)
      const n = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), nd = n.getChannelData(0)
      for (let i = 0; i < nd.length; i++) nd[i] = r() * 2 - 1
      this.noise = n
      void c.resume().catch(() => {})
    } catch { this.c = null }
  }
  setVolume(v: number) { this.volume = v; if (this.c) this.out.gain.setTargetAtTime(v, this.c.currentTime, 0.1) }

  private env(g0: number, at: number, dec: number, delay = 0, send = 0.5) {
    const c = this.c!, g = c.createGain(), t = c.currentTime + delay
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, g0), t + at)
    g.gain.exponentialRampToValueAtTime(0.0001, t + at + dec)
    g.connect(this.out)
    if (send > 0) { const s = c.createGain(); s.gain.value = send; g.connect(s).connect(this.wet) }
    return { g, t, end: t + at + dec + 0.05 }
  }
  private osc(f: number, g0: number, at: number, dec: number, o: { type?: OscillatorType; to?: number; delay?: number; send?: number; det?: number } = {}) {
    if (!this.c) return
    const e = this.env(g0, at, dec, o.delay, o.send), w = this.c.createOscillator()
    w.type = o.type ?? 'sine'; w.frequency.setValueAtTime(f, e.t); w.detune.value = o.det ?? 0
    if (o.to) w.frequency.exponentialRampToValueAtTime(o.to, e.t + at + dec * 0.6)
    w.connect(e.g); w.start(e.t); w.stop(e.end)
  }
  private hiss(g0: number, at: number, dec: number, f: number, q: number, o: { to?: number; delay?: number; type?: BiquadFilterType; send?: number } = {}) {
    if (!this.c) return
    const c = this.c, e = this.env(g0, at, dec, o.delay, o.send ?? 0.3), s = c.createBufferSource(), b = c.createBiquadFilter()
    s.buffer = this.noise; s.loop = true
    b.type = o.type ?? 'bandpass'; b.frequency.setValueAtTime(f, e.t); b.Q.value = q
    if (o.to) b.frequency.exponentialRampToValueAtTime(o.to, e.t + at + dec)
    s.connect(b).connect(e.g); s.start(e.t, Math.random()); s.stop(e.end)
  }

  /** 방의 낮은 울림 */
  ambience(on: boolean) {
    if (!this.c) return
    const c = this.c
    if (on && !this.drone) {
      const g = c.createGain(); g.gain.value = 0
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 320
      for (const [f, a, d] of [[55, 0.5, 0], [82.5, 0.28, 5], [110, 0.16, -6], [164.8, 0.05, 3]]) { const o = c.createOscillator(), q = c.createGain(); o.frequency.value = f; o.detune.value = d; q.gain.value = a; o.connect(q).connect(lp); o.start() }
      const n = c.createBufferSource(), nb = c.createBiquadFilter(), ng = c.createGain()
      n.buffer = this.noise; n.loop = true; nb.type = 'bandpass'; nb.frequency.value = 420; nb.Q.value = 0.5; ng.gain.value = 0.035
      n.connect(nb).connect(ng).connect(lp); n.start()
      const lfo = c.createOscillator(), lg = c.createGain(); lfo.frequency.value = 0.07; lg.gain.value = 90; lfo.connect(lg).connect(lp.frequency); lfo.start()
      lp.connect(g).connect(this.out)
      const s = c.createGain(); s.gain.value = 0.4; g.connect(s).connect(this.wet)
      this.drone = g
    }
    this.drone?.gain.setTargetAtTime(on ? 0.1 : 0, c.currentTime, 1.6)
  }
  /** 먹방울 */
  drop(k = 1) { this.osc(1150, 0.16 * k, 0.004, 0.16, { to: 330, send: 0.9 }); this.osc(520, 0.1 * k, 0.006, 0.3, { to: 210, delay: 0.035, send: 1 }); this.hiss(0.02 * k, 0.003, 0.1, 2400, 1.2) }
  tap() { this.osc(760, 0.07, 0.003, 0.1, { to: 420, send: 0.5 }); this.hiss(0.022, 0.002, 0.045, 3200, 1) }
  tick() { this.hiss(0.05, 0.001, 0.02, 4200, 3, { send: 0.1 }); this.osc(1900, 0.018, 0.001, 0.025, { send: 0.1 }) }
  /** 낙관 */
  seal() { this.osc(96, 0.7, 0.004, 0.34, { to: 44, send: 0.6 }); this.osc(190, 0.22, 0.002, 0.12, { to: 90 }); this.hiss(0.2, 0.002, 0.09, 900, 0.7, { type: 'lowpass' }); this.hiss(0.05, 0.02, 0.3, 2600, 0.8, { delay: 0.16 }) }
  /** 편종: 비정수 배음의 긴 울림 */
  bell(f = 392, k = 1, delay = 0) { for (const [r, a, d] of [[1, 0.17, 4.2], [2.02, 0.085, 3], [2.74, 0.06, 2.3], [3.76, 0.034, 1.6], [5.4, 0.018, 0.9]]) this.osc(f * r, a * k, 0.005, d, { delay, send: 0.8, det: (r % 1) * 6 }) }
  paper(k = 1) { this.hiss(0.075 * k, 0.05, 0.38, 1500, 0.6, { to: 3600 }); this.hiss(0.04 * k, 0.12, 0.3, 5200, 0.9, { delay: 0.07 }) }
  shutter() { this.hiss(0.16, 0.002, 0.05, 2600, 0.9, { send: 0.5 }); this.hiss(0.12, 0.002, 0.07, 1500, 0.8, { delay: 0.075, send: 0.5 }); this.osc(140, 0.12, 0.002, 0.08, { delay: 0.07 }) }
  /** 조리개: 금속 날이 미끄러진다 */
  iris(open = true) { this.hiss(0.085, 0.2, 0.6, open ? 900 : 2600, 2.4, { to: open ? 2800 : 800, send: 0.6 }); for (let i = 0; i < 8; i++) this.hiss(0.028, 0.001, 0.02, 3800, 4, { delay: 0.08 + i * 0.062 }) }
  /** 스캔: 천천히 오르는 빛 */
  sweep(d = 3) { this.osc(146.8, 0.05, d * 0.7, d * 0.4, { to: 293.7, type: 'triangle', send: 0.9 }); this.osc(220, 0.035, d * 0.75, d * 0.35, { to: 440, send: 1 }); this.hiss(0.02, d * 0.7, d * 0.4, 1200, 3, { to: 5200, send: 0.7 }) }
  /** 현시: 화음이 열린다 */
  reveal() { for (const [i, f] of [110, 164.8, 220, 277.2, 329.6, 440, 659.3].entries()) this.osc(f, 0.06 - i * 0.005, 2.4 + i * 0.12, 5.2, { type: i < 3 ? 'triangle' : 'sine', send: 1, delay: i * 0.1 }); this.hiss(0.03, 2.2, 3, 600, 0.6, { to: 3400, send: 1 }) }
  swallow() { this.osc(120, 0.24, 0.3, 1.2, { to: 38, send: 0.6 }); this.hiss(0.05, 0.4, 0.9, 700, 0.5, { to: 180, type: 'lowpass', send: 0.6 }) }
}
export const sound = new Sound()

/** 음성 안내(기기에 한국어 음성이 있을 때만) */
let voiceOn = false
export const setVoice = (on: boolean) => { voiceOn = on; if (!on) try { speechSynthesis.cancel() } catch { /* 음성 합성이 없는 기기 */ } }
export function say(text: string) {
  if (!voiceOn || typeof speechSynthesis === 'undefined') return
  try {
    speechSynthesis.cancel()
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'ko-KR'; u.rate = 0.95
    const v = speechSynthesis.getVoices().find((x) => x.lang.startsWith('ko'))
    if (v) u.voice = v
    speechSynthesis.speak(u)
  } catch { /* 음성 합성이 없는 기기 */ }
}
