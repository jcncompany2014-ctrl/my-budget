/**
 * 진주 흉상 점군 — 얼굴은 메시 표면(방문자 랜드마크 그대로), 두상·귀·목·어깨는 음함수 곡면에서 미리 뽑아 둔 점을 쓴다.
 * 정점 배열: 위치3 · 법선3 · [난수, 어둠(붓선·속눈썹·오목), 종류(0 얼굴/1 몸), 페이드]
 */
import { TH, TW, sampleSurface, subMesh, type FaceTextures } from './facekit'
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
  const out = new Float32Array((S.length + nB) * BUST_STRIDE)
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
    put(p, n, r(), dark, 0, mask)
  }
  // 얼굴 비례에 두상을 맞추고, 얼굴 면이 덮는 자리의 점은 뺀다
  const top = unit[10 * 3 + 1], chin = unit[152 * 3 + 1], ks = (chin - top) / 2.497, cy = (chin + top) / 2
  const poly = OVAL.map((i) => [unit[i * 3], unit[i * 3 + 1]])
  const inside = (x: number, y: number) => {
    let c = false
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (poly[i][1] > y !== poly[j][1] > y && x < ((poly[j][0] - poly[i][0]) * (y - poly[i][1])) / (poly[j][1] - poly[i][1]) + poly[i][0]) c = !c
    return c
  }
  for (let i = 0; i < nB; i++) {
    const o = i * 6, bx = (B[o] / 32767) * 6, by = (B[o + 1] / 32767) * 6, bz = (B[o + 2] / 32767) * 6
    const y = by < 1.25 ? cy + by * ks : chin + (by - 1.248)
    if (y < chin - 0.02 && inside(bx * 1.035, cy + (y - cy) * 1.02) && (y > top + 0.46 || r() < smooth(top + 0.02, top + 0.46, y))) continue
    put([bx, y, bz], [B[o + 3] / 32767, B[o + 4] / 32767, B[o + 5] / 32767], r(), 0, 1, 1 - smooth(2.7, 4.9, by))
  }
  return out.slice(0, k * BUST_STRIDE)
}
