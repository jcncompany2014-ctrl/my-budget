/**
 * 얼굴 키트 — MediaPipe 표준 메시(468점·898면, 구멍 없는 원판)를 바탕으로
 *  · 2단계 Loop 세분(희소 가중치 미리 계산) → 실시간 랜드마크도 매 프레임 매끈한 곡면으로
 *  · 이목구비(눈썹 결·눈꺼풀·홍채·입선)는 표준 얼굴의 UV 공간에 한 번만 그려 두고, 메시가 어떤 얼굴로 변해도 따라 붙는다
 *  · 오목 그늘·가장자리 페이드도 같은 UV 공간에 굽는다
 */
import neutral from '../data/neutralFace.json'
import meshData from '../data/faceMesh.json'
import { brush, clamp, lerp, rng, samplePath, smooth, smoothPath, type P2 } from './math'

export const TRI = meshData.tri as number[][]
/** 표준 얼굴 반폭(정규화 좌표) */
const HW = 0.35066
const CX = 0.45066
const CY = 0.5
/** UV 아틀라스 */
export const TW = 1024
export const TH = 1280
const TS = 1384 // px / 정규화 단위
const TX0 = CX - TW / TS / 2
const TY0 = CY - TH / TS / 2

export const IDX = {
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

/** 표준 얼굴 478점(정규화 xy + z), 눈은 실제 무표정만큼 열어 둔다 */
export const NEUTRAL: { x: number; y: number; z: number }[] = (() => {
  const lm = (neutral.lm as number[][]).map(([x, y], i) => ({ x, y, z: (meshData.z as number[])[i] }))
  const sides = [
    { c: 468, ring: [469, 470, 471, 472], o: 33, i: 133, up: [246, 161, 160, 159, 158, 157, 173], lo: [7, 163, 144, 145, 153, 154, 155], up2: [247, 30, 29, 27, 28, 56, 190], lo2: [25, 110, 24, 23, 22, 26, 112] },
    { c: 473, ring: [474, 475, 476, 477], o: 263, i: 362, up: [466, 388, 387, 386, 385, 384, 398], lo: [249, 390, 373, 374, 380, 381, 382], up2: [467, 260, 259, 257, 258, 286, 414], lo2: [255, 339, 254, 253, 252, 256, 341] },
  ]
  for (const S of sides) {
    const A = lm[S.o], B = lm[S.i], C = lm[S.c]
    const hw = Math.abs(A.x - B.x) / 2, mx = (A.x + B.x) / 2
    const rI = Math.hypot(lm[S.ring[0]].x - C.x, lm[S.ring[0]].y - C.y) * 0.92
    for (const j of S.ring) { lm[j].x = C.x + (lm[j].x - C.x) * 0.92; lm[j].y = C.y + (lm[j].y - C.y) * 0.92 }
    const top = Math.min(...S.up.map((j) => lm[j].y)), bot = Math.max(...S.lo.map((j) => lm[j].y))
    const dU = Math.max(0, top - (C.y - rI * 0.84)), dL = Math.max(0, C.y + rI * 0.94 - bot)
    const bump = (x: number) => Math.max(0, 1 - ((x - mx) / hw) ** 2)
    for (const j of S.up) lm[j].y -= dU * bump(lm[j].x)
    for (const j of S.lo) lm[j].y += dL * bump(lm[j].x)
    for (const j of S.up2) lm[j].y -= dU * 0.55 * bump(lm[j].x)
    for (const j of S.lo2) lm[j].y += dL * 0.45 * bump(lm[j].x)
  }
  return lm
})()

/** 얼굴 단위 좌표(반폭 = 1, y 아래 +, z 관람자 쪽 +)로 바꾼 표준 얼굴 */
export const NEUTRAL_UNIT = (() => {
  const a = new Float32Array(468 * 3)
  for (let i = 0; i < 468; i++) {
    a[i * 3] = (NEUTRAL[i].x - CX) / HW
    a[i * 3 + 1] = (NEUTRAL[i].y - CY) / HW
    a[i * 3 + 2] = (NEUTRAL[i].z - 0.12) / HW
  }
  return a
})()

/* ───────── Loop 세분(희소 행렬) ───────── */
type Row = Map<number, number>
interface Level { rows: Row[]; tri: number[][] }

function loopOnce(L: Level): Level {
  const key = (a: number, b: number) => (a < b ? a * 100000 + b : b * 100000 + a)
  const edges = new Map<number, { a: number; b: number; opp: number[] }>()
  for (const [a, b, c] of L.tri) for (const [p, q, o] of [[a, b, c], [b, c, a], [c, a, b]]) {
    const k = key(p, q)
    const e = edges.get(k)
    if (e) e.opp.push(o); else edges.set(k, { a: p, b: q, opp: [o] })
  }
  const nb: Set<number>[] = L.rows.map(() => new Set())
  const bd: number[][] = L.rows.map(() => [])
  for (const e of edges.values()) {
    nb[e.a].add(e.b); nb[e.b].add(e.a)
    if (e.opp.length === 1) { bd[e.a].push(e.b); bd[e.b].push(e.a) }
  }
  const mix = (parts: [number, number][]) => {
    const r: Row = new Map()
    for (const [i, w] of parts) for (const [j, v] of L.rows[i]) r.set(j, (r.get(j) ?? 0) + v * w)
    return r
  }
  const rows: Row[] = L.rows.map((_, i) => {
    if (bd[i].length >= 2) return mix([[i, 0.75], [bd[i][0], 0.125], [bd[i][1], 0.125]])
    const n = nb[i].size
    const be = n === 3 ? 3 / 16 : 3 / (8 * n)
    // 원형을 조금 더 지키는 가중치(코끝·입술이 과하게 깎이지 않게)
    const k = 0.62
    return mix([[i, 1 - n * be * k], ...[...nb[i]].map((j) => [j, be * k] as [number, number])])
  })
  const mid = new Map<number, number>()
  for (const [k, e] of edges) {
    mid.set(k, rows.length)
    rows.push(e.opp.length === 2
      ? mix([[e.a, 0.375], [e.b, 0.375], [e.opp[0], 0.125], [e.opp[1], 0.125]])
      : mix([[e.a, 0.5], [e.b, 0.5]]))
  }
  const tri: number[][] = []
  for (const [a, b, c] of L.tri) {
    const x = mid.get(key(a, b))!, y = mid.get(key(b, c))!, z = mid.get(key(c, a))!
    tri.push([a, x, z], [x, b, y], [z, y, c], [x, y, z])
  }
  return { rows, tri }
}

export interface SubMesh {
  n: number
  tri: Uint16Array
  uv: Float32Array
  /** 468점(xyz) → 세분 정점 위치·법선 */
  eval: (src: Float32Array, pos: Float32Array, nor: Float32Array) => void
}

function build(levels: number): SubMesh {
  let L: Level = { rows: Array.from({ length: 468 }, (_, i) => new Map([[i, 1]])), tri: TRI }
  for (let i = 0; i < levels; i++) L = loopOnce(L)
  const n = L.rows.length
  const off = new Uint32Array(n + 1)
  let nnz = 0
  L.rows.forEach((r, i) => { off[i] = nnz; nnz += r.size })
  off[n] = nnz
  const idx = new Uint16Array(nnz), w = new Float32Array(nnz)
  let p = 0
  for (const r of L.rows) for (const [j, v] of r) { idx[p] = j; w[p++] = v }
  const tri = new Uint16Array(L.tri.length * 3)
  L.tri.forEach((t, i) => tri.set(t, i * 3))
  const uv = new Float32Array(n * 2)
  for (let i = 0; i < n; i++) {
    let u = 0, v = 0
    for (let k = off[i]; k < off[i + 1]; k++) { u += NEUTRAL[idx[k]].x * w[k]; v += NEUTRAL[idx[k]].y * w[k] }
    uv[i * 2] = ((u - TX0) * TS) / TW
    uv[i * 2 + 1] = ((v - TY0) * TS) / TH
  }
  return {
    n, tri, uv,
    eval(src, pos, nor) {
      for (let i = 0; i < n; i++) {
        let x = 0, y = 0, z = 0
        for (let k = off[i], e = off[i + 1]; k < e; k++) { const j = idx[k] * 3, q = w[k]; x += src[j] * q; y += src[j + 1] * q; z += src[j + 2] * q }
        pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z
      }
      nor.fill(0)
      for (let t = 0; t < tri.length; t += 3) {
        const a = tri[t] * 3, b = tri[t + 1] * 3, c = tri[t + 2] * 3
        const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2]
        const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2]
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
        if (nz < 0) { nx = -nx; ny = -ny; nz = -nz }
        nor[a] += nx; nor[a + 1] += ny; nor[a + 2] += nz
        nor[b] += nx; nor[b + 1] += ny; nor[b + 2] += nz
        nor[c] += nx; nor[c + 1] += ny; nor[c + 2] += nz
      }
      for (let i = 0; i < n * 3; i += 3) {
        const l = Math.hypot(nor[i], nor[i + 1], nor[i + 2]) || 1
        nor[i] /= l; nor[i + 1] /= l; nor[i + 2] /= l
      }
    },
  }
}
let sub: SubMesh | null = null
export const subMesh = () => (sub ??= build(2))

/* ───────── UV 공간 이목구비 텍스처 ───────── */
const at = (ids: number[]): P2[] => ids.map((i) => ({ x: (NEUTRAL[i].x - TX0) * TS, y: (NEUTRAL[i].y - TY0) * TS }))
const layer = () => {
  const c = document.createElement('canvas')
  c.width = TW; c.height = TH
  const x = c.getContext('2d', { willReadFrequently: true })!
  x.fillStyle = '#fff'; x.strokeStyle = '#fff'
  x.lineCap = 'round'; x.lineJoin = 'round'
  return x
}
const poly = (x: CanvasRenderingContext2D, P: P2[]) => { x.beginPath(); P.forEach((p, i) => (i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y))); x.closePath() }

export interface FaceTextures {
  /** R 붓선 · G 홍채 · B 흰자 · A 입술 */
  feat: ImageData
  /** R 오목 그늘 · G 가장자리 페이드 · B 빛점 · A 감은 눈 속눈썹선 */
  shade: ImageData
  /** R 점묘(점 크기=밝기 여유) · G 판독 격자 · B 랜드마크 · A 점별 난수 */
  dots: ImageData
}

export function bakeFace(): FaceTextures {
  const U = (HW * TS) / 280 // 붓 두께 배율
  const F = {
    lidUp: IDX.lidUp.map(at), lidLo: IDX.lidLo.map(at), crease: IDX.crease.map(at),
    browUp: IDX.browUp.map(at), browLo: IDX.browLo.map(at),
    mouth: at(IDX.mouth), lipUp: at(IDX.lipUp), lipLo: at(IDX.lipLo), jaw: at(IDX.jaw), oval: at(IDX.oval),
  }
  const eyes = [0, 1].map((k) => [...smoothPath(F.lidUp[k], 6), ...smoothPath(F.lidLo[k], 6).reverse()])
  const iris = [[468, 469], [473, 474]].map(([c, r]) => {
    const [a, b] = at([c, r])
    return { x: a.x, y: a.y, r: Math.hypot(b.x - a.x, b.y - a.y) }
  })
  const line = layer(), irisC = layer(), scl = layer(), lip = layer(), spark = layer(), lash = layer()
  const r = rng(77)
  for (let s = 0; s < 2; s++) {
    // 흰자
    poly(scl, eyes[s]); scl.fill()
    // 홍채·눈동자
    const I = iris[s]
    irisC.save()
    poly(irisC, eyes[s]); irisC.clip()
    const g = irisC.createRadialGradient(I.x, I.y, I.r * 0.1, I.x, I.y, I.r)
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.4, 'rgba(255,255,255,0.98)'); g.addColorStop(0.46, 'rgba(255,255,255,0.8)')
    g.addColorStop(0.8, 'rgba(255,255,255,0.68)'); g.addColorStop(0.95, 'rgba(255,255,255,0.92)'); g.addColorStop(1, 'rgba(255,255,255,0)')
    irisC.fillStyle = g
    irisC.beginPath(); irisC.arc(I.x, I.y, I.r, 0, 6.283); irisC.fill()
    irisC.globalAlpha = 0.18
    for (let k = 0; k < 60; k++) { const a = r() * 6.283; irisC.lineWidth = 1.2; irisC.strokeStyle = r() < 0.5 ? '#000' : '#fff'; irisC.beginPath(); irisC.moveTo(I.x + Math.cos(a) * I.r * 0.48, I.y + Math.sin(a) * I.r * 0.48); irisC.lineTo(I.x + Math.cos(a) * I.r * 0.9, I.y + Math.sin(a) * I.r * 0.9); irisC.stroke() }
    irisC.restore()
    spark.beginPath(); spark.arc(I.x - I.r * 0.3, I.y - I.r * 0.34, I.r * 0.15, 0, 6.283); spark.fill()
    spark.globalAlpha = 0.35; spark.beginPath(); spark.arc(I.x + I.r * 0.32, I.y + I.r * 0.34, I.r * 0.1, 0, 6.283); spark.fill(); spark.globalAlpha = 1
    // 윗눈꺼풀 그늘(흰자 위)
    line.save(); poly(line, eyes[s]); line.clip()
    line.globalAlpha = 0.3; line.lineWidth = 9 * U; line.filter = `blur(${3 * U}px)`
    line.beginPath(); smoothPath(F.lidUp[s], 6).forEach((p, j) => (j ? line.lineTo(p.x, p.y) : line.moveTo(p.x, p.y))); line.stroke()
    line.restore()
    // 윗눈꺼풀 · 아랫눈꺼풀 · 쌍꺼풀
    brush(line, F.lidUp[s], (t) => U * (0.9 + 2.7 * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.95)) ** 0.8) * (t > 0.92 ? 1 - (t - 0.92) / 0.1 : 1), 0.92)
    brush(line, F.lidLo[s], (t) => U * 1.35 * smooth(0.25, 0.6, t) * (1 - smooth(0.85, 1, t)), 0.42)
    brush(line, F.crease[s], (t) => U * 1.2 * Math.sin(Math.PI * clamp((t - 0.12) / 0.8)), 0.3)
    // 속눈썹(바깥 2/3, 아주 짧게)
    const up = smoothPath(F.lidUp[s], 8), sg = Math.sign(up[up.length - 1].x - up[0].x)
    for (let i = 0; i < 26; i++) {
      const t = 0.3 + 0.68 * (i / 25), p = samplePath(up, t), l = U * (3 + 5 * t) * (0.7 + r() * 0.5)
      line.globalAlpha = 0.35; line.lineWidth = U * 0.75
      line.beginPath(); line.moveTo(p.x, p.y); line.quadraticCurveTo(p.x + sg * l * 0.35 * t, p.y - l * 0.6, p.x + sg * l * (0.2 + 0.8 * t), p.y - l * 0.85); line.stroke()
    }
    line.globalAlpha = 1
    // 감은 눈: 아랫꺼풀 쪽으로 내려온 속눈썹선
    const lo = F.lidLo[s].map((q, j) => ({ x: q.x, y: lerp(q.y, F.lidUp[s][j].y, 0.22) }))
    brush(lash, lo, (t) => U * (1.4 + 3 * Math.sin(Math.PI * clamp(t * 1.05))) * (t > 0.95 ? 0.6 : 1), 1)
    // 눈썹: 담묵 + 결
    const bu = smoothPath(F.browUp[s], 8), bl = smoothPath(F.browLo[s], 8)
    line.save(); line.globalAlpha = 0.24; line.filter = `blur(${4 * U}px)`; poly(line, [...bu, ...bl.slice().reverse()]); line.fill(); line.restore()
    for (let i = 0; i < 260; i++) {
      const uu = r() ** 0.9, a = samplePath(bl, uu), b = samplePath(bu, uu), v = 0.06 + r() * 0.82
      const px = lerp(a.x, b.x, v), py = lerp(a.y, b.y, v)
      const a2 = samplePath(bl, Math.min(1, uu + 0.02)), b2 = samplePath(bu, Math.min(1, uu + 0.02))
      let tx = lerp(a2.x, b2.x, v) - px, ty = lerp(a2.y, b2.y, v) - py
      const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl
      const rot = lerp(1.05, 0.12, smooth(0, 0.42, uu)) + (r() - 0.5) * 0.25, c1 = Math.cos(rot), s1 = Math.sin(rot)
      let dx = tx * c1 - ty * s1, dy = tx * s1 + ty * c1
      if (dy > 0) { dx = tx * c1 + ty * s1; dy = -tx * s1 + ty * c1 }
      const bh = Math.hypot(b.x - a.x, b.y - a.y), len = bh * (0.92 - 0.32 * uu) * (0.6 + r() * 0.5)
      line.globalAlpha = (0.26 + 0.42 * r()) * (1 - 0.45 * uu); line.lineWidth = U * (0.6 + r() * 0.65)
      line.beginPath(); line.moveTo(px - dx * len * 0.5, py - dy * len * 0.5)
      line.quadraticCurveTo(px + dx * len * 0.1 - dy * len * 0.08, py + dy * len * 0.1 + dx * len * 0.08, px + dx * len * 0.5, py + dy * len * 0.5); line.stroke()
    }
    line.globalAlpha = 1
    // 콧구멍
    const [ala, base, tip] = at([s ? 327 : 98, 2, 1])
    const w = Math.abs(ala.x - base.x)
    line.save(); line.globalAlpha = 0.5; line.filter = `blur(${2.2 * U}px)`
    line.beginPath(); line.ellipse(lerp(ala.x, base.x, 0.46), lerp(ala.y, base.y, 0.5) - Math.abs(base.y - tip.y) * 0.1, w * 0.3, w * 0.13, (s ? -1 : 1) * 0.32, 0, 6.283); line.fill(); line.restore()
  }
  // 입술 면 · 입선
  lip.save(); lip.filter = `blur(${2 * U}px)`; poly(lip, [...smoothPath(F.lipUp, 5), ...smoothPath(F.lipLo, 5).reverse()]); lip.fill(); lip.restore()
  brush(line, F.mouth, (t) => U * (1.3 + 1.7 * Math.sin(Math.PI * t) ** 0.6), 0.82)
  for (const p of [F.mouth[0], F.mouth[F.mouth.length - 1]]) { line.save(); line.globalAlpha = 0.42; line.filter = `blur(${1.6 * U}px)`; line.beginPath(); line.arc(p.x, p.y, 2.8 * U, 0, 6.283); line.fill(); line.restore() }
  brush(line, F.lipUp, (t) => U * Math.sin(Math.PI * t), 0.2)
  brush(line, F.lipLo.slice(2, -2), (t) => U * 1.6 * Math.sin(Math.PI * t), 0.15)
  // 턱선(끊어진 붓선)
  const half = Math.floor(F.jaw.length / 2)
  brush(line, F.jaw.slice(4, half - 1), (t) => U * 1.7 * Math.sin(Math.PI * t) ** 0.7, 0.34)
  brush(line, F.jaw.slice(half + 2, F.jaw.length - 4), (t) => U * 1.7 * Math.sin(Math.PI * t) ** 0.7, 0.34)

  const pack = (cs: CanvasRenderingContext2D[], fn?: (o: Uint8ClampedArray, i: number, a: Uint8ClampedArray[]) => void) => {
    const o = new ImageData(TW, TH), d = cs.map((c) => c.getImageData(0, 0, TW, TH).data)
    for (let i = 0; i < TW * TH; i++) {
      for (let k = 0; k < d.length; k++) o.data[i * 4 + k] = (d[k][i * 4] * d[k][i * 4 + 3]) / 255
      fn?.(o.data, i, d)
    }
    return o
  }
  const feat = pack([line, irisC, scl, lip])

  /* 오목 그늘·가장자리 페이드: 매끈한 표준 얼굴을 절반 해상도로 래스터화 */
  const M = subMesh()
  const pos = new Float32Array(M.n * 3), nor = new Float32Array(M.n * 3)
  const src = new Float32Array(468 * 3)
  for (let i = 0; i < 468; i++) { src[i * 3] = ((NEUTRAL[i].x - TX0) * TS) / 2; src[i * 3 + 1] = ((NEUTRAL[i].y - TY0) * TS) / 2; src[i * 3 + 2] = (NEUTRAL[i].z * TS) / 2 }
  M.eval(src, pos, nor)
  const w = TW / 2, h = TH / 2, N = w * h
  const Z = new Float32Array(N), V = new Float32Array(N)
  for (let t = 0; t < M.tri.length; t += 3) {
    const a = M.tri[t] * 3, b = M.tri[t + 1] * 3, c = M.tri[t + 2] * 3
    const ar = (pos[b] - pos[a]) * (pos[c + 1] - pos[a + 1]) - (pos[b + 1] - pos[a + 1]) * (pos[c] - pos[a])
    if (Math.abs(ar) < 1e-6) continue
    const x0 = Math.max(0, Math.floor(Math.min(pos[a], pos[b], pos[c]))), x1 = Math.min(w - 1, Math.ceil(Math.max(pos[a], pos[b], pos[c])))
    const y0 = Math.max(0, Math.floor(Math.min(pos[a + 1], pos[b + 1], pos[c + 1]))), y1 = Math.min(h - 1, Math.ceil(Math.max(pos[a + 1], pos[b + 1], pos[c + 1])))
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const X = x + 0.5, Y = y + 0.5
      const w0 = ((pos[b] - X) * (pos[c + 1] - Y) - (pos[b + 1] - Y) * (pos[c] - X)) / ar
      const w1 = ((pos[c] - X) * (pos[a + 1] - Y) - (pos[c + 1] - Y) * (pos[a] - X)) / ar
      const w2 = 1 - w0 - w1
      if (w0 < -1e-3 || w1 < -1e-3 || w2 < -1e-3) continue
      const z = w0 * pos[a + 2] + w1 * pos[b + 2] + w2 * pos[c + 2], i = y * w + x
      if (!V[i] || z > Z[i]) { Z[i] = z; V[i] = 1 }
    }
  }
  const box = (s: Float32Array, rad: number) => {
    // 유효 화소 평균과 유효 비율
    const run = (a: Float32Array) => {
      const m = new Float32Array(N), o = new Float32Array(N)
      for (let y = 0; y < h; y++) { let q = 0; for (let x = -rad; x < w; x++) { if (x + rad < w) q += a[y * w + x + rad]; if (x - rad - 1 >= 0) q -= a[y * w + x - rad - 1]; if (x >= 0) m[y * w + x] = q } }
      for (let x = 0; x < w; x++) { let q = 0; for (let y = -rad; y < h; y++) { if (y + rad < h) q += m[(y + rad) * w + x]; if (y - rad - 1 >= 0) q -= m[(y - rad - 1) * w + x]; if (y >= 0) o[y * w + x] = q } }
      return o
    }
    const a = run(s), c = run(V), area = (2 * rad + 1) ** 2, avg = new Float32Array(N), frac = new Float32Array(N)
    for (let i = 0; i < N; i++) { avg[i] = c[i] > 0.5 ? a[i] / c[i] : 0; frac[i] = c[i] / area }
    return { avg, frac }
  }
  const fw = HW * TS // 절반 해상도의 얼굴 폭
  const zS = box(Z, Math.round(fw * 0.008)).avg, m1 = box(Z, Math.round(fw * 0.024)), l1 = box(Z, Math.round(fw * 0.05)), ff = box(V, Math.round(fw * 0.13)).frac
  const sp = spark.getImageData(0, 0, TW, TH).data, la = lash.getImageData(0, 0, TW, TH).data
  const shade = new ImageData(TW, TH)
  const [, mouthY] = [0, at([14])[0].y / 2], chinY = at([152])[0].y / 2
  for (let y = 0; y < TH; y++) for (let x = 0; x < TW; x++) {
    const i = (y >> 1) * w + (x >> 1), o = (y * TW + x) * 4
    const eK = smooth(0.72, 0.98, l1.frac[i])
    const c = V[i] ? clamp(clamp((l1.avg[i] - zS[i]) / (fw * 0.02)) * 0.55 + clamp((m1.avg[i] - zS[i]) / (fw * 0.008)) * 0.6) * eK : 0
    const fade = smooth(0.5, 0.94, ff[i]), aa = smooth(0.36, 0.58, ff[i])
    shade.data[o] = c * 255
    shade.data[o + 1] = V[i] * lerp(fade, Math.max(fade, aa), smooth(mouthY, chinY, y >> 1)) * 255
    shade.data[o + 2] = (sp[o] * sp[o + 3]) / 255
    shade.data[o + 3] = (la[o] * la[o + 3]) / 255
  }

  /* 점묘·격자 */
  const D = layer(), G = layer(), K = layer()
  const rd = rng(19), cell = 7.2, rnd = new Uint8ClampedArray(TW * TH)
  for (let j = 0; j * cell < TH; j++) for (let i = 0; i * cell < TW; i++) {
    const x = (i + 0.5 + (j % 2) * 0.5 + (rd() - 0.5) * 0.62) * cell, y = (j + 0.5 + (rd() - 0.5) * 0.62) * cell
    const g = D.createRadialGradient(x, y, 0, x, y, 3.5)
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.42, 'rgba(255,255,255,0.72)'); g.addColorStop(1, 'rgba(255,255,255,0)')
    D.fillStyle = g; D.fillRect(x - 4, y - 4, 8, 8)
    const v = rd() * 255
    for (let yy = Math.max(0, Math.round(y - 4)); yy < Math.min(TH, y + 4); yy++) for (let xx = Math.max(0, Math.round(x - 4)); xx < Math.min(TW, x + 4); xx++) rnd[yy * TW + xx] = v
  }
  const P = at(Array.from({ length: 468 }, (_, i) => i)), seen = new Set<number>()
  G.lineWidth = 1.7
  for (const t of TRI) for (const [a, b] of [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]]) {
    const k = a < b ? a * 1000 + b : b * 1000 + a
    if (seen.has(k)) continue
    seen.add(k)
    G.beginPath(); G.moveTo(P[a].x, P[a].y); G.lineTo(P[b].x, P[b].y); G.stroke()
  }
  for (const p of P) { K.beginPath(); K.arc(p.x, p.y, 3.1, 0, 6.283); K.fill() }
  const dots = pack([D, G, K], (o, i) => { o[i * 4 + 3] = rnd[i] })
  return { feat, shade, dots }
}

/** 먹 초상용 자리표(UV 공간, 1/4 해상도) — R 이목구비(획을 살릴 곳) · G 살(비울 곳) · B 코·입 둘레 */
export function bakeZone(tex: FaceTextures): ImageData {
  const w = TW / 4, h = TH / 4, c = document.createElement('canvas'), k = (HW * TS) / 4
  c.width = w; c.height = h
  const x = c.getContext('2d', { willReadFrequently: true })!
  const q = (ids: number[]) => at(ids).map((p) => ({ x: p.x / 4, y: p.y / 4 }))
  const blob = (P: P2[], grow: number, blur: number) => { x.save(); x.filter = `blur(${blur * k}px)`; x.fillStyle = x.strokeStyle = '#fff'; x.lineJoin = 'round'; x.lineWidth = grow * k * 2; poly(x, P); x.fill(); x.stroke(); x.restore() }
  for (const s of [0, 1]) {
    blob([...q(IDX.browUp[s]), ...q(IDX.browLo[s]).reverse()], 0.035, 0.035)
    blob([...q(IDX.lidUp[s]), ...q(IDX.lidLo[s]).reverse()], 0.05, 0.03)
  }
  blob([...q(IDX.lipUp), ...q(IDX.lipLo).reverse()], 0.03, 0.035)
  blob(q([129, 98, 97, 2, 326, 327, 358, 4]), 0.02, 0.04)
  const d = x.getImageData(0, 0, w, h).data, o = new ImageData(w, h)
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const a = (j * w + i) * 4; o.data[a] = d[a + 3]; o.data[a + 1] = tex.shade.data[(j * 4 * TW + i * 4) * 4 + 1]; o.data[a + 3] = 255 }
  return o
}

/** 표준 메시 위 균일 표본(흉상 입자용): 삼각형·무게중심 */
export function sampleSurface(pos: Float32Array, count: number, seed = 5) {
  const M = subMesh(), r = rng(seed), nT = M.tri.length / 3
  const cum = new Float32Array(nT)
  let A = 0
  for (let t = 0; t < nT; t++) {
    const a = M.tri[t * 3] * 3, b = M.tri[t * 3 + 1] * 3, c = M.tri[t * 3 + 2] * 3
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2]
    A += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
    cum[t] = A
  }
  const out: { t: number; u: number; v: number; w: number }[] = []
  for (let i = 0; i < count; i++) {
    const q = ((i + r()) / count) * A
    let lo = 0, hi = nT - 1
    while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < q) lo = m + 1; else hi = m }
    let u = r(), v = r()
    if (u + v > 1) { u = 1 - u; v = 1 - v }
    out.push({ t: lo, u: 1 - u - v, v: u, w: v })
  }
  return out
}
