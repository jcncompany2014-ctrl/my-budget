/**
 * 진주 흉상 점군 — 얼굴은 메시 표면(방문자 랜드마크 그대로), 두상·귀·목·어깨는 음함수 곡면에서 미리 뽑아 둔 점을 쓴다.
 * 정점 배열: 위치3 · 법선3 · [난수, 어둠(붓선·속눈썹·오목), 종류(0 얼굴/1 몸), 페이드]
 */
import { TH, TW, sampleSurface, subMesh, type FaceTextures } from './facekit'
import { collar } from './collar'
import { clamp, rng, smooth } from './math'

export const BUST_STRIDE = 10

type V3 = [number, number, number]
const len = Math.hypot

/** 미리 구운 몸체 점군(design/bust-gen.ts) */
let bodyPts: Int16Array | null = null
export async function loadBody() {
  if (bodyPts) return
  const url = (await import('../assets/body.bin?inline')).default
  const b = atob(url.slice(url.indexOf(',') + 1)), u = new Uint8Array(b.length)
  for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i)
  bodyPts = new Int16Array(u.buffer)
}

/** 두개골(design/bust-gen.ts 와 같은 타원체)과 머리카락 */
const SK = { c: [0, -0.66, -0.86], r: [1.0, 1.2, 1.26] }, N_HAIR = 46000, N_TRIM = 6000
/** 귀 위에서 끝나고 뒤로 갈수록 내려간다 */
const hairEnd = (z: number) => -0.68 + 0.40 * smooth(-0.30, -0.80, z) + 0.6 * smooth(-0.98, -1.5, z)
/** 옷감은 살짝 가라앉히고 동정은 희게(음수 = 밝게) */
const cloth = (x: number, y: number) => { const c = collar(x, y); return c.trim > 0.5 ? -0.45 : c.open > 0.5 ? 0 : c.band > 0.5 ? 0.62 : 0.2 }

const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]

/** unit: 468점(얼굴 단위 좌표) */
export function buildBust(unit: Float32Array, tex: FaceTextures, nFace = 42000): Float32Array {
  const M = subMesh()
  const pos = new Float32Array(M.n * 3), nor = new Float32Array(M.n * 3)
  M.eval(unit, pos, nor)
  const S = sampleSurface(pos, nFace, 11), r = rng(909)
  const F = tex.feat.data, H = tex.shade.data
  const eyes = [[33, 133, 159, 145], [263, 362, 386, 374]].map(([o, i, u, l]) => ({
    x: (unit[o * 3] + unit[i * 3]) / 2, y: (unit[u * 3 + 1] + unit[l * 3 + 1]) / 2,
    hw: Math.abs(unit[o * 3] - unit[i * 3]) / 2, hh: 0.1,
  }))
  const B = bodyPts ?? new Int16Array(0), nB = B.length / 6
  const out = new Float32Array((S.length + nB + N_HAIR + N_TRIM) * BUST_STRIDE)
  let k = 0
  const put = (p: V3, n: V3, seed: number, dark: number, kind: number, fade: number) => { out.set([...p, ...n, seed, dark, kind, fade], k * BUST_STRIDE); k++ }
  for (const s of S) {
    const ia = M.tri[s.t * 3], ib = M.tri[s.t * 3 + 1], ic = M.tri[s.t * 3 + 2]
    const g = (a: Float32Array, c: number) => a[ia * 3 + c] * s.u + a[ib * 3 + c] * s.v + a[ic * 3 + c] * s.w
    const u = M.uv[ia * 2] * s.u + M.uv[ib * 2] * s.v + M.uv[ic * 2] * s.w
    const v = M.uv[ia * 2 + 1] * s.u + M.uv[ib * 2 + 1] * s.v + M.uv[ic * 2 + 1] * s.w
    const o = (clamp(Math.round(v * TH), 0, TH - 1) * TW + clamp(Math.round(u * TW), 0, TW - 1)) * 4
    const eye = F[o + 2] / 255, line = F[o] / 255, cav = H[o] / 255, mask = H[o + 1] / 255, lash = H[o + 3] / 255
    const p: V3 = [g(pos, 0), g(pos, 1), g(pos, 2)]
    let n: V3 = [g(nor, 0), g(nor, 1), g(nor, 2)]
    // 감은 눈꺼풀의 둥근 부피
    for (const E of eyes) {
      const ex = (p[0] - E.x) / (E.hw * 1.15), ey = (p[1] - E.y) / (E.hh * 1.5), q = ex * ex + ey * ey
      if (q < 1) { const w = (1 - q) * 0.75; n = [n[0] + ex * w, n[1] + ey * w * 1.5, n[2]] }
    }
    const l = len(...n) || 1
    n = [n[0] / l, n[1] / l, n[2] / l]
    const dark = clamp(Math.max(lash, line * (1 - eye) * 0.72, cav * 0.62 * (1 - eye)))
    // 머리카락 아래로 들어가는 이마 끝은 성글어진다
    put(p, n, r(), dark, 0, mask * (0.25 + 0.75 * smooth(unit[31] - 0.01, unit[31] + 0.17, p[1])))
  }
  // 얼굴 비례에 두상을 맞추고, 얼굴 면이 덮는 자리의 점은 뺀다
  const top = unit[10 * 3 + 1], chin = unit[152 * 3 + 1], ks = (chin - top) / 2.497, cy = (chin + top) / 2
  const poly = OVAL.map((i) => [unit[i * 3], unit[i * 3 + 1]])
  const inside = (x: number, y: number) => {
    let c = false
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (poly[i][1] > y !== poly[j][1] > y && x < ((poly[j][0] - poly[i][0]) * (y - poly[i][1])) / (poly[j][1] - poly[i][1]) + poly[i][0]) c = !c
    return c
  }
  let nT = 0
  for (let i = 0; i < nB; i++) {
    const o = i * 6, bx = (B[o] / 32767) * 6, by = (B[o + 1] / 32767) * 6, bz = (B[o + 2] / 32767) * 6
    const y = by < 1.25 ? cy + by * ks : chin + (by - 1.248)
    // 머리카락이 덮는 두피
    if (by < hairEnd(bz) && Math.abs(len(bx / SK.r[0], (by - SK.c[1]) / SK.r[1], (bz - SK.c[2]) / SK.r[2]) - 1) < 0.07) continue
    if (y < chin - 0.02 && inside(bx * 1.035, cy + (y - cy) * 1.02) && (y > top + 0.46 || r() < smooth(top + 0.02, top + 0.46, y))) continue
    // 동정은 촘촘해야 흰 띠로 읽힌다
    if (by > 1.6 && bz > -1.1 && nT < N_TRIM - 6 && collar(bx, by).trim > 0.5) for (let j = 0; j < 6; j++) {
      const qx = bx + (r() - 0.5) * 0.09, qy = by + (r() - 0.5) * 0.09
      if (collar(qx, qy).trim < 0.5) continue
      const nx = B[o + 3] / 32767, ny = B[o + 4] / 32767, nz = Math.max(0.3, B[o + 5] / 32767)
      put([qx, chin + (qy - 1.248), bz - ((qx - bx) * nx + (qy - by) * ny) / nz], [nx, ny, nz], r(), -0.45, 1, 1 - smooth(2.6, 4.4, qy)); nT++
    }
    put([bx, y, bz], [B[o + 3] / 32767, B[o + 4] / 32767, B[o + 5] / 32767], r(), by > 1.6 && bz > -1.1 ? cloth(bx, by) : 0, 1, 1 - smooth(3.1, 5.0, by))
  }
  /* 빗어 넘긴 머리: 머리선에서 뒤통수의 한 점으로 모이는 가닥을 따라 입자를 놓는다 */
  const Q: V3 = [0, -0.62, -0.785], U: V3 = [1, 0, 0], V: V3 = [0, 0.785, -0.62], nS = 760
  const hash = (i: number, m: number) => Math.abs(Math.sin((i + 1) * m) * 43758.5453) % 1
  for (let i = 0; i < N_HAIR; i++) {
    const id = Math.floor(r() * nS), lock = Math.floor(id / 9 + hash(Math.floor(id / 4), 3.7) * 0.8), h = hash(id, 78.233), h2 = hash(id, 12.9898), L = hash(lock, 41.17), wild = hash(id, 5.31) > 0.965 ? 1 : 0
    const a = ((id + 0.5 + (r() - 0.5) * 0.5) / nS) * Math.PI * 2, th = 2.6 * r() ** 0.8
    // 타래마다 다른 결로 굽이친다
    const wa = a + Math.sin(th * 1.9 + L * 6) * 0.05 * (0.4 + L) + Math.sin(th * 5 + h * 6) * 0.012 * (1 + wild * 3), ca = Math.cos(wa), sa = Math.sin(wa), st = Math.sin(th), ct = Math.cos(th)
    const d: V3 = [Q[0] * ct + (U[0] * ca + V[0] * sa) * st, Q[1] * ct + (U[1] * ca + V[1] * sa) * st, Q[2] * ct + (U[2] * ca + V[2] * sa) * st]
    if (d[2] < -0.45) continue
    const R = 1.045 + 0.022 * L + 0.012 * h + wild * 0.035 * Math.max(0, Math.sin(th * 3 + h * 9)), x = SK.c[0] + d[0] * SK.r[0] * R, by = SK.c[1] + d[1] * SK.r[1] * R, z = SK.c[2] + d[2] * SK.r[2] * R
    if (by > hairEnd(z) - 0.12 * h2) continue
    const y = cy + by * ks, line = top + 0.05 + 0.13 * h2 + 0.05 * L + 0.22 * x * x
    // 이마 선: 가닥마다 어긋나게, 잔머리처럼 성글게 시작한다
    const root = inside(x * 1.02, y) ? (line - y) / 0.2 : 1
    if (root < 0 || (root < 1 && r() > 0.35 + 0.65 * root)) continue
    let n: V3 = [d[0] / SK.r[0] + (h - 0.5) * 0.5, d[1] / SK.r[1], d[2] / SK.r[2]]
    const l = len(...n); n = [n[0] / l, n[1] / l, n[2] / l]
    // 타래 밝기 × 가닥 밝기 + 윗머리를 두르는 윤기(타래마다 높낮이가 어긋난다)
    const gloss = Math.exp(-(((d[1] + 0.74 - 0.10 * (L - 0.5)) / 0.11) ** 2)) * 1.1 + Math.exp(-(((d[1] + 0.30 + 0.1 * L) / 0.15) ** 2)) * 0.35
    put([x, y, z], n, r(), 1 - (0.16 + 0.26 * (0.4 + 0.6 * L) * h + gloss * (0.25 + 0.75 * h * h) * (0.62 + 0.55 * L) + 0.18 * (1 - Math.min(1, root))), 1, 1)
  }
  return out.slice(0, k * BUST_STRIDE)
}
