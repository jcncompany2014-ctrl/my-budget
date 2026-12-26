/**
 * 시안 스토리보드 공용 렌더 엔진 (Canvas 2D, 1080×1920)
 * 방향: 묵광 판독실 — B(한지 창·먹·낙관)를 뼈대로, A(빛기둥·스캔 평면·렌즈 판독), C(진주 입자·보케·물방울)를 섞는다.
 * 모든 장면은 render(t) 하나로 그려지며, 같은 t면 같은 그림이 나와야 한다(시드 고정).
 */
import { FaceLandmarker } from '@mediapipe/tasks-vision'
import demo from './data/neutralFace.json'
import mesh from './data/faceMesh.json'

export const W = 1080
export const H = 1920

/** 팔레트 */
export const C = {
  void: '#050607', // 먹흑 배경
  ink: '#0B0D0F', // 먹
  inkSoft: '#15181A', // 연먹 (면, 비활성)
  hanji: '#F1E6CF', // 등불 한지광
  hanjiDeep: '#C9B590', // 한지 가장자리
  hanjiShadow: '#A89D88', // 한지 그림자(보조 텍스트)
  amber: '#E8A64B', // 소듐 앰버(A): 빛기둥, 스캔, 측정값
  amberCore: '#FFD08A',
  celadon: '#9CC3B2', // 청자 계측선
  celadonDeep: '#3F6A5E',
  cinnabar: '#C8341F', // 주사 낙관
  pearl: '#F3EEE5', // 진주(C)
  gold: '#D2B98A', // 샴페인 금 헤어라인(C)
  ash: '#8C877C',
}

/** 체질 석채색 */
export const TYPE_COL = { taeeum: '#4F8F6A', soyang: '#C46A3E', soeum: '#5873B0', taeyang: '#E2CB8A' } as const

export const FONT = {
  serif: '"Noto Serif KR", serif', // 한자·대제목 (200/400/900)
  hahmlet: '"Hahmlet", serif', // 한글 제목 (300/700)
  sans: '"Pretendard Variable", sans-serif', // 본문·버튼
  mono: '"IBM Plex Mono", monospace', // 수치 (300/400)
  italic: '"Cormorant Garamond", serif', // 이탤릭 숫자 (300 italic)
}

export let ctx: CanvasRenderingContext2D
export function setCtx(c: CanvasRenderingContext2D) { ctx = c }

/* ───────── 수학·이징 ───────── */
export const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v))
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k
/** t가 [a,b] 구간에서 0→1 */
export const seg = (t: number, a: number, b: number) => clamp((t - a) / (b - a))
export const ease = {
  sine: (k: number) => 0.5 - Math.cos(Math.PI * k) / 2,
  out3: (k: number) => 1 - (1 - k) ** 3,
  in2: (k: number) => k * k,
  expo: (k: number) => (k >= 1 ? 1 : 1 - 2 ** (-10 * k)),
  p4out: (k: number) => 1 - (1 - k) ** 4,
  inOut3: (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2),
  ink: (k: number) => 1 - (1 - k) ** 2.4, // 확산형 감속
}
/** 시드 난수 */
export function rng(seed = 7) {
  let s = seed % 2147483647
  if (s <= 0) s += 2147483646
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646
}

/* ───────── 레이어·후처리 ───────── */
export function layer() {
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  return { c, x: c.getContext('2d')! }
}
const pool: HTMLCanvasElement[] = []
/** 재사용 레이어(프레임마다 생성 비용 절감). 사용 후 release 필수 아님 — 프레임 시작 시 resetPool */
export function tmp() {
  const c = pool.pop() ?? document.createElement('canvas')
  c.width = W
  c.height = H
  used.push(c)
  return { c, x: c.getContext('2d')! }
}
const used: HTMLCanvasElement[] = []
export function resetPool() { while (used.length) pool.push(used.pop()!) }

/** 가산 블룸 */
export function bloom(src: HTMLCanvasElement, radii: number[], alpha: number[]) {
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  radii.forEach((r, i) => {
    ctx.filter = `blur(${r}px)`
    ctx.globalAlpha = alpha[i]
    ctx.drawImage(src, 0, 0)
  })
  ctx.restore()
}
/** 흐림 상태로 그리기(랙 포커스) */
export function drawBlur(src: HTMLCanvasElement, blur: number, alpha = 1, op: GlobalCompositeOperation = 'source-over') {
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.globalCompositeOperation = op
  if (blur > 0.2) ctx.filter = `blur(${blur}px)`
  ctx.drawImage(src, 0, 0)
  ctx.restore()
}
let grainTex: ImageData | null = null
/** 필름 그레인 (고정 노이즈 텍스처를 프레임마다 오프셋) */
export function grain(amount = 12, frameSeed = 0) {
  if (!grainTex) {
    const r = rng(99)
    grainTex = new ImageData(512, 512)
    for (let i = 0; i < grainTex.data.length; i += 4) {
      const v = Math.floor(r() * 255)
      grainTex.data[i] = grainTex.data[i + 1] = grainTex.data[i + 2] = v
      grainTex.data[i + 3] = 255
    }
  }
  const g = document.createElement('canvas')
  g.width = 512
  g.height = 512
  g.getContext('2d')!.putImageData(grainTex, 0, 0)
  const ox = (frameSeed * 137) % 512
  const oy = (frameSeed * 311) % 512
  ctx.save()
  ctx.globalCompositeOperation = 'overlay'
  ctx.globalAlpha = amount / 100
  for (let y = -oy; y < H; y += 512) for (let x = -ox; x < W; x += 512) ctx.drawImage(g, x, y)
  ctx.restore()
}
export function vignette(strength = 0.6) {
  const g = ctx.createRadialGradient(W / 2, H * 0.45, H * 0.2, W / 2, H * 0.5, H * 0.78)
  g.addColorStop(0, 'rgba(0,0,0,0)')
  g.addColorStop(1, `rgba(0,0,0,${strength})`)
  ctx.fillStyle = g
  ctx.fillRect(0, 0, W, H)
}
/** 전체 암전 오버레이 (0=없음, 1=완전 검정) */
export function blackout(a: number) {
  if (a <= 0) return
  ctx.fillStyle = `rgba(5,6,7,${clamp(a)})`
  ctx.fillRect(0, 0, W, H)
}
export function clear(color = C.void) {
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.filter = 'none'
  ctx.fillStyle = color
  ctx.fillRect(0, 0, W, H)
}

/* ───────── 타이포 ───────── */
export interface TextOpt { align?: CanvasTextAlign; spacing?: number; alpha?: number; blur?: number; baseline?: CanvasTextBaseline }
export function text(s: string, x: number, y: number, font: string, color: string, o: TextOpt = {}) {
  ctx.save()
  ctx.font = font
  ctx.fillStyle = color
  ctx.textAlign = o.align ?? 'left'
  ctx.textBaseline = o.baseline ?? 'alphabetic'
  ctx.globalAlpha = o.alpha ?? 1
  if (o.spacing) ctx.letterSpacing = `${o.spacing}px`
  if (o.blur && o.blur > 0.2) ctx.filter = `blur(${o.blur}px)`
  ctx.fillText(s, x, y)
  ctx.restore()
}
/** 세로쓰기 */
export function vtext(s: string, x: number, y: number, size: number, font: string, color: string, gap = 1.15, o: TextOpt = {}) {
  ;[...s].forEach((ch, i) => text(ch, x, y + i * size * gap, `${size}px ${font}`, color, { ...o, align: 'center' }))
}
export function mono(s: string, x: number, y: number, color: string = C.ash, size = 22, align: CanvasTextAlign = 'left', alpha = 1) {
  text(s, x, y, `300 ${size}px ${FONT.mono}`, color, { align, spacing: size * 0.1, alpha })
}
export function hair(x0: number, y0: number, x1: number, y1: number, color: string, w = 1, alpha = 1) {
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.strokeStyle = color
  ctx.lineWidth = w
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  ctx.lineTo(x1, y1)
  ctx.stroke()
  ctx.restore()
}
/** 부분적으로 그려지는 선 (k: 0→1) */
export function drawLine(x0: number, y0: number, x1: number, y1: number, k: number, color: string, w = 1) {
  if (k <= 0) return
  hair(x0, y0, lerp(x0, x1, k), lerp(y0, y1, k), color, w)
}

/* ───────── 얼굴: 표준 3D 메시(깊이·법선) 기반 ─────────
 * MediaPipe canonical 메시(무표정·입 다문 상태)를 화면 격자에 래스터화해 깊이·법선을 얻고,
 * 천장 빛 + 앞 보조광 + 오목 그늘로 실제 입체 명암을 낸다. 모든 화법(먹·앰버·진주)이 같은 명암을 공유한다.
 * 눈·눈썹·입은 윤곽을 닫힌 도형으로 긋지 않고, 초상화처럼 붓선(윗눈꺼풀·입선·눈썹 결)으로만 짚는다. */
export type Pt = { x: number; y: number; s: number; edge: number; r: number }
export type P2 = { x: number; y: number }
/** G-버퍼(얼굴 bbox 격자, ss = 화소 배율) */
export interface FaceGB {
  x0: number; y0: number; w: number; h: number; ss: number
  z: Float32Array; nx: Float32Array; ny: Float32Array; nz: Float32Array
  /** 0 없음 · 1 피부 · 2 입술 · 3 흰자 · 4 홍채 · 5 동공 */
  id: Uint8Array
  /** 조명 밝기 0..1 */
  tone: Float32Array
  /** 오목함 0..1 (눈두덩·콧방울 고랑·입꼬리·턱입술 고랑) */
  cav: Float32Array
  /** 면이 옆으로 돌아가는 정도 0..1 (윤곽) */
  sil: Float32Array
  /** 가장자리 페이드 0..1 (메시 윗변 절단선은 풀어 준다) */
  mask: Float32Array
}
export interface FaceFeat {
  /** [오른눈, 왼눈] 안쪽→바깥쪽 */
  lidUp: P2[][]; lidLo: P2[][]; crease: P2[][]; browUp: P2[][]; browLo: P2[][]; eyePoly: P2[][]
  iris: { x: number; y: number; r: number }[]
  /** 입선(입꼬리→입꼬리), 윗입술·아랫입술 바깥 경계 */
  mouth: P2[]; lipUp: P2[]; lipLo: P2[]
  /** 턱선(귀 앞→턱끝→귀 앞) */
  jaw: P2[]
  nostril: { x: number; y: number; rx: number; ry: number; a: number }[]
}
export interface Face {
  /** 명암 점묘 입자(면 균일 분포, s = 실제 조명 밝기, edge = 붓선 가중) */
  pts: Pt[]
  /** 메시 결선 입자(판독 격자용) */
  wire: Pt[]
  lm: P2[]
  /** 랜드마크 깊이(px, + = 관람자 쪽) */
  lz: number[]
  sc: number
  cx: number; cy: number; rx: number; ry: number; top: number; chin: number
  feat: FaceFeat
  gb: FaceGB
}
export const FACE_IDX = {
  lidUp: [[133, 173, 157, 158, 159, 160, 161, 246, 33], [362, 398, 384, 385, 386, 387, 388, 466, 263]],
  lidLo: [[133, 155, 154, 153, 145, 144, 163, 7, 33], [362, 382, 381, 380, 374, 373, 390, 249, 263]],
  crease: [[243, 190, 56, 28, 27, 29, 30, 247, 130], [463, 414, 286, 258, 257, 259, 260, 467, 359]],
  browUp: [[107, 66, 105, 63, 70], [336, 296, 334, 293, 300]],
  browLo: [[55, 65, 52, 53, 46], [285, 295, 282, 283, 276]],
  mouth: [61, 191, 80, 81, 82, 13, 312, 311, 310, 415, 291],
  lipUp: [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291],
  lipLo: [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291],
  jaw: [234, 93, 132, 58, 172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397, 288, 361, 323, 454],
  oval: [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109],
}
/** 천장 빛(위·약간 왼쪽·앞)과 앞 보조광 */
const LIGHT = norm3(-0.46, -0.56, 0.69)
const FILL = norm3(0.55, -0.1, 0.83)
function norm3(x: number, y: number, z: number) { const n = Math.hypot(x, y, z); return [x / n, y / n, z / n] }
const smooth01 = (a: number, b: number, v: number) => { const k = clamp((v - a) / (b - a)); return k * k * (3 - 2 * k) }

const faceCache = new Map<string, Face>()
/** 무표정 표준 얼굴(MediaPipe canonical, 입 다문 상태) 478점. cx,cy=중심, width=얼굴 폭(px) */
export function face(cx: number, cy: number, width: number, perEdge = 8, seed = 7): Face {
  const key = [cx, cy, width, perEdge, seed].join(',')
  const hit = faceCache.get(key)
  if (hit) return hit
  const r = rng(seed)
  const raw = demo.lm.map(([x, y]) => ({ x: x * demo.w, y: y * demo.h }))
  const xs = raw.map((p) => p.x), ys = raw.map((p) => p.y)
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
  const sc = width / (maxX - minX)
  const ox = cx - ((minX + maxX) / 2) * sc
  const oy = cy - ((minY + maxY) / 2) * sc
  const lm = raw.map((p) => ({ x: 2 * cx - (p.x * sc + ox), y: p.y * sc + oy }))
  openEyes(lm)
  const lz = mesh.z.map((z) => z * demo.w * sc)
  const rx = width / 2
  const ry = ((maxY - minY) * sc) / 2
  const at = (ids: number[]) => ids.map((i) => ({ x: lm[i].x, y: lm[i].y }))
  const irisOf = (c: number, ring: number) => ({ x: lm[c].x, y: lm[c].y, r: Math.hypot(lm[ring].x - lm[c].x, lm[ring].y - lm[c].y) })
  const nos = (side: number) => {
    // 콧구멍: 콧방울 아래 끝(98/327)과 코밑(2) 사이, 코끝 쪽으로 약간 올라간 자리
    const a = lm[side ? 327 : 98], b = lm[2], tip = lm[1]
    const x = lerp(a.x, b.x, 0.46), y = lerp(a.y, b.y, 0.5) - Math.abs(b.y - tip.y) * 0.12
    const w = Math.abs(a.x - b.x)
    return { x, y, rx: w * 0.36, ry: w * 0.17, a: (side ? -1 : 1) * 0.32 }
  }
  const feat: FaceFeat = {
    lidUp: FACE_IDX.lidUp.map(at), lidLo: FACE_IDX.lidLo.map(at), crease: FACE_IDX.crease.map(at),
    browUp: FACE_IDX.browUp.map(at), browLo: FACE_IDX.browLo.map(at),
    eyePoly: [0, 1].map((k) => [...at(FACE_IDX.lidUp[k]), ...at(FACE_IDX.lidLo[k]).reverse()]),
    iris: [irisOf(468, 469), irisOf(473, 474)],
    mouth: at(FACE_IDX.mouth), lipUp: at(FACE_IDX.lipUp), lipLo: at(FACE_IDX.lipLo), jaw: at(FACE_IDX.jaw),
    nostril: [nos(0), nos(1)],
  }
  const f = { lm, lz, sc, cx, cy, rx, ry, top: lm[10].y, chin: lm[152].y, feat } as Face
  f.gb = faceGB(f, 1)
  // 메시 결선(판독 격자): 예전 화법과 같은 순서·난수
  const shadeOld = (x: number, y: number) => {
    const u = (x - cx) / rx, v = (y - cy) / ry
    return Math.sqrt(Math.max(0, 1 - u * u * 0.9 - v * v * 0.8))
  }
  const wire: Pt[] = []
  for (const e of FaceLandmarker.FACE_LANDMARKS_TESSELATION) {
    const a = lm[e.start], b = lm[e.end]
    for (let i = 0; i < perEdge; i++) {
      const t = r()
      const x = a.x + (b.x - a.x) * t + (r() - 0.5) * 1.2
      const y = a.y + (b.y - a.y) * t + (r() - 0.5) * 1.2
      wire.push({ x, y, s: shadeOld(x, y), edge: 0, r: r() })
    }
  }
  f.wire = wire
  f.pts = stipple(f, seed)
  faceCache.set(key, f)
  if (faceCache.size > 32) faceCache.delete(faceCache.keys().next().value!) // 프레임마다 크기가 바뀌는 오용에 대비한 상한
  return f
}

/**
 * 표준 메시는 눈꺼풀이 홍채의 40%를 덮어 졸린 인상이다. 실제 무표정처럼 윗눈꺼풀이 홍채 위 끝을 살짝,
 * 아랫눈꺼풀이 홍채 아래 끝에 닿도록 눈을 연다(눈꼬리·눈머리는 그대로 → 눈꼬리 각도 계측 불변).
 */
function openEyes(lm: P2[]) {
  const sides = [
    { c: 468, ring: [469, 470, 471, 472], o: 33, i: 133, up: [246, 161, 160, 159, 158, 157, 173], lo: [7, 163, 144, 145, 153, 154, 155], up2: [247, 30, 29, 27, 28, 56, 190], lo2: [25, 110, 24, 23, 22, 26, 112] },
    { c: 473, ring: [474, 475, 476, 477], o: 263, i: 362, up: [466, 388, 387, 386, 385, 384, 398], lo: [249, 390, 373, 374, 380, 381, 382], up2: [467, 260, 259, 257, 258, 286, 414], lo2: [255, 339, 254, 253, 252, 256, 341] },
  ]
  for (const S of sides) {
    const A = lm[S.o], B = lm[S.i], C0 = lm[S.c]
    const hw = Math.abs(A.x - B.x) / 2, mx = (A.x + B.x) / 2
    const rIris = Math.hypot(lm[S.ring[0]].x - C0.x, lm[S.ring[0]].y - C0.y) * 0.92
    for (const j of S.ring) { lm[j] = { x: C0.x + (lm[j].x - C0.x) * 0.92, y: C0.y + (lm[j].y - C0.y) * 0.92 } }
    const topNow = Math.min(...S.up.map((j) => lm[j].y)), botNow = Math.max(...S.lo.map((j) => lm[j].y))
    const dUp = Math.max(0, topNow - (C0.y - rIris * 0.86)), dLo = Math.max(0, C0.y + rIris * 0.98 - botNow)
    const bump = (x: number) => Math.max(0, 1 - ((x - mx) / hw) ** 2)
    for (const j of S.up) lm[j] = { x: lm[j].x, y: lm[j].y - dUp * bump(lm[j].x) }
    for (const j of S.lo) lm[j] = { x: lm[j].x, y: lm[j].y + dLo * bump(lm[j].x) }
    for (const j of S.up2) lm[j] = { x: lm[j].x, y: lm[j].y - dUp * 0.55 * bump(lm[j].x) }
    for (const j of S.lo2) lm[j] = { x: lm[j].x, y: lm[j].y + dLo * 0.45 * bump(lm[j].x) }
  }
}

/** 명암 점묘: 지터 격자로 면을 고르게 덮고(겹침 없음), 붓선 자리에는 가중 점을 더한다 */
function stipple(f: Face, seed: number): Pt[] {
  const r = rng(seed * 31 + 5)
  const G = f.gb
  const pts: Pt[] = []
  const sp = Math.max(2.2, (f.rx * 2) / 175) // 점 간격(px)
  for (let y = G.y0; y < G.y0 + G.h / G.ss; y += sp) {
    for (let x = G.x0; x < G.x0 + G.w / G.ss; x += sp) {
      const px = x + r() * sp, py = y + r() * sp
      const s = gbAt(G, px, py)
      if (s < 0) { r(); continue }
      const i = gbIdx(G, px, py)
      const m = G.mask[i]
      if (m < 0.04 || r() > m) continue
      pts.push({ x: px, y: py, s: G.tone[i], edge: 0, r: r() })
    }
  }
  // 붓선 자리: 윗눈꺼풀·입선·눈썹 결·홍채 (닫힌 윤곽이 아니라 초상화의 선)
  const along = (P: P2[], n: number, w: (t: number) => number, jit = 0.8) => {
    const S = smoothPath(P, 6)
    for (let i = 0; i < n; i++) {
      const t = r(), q = samplePath(S, t), e = w(t)
      if (e <= 0.02) continue
      const x = q.x + (r() - 0.5) * jit, y = q.y + (r() - 0.5) * jit
      pts.push({ x, y, s: Math.max(0, gbAt(G, x, y)), edge: e, r: r() })
    }
  }
  const F = f.feat
  for (let k = 0; k < 2; k++) {
    along(F.lidUp[k], 150, (t) => 0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, t * 1.15)))
    along(F.lidLo[k], 70, (t) => 0.45 * smooth01(0.35, 0.6, t) * (1 - smooth01(0.88, 1, t)))
    along(F.crease[k], 50, (t) => 0.22 * Math.sin(Math.PI * t))
    // 눈썹: 결 방향으로 흩뿌린 털
    const up = smoothPath(F.browUp[k], 6), lo = smoothPath(F.browLo[k], 6)
    for (let i = 0; i < 170; i++) {
      const u = r() ** 0.85, a = samplePath(lo, u), b = samplePath(up, u), v = 0.15 + r() * 0.7
      const x = lerp(a.x, b.x, v), y = lerp(a.y, b.y, v)
      pts.push({ x, y, s: Math.max(0, gbAt(G, x, y)), edge: 0.75 * (1 - 0.55 * u), r: r() })
    }
    // 홍채: 눈꺼풀 사이로 보이는 원판(윤곽선 아님)
    const I = F.iris[k]
    for (let i = 0; i < 90; i++) {
      const a = r() * 6.283, d = Math.sqrt(r()) * I.r
      const x = I.x + Math.cos(a) * d, y = I.y + Math.sin(a) * d
      if (!inPoly(F.eyePoly[k], x, y)) continue
      pts.push({ x, y, s: Math.max(0, gbAt(G, x, y)), edge: 0.6 + 0.4 * (d / I.r < 0.45 ? 1 : 0), r: r() })
    }
  }
  along(F.mouth, 200, (t) => 0.5 + 0.35 * Math.sin(Math.PI * t) + (t < 0.05 || t > 0.95 ? 0.2 : 0))
  return pts
}

export function inPoly(P: P2[], x: number, y: number) {
  let c = false
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    if ((P[i].y > y) !== (P[j].y > y) && x < ((P[j].x - P[i].x) * (y - P[i].y)) / (P[j].y - P[i].y) + P[i].x) c = !c
  }
  return c
}
const gbIdx = (G: FaceGB, x: number, y: number) => Math.floor((y - G.y0) * G.ss) * G.w + Math.floor((x - G.x0) * G.ss)
/** 해당 화면 좌표의 조명 밝기(얼굴 밖이면 -1) */
export function gbAt(G: FaceGB, x: number, y: number) {
  const gx = Math.floor((x - G.x0) * G.ss), gy = Math.floor((y - G.y0) * G.ss)
  if (gx < 0 || gy < 0 || gx >= G.w || gy >= G.h) return -1
  const i = gy * G.w + gx
  return G.id[i] ? G.tone[i] : -1
}

/** Catmull-Rom 보간 폴리라인 */
export function smoothPath(P: P2[], n = 6): P2[] {
  if (P.length < 3) return P.slice()
  const out: P2[] = []
  for (let i = 0; i < P.length - 1; i++) {
    const p0 = P[Math.max(0, i - 1)], p1 = P[i], p2 = P[i + 1], p3 = P[Math.min(P.length - 1, i + 2)]
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t
      out.push({
        x: 0.5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y: 0.5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      })
    }
  }
  out.push(P[P.length - 1])
  return out
}
/** 폴리라인 위 길이 비율 t(0..1)의 점 */
export function samplePath(P: P2[], t: number): P2 {
  let L = 0
  for (let i = 1; i < P.length; i++) L += Math.hypot(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y)
  let d = clamp(t) * L
  for (let i = 1; i < P.length; i++) {
    const s = Math.hypot(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y)
    if (d <= s || i === P.length - 1) { const k = s ? clamp(d / s) : 0; return { x: lerp(P[i - 1].x, P[i].x, k), y: lerp(P[i - 1].y, P[i].y, k) } }
    d -= s
  }
  return P[P.length - 1]
}
/** 붓선: 폴리라인을 따라 폭 prof(t)px로 칠한 면(끝이 가늘어지는 선) */
export function brush(x: CanvasRenderingContext2D, P0: P2[], prof: (t: number) => number, color: string, alpha = 1, n = 6) {
  const P = smoothPath(P0, n)
  if (P.length < 2) return
  const cum = [0]
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y))
  const T = cum[cum.length - 1] || 1
  const Lf: P2[] = [], Rt: P2[] = []
  for (let i = 0; i < P.length; i++) {
    const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)]
    let tx = b.x - a.x, ty = b.y - a.y
    const l = Math.hypot(tx, ty) || 1
    tx /= l; ty /= l
    const w = Math.max(0, prof(cum[i] / T)) / 2
    Lf.push({ x: P[i].x - ty * w, y: P[i].y + tx * w })
    Rt.push({ x: P[i].x + ty * w, y: P[i].y - tx * w })
  }
  x.save()
  x.globalAlpha *= alpha
  x.fillStyle = color
  x.beginPath()
  x.moveTo(Lf[0].x, Lf[0].y)
  for (const p of Lf) x.lineTo(p.x, p.y)
  for (let i = Rt.length - 1; i >= 0; i--) x.lineTo(Rt[i].x, Rt[i].y)
  x.closePath()
  x.fill()
  x.restore()
}

const gbCache = new WeakMap<Face, Map<number, FaceGB>>()
/** 얼굴 메시를 격자에 래스터화(깊이 시험) → 깊이·법선·명암·오목·윤곽·페이드 */
export function faceGB(f: Face, ss = 1): FaceGB {
  let m = gbCache.get(f)
  if (!m) { m = new Map(); gbCache.set(f, m) }
  const hit = m.get(ss)
  if (hit) return hit
  const { lm, lz } = f
  const pad = 8
  const xs = lm.map((p) => p.x), ys = lm.map((p) => p.y)
  const x0 = Math.floor(Math.min(...xs)) - pad, y0 = Math.floor(Math.min(...ys)) - pad
  const w = Math.ceil((Math.max(...xs) - x0 + pad) * ss), h = Math.ceil((Math.max(...ys) - y0 + pad) * ss)
  const N = w * h
  const z = new Float32Array(N).fill(-1e9), nx = new Float32Array(N), ny = new Float32Array(N), nz = new Float32Array(N)
  const id = new Uint8Array(N)
  const P = lm.map((p, i) => ({ x: (p.x - x0) * ss, y: (p.y - y0) * ss, z: lz[i] * ss }))
  // 꼭짓점 법선(면적 가중, 관람자 쪽으로 정렬)
  const vn = new Float32Array(P.length * 3)
  for (const [a, b, c] of mesh.tri) {
    const A = P[a], B = P[b], Cc = P[c]
    const ux = B.x - A.x, uy = B.y - A.y, uz = B.z - A.z, wx = Cc.x - A.x, wy = Cc.y - A.y, wz = Cc.z - A.z
    let qx = uy * wz - uz * wy, qy = uz * wx - ux * wz, qz = ux * wy - uy * wx
    if (qz < 0) { qx = -qx; qy = -qy; qz = -qz }
    for (const i of [a, b, c]) { vn[i * 3] += qx; vn[i * 3 + 1] += qy; vn[i * 3 + 2] += qz }
  }
  for (let i = 0; i < P.length; i++) {
    const l = Math.hypot(vn[i * 3], vn[i * 3 + 1], vn[i * 3 + 2]) || 1
    vn[i * 3] /= l; vn[i * 3 + 1] /= l; vn[i * 3 + 2] /= l
  }
  for (const [a, b, c] of mesh.tri) {
    const A = P[a], B = P[b], Cc = P[c]
    const area = (B.x - A.x) * (Cc.y - A.y) - (B.y - A.y) * (Cc.x - A.x)
    if (Math.abs(area) < 1e-6) continue
    const minX = Math.max(0, Math.floor(Math.min(A.x, B.x, Cc.x))), maxX = Math.min(w - 1, Math.ceil(Math.max(A.x, B.x, Cc.x)))
    const minY = Math.max(0, Math.floor(Math.min(A.y, B.y, Cc.y))), maxY = Math.min(h - 1, Math.ceil(Math.max(A.y, B.y, Cc.y)))
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const X = px + 0.5, Y = py + 0.5
        const w0 = ((B.x - X) * (Cc.y - Y) - (B.y - Y) * (Cc.x - X)) / area
        const w1 = ((Cc.x - X) * (A.y - Y) - (Cc.y - Y) * (A.x - X)) / area
        const w2 = 1 - w0 - w1
        if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue
        const zz = w0 * A.z + w1 * B.z + w2 * Cc.z
        const i = py * w + px
        if (zz <= z[i]) continue
        z[i] = zz
        let qx = w0 * vn[a * 3] + w1 * vn[b * 3] + w2 * vn[c * 3]
        let qy = w0 * vn[a * 3 + 1] + w1 * vn[b * 3 + 1] + w2 * vn[c * 3 + 1]
        let qz = w0 * vn[a * 3 + 2] + w1 * vn[b * 3 + 2] + w2 * vn[c * 3 + 2]
        const l = Math.hypot(qx, qy, qz) || 1
        qx /= l; qy /= l; qz /= l
        nx[i] = qx; ny[i] = qy; nz[i] = qz
        id[i] = 1
      }
    }
  }
  // 입술·눈(안구)
  const toG = (p: P2) => ({ x: (p.x - x0) * ss, y: (p.y - y0) * ss })
  const lipPoly = [...f.feat.lipUp, ...f.feat.lipLo.slice(1, -1).reverse()].map(toG)
  const fill = (poly: P2[], fn: (i: number, X: number, Y: number) => void) => {
    const bx0 = Math.max(0, Math.floor(Math.min(...poly.map((p) => p.x)))), bx1 = Math.min(w - 1, Math.ceil(Math.max(...poly.map((p) => p.x))))
    const by0 = Math.max(0, Math.floor(Math.min(...poly.map((p) => p.y)))), by1 = Math.min(h - 1, Math.ceil(Math.max(...poly.map((p) => p.y))))
    for (let py = by0; py <= by1; py++) for (let px = bx0; px <= bx1; px++) if (inPoly(poly, px + 0.5, py + 0.5)) fn(py * w + px, px + 0.5, py + 0.5)
  }
  fill(lipPoly, (i) => { if (id[i]) id[i] = 2 })
  for (let k = 0; k < 2; k++) {
    const poly = f.feat.eyePoly[k].map(toG)
    const I = f.feat.iris[k]
    const ic = toG(I), ir = I.r * ss
    const ids = k ? [263, 249, 390, 373, 374, 380, 381, 382, 362, 466, 388, 387, 386, 385, 384, 398] : [33, 7, 163, 144, 145, 153, 154, 155, 133, 246, 161, 160, 159, 158, 157, 173]
    const lidZ = ids.reduce((s, j) => s + P[j].z, 0) / ids.length
    const hw = Math.abs(P[ids[0]].x - P[ids[8]].x) / 2
    const R = hw * 1.15
    fill(poly, (i, X, Y) => {
      const dx = X - ic.x, dy = Y - ic.y, d = Math.hypot(dx, dy)
      const q = clamp(1 - (dx * dx + dy * dy) / (R * R), 0.05, 1)
      nx[i] = dx / R; ny[i] = dy / R; nz[i] = Math.sqrt(q)
      const l = Math.hypot(nx[i], ny[i], nz[i]); nx[i] /= l; ny[i] /= l; nz[i] /= l
      z[i] = lidZ - 1.2 * ss + Math.sqrt(q) * hw * 0.25
      id[i] = d < ir * 0.4 ? 5 : d < ir ? 4 : 3
    })
  }
  // 오목함: 깊이를 두 반경으로 흐려 자기 깊이와 비교
  const boxBlur = (src: Float32Array, valid: Uint8Array, rad: number) => {
    const tmpA = new Float32Array(N), tmpC = new Float32Array(N), out = new Float32Array(N), cnt = new Float32Array(N)
    for (let y = 0; y < h; y++) {
      let s = 0, c = 0
      for (let x = -rad; x < w; x++) {
        const xa = x + rad, xr = x - rad - 1
        if (xa < w && valid[y * w + xa]) { s += src[y * w + xa]; c++ }
        if (xr >= 0 && valid[y * w + xr]) { s -= src[y * w + xr]; c-- }
        if (x >= 0) { tmpA[y * w + x] = s; tmpC[y * w + x] = c }
      }
    }
    for (let x = 0; x < w; x++) {
      let s = 0, c = 0
      for (let y = -rad; y < h; y++) {
        const ya = y + rad, yr = y - rad - 1
        if (ya < h) { s += tmpA[ya * w + x]; c += tmpC[ya * w + x] }
        if (yr >= 0) { s -= tmpA[yr * w + x]; c -= tmpC[yr * w + x] }
        if (y >= 0) { out[y * w + x] = s; cnt[y * w + x] = c }
      }
    }
    for (let i = 0; i < N; i++) out[i] = cnt[i] > 0 ? out[i] / cnt[i] : src[i]
    return out
  }
  const valid = new Uint8Array(N)
  for (let i = 0; i < N; i++) valid[i] = id[i] ? 1 : 0
  const fw = f.rx * 2 * ss
  // 삼각형 면 경계의 꺾임이 '핏줄'처럼 보이지 않게, 먼저 깊이를 작은 반경으로 매끈하게 한 뒤 큰 반경과 비교한다
  const zs = boxBlur(z, valid, Math.max(2, Math.round(fw * 0.012)))
  const zM = boxBlur(z, valid, Math.max(3, Math.round(fw * 0.024)))
  const zL = boxBlur(z, valid, Math.max(4, Math.round(fw * 0.045)))
  // 메시 가장자리 근처(창 안의 유효 화소 비율이 낮은 곳)는 가짜 오목함이 생기므로 줄인다
  const vf = new Float32Array(N)
  for (let i = 0; i < N; i++) vf[i] = valid[i]
  const all = new Uint8Array(N).fill(1)
  const vb = boxBlur(vf, all, Math.max(4, Math.round(fw * 0.045)))
  const vw = boxBlur(vf, all, Math.max(6, Math.round(fw * 0.15)))
  const cav = new Float32Array(N), tone = new Float32Array(N), sil = new Float32Array(N), mask = new Float32Array(N)
  const mouthY = (lm[14].y - y0) * ss, chinY = (lm[152].y - y0) * ss
  for (let i = 0; i < N; i++) {
    if (!id[i]) continue
    const Y = Math.floor(i / w)
    const edgeK = smooth01(0.7, 0.98, vb[i])
    const c1 = clamp((zL[i] - zs[i]) / (fw * 0.02)) * edgeK, c2 = clamp((zM[i] - zs[i]) / (fw * 0.008)) * edgeK
    const ridge = clamp((zs[i] - zL[i]) / (fw * 0.03))
    cav[i] = clamp(c1 * 0.55 + c2 * 0.6)
    const lam = nx[i] * LIGHT[0] + ny[i] * LIGHT[1] + nz[i] * LIGHT[2]
    const fl = Math.max(0, nx[i] * FILL[0] + ny[i] * FILL[1] + nz[i] * FILL[2])
    let t = 0.08 + 0.74 * clamp((lam + 0.15) / 1.15) ** 1.15 + 0.16 * fl
    t *= 1 - 0.42 * c1 - 0.3 * c2
    t += 0.05 * ridge
    const kind = id[i]
    if (kind === 2) t *= 0.88
    else if (kind === 3) t = 0.5 + 0.35 * t
    else if (kind === 4) t = 0.12 + 0.12 * t
    else if (kind === 5) t = 0.03
    tone[i] = clamp(t)
    sil[i] = kind >= 3 ? 0 : smooth01(0.62, 0.18, nz[i])
    // 메시 윗변(이마)·귀 쪽 옆변은 절단선이라 종이/어둠으로 풀어 준다. 턱·볼 아래 윤곽은 진짜 실루엣이라 둔다
    const fade = smooth01(0.52, 0.985, vw[i]), aa = smooth01(0.42, 0.62, vw[i])
    mask[i] = lerp(fade, Math.max(fade, aa), smooth01(mouthY, chinY, Y))
  }
  const G: FaceGB = { x0, y0, w, h, ss, z, nx, ny, nz, id, tone, cav, sil, mask }
  m.set(ss, G)
  return G
}

export interface InkOpt {
  /** 먹 농도 배율 */
  ink?: number
  /** 붓선(눈·눈썹·입) 농도 배율 */
  line?: number
  /** 명암(담묵) 농도 배율 */
  wash?: number
  /** 먹색 'r,g,b' */
  rgb?: string
  /** 화소 배율(확대경용) */
  ss?: number
}
const washCache = new Map<string, { c: HTMLCanvasElement; x: number; y: number; w: number; h: number }>()
/**
 * 수묵 초상: 담묵 명암(실제 입체) + 초상화 붓선(윗눈꺼풀·쌍꺼풀 선·눈썹 결·입선·콧구멍·턱선).
 * 반환 캔버스는 얼굴 bbox 크기 — drawImage(c, x, y, w, h). 투명 바탕(한지 위 multiply 권장).
 */
export function faceInk(f: Face, o: InkOpt = {}) {
  const ss = o.ss ?? 1
  const key = [f.cx, f.cy, f.rx, o.ink ?? 1, o.line ?? 1, o.wash ?? 1, o.rgb ?? '', ss].join('|')
  const hit = washCache.get(key)
  if (hit) return hit
  const G = faceGB(f, ss)
  const c = document.createElement('canvas')
  c.width = G.w; c.height = G.h
  const x = c.getContext('2d')!
  const img = x.createImageData(G.w, G.h)
  const [ir, ig, ib] = (o.rgb ?? '14,13,12').split(',').map(Number)
  const K = o.ink ?? 1, KW = (o.wash ?? 1) * K
  const fr = rng(41)
  for (let i = 0; i < G.w * G.h; i++) {
    const kind = G.id[i]
    if (!kind) continue
    const t = G.tone[i]
    let a = KW * 0.95 * clamp((0.64 - t) / 0.58) ** 1.3 + KW * 0.1 * G.cav[i] ** 1.5 + KW * 0.06 * G.sil[i] ** 2
    if (kind === 3) a = KW * (0.05 + 0.3 * (1 - t))
    else if (kind === 4) a = K * 0.8
    else if (kind === 5) a = K * 0.95
    a *= G.mask[i] * (0.9 + 0.2 * fr())
    img.data[i * 4] = ir; img.data[i * 4 + 1] = ig; img.data[i * 4 + 2] = ib; img.data[i * 4 + 3] = Math.round(clamp(a) * 255)
  }
  x.putImageData(img, 0, 0)
  // 담묵이 한 번 번지도록
  const soft = document.createElement('canvas')
  soft.width = G.w; soft.height = G.h
  const sx = soft.getContext('2d')!
  sx.filter = `blur(${1.2 * ss}px)`
  sx.drawImage(c, 0, 0)
  x.clearRect(0, 0, G.w, G.h)
  x.globalAlpha = 0.65; x.drawImage(soft, 0, 0); x.globalAlpha = 0.35; x.drawImage(c, 0, 0); x.globalAlpha = 1
  // 붓선
  x.save()
  x.scale(ss, ss)
  x.translate(-G.x0, -G.y0)
  inkLines(x, f, (o.line ?? 1) * K, `rgb(${ir},${ig},${ib})`)
  x.restore()
  const out = { c, x: G.x0, y: G.y0, w: G.w / ss, h: G.h / ss }
  washCache.set(key, out)
  if (washCache.size > 32) washCache.delete(washCache.keys().next().value!)
  return out
}
/** 초상화 붓선 (얼굴 좌표계에 그린다) */
export function inkLines(x: CanvasRenderingContext2D, f: Face, k = 1, color = 'rgb(14,13,12)') {
  const F = f.feat, u = f.rx / 280 // 폭 280 기준 배율
  const r = rng(77)
  for (let s = 0; s < 2; s++) {
    // 홍채(윗눈꺼풀에 위가 가려진 원판) + 눈동자 + 빛점
    const I = F.iris[s]
    x.save()
    x.beginPath(); F.eyePoly[s].forEach((p, j) => (j ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y))); x.closePath(); x.clip()
    const g = x.createRadialGradient(I.x, I.y, I.r * 0.2, I.x, I.y, I.r)
    g.addColorStop(0, `rgba(10,9,8,${0.95 * k})`); g.addColorStop(0.42, `rgba(20,18,16,${0.85 * k})`); g.addColorStop(0.8, `rgba(34,30,26,${0.72 * k})`); g.addColorStop(1, `rgba(10,9,8,${0.9 * k})`)
    x.fillStyle = g; x.beginPath(); x.arc(I.x, I.y, I.r, 0, 6.283); x.fill()
    // 윗눈꺼풀 그늘
    const up = smoothPath(F.lidUp[s], 6)
    x.strokeStyle = `rgba(14,13,12,${0.22 * k})`; x.lineWidth = 5 * u; x.beginPath(); up.forEach((p, j) => (j ? x.lineTo(p.x, p.y + 2.5 * u) : x.moveTo(p.x, p.y + 2.5 * u))); x.stroke()
    x.restore()
    x.fillStyle = `rgba(246,236,214,${0.9 * Math.min(1, k)})`
    x.beginPath(); x.arc(I.x - I.r * 0.32, I.y - I.r * 0.3, Math.max(1.2, I.r * 0.13), 0, 6.283); x.fill()
    // 윗눈꺼풀: 안쪽은 가늘게, 바깥 2/3에서 가장 굵고, 눈꼬리에서 살짝 빠진다
    brush(x, F.lidUp[s], (t) => u * (0.8 + 2.6 * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.95)) ** 0.8) * (t > 0.92 ? 1 - (t - 0.92) / 0.1 : 1), color, 0.88 * k)
    // 아랫눈꺼풀: 바깥 절반만, 아주 옅게
    brush(x, F.lidLo[s], (t) => u * 1.3 * smooth01(0.3, 0.6, t) * (1 - smooth01(0.85, 1, t)), color, 0.4 * k)
    // 쌍꺼풀 선
    brush(x, F.crease[s], (t) => u * 1.1 * Math.sin(Math.PI * clamp((t - 0.12) / 0.8)), color, 0.28 * k)
    // 눈썹: 아래 담묵 + 결 따라 털
    const bu = smoothPath(F.browUp[s], 6), bl = smoothPath(F.browLo[s], 6)
    x.save(); x.globalAlpha = 0.16 * k; x.fillStyle = color; x.filter = `blur(${2 * u}px)`
    x.beginPath(); bu.forEach((p, j) => (j ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y))); for (let j = bl.length - 1; j >= 0; j--) x.lineTo(bl[j].x, bl[j].y); x.closePath(); x.fill(); x.restore()
    for (let i = 0; i < 130; i++) {
      const uu = r() ** 0.9, a = samplePath(bl, uu), b = samplePath(bu, uu), v = 0.1 + r() * 0.75
      const px = lerp(a.x, b.x, v), py = lerp(a.y, b.y, v)
      const a2 = samplePath(bl, Math.min(1, uu + 0.02)), b2 = samplePath(bu, Math.min(1, uu + 0.02))
      let tx = lerp(a2.x, b2.x, v) - px, ty = lerp(a2.y, b2.y, v) - py
      const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl
      // 머리 쪽(안쪽)은 위로 솟고, 꼬리로 갈수록 눈썹 결을 따라 눕는다
      const rot = lerp(1.15, 0.12, smooth01(0, 0.4, uu)) + (r() - 0.5) * 0.25
      const c1 = Math.cos(rot), s1 = Math.sin(rot)
      let dx = tx * c1 - ty * s1, dy = tx * s1 + ty * c1
      if (dy > 0) { dx = tx * c1 + ty * s1; dy = -tx * s1 + ty * c1 }
      const bh = Math.hypot(b.x - a.x, b.y - a.y)
      const len = bh * (0.9 - 0.35 * uu) * (0.7 + r() * 0.5)
      x.strokeStyle = color
      x.globalAlpha = (0.32 + 0.4 * r()) * (1 - 0.5 * uu) * k
      x.lineWidth = u * (0.7 + r() * 0.6)
      x.beginPath(); x.moveTo(px - dx * len * 0.5, py - dy * len * 0.5)
      x.quadraticCurveTo(px + dx * len * 0.1 - dy * len * 0.08, py + dy * len * 0.1 + dx * len * 0.08, px + dx * len * 0.5, py + dy * len * 0.5)
      x.stroke()
    }
    x.globalAlpha = 1
    // 콧구멍
    const N = F.nostril[s]
    x.save(); x.filter = `blur(${1.6 * u}px)`; x.fillStyle = color; x.globalAlpha = 0.34 * k
    x.beginPath(); x.ellipse(N.x, N.y, N.rx * 0.85, N.ry * 0.9, N.a, 0, 6.283); x.fill(); x.restore()
  }
  // 입선: 가운데가 살짝 굵고 입꼬리에 먹이 맺힌다
  brush(x, F.mouth, (t) => u * (1.2 + 1.5 * Math.sin(Math.PI * t) ** 0.6), color, 0.78 * k)
  for (const p of [F.mouth[0], F.mouth[F.mouth.length - 1]]) {
    x.save(); x.globalAlpha = 0.35 * k; x.fillStyle = color; x.filter = `blur(${1.2 * u}px)`
    x.beginPath(); x.arc(p.x, p.y, 2.2 * u, 0, 6.283); x.fill(); x.restore()
  }
  // 윗입술 경계 · 아랫입술 아래 그늘은 옅게
  brush(x, F.lipUp, (t) => u * 0.9 * Math.sin(Math.PI * t), color, 0.2 * k)
  brush(x, F.lipLo.slice(2, -2), (t) => u * 1.4 * Math.sin(Math.PI * t), color, 0.12 * k)
  // 턱선: 귀 앞에서 턱끝까지 끊어지듯(가운데는 비운다)
  const jaw = F.jaw
  const half = Math.floor(jaw.length / 2)
  brush(x, jaw.slice(3, half - 1), (t) => u * 1.5 * Math.sin(Math.PI * t) ** 0.7, color, 0.26 * k)
  brush(x, jaw.slice(half + 2, jaw.length - 3), (t) => u * 1.5 * Math.sin(Math.PI * t) ** 0.7, color, 0.26 * k)
}

/** 체형 형상 변형: sx 폭, taper(+면 위가 넓고 턱이 좁음), sy 길이 */
export type Morph = { sx: number; taper: number; sy: number }
/** 얼굴 bbox 캔버스를 띠로 나눠 형상 변형해 그린다(가로 폭이 높이에 따라 달라지는 변형) */
export function drawMorphed(src: { c: HTMLCanvasElement; x: number; y: number; w: number; h: number }, f: Face, m: Morph, alpha = 1, op: GlobalCompositeOperation = 'source-over', target: CanvasRenderingContext2D = ctx) {
  // 띠를 불투명하게 한 장에 먼저 이어 붙인 뒤(겹침 줄무늬 방지) 한 번에 알파·합성한다
  // 화면 한 줄(1px)마다 원본의 대응 줄을 가져온다 — 겹침·틈 없이(반투명 먹이 두 번 겹쳐 줄무늬가 생기지 않게)
  const T = tmp()
  const sh = src.c.height / src.h
  const yTop = Math.floor(f.cy + (src.y - f.cy) * m.sy), yBot = Math.ceil(f.cy + (src.y + src.h - f.cy) * m.sy)
  for (let dy = yTop; dy < yBot; dy++) {
    const sy = f.cy + (dy + 0.5 - f.cy) / m.sy // 원본 화면 y
    const row = (sy - src.y) * sh
    if (row < 0 || row >= src.c.height) continue
    const v = (sy - f.cy) / f.ry
    const kx = m.sx - m.taper * v
    const dx0 = f.cx + (src.x - f.cx) * kx
    T.x.drawImage(src.c, 0, Math.floor(row), src.c.width, 1, dx0, dy, src.w * kx, 1)
  }
  target.save()
  target.globalAlpha = alpha
  target.globalCompositeOperation = op
  target.drawImage(T.c, 0, 0)
  target.restore()
}

export type FaceStyle = 'amber' | 'ink' | 'pearl'
export interface FaceOpt {
  alpha?: number
  /** 스캔 평면 y: 위쪽은 밝게(판독 완료), 아래는 어둡게 */
  scanY?: number
  /** 체질 림 컬러(pearl) */
  rim?: string
  /** 보케 초점면 y (pearl) */
  focusY?: number
  /** 0→1: 입자가 흩어진 상태에서 얼굴로 모이는 정도 */
  gather?: number
  /** 흩어질 때의 기준점 (기본: 화면 아래 바닥) */
  from?: 'floor' | 'cloud' | 'drop'
  glow?: number
  /** amber: 메시 결선(판독 격자) 농도 0..1 */
  wire?: number
}
/** 빛 입자 화법의 밝기: 조명 밝기를 펴고, 홍채는 빈 구멍이 아니라 가장자리 고리와 빛점이 있는 눈으로 */
function eyeLit(f: Face, p: Pt) {
  let sv = clamp((p.s - 0.18) / 0.72)
  for (const I of f.feat.iris) {
    const d = Math.hypot(p.x - I.x, p.y - I.y) / I.r
    if (d > 1.05) continue
    const ring = Math.exp(-(((d - 0.9) / 0.1) ** 2)) * 0.55
    const glint = Math.exp(-(((p.x - (I.x - I.r * 0.32)) ** 2 + (p.y - (I.y - I.r * 0.3)) ** 2) / (I.r * I.r * 0.03)))
    sv = Math.max(d < 0.4 ? 0.06 : 0.28 - 0.1 * d, ring, glint)
  }
  return sv
}
/** 얼굴 렌더 (스타일별). ink = 수묵 초상, amber = 빛 입자 부조 + 판독 격자, pearl = 진주 입자 부조 */
export function drawFace(f: Face, style: FaceStyle, o: FaceOpt = {}) {
  const g = o.gather ?? 1
  const alpha = o.alpha ?? 1
  if (style === 'ink' && g >= 1) {
    const w = faceInk(f)
    ctx.save(); ctx.globalAlpha = alpha; ctx.drawImage(w.c, w.x, w.y, w.w, w.h); ctx.restore()
    return
  }
  const L = tmp()
  const B = tmp()
  const place = (p: Pt) => {
    if (g >= 1) return [p.x, p.y, 1]
    const d = clamp((g - p.r * 0.45) / 0.55)
    if (d <= 0) return null
    const k = ease.ink(d)
    let sx: number, sy: number
    if (o.from === 'drop') { const a = p.r * 6.283 * 7; sx = f.cx + Math.cos(a) * (40 + p.r * 520); sy = f.cy + 260 + Math.sin(a) * 90 }
    else if (o.from === 'cloud') { const a = p.r * 6.283 * 13; sx = f.cx + Math.cos(a) * (300 + p.r * 500); sy = f.cy + Math.sin(a * 1.3) * (420 + p.r * 300) }
    else { sx = f.cx + (p.r - 0.5) * 900; sy = f.chin + 420 + p.r * 120 }
    return [lerp(sx, p.x, k), lerp(sy, p.y, k), d]
  }
  if (style === 'amber') {
    const wire = o.wire ?? 0.35
    if (wire > 0) for (const p of f.wire) {
      const q = place(p); if (!q) continue
      const [x, y] = q
      const near = o.scanY != null ? Math.exp(-((y - o.scanY) ** 2) / 900) : 0
      const lit = o.scanY != null && y > o.scanY ? 0.25 : 1
      const s = Math.max(0, gbAt(f.gb, p.x, p.y))
      const a = Math.min(1, (0.06 + s * 0.22) * wire * lit + near * 0.7) * alpha
      L.x.fillStyle = near > 0.4 ? `rgba(255,236,200,${a})` : `rgba(232,166,75,${a})`
      L.x.fillRect(x - 0.7, y - 0.7, 1.4, 1.4)
    }
    for (const p of f.pts) {
      const q = place(p); if (!q) continue
      const [x, y] = q
      const near = o.scanY != null ? Math.exp(-((y - o.scanY) ** 2) / 900) : 0
      const lit = o.scanY != null && y > o.scanY ? 0.3 : 1
      // 밝은 면일수록 진하게(빛 부조). 붓선 자리는 어둡게 비워 눈·입이 읽히게
      const sv = eyeLit(f, p)
      const a = Math.min(1, (p.edge ? 0.04 : 0.02 + sv ** 2 * 0.95) * lit + near * 0.8) * alpha
      if (a < 0.02) continue
      L.x.fillStyle = near > 0.4 ? `rgba(255,236,200,${a})` : `rgba(240,176,88,${a})`
      const s = 1.1 + sv * 1.1
      L.x.fillRect(x - s / 2, y - s / 2, s, s)
    }
  } else if (style === 'ink') {
    for (const p of f.pts) {
      const q = place(p); if (!q) continue
      const [x, y] = q
      const a = Math.min(0.95, 0.04 + (1 - p.s) ** 1.5 * 0.7 + p.edge * 0.55) * alpha
      L.x.fillStyle = `rgba(12,13,15,${a})`
      const rr = p.edge ? 0.9 + p.r * 0.9 : 0.7 + p.r * 0.7
      L.x.beginPath(); L.x.arc(x, y, rr, 0, 6.283); L.x.fill()
    }
    drawBlur(L.c, 4, 0.4)
    ctx.drawImage(L.c, 0, 0)
    // 다 모이면 담묵 초상이 스며든다
    if (g > 0.75) { const w = faceInk(f); ctx.save(); ctx.globalAlpha = alpha * ease.sine(seg(g, 0.75, 1)); ctx.drawImage(w.c, w.x, w.y, w.w, w.h); ctx.restore() }
    return
  } else {
    const rimRgb = o.rim ? hexA(o.rim) : '243,238,229'
    for (const p of f.pts) {
      const q = place(p); if (!q) continue
      const [x, y] = q
      const i = gbIdx(f.gb, p.x, p.y)
      const sl = f.gb.sil[i] ?? 0
      const col = sl > 0.45 && o.rim ? rimRgb : '243,238,229'
      const dz = o.focusY != null ? Math.abs(y - o.focusY) / 520 : 0
      const sv = eyeLit(f, p)
      const a = Math.min(1, (p.edge ? 0.02 : 0.02 + sv ** 2.1 * 0.98) + sl * 0.3) * alpha
      if (a < 0.02) continue
      if (dz > 0.42 && p.r < 0.06) {
        B.x.fillStyle = `rgba(${col},${0.05 + 0.05 * p.r * 10})`
        B.x.beginPath(); B.x.arc(x, y, 4 + dz * 16, 0, 6.283); B.x.fill()
      } else if (dz < 0.55 || p.r < 0.35) {
        L.x.fillStyle = `rgba(${col},${a * (1 - Math.min(0.7, dz))})`
        L.x.beginPath(); L.x.arc(x, y, 0.6 + p.r * 0.8, 0, 6.283); L.x.fill()
      }
    }
  }
  ctx.drawImage(B.c, 0, 0)
  ctx.drawImage(L.c, 0, 0)
  const gl = o.glow ?? 1
  if (gl > 0) bloom(L.c, style === 'amber' ? [3, 14, 40] : [2.5, 12, 34], (style === 'amber' ? [0.8, 0.5, 0.3] : [0.7, 0.4, 0.26]).map((v) => v * gl))
}

/** '#RRGGBB' → 'r,g,b' (alpha 인자는 호환용) */
export function hexA(hex: string, _a = 1) {
  const n = parseInt(hex.slice(1), 16)
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`
}

/* ───────── 장면 소품 ───────── */
let fiberCanvas: HTMLCanvasElement | null = null
function fibers() {
  if (fiberCanvas) return fiberCanvas
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const x = c.getContext('2d')!
  const r = rng(31)
  for (let i = 0; i < 7000; i++) {
    const px = r() * W, py = r() * H, a = r() * Math.PI, l = 8 + r() * 44
    x.strokeStyle = `rgba(${r() < 0.5 ? '255,250,235' : '150,130,95'},${0.08 + r() * 0.16})`
    x.lineWidth = 0.6 + r() * 0.8
    x.beginPath(); x.moveTo(px, py)
    x.quadraticCurveTo(px + Math.cos(a) * l * 0.5 + (r() - 0.5) * 8, py + Math.sin(a) * l * 0.5, px + Math.cos(a) * l, py + Math.sin(a) * l)
    x.stroke()
  }
  fiberCanvas = c
  return c
}
/** 역광 한지 면. glow 0→1 = 등불 밝기. 반환: 클립 영역 적용 콜백 */
export function hanji(x: number, y: number, w: number, h: number, glow = 1, opts: { halo?: boolean; tint?: string } = {}) {
  if (glow <= 0) return
  if (opts.halo !== false) {
    ctx.save(); ctx.filter = 'blur(90px)'; ctx.globalAlpha = 0.35 * glow
    ctx.fillStyle = C.hanji; ctx.fillRect(x - 40, y - 40, w + 80, h + 80); ctx.restore()
  }
  ctx.save()
  ctx.globalAlpha = glow
  const g = ctx.createRadialGradient(x + w / 2, y + h * 0.4, 60, x + w / 2, y + h * 0.5, Math.max(w, h) * 0.8)
  g.addColorStop(0, '#FBF2DE'); g.addColorStop(0.6, '#EBDCBF'); g.addColorStop(1, C.hanjiDeep)
  ctx.fillStyle = g
  ctx.fillRect(x, y, w, h)
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip()
  ctx.drawImage(fibers(), 0, 0)
  if (opts.tint) { ctx.globalCompositeOperation = 'multiply'; ctx.globalAlpha = 0.18 * glow; ctx.fillStyle = opts.tint; ctx.fillRect(x, y, w, h) }
  ctx.restore()
}
/** 클립 영역 안에서 그리기 */
export function clipRect(x: number, y: number, w: number, h: number, fn: () => void) {
  ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip(); fn(); ctx.restore()
}
export function clipCircle(cx: number, cy: number, r: number, fn: () => void) {
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, r, 0, 6.283); ctx.clip(); fn(); ctx.restore()
}
/** 먹 번짐: 중심에서 퍼지는 담묵 덩어리. k 0→1 */
export function inkBloom(cx: number, cy: number, radius: number, k: number, seed = 3, alpha = 1) {
  if (k <= 0) return
  const r = rng(seed)
  const L = tmp()
  const n = 46
  for (let i = 0; i < n; i++) {
    const a = r() * 6.283, d = Math.sqrt(r()) * radius * ease.ink(k)
    const rr = (20 + r() * 90) * (0.4 + 0.6 * ease.ink(k))
    L.x.fillStyle = `rgba(10,12,14,${(0.05 + r() * 0.09) * alpha})`
    L.x.beginPath(); L.x.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.9, rr, 0, 6.283); L.x.fill()
  }
  // 진한 중심
  L.x.fillStyle = `rgba(8,9,10,${0.5 * alpha * (1 - k * 0.6)})`
  L.x.beginPath(); L.x.arc(cx, cy, 14 + radius * 0.18 * ease.ink(k), 0, 6.283); L.x.fill()
  drawBlur(L.c, 10 + 18 * k)
}
/** 먹 방울 (낙하 중): y 위치, 크기 */
export function inkDrop(x: number, y: number, size = 16) {
  ctx.save()
  ctx.fillStyle = C.ink
  ctx.beginPath()
  ctx.moveTo(x, y - size * 1.6)
  ctx.bezierCurveTo(x + size, y - size * 0.4, x + size, y + size, x, y + size)
  ctx.bezierCurveTo(x - size, y + size, x - size, y - size * 0.4, x, y - size * 1.6)
  ctx.fill()
  ctx.restore()
}
/** 볼류메트릭 빛기둥(A). 위 폭 topW, 아래 폭 botW, 높이 h, intensity 0→1 */
export function beam(cx: number, topW: number, botW: number, h: number, intensity = 1, core: string = C.amberCore, edge: string = C.amber) {
  if (intensity <= 0) return
  const L = tmp()
  const g = L.x.createLinearGradient(0, 0, 0, h)
  g.addColorStop(0, hexRgba(core, 0.55)); g.addColorStop(0.55, hexRgba(edge, 0.22)); g.addColorStop(1, hexRgba(edge, 0.05))
  L.x.fillStyle = g
  L.x.beginPath(); L.x.moveTo(cx - topW / 2, 0); L.x.lineTo(cx + topW / 2, 0); L.x.lineTo(cx + botW / 2, h); L.x.lineTo(cx - botW / 2, h); L.x.closePath(); L.x.fill()
  drawBlur(L.c, 60, 0.75 * intensity)
  ctx.save(); ctx.filter = 'blur(18px)'; ctx.globalAlpha = 0.25 * intensity; ctx.globalCompositeOperation = 'lighter'
  ctx.fillStyle = hexRgba(core, 0.5); ctx.fillRect(cx - 14, 0, 28, h * 0.96); ctx.restore()
}
export function hexRgba(hex: string, a: number) { return `rgba(${hexA(hex)},${a})` }
/** 빛기둥 속 먼지. t(초)에 따라 천천히 떠다님 */
export function dust(cx: number, topW: number, botW: number, h: number, count: number, t: number, seed = 5, color = '255,214,150', alpha = 1) {
  const r = rng(seed)
  const L = tmp()
  for (let i = 0; i < count; i++) {
    const y0 = r() * h, sp = 4 + r() * 10, ph = r() * 6.283
    const y = (y0 - t * sp + h * 10) % h
    const half = (topW + (botW - topW) * (y / h)) / 2
    const x = cx + (r() * 2 - 1) * half * Math.sqrt(r()) + Math.sin(t * 0.4 + ph) * 6
    L.x.fillStyle = `rgba(${color},${(0.15 + r() * 0.55) * alpha})`
    L.x.beginPath(); L.x.arc(x, y, r() < 0.04 ? 2.4 : 0.9, 0, 6.283); L.x.fill()
  }
  ctx.drawImage(L.c, 0, 0)
  bloom(L.c, [4], [0.6])
}
/** 배경 보케(C) */
export function bokeh(count: number, t: number, seed = 11, tints = ['255,244,220', '143,188,165', '210,185,138'], alpha = 1) {
  const r = rng(seed)
  const L = tmp()
  for (let i = 0; i < count; i++) {
    const x = r() * W + Math.sin(t * 0.15 + i) * 14, y = r() * H * 0.85 + Math.cos(t * 0.12 + i) * 10, rr = 30 + r() * 110
    const tint = tints[i % tints.length]
    L.x.fillStyle = `rgba(${tint},${(0.04 + r() * 0.07) * alpha})`
    L.x.beginPath(); L.x.arc(x, y, rr, 0, 6.283); L.x.fill()
    L.x.strokeStyle = `rgba(${tint},${(0.05 + r() * 0.06) * alpha})`; L.x.lineWidth = 2; L.x.stroke()
  }
  drawBlur(L.c, 3)
}
/** 주사 낙관. chars: 2글자(세로). k: 0→1 찍히는 진행(눌림→떼기) */
export function seal(x: number, y: number, size: number, chars: string, k = 1, rot = -0.05, seed = 13) {
  if (k <= 0) return
  const press = k < 0.35 ? ease.out3(k / 0.35) : 1
  const s = size * (1.25 - 0.25 * press)
  const r = rng(seed)
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(rot)
  ctx.globalAlpha = clamp(press * 1.1)
  ctx.fillStyle = C.cinnabar
  ctx.fillRect(-s / 2, -s / 2, s, s)
  ctx.globalCompositeOperation = 'destination-out'
  for (let i = 0; i < size * 1.4; i++) { ctx.fillStyle = `rgba(0,0,0,${r() * 0.6})`; ctx.fillRect(-s / 2 + r() * s, -s / 2 + r() * s, 1 + r() * 3, 1 + r() * 3) }
  ctx.globalCompositeOperation = 'source-over'
  ctx.fillStyle = '#F6E9D4'
  ctx.font = `900 ${s * 0.38}px ${FONT.serif}`
  ctx.textAlign = 'center'
  const cs = [...chars]
  if (cs.length >= 2) { ctx.fillText(cs[0], 0, -s * 0.04); ctx.fillText(cs[1], 0, s * 0.38) }
  else ctx.fillText(cs[0] ?? '', 0, s * 0.14)
  ctx.restore()
}
/** 틱 링: count개 눈금, progress만큼 활성 */
export function tickRing(cx: number, cy: number, r: number, count: number, progress: number, on: string, off: string, major = 6, len = 16) {
  for (let i = 0; i < count; i++) {
    const a = -Math.PI / 2 + (i / count) * Math.PI * 2
    const L = i % major === 0 ? len : len * 0.5
    const act = i / count < progress
    hair(cx + Math.cos(a) * r, cy + Math.sin(a) * r, cx + Math.cos(a) * (r + L), cy + Math.sin(a) * (r + L), act ? on : off, i % major === 0 ? 2 : 1.2)
  }
}
/** 코너 브래킷. k: 0=화면 밖, 1=목표 사각형에 수렴 */
export function brackets(x0: number, y0: number, x1: number, y1: number, k: number, color: string, L = 46, w = 2) {
  const e = ease.p4out(clamp(k))
  const bx0 = lerp(40, x0, e), by0 = lerp(160, y0, e), bx1 = lerp(W - 40, x1, e), by1 = lerp(H - 200, y1, e)
  ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = w
  for (const [x, y, dx, dy] of [[bx0, by0, 1, 1], [bx1, by0, -1, 1], [bx0, by1, 1, -1], [bx1, by1, -1, -1]] as const) {
    ctx.beginPath(); ctx.moveTo(x, y + dy * L); ctx.lineTo(x, y); ctx.lineTo(x + dx * L, y); ctx.stroke()
  }
  ctx.restore()
}
/** 스캔 평면(A): 수평 레이저 + 위쪽 잔광 */
export function scanPlane(y: number, x0 = 70, x1 = W - 70, intensity = 1) {
  if (intensity <= 0) return
  const L = tmp()
  const g = L.x.createLinearGradient(0, y - 70, 0, y)
  g.addColorStop(0, 'rgba(255,208,138,0)'); g.addColorStop(1, 'rgba(255,208,138,0.28)')
  L.x.fillStyle = g; L.x.fillRect(x0 + 40, y - 70, x1 - x0 - 80, 70)
  L.x.fillStyle = 'rgba(255,240,210,1)'; L.x.fillRect(x0, y - 1, x1 - x0, 2)
  drawBlur(L.c, 0, intensity)
  bloom(L.c, [6, 24], [0.9 * intensity, 0.6 * intensity])
}
/** 물방울 렌즈(C) */
export function droplet(x: number, y: number, r: number, alpha = 1, inner?: () => void) {
  ctx.save(); ctx.globalAlpha = alpha
  const g = ctx.createRadialGradient(x - r * 0.25, y - r * 0.3, 2, x, y, r)
  g.addColorStop(0, 'rgba(255,250,240,0.9)'); g.addColorStop(0.18, 'rgba(255,244,220,0.25)'); g.addColorStop(0.8, 'rgba(255,244,220,0.04)'); g.addColorStop(1, 'rgba(210,185,138,0.5)')
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill()
  if (inner) { ctx.save(); ctx.beginPath(); ctx.arc(x, y, r * 0.96, 0, 6.283); ctx.clip(); inner(); ctx.restore() }
  ctx.restore()
  const L = tmp(); L.x.fillStyle = 'rgba(255,244,220,0.9)'; L.x.beginPath(); L.x.arc(x - r * 0.36, y - r * 0.42, r * 0.12, 0, 6.283); L.x.fill()
  drawBlur(L.c, 0, alpha); bloom(L.c, [8, 30], [0.8 * alpha, 0.5 * alpha])
}
/** 파문(캐스틱 링) */
export function ripple(x: number, y: number, k: number, maxR = 300, color = '255,244,220') {
  if (k <= 0 || k >= 1) return
  for (let i = 0; i < 3; i++) {
    const kk = clamp(k - i * 0.12)
    if (kk <= 0) continue
    ctx.save(); ctx.strokeStyle = `rgba(${color},${0.5 * (1 - kk)})`; ctx.lineWidth = 2 - i * 0.5
    ctx.beginPath(); ctx.ellipse(x, y, maxR * ease.out3(kk), maxR * ease.out3(kk) * 0.28, 0, 0, 6.283); ctx.stroke(); ctx.restore()
  }
}
/** 한지 슬랩 버튼/카드 */
export function slab(x: number, y: number, w: number, h: number, opts: { active?: number; label?: string; sub?: string; glow?: number } = {}) {
  const a = opts.active ?? 0
  ctx.save()
  ctx.fillStyle = `rgba(21,24,26,${0.85})`
  ctx.fillRect(x, y, w, h)
  ctx.strokeStyle = a > 0 ? hexRgba(C.hanji, 0.3 + 0.6 * a) : 'rgba(156,195,178,0.22)'
  ctx.lineWidth = 1 + a
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
  ctx.fillStyle = a > 0 ? hexRgba(C.amber, 0.4 + 0.6 * a) : 'rgba(156,195,178,0.35)'
  ctx.fillRect(x, y, 5, h)
  if (a > 0) { ctx.globalAlpha = 0.12 * a; ctx.fillStyle = C.hanji; ctx.fillRect(x, y, w, h) }
  ctx.restore()
  if (opts.label) text(opts.label, x + 44, y + h / 2 + (opts.sub ? -2 : 13), `500 38px ${FONT.sans}`, a > 0 ? C.hanji : '#D8D0BE')
  if (opts.sub) text(opts.sub, x + 44, y + h / 2 + 40, `400 24px ${FONT.serif}`, C.hanjiShadow)
}
/** 상단 크레딧 바 (모든 장면 공통 헤더) */
export function header(left: string, right: string, alpha = 1) {
  mono(left, 72, 96, C.ash, 20, 'left', alpha)
  mono(right, W - 72, 96, C.ash, 20, 'right', alpha)
  hair(72, 118, W - 72, 118, 'rgba(140,135,124,0.3)', 1, alpha)
}
/** 하단 고지 띠 (항상 고정, 움직이지 않음) */
export function disclaimer(alpha = 1) {
  text('참고용 건강 정보이며 의학적 진단이 아닙니다 · 영상은 저장되지 않습니다', W / 2, H - 52, `400 22px ${FONT.sans}`, C.hanjiShadow, { align: 'center', alpha: 0.75 * alpha })
}

/* ───────── 장면 정의 ───────── */
export interface Scene {
  id: string // 'S01'
  act: string // '대기' 등
  title: string // 장면 제목(한국어)
  note: string // 연출 설명(한국어, 1~2문장)
  dur: number // 초
  render: (t: number) => void // t: 0..dur
}
