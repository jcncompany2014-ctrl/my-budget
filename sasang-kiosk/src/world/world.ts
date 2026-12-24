/**
 * 묵광 월드 — 하나의 연속된 무대를 실시간으로 그린다.
 * 화면(React)은 상태값의 목표만 정하고(to), 월드는 그 사이를 이어 준다. 컷이 아니라 변형으로 이어지게 하는 핵심.
 */
import { bakeBranch, bakeFiber, bakeLattice, bakeNoise, bakeStipple } from './bake'
import { Governor, type Learned } from './quality'
import { BUST_STRIDE, buildBust, loadBody } from './bust'
import type { Frame } from '../lib/tracker'
import { NEUTRAL_UNIT, bakeFace, bakeZone, subMesh, type FaceTextures } from './facekit'
import { bindTex, freeTarget, params, program, target, texFrom, type GL, type Prog, type Target } from './gl'
import { InkEngine, ROI, type InkSlot } from './ink'
import { clamp, ease, lerp, rng, type Ease } from './math'
import { FS_DOWN, FS_DUST, FS_FACE, FS_FINAL, FS_POINT, FS_SET, FS_UP, VS_DUST, VS_FACE, VS_FULL, VS_MOTE, VS_PEARL } from './shaders'

export const W = 1080
export const H = 1920

/** 무대 상태(전부 숫자) */
export const STATE = {
  // 한지
  px: 540, py: 790, pw: 390, ph: 590, pr: 3, glow: 0, wood: 0, lattice: 1, flat: 0, branch: 0, silk: 0, roll: 0, wind: 0, wound: 0,
  // 판독: 세 가닥의 먹 실
  wv0: 0, wv1: 0, wv2: 0, wv: 0,
  // 방
  room: 1, floor: 0, floorY: 1500, pool: 0,
  // 빛기둥
  beam: 0, beamW: 0.15, beamX: 540, beamDrop: 0,
  // 초상
  fx: 540, fy: 790, fs: 250, ink: 0, rev: 0, amber: 0, lat: 0, fblur: 0, yaw: 0, pitch: 0, roll3: 0, persp: 0.07, mSx: 1, mTp: 0, mSy: 1,
  // 스캔
  scanY: -200, scan: 0, past: 0, echoY: -1000,
  // 먹 초상(카메라 또는 준비된 초상): 농도, 앞 그림 → 새 그림
  video: 0, swap: 1,
  // 렌즈
  ring: 0, ringR: 390, tick: 0, glass: 0, apOpen: 1, ap: 0, apRot: 0,
  // 확대경
  mx: 540, my: 700, mr: 170, mag: 0, mzoom: 2, mamb: 1, mfoc: 0,
  // 흉상
  pearl: 0, gather: 0, bx: 540, by: 720, bs: 190, byaw: 0, bpitch: 0, rim: 0, foc: 0.1, dof: 0.5,
  // 점광·먹 덮기
  sx: 540, sy: 900, sk: 6, spark: 0, swallow: 0, swx: 540, swy: 900,
  // 공기
  dust: 1, bokeh: 0,
  // 카메라/후처리
  // 한지 등불 8개(선택지·버튼): 중심·반크기·밝기
  ...(Object.fromEntries(Array.from({ length: 8 }, (_, i) => ['x', 'y', 'w', 'h', 'g'].map((k) => [`l${i}${k}`, 0])).flat()) as Record<`l${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7}${'x' | 'y' | 'w' | 'h' | 'g'}`, number>),
  zoom: 1, camx: 0, camy: 0, expo: 1, bloom: 0.16, blur: 0, vig: 0.62, grain: 0.05, black: 0,
}
export type Key = keyof typeof STATE
export type Patch = Partial<Record<Key, number>>
interface Tween { k: Key; a: number; b: number; t0: number; d: number; e: Ease }
interface Bloom { x: number; y: number; r: number; dens: number; t0: number; dur: number; seed: number; core: number; out: number; outDur: number }
interface Ripple { x: number; y: number; t0: number; s: number }
/** 논리 px → 영상 uv(u = ax·x + bx, v = cy·y + dy)와 밝기 맞춤 */
export interface VideoMap { ax: number; bx: number; cy: number; dy: number; expo: number }

/** 준비된 초상: 초상 영역으로 잘라 둔 투명 배경 그림과 얼굴 좌표 */
export interface Portrait { image: HTMLImageElement; unit: Float32Array; expo: number }

const QKEY = 'mukgwang.quality.v1'
const recall = () => { try { return JSON.parse(localStorage.getItem(QKEY) ?? 'null') as Learned | null } catch { return null } }

const EXT = [1.3, 1.65]
const FT = [1248, 1584]

export class World {
  s: Record<Key, number> = { ...STATE }
  /** 화면 크기 → 논리 좌표 */
  view = { x0: 0, y0: 0, k: 1 }
  gov = new Governor(recall())
  get quality() { return this.gov.q }
  ok = false
  time = 0
  private gl!: GL
  private tw: Tween[] = []
  private bl: Bloom[] = []
  private rp: Ripple[] = []
  private P!: Record<'set' | 'face' | 'pearl' | 'mote' | 'dust' | 'down' | 'up' | 'final', Prog>
  private T!: Record<'noise' | 'fiber' | 'lattice' | 'branch' | 'feat' | 'shade' | 'dots' | 'stip' | 'video', WebGLTexture>
  private base: Target | null = null
  private ds: Target[] = []
  private us: Target[] = []
  private faceT!: Target
  private faceVao!: WebGLVertexArrayObject
  private posB!: WebGLBuffer
  private norB!: WebGLBuffer
  private nIdx = 0
  private pos!: Float32Array
  private nor!: Float32Array
  private bustVao: WebGLVertexArrayObject | null = null
  private bustB: WebGLBuffer | null = null
  private nBust = 0
  private dustVao!: WebGLVertexArrayObject
  private nDust = 0
  private half = false
  tex!: FaceTextures
  private video: Frame | null = null
  private vmap: VideoMap = { ax: 0, bx: 0, cy: 0, dy: 0, expo: 1 }
  private engine!: InkEngine
  /** 먹 그림 두 장(보이는 것·바로 앞의 것)과 실시간용 한 장 */
  private ink: InkSlot | null = null
  private inkPrev: InkSlot | null = null
  private inkLive: InkSlot | null = null
  private seenAt = -1
  private morphDir = 0
  private last = 0
  canvas: HTMLCanvasElement
  /** 그래픽이 끊기거나 돌아왔을 때 */
  onGl: (ok: boolean) => void = () => {}
  /** 그래픽이 끊긴 횟수 */
  resets = 0
  /** 고정 화질(캡처·점검용) */
  fixed = 0

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.ok = false; this.resets++; this.onGl(false) })
    canvas.addEventListener('webglcontextrestored', () => { this.base = null; this.ds = []; this.us = []; this.bustVao = null; this.bustB = null; this.ink = this.inkPrev = this.inkLive = null; this.init(); this.relive(); this.onGl(this.ok) })
    this.init()
  }

  private init() {
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance', preserveDrawingBuffer: false })
    if (!gl) return
    this.gl = gl
    this.half = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float')
    gl.getExtension('OES_texture_float_linear')
    this.P = {
      set: program(gl, VS_FULL, FS_SET, 'set'), face: program(gl, VS_FACE, FS_FACE, 'face'), pearl: program(gl, VS_PEARL, FS_POINT, 'pearl'), mote: program(gl, VS_MOTE, FS_POINT, 'mote'),
      dust: program(gl, VS_DUST, FS_DUST, 'dust'), down: program(gl, VS_FULL, FS_DOWN, 'down'), up: program(gl, VS_FULL, FS_UP, 'up'), final: program(gl, VS_FULL, FS_FINAL, 'final'),
    }
    this.tex ??= bakeFace()
    const vid = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, vid)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([200, 200, 200, 255]))
    params(gl, gl.LINEAR, gl.CLAMP_TO_EDGE)
    this.T = {
      noise: texFrom(gl, bakeNoise(), gl.REPEAT), fiber: texFrom(gl, bakeFiber(), gl.REPEAT), lattice: texFrom(gl, bakeLattice()), branch: texFrom(gl, bakeBranch()),
      feat: texFrom(gl, this.tex.feat), shade: texFrom(gl, this.tex.shade), dots: texFrom(gl, this.tex.dots), stip: texFrom(gl, bakeStipple(), gl.REPEAT), video: vid,
    }
    this.engine = new InkEngine(gl, this.T.noise, texFrom(gl, bakeZone(this.tex)))
    // 얼굴 메시
    const M = subMesh()
    this.pos ??= new Float32Array(M.n * 3)
    this.nor ??= new Float32Array(M.n * 3)
    this.faceVao = gl.createVertexArray()!
    gl.bindVertexArray(this.faceVao)
    const attr = (loc: number, size: number, data: ArrayBufferView | number, usage: number) => {
      const b = gl.createBuffer()!
      gl.bindBuffer(gl.ARRAY_BUFFER, b)
      if (typeof data === 'number') gl.bufferData(gl.ARRAY_BUFFER, data, usage); else gl.bufferData(gl.ARRAY_BUFFER, data, usage)
      gl.enableVertexAttribArray(loc)
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0)
      return b
    }
    this.posB = attr(0, 3, M.n * 12, gl.DYNAMIC_DRAW)
    this.norB = attr(1, 3, M.n * 12, gl.DYNAMIC_DRAW)
    attr(2, 2, M.uv, gl.STATIC_DRAW)
    const ib = gl.createBuffer()!
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, M.tri, gl.STATIC_DRAW)
    this.nIdx = M.tri.length
    gl.bindVertexArray(null)
    this.faceT = target(gl, FT[0], FT[1], false)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.faceT.fb)
    const rb = gl.createRenderbuffer()
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb)
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, FT[0], FT[1])
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb)
    gl.bindTexture(gl.TEXTURE_2D, this.faceT.tex)
    gl.generateMipmap(gl.TEXTURE_2D)
    params(gl, gl.LINEAR, gl.CLAMP_TO_EDGE, gl.LINEAR_MIPMAP_LINEAR)
    this.setFace(this.unit)
    // 먼지·보케
    const r = rng(77), nd = 1300, nb = 16, dust = new Float32Array((nd + nb) * 4)
    for (let i = 0; i < nd; i++) dust.set([r(), r(), r(), r() * 0.999], i * 4)
    for (let i = 0; i < nb; i++) dust.set([r(), r(), r(), -1 + r() * 0.4], (nd + i) * 4)
    this.nDust = nd + nb
    this.dustVao = gl.createVertexArray()!
    gl.bindVertexArray(this.dustVao)
    attr(0, 4, dust, gl.STATIC_DRAW)
    gl.bindVertexArray(null)
    if (this.bustData) this.uploadBust(this.bustData)
    void loadBody().catch(() => {})
    this.ok = true
  }

  /* ───── 얼굴 ───── */
  unit: Float32Array = NEUTRAL_UNIT
  setFace(unit: Float32Array) {
    this.unit = unit
    const gl = this.gl
    if (!gl) return
    subMesh().eval(unit, this.pos, this.nor)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posB)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.pos)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.norB)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.nor)
  }
  private bustData: Float32Array | null = null
  buildBust(unit: Float32Array) {
    if (!this.gl) return
    this.bustData = buildBust(unit, this.tex)
    this.uploadBust(this.bustData)
  }
  private uploadBust(d: Float32Array) {
    const gl = this.gl
    this.bustVao ??= gl.createVertexArray()
    this.bustB ??= gl.createBuffer()
    gl.bindVertexArray(this.bustVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bustB)
    gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW)
    for (const [l, n, o] of [[0, 3, 0], [1, 3, 3], [2, 4, 6]]) { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, BUST_STRIDE * 4, o * 4) }
    gl.bindVertexArray(null)
    this.nBust = d.length / BUST_STRIDE
  }
  /** 카메라를 잇거나 뗀다. 이어져 있는 동안 새 장면이 올 때마다 먹 초상을 다시 그린다 */
  setVideo(v: Frame | null, map?: VideoMap) {
    if (this.video && !v && this.ok) { this.blankVideo(); this.engine.wipe([this.inkLive]) }
    this.video = v
    this.seenAt = -1
    if (v) this.photo = null
    if (map) this.vmap = map
  }
  /** 카메라 화면에서 사람만 남기는 마스크(0..255) */
  setSeg(d: Uint8Array | null, w: number, h: number) { if (this.ok) { if (d) this.engine.setSeg(d, w, h); else this.engine.clearSeg() } }
  private get mesh() { return { vao: this.faceVao, n: this.nIdx } }
  private upload(src: TexImageSource) {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.T.video)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src)
    gl.generateMipmap(gl.TEXTURE_2D)
    params(gl, gl.LINEAR, gl.CLAMP_TO_EDGE, gl.LINEAR_MIPMAP_LINEAR)
  }
  /** 지금 자리(fx·fy·fs)의 카메라 장면을 먹으로 그린다 */
  private paintVideo(slot: InkSlot, roll = 0) {
    const m = this.vmap, s = this.s, v = this.video!
    this.upload(v.src)
    this.engine.paint(slot, this.T.video, { ...m, x: s.fx, y: s.fy, s: s.fs, roll, dens: Math.abs(m.ax) * v.w }, false, this.mesh, 0.31)
  }
  /** 채록: 지금 비친 한 장면을 고운 먹 그림으로 남기고, 원본 사진은 그 자리에서 버린다. roll 만큼 고개를 바로 세운다 */
  freeze(roll = 0) {
    if (this.photo) return true
    const v = this.video
    if (!v || !v.w || !this.ok) return false
    this.ink ??= this.engine.slot(false)
    this.paintVideo(this.ink, roll)
    this.video = null
    this.blankVideo()
    this.engine.wipe([this.inkLive])
    this.photo = 'visitor'
    this.set({ swap: 1 })
    return true
  }
  /** 준비된 초상(초상 영역으로 잘라 둔 투명 배경 그림)을 건다. 앞 그림은 물에 풀려 사라진다 */
  hang(m: Portrait, dur = 0) {
    this.setFace(m.unit)
    this.hung = m
    if (!this.ok) return
    this.video = null
    ;[this.ink, this.inkPrev] = [this.inkPrev, this.ink]
    this.ink ??= this.engine.slot(false)
    this.upload(m.image)
    const [x0, y0, w, h] = ROI
    this.engine.paint(this.ink, this.T.video, { ax: 1 / w, bx: -x0 / w, cy: 1 / h, dy: -y0 / h, x: 0, y: 0, s: 1, roll: 0, expo: m.expo, dens: m.image.naturalWidth / w }, true, this.mesh, 0.31)
    this.blankVideo()
    this.photo = 'model'
    if (dur && this.inkPrev) { this.set({ swap: 0 }); this.to({ swap: 1 }, dur, ease.sine) } else this.set({ swap: 1 })
  }
  private hung: Portrait | null = null
  /** 지금 걸린 초상: 방문자의 것 · 준비된 것 · 없음(메시로 그린다) */
  photo: 'visitor' | 'model' | null = null
  /** 그래픽이 되돌아왔을 때: 준비된 초상은 다시 걸고, 방문자의 것은 (원본을 이미 버렸으므로) 메시 초상으로 잇는다 */
  private relive() {
    if (!this.ok) return
    if (this.photo === 'model' && this.hung) this.hang(this.hung)
    else if (this.photo) { this.photo = null; this.buildBust(this.unit); this.set({ ink: Math.max(this.s.ink, this.s.video), video: 0 }) }
  }
  /** 방문자의 얼굴을 메모리와 그래픽 메모리에서 모두 지운다 */
  forget() {
    this.photo = null
    this.video = null
    this.bustData = null
    this.nBust = 0
    if (!this.gl || this.gl.isContextLost()) return
    this.blankVideo()
    this.engine.wipe([this.ink, this.inkPrev, this.inkLive])
    // 방문자의 비율로 그린 메시 초상도 지운다
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.faceT.fb); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.faceT.tex); gl.generateMipmap(gl.TEXTURE_2D)
    if (this.bustB) { this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.bustB); this.gl.bufferData(this.gl.ARRAY_BUFFER, 4, this.gl.STATIC_DRAW) }
    this.setFace(NEUTRAL_UNIT)
  }
  private blankVideo() {
    const gl = this.gl
    if (!gl || gl.isContextLost()) return
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.T.video)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([200, 200, 200, 255]))
    gl.generateMipmap(gl.TEXTURE_2D)
  }
  /** 초상 농도: 먹 초상이 있으면 그것을, 없으면 메시 초상을 */
  portrait(v: number, dur = 0.8, e: Ease = ease.sine, delay = 0) { this.to(this.photo ? { video: v, ink: 0 } : { ink: v }, dur, e, delay) }
  /** 먹 초상만 투명한 바탕에 옮긴 그림(판독서의 한지 위에 그대로 앉는다) */
  print(size = 720): string {
    const t = this.ink?.t, gl = this.gl
    if (!this.ok || !this.photo || !t) return ''
    const [x0, y0, rw, rh] = ROI, bx = -1.86, by = -2.28, side = 3.72
    const x = Math.round(((bx - x0) / rw) * t.w), y = Math.round(((by - y0) / rh) * t.h), w = Math.round((side / rw) * t.w), h = Math.round((side / rh) * t.h)
    const px = new Uint8Array(w * h * 4), im = new ImageData(w, h)
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb)
    gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    // 먹이 겹칠수록 짙어지는 흡수율을 불투명도로 옮긴다
    for (let i = 0; i < px.length; i += 4) { im.data[i] = 24; im.data[i + 1] = 18; im.data[i + 2] = 13; im.data[i + 3] = 255 * (1 - Math.exp((-px[i] / 255) * 1.6 * 2.6)) }
    const a = document.createElement('canvas'), c = document.createElement('canvas')
    a.width = w; a.height = h; a.getContext('2d')!.putImageData(im, 0, 0)
    c.width = c.height = size
    const g = c.getContext('2d')!
    g.imageSmoothingQuality = 'high'; g.drawImage(a, 0, 0, size, size)
    g.globalCompositeOperation = 'destination-in'
    const q = g.createRadialGradient(size / 2, size * 0.47, size * 0.38, size / 2, size * 0.47, size * 0.53)
    q.addColorStop(0, '#000'); q.addColorStop(1, 'transparent')
    g.fillStyle = q; g.fillRect(0, 0, size, size)
    return c.toDataURL('image/webp', 0.92)
  }
  /** 화면의 둥근 자리를 이미지로(판독서에 싣는 초상) */
  capture(x: number, y: number, r: number, size = 640): string {
    if (!this.ok) return ''
    this.render()
    const k = this.canvas.width / this.canvas.clientWidth / this.view.k, c = document.createElement('canvas')
    c.width = c.height = size
    const g = c.getContext('2d')!
    g.drawImage(this.canvas, (x - r - this.view.x0) * k, (y - r - this.view.y0) * k, 2 * r * k, 2 * r * k, 0, 0, size, size)
    g.globalCompositeOperation = 'destination-in'
    const q = g.createRadialGradient(size / 2, size / 2, size * 0.36, size / 2, size / 2, size * 0.5)
    q.addColorStop(0, '#000'); q.addColorStop(1, 'transparent')
    g.fillStyle = q; g.fillRect(0, 0, size, size)
    return c.toDataURL('image/webp', 0.9)
  }
  /** 다음 형상으로 숨 쉬듯 바뀌는 방향(대기 화면) */
  morph(sx: number, tp: number, sy: number, dur = 1.6) { this.morphDir++; this.to({ mSx: sx, mTp: tp, mSy: sy }, dur) }

  /* ───── 상태 ───── */
  set(p: Patch) {
    for (const k in p) { const key = k as Key; this.s[key] = p[key]!; this.tw = this.tw.filter((t) => t.k !== key) }
  }
  to(p: Patch, dur = 1.2, e: Ease = ease.sine, delay = 0) {
    const t0 = this.time + delay
    for (const k in p) {
      const key = k as Key
      // 같은 값의 앞선 트윈은 새 트윈이 시작될 때 끊긴다
      this.tw = this.tw.filter((t) => t.k !== key || t.t0 < t0)
      this.tw.push({ k: key, a: NaN, b: p[key]!, t0, d: Math.max(0.001, dur), e })
    }
  }
  bloomInk(x: number, y: number, r: number, o: { dens?: number; dur?: number; core?: number; out?: number; outDur?: number; delay?: number } = {}) {
    if (this.bl.length > 9) this.bl.shift()
    const b: Bloom = { x, y, r, dens: o.dens ?? 1, t0: this.time + (o.delay ?? 0), dur: o.dur ?? 2.4, seed: Math.random() * 7, core: o.core ?? 1, out: o.out != null ? this.time + (o.delay ?? 0) + o.out : Infinity, outDur: o.outDur ?? 1 }
    this.bl.push(b)
    return b
  }
  clearInk(dur = 0.8, delay = 0) { for (const b of this.bl) if (b.out > this.time + delay) { b.out = this.time + delay; b.outDur = dur } }
  ripple(x: number, y: number, s = 1) { if (this.rp.length > 3) this.rp.shift(); this.rp.push({ x, y, t0: this.time, s }) }

  /** 등불 자리 잡기(논리 좌표 사각형) */
  placeLamp(i: number, x: number, y: number, w: number, h: number) {
    const q: Record<string, number> = { x: x + w / 2, y: y + h / 2, w: w / 2, h: h / 2 }
    for (const n in q) (this.s as Record<string, number>)[`l${i}${n}`] = q[n]
  }
  lamp(i: number, g: number, dur = 0.6, delay = 0, e: Ease = ease.sine) { this.to({ [`l${i}g`]: g } as Patch, dur, e, delay) }
  lampsOff(dur = 0.4) { for (let i = 0; i < 8; i++) this.lamp(i, 0, dur) }

  /** 새 방문자: 한때의 끊김으로 낮아진 화질 천장을 풀어 준다 */
  fresh() { this.gov.fresh() }

  toLogical(cx: number, cy: number) { return { x: this.view.x0 + cx * this.view.k, y: this.view.y0 + cy * this.view.k } }

  /* ───── 월드 시간에 맞춘 큐(느린 기기에서도 화면과 소리가 어긋나지 않는다) ───── */
  private cues: { t: number; fn: () => void }[] = []
  at(delay: number, fn: () => void) {
    const c = { t: this.time + delay, fn }
    this.cues.push(c)
    return () => { this.cues = this.cues.filter((x) => x !== c) }
  }
  /** 매 프레임 불리는 함수(카메라 추적·화면 위 계측선) */
  ticks = new Set<(t: number) => void>()

  /* ───── 크기 ───── */
  private sized = ''
  private resize() {
    const cw = Math.max(1, this.canvas.clientWidth), ch = Math.max(1, this.canvas.clientHeight)
    const k = Math.min(cw / W, ch / H) // css px per logical px
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    // 내부 해상도: 논리 1080 기준 최대 1배, 화질 계수로 낮춘다
    const ss = Math.min(dpr * k, 1) * (this.fixed || this.quality)
    const w = Math.max(2, Math.round((cw / k) * ss)), h = Math.max(2, Math.round((ch / k) * ss))
    this.view = { x0: (W - cw / k) / 2, y0: (H - ch / k) / 2, k: 1 / k }
    const key = `${w}x${h}`
    if (key === this.sized && this.base) return { ss, w, h }
    this.sized = key
    this.canvas.width = w
    this.canvas.height = h
    const gl = this.gl
    freeTarget(gl, this.base)
    this.ds.forEach((t) => freeTarget(gl, t))
    this.us.forEach((t) => freeTarget(gl, t))
    this.base = target(gl, w, h, this.half)
    this.ds = []
    this.us = []
    let a = w, b = h
    for (let i = 0; i < 6; i++) {
      a = Math.max(2, a >> 1); b = Math.max(2, b >> 1)
      this.ds.push(target(gl, a, b, this.half))
      if (i < 5) this.us.push(target(gl, a, b, this.half))
    }
    return { ss, w, h }
  }

  /* ───── 한 프레임 ───── */
  frame(now: number) {
    const dtRaw = this.last ? now - this.last : 1 / 60
    this.last = now
    const dt = Math.min(0.1, Math.max(0, dtRaw))
    this.time += dt
    this.step()
    if (!this.ok || this.gl.isContextLost()) return
    this.adapt(dtRaw * 1000)
    this.render()
  }
  private step() {
    const t = this.time
    if (this.tw.length) {
      const live: Tween[] = []
      for (const w of this.tw) {
        if (t < w.t0) { live.push(w); continue }
        if (Number.isNaN(w.a)) w.a = this.s[w.k]
        const k = clamp((t - w.t0) / w.d)
        this.s[w.k] = lerp(w.a, w.b, w.e(k))
        // 뒤에 예약된 같은 값의 트윈이 시작됐으면 이 트윈은 끝
        const later = this.tw.some((o) => o !== w && o.k === w.k && o.t0 > w.t0 && t >= o.t0)
        if (k < 1 && !later) live.push(w)
      }
      this.tw = live
    }
    if (this.cues.length) {
      const due = this.cues.filter((c) => c.t <= t)
      if (due.length) { this.cues = this.cues.filter((c) => c.t > t); for (const c of due.sort((a, b) => a.t - b.t)) c.fn() }
    }
    for (const f of this.ticks) f(t)
    this.bl = this.bl.filter((b) => t < b.out + b.outDur)
    this.rp = this.rp.filter((r) => t - r.t0 < 1.25)
  }
  /** 프레임이 밀리면 화질을 낮추고, 배운 화질은 다음에 켤 때를 위해 적어 둔다 */
  private adapt(ms: number) {
    if (this.fixed || !this.gov.tick(this.time, ms)) return
    try { localStorage.setItem(QKEY, JSON.stringify(this.gov.learned)) } catch { /* 저장소를 못 쓰는 환경 */ }
  }

  private drawFace(yaw: number, pitch: number, roll: number, sx: number, tp: number, sy: number) {
    const gl = this.gl, p = this.P.face, T = this.T
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.faceT.fb)
    gl.viewport(0, 0, FT[0], FT[1])
    gl.enable(gl.DEPTH_TEST)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.useProgram(p.p)
    bindTex(gl, 0, T.feat, p.u('uFeat')); bindTex(gl, 1, T.shade, p.u('uShade')); bindTex(gl, 2, T.dots, p.u('uDots'))
    gl.uniform3f(p.u('uRot'), yaw, pitch, roll)
    gl.uniform2f(p.u('uExt'), EXT[0], EXT[1])
    gl.uniform3f(p.u('uMorph'), sx, tp, sy)
    gl.uniform1f(p.u('uT'), this.time % 3600); gl.uniform1f(p.u('uTwinkle'), 1); gl.uniform1f(p.u('uPersp'), this.s.persp)
    gl.bindVertexArray(this.faceVao)
    gl.drawElements(gl.TRIANGLES, this.nIdx, gl.UNSIGNED_SHORT, 0)
    gl.disable(gl.DEPTH_TEST)
    gl.bindVertexArray(null)
  }

  /** 그래픽 칩의 이름 */
  get gpu() { const gl = this.gl, x = gl?.getExtension('WEBGL_debug_renderer_info'); return x ? String(gl.getParameter(x.UNMASKED_RENDERER_WEBGL)).replace(/^ANGLE \((.*)\)$/, '$1').split(',').slice(0, 2).join(',').trim() : '' }
  /** 점검: 무거운 장면을 온전한 화질로 그려 한 장에 걸리는 시간(ms)을 잰다. 보이던 장면은 그대로 되돌린다 */
  bench(i: number): { name: string; ms: number } {
    const keep = { ...this.s }, fixed = this.fixed, one = new Uint8Array(4), gl = this.gl
    const paper = { ...STATE, px: 540, py: 800, pw: 400, ph: 560, glow: 0.95, beam: 0.9, beamDrop: 0.3, floor: 0.8, floorY: 1500, fx: 540, fy: 812, fs: 212, rev: 1, video: 1, bokeh: 1, dust: 1 }
    const [name, st] = [
      ['초상', { ...paper, branch: 0.6, wood: 1, lattice: 1 }],
      ['렌즈', { ...paper, amber: 0.9, scan: 1, past: 1, sy: 900, mag: 1, mr: 206, mx: 540, my: 760, mzoom: 2, mamb: 1.3 }],
      ['결과', { ...STATE, px: 540, py: 960, pw: 2, ph: 2, beam: 1.1, beamX: 540, beamDrop: 1, beamW: 0.25, pool: 1, pearl: 1, gather: 0.6, bx: 540, by: 742, bs: 226, rim: 0.95, bokeh: 1.3, dust: 1 }],
    ][i] as [string, Record<Key, number>]
    Object.assign(this.s, st); this.fixed = 1
    // 한 점을 읽어 와야 칩이 정말 다 그린 것이다
    const draw = () => { this.render(); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one) }
    draw(); draw()
    const t0 = performance.now()
    let n = 0
    do { draw(); n++ } while (n < 30 && performance.now() - t0 < 350)
    const ms = (performance.now() - t0) / n
    Object.assign(this.s, keep); this.fixed = fixed
    this.render()
    return { name, ms }
  }

  render() {
    const gl = this.gl, s = this.s, P = this.P, T = this.T, t = this.time, uT = t % 3600
    const { ss, w, h } = this.resize()
    // 카메라 이동·줌은 화면→논리 변환에 녹인다
    const z = 1 / s.zoom, k = z / ss
    const cx = W / 2 + s.camx, cy = H / 2 + s.camy
    const vx = cx - (w * k) / 2, vy = cy - (h * k) / 2
    const c2 = [2 / (w * k), 2 / (h * k), -1 - (2 * vx) / (w * k), -1 - (2 * vy) / (h * k)] as const

    gl.disable(gl.BLEND)
    const pic = !!this.photo || !!this.video
    if (s.ink > 0.001 || s.lat > 0.001 || s.mag > 0.001 || (!pic && s.amber > 0.001)) {
      this.drawFace(s.yaw, s.pitch, s.roll3, s.mSx, s.mTp, s.mSy)
      // 흐릴 때만 밉맵이 필요하다
      if (s.rev < 1 || s.fblur > 0 || (s.mag > 0.001 && s.mfoc > 0)) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.faceT.tex); gl.generateMipmap(gl.TEXTURE_2D) }
    }
    const v = this.video
    if (v && s.video > 0.001 && v.at >= 0 && v.at !== this.seenAt) {
      this.seenAt = v.at
      this.inkLive ??= this.engine.slot(true)
      this.paintVideo(this.inkLive)
    }

    /* 무대 */
    gl.bindVertexArray(null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.base!.fb)
    gl.viewport(0, 0, w, h)
    let p = P.set
    gl.useProgram(p.p)
    const f4 = (n: string, a: number, b: number, c: number, d: number) => gl.uniform4f(p.u(n), a, b, c, d)
    bindTex(gl, 0, T.noise, p.u('uNoise')); bindTex(gl, 1, T.fiber, p.u('uFiber')); bindTex(gl, 2, T.lattice, p.u('uLattice'))
    bindTex(gl, 3, T.branch, p.u('uBranch')); bindTex(gl, 4, this.faceT.tex, p.u('uFace')); 
    const I = v ? this.inkLive : this.ink
    // 초상이 있으면 흉상 대신 그 사람의 초상이 진주 가루로 선다
    const like = s.pearl > 0.001 && !v && !!this.photo && !!this.ink, yaw = like ? s.byaw * 0.5 : s.yaw
    bindTex(gl, 5, I?.t.tex ?? null, p.u('uInk')); bindTex(gl, 6, (this.inkPrev ?? I)?.t.tex ?? null, p.u('uInkB')); bindTex(gl, 7, T.stip, p.u('uStip'))
    f4('uView', vx, vy, k, h)
    gl.uniform1f(p.u('uT'), uT)
    gl.uniform2f(p.u('uExt'), EXT[0], EXT[1])
    f4('uPaper', s.px, s.py, s.pw, s.ph); f4('uPaperB', Math.min(s.pr, s.pw, s.ph), s.glow, s.wood, s.branch)
    f4('uRoom', s.room, s.floor, s.pool, s.floorY); f4('uBeam', s.beam, s.beamW, s.beamX, s.beamDrop)
    if (like) f4('uFaceA', s.bx, s.by, s.bs, 0); else f4('uFaceA', s.fx, s.fy, s.fs, s.ink)
    f4('uFaceB', s.rev, s.amber, s.lat, s.fblur)
    f4('uScan', s.scanY, s.scan, s.past, s.echoY)
    f4('uInkP', I ? s.video : 0, v ? 1 : s.swap, yaw, pic && I ? 1 : 0); f4('uRoi', ...ROI)
    f4('uRing', s.ring, s.ringR, s.tick, s.glass); f4('uAp', s.apOpen, s.ap, s.apRot, 0)
    f4('uMag', s.mx, s.my, s.mr, s.mag); f4('uMagB', s.mzoom, s.mamb, s.mfoc, 0)
    f4('uRoll', s.roll, s.silk, s.wind, s.wound); f4('uWeave', s.wv0, s.wv1, s.wv2, s.wv); gl.uniform3f(p.u('uWeaveW'), this.weave[0], this.weave[1], this.weave[2]); f4('uSpark', s.sx, s.sy, s.sk, s.spark); f4('uSwal', s.swallow, s.swx, s.swy, 0)
    f4('uMisc', s.lattice, s.flat, like ? s.pearl : 0, s.gather)
    const A = new Float32Array(40), B = new Float32Array(40)
    let n = 0
    for (const b of this.bl) {
      const q = (t - b.t0) / b.dur
      if (q <= 0 || n >= 10) continue
      const grow = 1 - (1 - clamp(q)) ** 2.6
      const out = t > b.out ? 1 - clamp((t - b.out) / b.outDur) : 1
      A.set([b.x, b.y, b.r, b.dens * out * out], n * 4); B.set([grow * (0.55 + 0.45 * out), b.seed, b.core, 0], n * 4)
      n++
    }
    gl.uniform4fv(p.u('uBlm'), A); gl.uniform4fv(p.u('uBlmB'), B); gl.uniform1i(p.u('uNB'), n)
    const La = new Float32Array(32), Lg = new Float32Array(8)
    for (let i = 0; i < 8; i++) { const q = s as unknown as Record<string, number>; La.set([q[`l${i}x`], q[`l${i}y`], q[`l${i}w`], q[`l${i}h`]], i * 4); Lg[i] = q[`l${i}g`] }
    gl.uniform4fv(p.u('uLamp'), La); gl.uniform4fv(p.u('uLampG'), Lg)
    const R = new Float32Array(16)
    this.rp.forEach((r, i) => { const q = (t - r.t0) / 1.25; R.set([r.x, r.y, ease.out(clamp(q)), r.s * (1 - clamp(q))], i * 4) })
    gl.uniform4fv(p.u('uRip'), R)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    /* 입자 */
    gl.enable(gl.BLEND)
    const ps = ss * s.zoom
    if (like) {
      p = P.mote
      gl.useProgram(p.p)
      bindTex(gl, 0, this.ink!.t.tex, p.u('uInk')); bindTex(gl, 1, T.noise, p.u('uNoise'))
      gl.uniform4f(p.u('uView2'), c2[0], c2[1], c2[2], c2[3]); f4('uRoi', ...ROI)
      f4('uB', s.bx, s.by, s.bs, ps * 1.12); f4('uC', yaw, s.bpitch * 0.4, s.gather, s.pearl); gl.uniform2f(p.u('uD'), s.rim, s.dof)
      gl.uniform3f(p.u('uTint'), this.tint[0], this.tint[1], this.tint[2]); gl.uniform1f(p.u('uT'), uT); gl.uniform1f(p.u('uBeamX'), s.beamX)
      gl.blendFunc(gl.ONE, gl.ONE)
      gl.drawArrays(gl.POINTS, 0, 210000)
    } else if (s.pearl > 0.001 && this.bustVao) {
      p = P.pearl
      gl.useProgram(p.p)
      bindTex(gl, 0, T.noise, p.u('uNoise'))
      gl.uniform4f(p.u('uView2'), c2[0], c2[1], c2[2], c2[3])
      f4('uB', s.bx, s.by, s.bs, ps * 1.12); f4('uC', s.byaw, s.bpitch, s.gather, s.pearl)
      gl.uniform3f(p.u('uTint'), this.tint[0], this.tint[1], this.tint[2])
      gl.uniform1f(p.u('uT'), uT); gl.uniform1f(p.u('uBeamX'), s.beamX)
      gl.bindVertexArray(this.bustVao)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      f4('uD', s.rim, s.foc, s.dof, 1)
      gl.drawArrays(gl.POINTS, 0, this.nBust)
      gl.blendFunc(gl.ONE, gl.ONE)
      f4('uD', s.rim, s.foc, s.dof, 0)
      gl.drawArrays(gl.POINTS, 0, this.nBust)
    }
    if (s.dust > 0.001 || s.bokeh > 0.001) {
      p = P.dust
      gl.useProgram(p.p)
      gl.blendFunc(gl.ONE, gl.ONE)
      gl.uniform4f(p.u('uView2'), c2[0], c2[1], c2[2], c2[3])
      f4('uBeam', s.beam, s.beamW, s.beamX, s.beamDrop); f4('uP', ps * 2, s.dust * (1 - s.swallow), s.bokeh, s.glow); f4('uPaper', s.px, s.py, s.pw, s.ph)
      gl.uniform1f(p.u('uT'), uT)
      gl.bindVertexArray(this.dustVao)
      gl.drawArrays(gl.POINTS, 0, this.nDust)
    }
    gl.disable(gl.BLEND)
    gl.bindVertexArray(null)

    /* 블룸 사슬 */
    p = P.down
    gl.useProgram(p.p)
    let src = this.base!
    for (const d of this.ds) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, d.fb); gl.viewport(0, 0, d.w, d.h)
      bindTex(gl, 0, src.tex, p.u('uTex')); gl.uniform2f(p.u('uPx'), 1 / src.w, 1 / src.h)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      src = d
    }
    p = P.up
    gl.useProgram(p.p)
    for (let i = 4; i >= 0; i--) {
      const u = this.us[i]
      gl.bindFramebuffer(gl.FRAMEBUFFER, u.fb); gl.viewport(0, 0, u.w, u.h)
      bindTex(gl, 0, src.tex, p.u('uTex')); bindTex(gl, 1, this.ds[i].tex, p.u('uAdd'))
      gl.uniform2f(p.u('uPx'), 1 / src.w, 1 / src.h); gl.uniform1f(p.u('uK'), 0.92)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      src = u
    }
    /* 마무리 */
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, w, h)
    p = P.final
    gl.useProgram(p.p)
    bindTex(gl, 0, this.base!.tex, p.u('uTex')); bindTex(gl, 1, src.tex, p.u('uBloom')); bindTex(gl, 2, this.ds[1].tex, p.u('uD1')); bindTex(gl, 3, this.us[3].tex, p.u('uD2')); bindTex(gl, 4, T.noise, p.u('uNoise'))
    f4('uF', s.expo, s.bloom / 3.4, s.blur, s.vig); f4('uG', s.grain, t % 97, w / h / (W / H) * 0.72, s.black)
    gl.uniform2f(p.u('uRes'), w, h)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
  /** 세 가닥의 비중(설문·체격·안면) */
  weave = [0.5, 0.3, 0.2]
  tint: [number, number, number] = [0.31, 0.56, 0.42]
  /** 체질의 빛깔. 석채처럼 가라앉힌다(원색 그대로 비추면 네온처럼 뜬다) */
  setTint(hex: string) {
    const n = parseInt(hex.slice(1), 16), c = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255], y = c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11
    this.tint = c.map((v, i) => (v * 0.62 + y * 0.38) * 0.82 + [0.9, 0.78, 0.6][i] * 0.18) as [number, number, number]
  }
}
