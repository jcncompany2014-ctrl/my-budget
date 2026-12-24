/**
 * 소리 — 전부 WebAudio로 합성(파일 없음, 오프라인).
 * 방의 울림·먹방울·낙관·편종·종이·빛, 그리고 가야금 현(물리 모델 + 농현)과 징.
 * 문진에서 답할 때마다 가야금 한 음이 울리고, 판독 장면에서 그 음들이 그 사람의 가락으로 이어진다.
 * 첫 터치 뒤에만 켜진다(브라우저 자동재생 정책).
 */
import { rng } from '../world/math'

/** 평조 다섯 음(솔라도레미)을 D에서 — 낮은 줄부터 */
const SCALE = [146.83, 164.81, 196, 220, 246.94, 293.66, 329.63, 392, 440, 493.88, 587.33]
/** 문항마다 머무는 줄(열두 번 답하면 한 장단이 맺힌다). 고른 답이 한두 줄 위아래로 비킨다 */
const TUNE = [3, 5, 4, 2, 3, 6, 5, 7, 5, 4, 3, 1, 2, 4, 5, 3, 2, 0]

/** 답을 음으로: 문진에서 울린 것과 같은 줄이다(답하지 않은 자리는 null) */
export const tuneOf = (ids: string[], answers: Record<string, number>) => ids.map((id, q) => (answers[id] == null ? null : TUNE[q % TUNE.length] + [0, 2, -1, 1][answers[id] % 4]))

export class Sound {
  private c: BaseAudioContext | null = null
  /** 미리 굽는 악보(영상 제작·점검용)에서 지금 시각을 옮긴다 */
  shift = 0
  private get now() { return this.c!.currentTime + this.shift }
  private strings = new Map<number, AudioBuffer>()
  private tune: number[] = []
  private out!: GainNode
  private wet!: GainNode
  private drone: GainNode | null = null
  private noise!: AudioBuffer
  volume = 0.7
  /** 방문자가 고른 크기(0 작게 · 1 보통 · 2 크게). 다음 사람에게는 이어지지 않는다 */
  level = 1
  get gain() { return Math.min(1, this.volume * [0.45, 1, 1.6][this.level]) }
  setLevel(n: number) { this.level = Math.max(0, Math.min(2, n)); this.setVolume(this.volume) }

  /** 소리 장치가 열려 있다 */
  get running() { return this.c?.state === 'running' }
  unlock(offline?: OfflineAudioContext) {
    if (this.c && !offline) { if (this.c.state === 'suspended') void (this.c as AudioContext).resume().catch(() => {}); return }
    try {
      const c = offline ?? new AudioContext()
      this.c = c
      this.out = c.createGain()
      this.out.gain.value = this.gain
      const lim = c.createDynamicsCompressor()
      lim.threshold.value = -14; lim.ratio.value = 5; lim.knee.value = 12; lim.attack.value = 0.004; lim.release.value = 0.22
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
      if (!offline) {
        void (c as AudioContext).resume().catch(() => {})
        // 현을 미리 튕겨 둔다: 누르는 순간 바로 울리게
        SCALE.forEach((f, i) => setTimeout(() => this.string(f), 60 + i * 45))
      }
    } catch { this.c = null }
  }
  setVolume(v: number) { this.volume = v; if (this.c) this.out.gain.setTargetAtTime(this.gain, this.c.currentTime, 0.1) }

  private env(g0: number, at: number, dec: number, delay = 0, send = 0.5) {
    const c = this.c!, g = c.createGain(), t = this.now + delay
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
    this.drone?.gain.setTargetAtTime(on ? 0.03 : 0, this.now, 1.6)
  }
  /** 가야금 한 줄(Karplus–Strong): 줄을 따라 도는 파동이 명주실처럼 고음부터 스러진다 */
  private string(f: number) {
    const hit = this.strings.get(f)
    if (hit) return hit
    const c = this.c!, sr = c.sampleRate, n = Math.floor(sr * 3.6), b = c.createBuffer(1, n, sr), o = b.getChannelData(0), r = rng(Math.round(f * 7))
    // 고리 필터가 늦추는 만큼(약 1.35표본) 줄을 짧게 매어 음을 맞춘다
    const P = sr / f - 1.35, N = Math.floor(P), fr = P - N, line = new Float32Array(N + 2)
    // 손끝으로 뜯은 자리(줄의 1/7)와 무른 살: 잡음을 눌러 넣는다
    let lp = 0
    for (let i = 0; i < line.length; i++) { lp += ((r() * 2 - 1) - lp) * 0.42; line[i] = lp }
    const pick = Math.max(1, Math.floor(N / 7)), src = line.slice()
    for (let i = 0; i < line.length; i++) line[i] = src[i] - 0.82 * src[(i + pick) % line.length]
    const loss = Math.pow(0.001, 1 / (f * (6.4 - f / 190))), S = 0.36
    let k = 0, prev = 0, mx = 0
    for (let i = 0; i < n; i++) {
      const a = line[k], q = line[(k + 1) % line.length], v = a + (q - a) * (1 - fr)
      const y = (v * (1 - S) + prev * S) * loss
      prev = v; line[k] = y; k = (k + 1) % line.length
      o[i] = v; mx = Math.max(mx, Math.abs(v))
    }
    const tail = Math.floor(sr * 0.5)
    for (let i = 0; i < n; i++) o[i] = (o[i] / mx) * Math.min(1, i / 40) * (i > n - tail ? (n - i) / tail : 1)
    this.strings.set(f, b)
    return b
  }
  /** 뜯는다. bend: 농현(뒤로 갈수록 깊게 흔든다) */
  pluck(i: number, k = 1, delay = 0, bend = 1) {
    if (!this.c) return
    const c = this.c, f = SCALE[Math.max(0, Math.min(SCALE.length - 1, i))], t = this.now + delay
    const s = c.createBufferSource(), g = c.createGain(), body = c.createBiquadFilter(), air = c.createBiquadFilter(), w = c.createGain()
    s.buffer = this.string(f)
    // 오동나무 울림통
    body.type = 'peaking'; body.frequency.value = 230; body.Q.value = 1.1; body.gain.value = 5
    air.type = 'lowpass'; air.frequency.setValueAtTime(3400 + 1600 * k, t); air.frequency.exponentialRampToValueAtTime(1300, t + 1.6)
    g.gain.value = 0.30 * k; w.gain.value = 0.42
    if (bend > 0) {
      const l = c.createOscillator(), d = c.createGain()
      l.frequency.setValueAtTime(4.6, t); l.frequency.linearRampToValueAtTime(5.6, t + 2)
      d.gain.setValueAtTime(0, t); d.gain.setValueAtTime(0, t + 0.28); d.gain.linearRampToValueAtTime(24 * bend, t + 0.9); d.gain.linearRampToValueAtTime(8 * bend, t + 2.4)
      l.connect(d).connect(s.detune); l.start(t); l.stop(t + 3.6)
    }
    s.connect(body).connect(air).connect(g).connect(this.out); g.connect(w).connect(this.wet)
    s.start(t); s.stop(t + 3.6)
    this.hiss(0.02 * k, 0.001, 0.03, 1900, 1.4, { delay, send: 0.2 })
  }
  /** 문진의 한 음: 문항이 자리를, 고른 답이 높낮이를 정한다 */
  answer(q: number, choice: number) { const i = TUNE[q % TUNE.length] + [0, 2, -1, 1][choice % 4]; this.tune[q] = i; this.pluck(i, 0.95) }
  /** 새 방문자: 앞사람의 가락을 지운다 */
  hush() { this.tune = [] }
  /** 그 사람의 가락: 답한 음들이 차례로 이어지다 한 음에 모인다 */
  melody(span = 3) {
    const n = this.tune.filter((x) => x != null)
    n.forEach((i, q) => { const u = q / Math.max(1, n.length - 1); this.pluck(i, 0.5 + 0.3 * u, span * (1 - (1 - u) ** 1.35), 0.3) })
  }
  /** 판독서와 휴대폰에서 그 가락을 다시 뜯는다. 누르는 순간에만 부른다(자동재생 정책) */
  replay(notes: (number | null)[], onNote: (q: number) => void, step = 0.42): () => void {
    this.unlock()
    const ids: number[] = []
    let k = 0
    notes.forEach((i, q) => {
      if (i == null) return
      ids.push(window.setTimeout(() => { this.pluck(i, 0.8, 0, q === notes.length - 1 ? 1 : 0.35); onNote(q) }, 120 + k++ * step * 1000))
    })
    ids.push(window.setTimeout(() => onNote(-1), 120 + (k * step + 1.2) * 1000))
    return () => ids.forEach((x) => window.clearTimeout(x))
  }
  /** 징: 낮게 울리며 천천히 부풀었다 가라앉는다 */
  gong(k = 1, delay = 0) {
    for (const [r, a, at, d] of [[1, 0.2, 0.05, 6], [1.005, 0.13, 0.12, 5.4], [1.52, 0.085, 0.2, 4.2], [2.03, 0.07, 0.3, 3.6], [2.71, 0.045, 0.24, 2.6], [3.6, 0.03, 0.16, 1.8], [5.1, 0.016, 0.06, 1]]) this.osc(98 * r * 1.02, a * k, at, d, { to: 98 * r, delay, send: 0.7 })
    this.hiss(0.05 * k, 0.01, 0.5, 520, 0.8, { delay, send: 0.8 })
  }
  /** 먹방울 */
  drop(k = 1) { this.osc(1150, 0.34 * k, 0.004, 0.16, { to: 330, send: 0.9 }); this.osc(520, 0.2 * k, 0.006, 0.3, { to: 210, delay: 0.035, send: 1 }); this.hiss(0.05 * k, 0.003, 0.1, 2400, 1.2) }
  tap() { this.osc(760, 0.17, 0.003, 0.1, { to: 420, send: 0.5 }); this.hiss(0.06, 0.002, 0.045, 3200, 1) }
  /** 윤도가 한 칸 돌아가는 소리 */
  ratchet() { for (const [t, g] of [[0, 0.5], [0.09, 0.75], [0.2, 1]] as const) { this.hiss(0.1 * g, 0.001, 0.018, 3100, 4, { delay: t, send: 0.08 }); this.osc(760, 0.05 * g, 0.001, 0.03, { delay: t, to: 520, send: 0.1 }) } this.osc(98, 0.09, 0.004, 0.16, { delay: 0.2, send: 0.2 }) }
  tick() { this.hiss(0.12, 0.001, 0.02, 4200, 3, { send: 0.1 }); this.osc(1900, 0.045, 0.001, 0.025, { send: 0.1 }) }
  /** 낙관 */
  seal() { this.osc(96, 0.7, 0.004, 0.34, { to: 44, send: 0.6 }); this.osc(190, 0.22, 0.002, 0.12, { to: 90 }); this.hiss(0.2, 0.002, 0.09, 900, 0.7, { type: 'lowpass' }); this.hiss(0.05, 0.02, 0.3, 2600, 0.8, { delay: 0.16 }) }
  /** 편종: 비정수 배음의 긴 울림 */
  bell(f = 392, k = 1, delay = 0) { for (const [r, a, d] of [[1, 0.17, 4.2], [2.02, 0.085, 3], [2.74, 0.06, 2.3], [3.76, 0.034, 1.6], [5.4, 0.018, 0.9]]) this.osc(f * r, a * k, 0.005, d, { delay, send: 0.8, det: (r % 1) * 6 }) }
  paper(k = 1) { this.hiss(0.2 * k, 0.05, 0.38, 1500, 0.6, { to: 3600 }); this.hiss(0.11 * k, 0.12, 0.3, 5200, 0.9, { delay: 0.07 }) }
  shutter() { this.hiss(0.42, 0.002, 0.05, 2600, 0.9, { send: 0.5 }); this.hiss(0.32, 0.002, 0.07, 1500, 0.8, { delay: 0.075, send: 0.5 }); this.osc(140, 0.26, 0.002, 0.08, { delay: 0.07 }) }
  /** 조리개: 금속 날이 미끄러진다 */
  iris(open = true) { this.hiss(0.3, 0.2, 0.6, open ? 900 : 2600, 2.4, { to: open ? 2800 : 800, send: 0.6 }); for (let i = 0; i < 8; i++) this.hiss(0.1, 0.001, 0.02, 3800, 4, { delay: 0.08 + i * 0.062 }) }
  /** 스캔: 천천히 오르는 빛 */
  sweep(d = 3) { this.osc(146.8, 0.075, d * 0.7, d * 0.4, { to: 293.7, type: 'triangle', send: 0.9 }); this.osc(220, 0.05, d * 0.75, d * 0.35, { to: 440, send: 1 }); this.hiss(0.07, d * 0.7, d * 0.4, 1200, 3, { to: 5200, send: 0.7 }) }
  /** 현시: 화음이 열린다 */
  reveal() { this.gong(0.9); [0, 2, 3, 5, 7, 8, 10].forEach((i, q) => this.pluck(i, 0.34 + q * 0.05, 0.5 + q * 0.085, q === 6 ? 1 : 0)); for (const [i, f] of [110, 164.8, 220, 277.2, 329.6, 440, 659.3].entries()) this.osc(f, 0.06 - i * 0.005, 2.4 + i * 0.12, 5.2, { type: i < 3 ? 'triangle' : 'sine', send: 1, delay: i * 0.1 }); this.hiss(0.03, 2.2, 3, 600, 0.6, { to: 3400, send: 1 }) }
  swallow() { this.osc(120, 0.24, 0.3, 1.2, { to: 38, send: 0.6 }); this.hiss(0.05, 0.4, 0.9, 700, 0.5, { to: 180, type: 'lowpass', send: 0.6 }) }
}
export const sound = new Sound()

/**
 * 음성 안내. 기기에 설치된 한국어 음성만 쓴다: 브라우저의 온라인 음성(예: Google 한국의)은 읽을 글을 바깥 서버로 보낸다.
 */
const voice = () => { try { return speechSynthesis.getVoices().find((x) => x.localService && x.lang.startsWith('ko')) } catch { return undefined } }
export const hasVoice = () => !!voice()
let voiceOn = false, turn = 0
let heard: string[] = []
/** 읽기가 끝나거나 끊겼을 때 부를 일 */
let ended: (() => void) | undefined
export const setVoice = (on: boolean) => { voiceOn = on; if (!on) hush() }
/** 말을 멈춘다 */
export function hush() {
  turn++
  try { speechSynthesis.cancel() } catch { /* 음성 합성이 없는 기기 */ }
  const e = ended
  ended = undefined; e?.()
}
/** 차례로 읽는다. 한 대목이 시작될 때마다 at(i)를, 끝나거나 끊기면 done을 부른다 */
export function read(parts: string[], at?: (i: number) => void, done?: () => void) {
  heard = parts
  speak(parts, at, done)
}
function speak(parts: string[], at?: (i: number) => void, done?: () => void) {
  const v = voiceOn ? voice() : undefined
  if (!v) return
  hush()
  ended = done
  const mine = turn
  const next = (i: number) => {
    if (mine !== turn) return
    if (i >= parts.length) { ended = undefined; done?.(); return }
    try {
      const u = new SpeechSynthesisUtterance(parts[i])
      u.lang = 'ko-KR'; u.rate = 0.92; u.voice = v
      u.volume = sound.volume < 0.05 ? 0 : Math.min(1, (0.45 + 0.55 * sound.volume) * [0.5, 0.85, 1.25][sound.level])
      u.onstart = () => { if (mine === turn) at?.(i) }
      u.onend = u.onerror = () => next(i + 1)
      speechSynthesis.speak(u)
    } catch { /* 음성 합성이 없는 기기 */ }
  }
  next(0)
}
export const say = (text: string) => read([text])
/** 기기가 하는 말: 다시 듣기의 차례를 차지하지 않는다. again이면 끊은 안내를 이어서 다시 읽는다 */
export const notice = (text: string, again = false) => speak(again ? [text, ...heard] : [text])
/** 방금 한 안내를 다시 들려준다 */
export const sayAgain = () => { if (heard.length) speak(heard) }
/** 새 방문자: 앞사람이 들은 말을 지운다 */
export const unsay = () => { heard = [] }
