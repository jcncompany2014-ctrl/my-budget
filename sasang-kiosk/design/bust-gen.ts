/**
 * 흉상 몸체 점군 생성기(개발 도구) — 두상·귀·목·어깨를 매끈하게 이은 음함수 곡면(SDF)에서 뽑아 src/assets/body.bin 으로 굽는다.
 *   node design/make-bust.cjs   (개발 서버가 떠 있어야 한다)
 * 형식: Int16 × 6 [위치 xyz ÷ 6, 법선 xyz] × 32767. 단위: 얼굴 반폭 1, y 아래 +, z 앞 +
 */
import { collar } from '../src/world/collar'
import { clamp, rng, smooth } from '../src/world/math'

type V3 = [number, number, number]
const len = Math.hypot
const ell = (p: V3, c: V3, r: V3) => {
  const x = (p[0] - c[0]) / r[0], y = (p[1] - c[1]) / r[1], z = (p[2] - c[2]) / r[2]
  const k0 = len(x, y, z), k1 = len(x / r[0], y / r[1], z / r[2])
  return k1 < 1e-6 ? -Math.min(...r) : (k0 * (k0 - 1)) / k1
}
const cap = (p: V3, a: V3, b: V3, ra: number, rb = ra) => {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2], px = p[0] - a[0], py = p[1] - a[1], pz = p[2] - a[2]
  const t = clamp((px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz))
  return len(px - bx * t, py - by * t, pz - bz * t) - (ra + (rb - ra) * t)
}
const smin = (a: number, b: number, k: number) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25 }

/** 좌우 대칭 흉상(얼굴 단위: 반폭 1, y 아래 +, z 앞 +) */
function body(x: number, y: number, z: number) {
  const p: V3 = [Math.abs(x), y, z]
  let d = ell(p, [0, -0.66, -0.86], [1.0, 1.2, 1.26]) // 두개
  d = smin(d, ell(p, [0, 0.36, -0.55], [0.82, 0.86, 0.72]), 0.35) // 아래 얼굴 속
  d = smin(d, cap(p, [0, 0.75, -0.85], [0, 2.3, -1.02], 0.56, 0.62), 0.26) // 목
  d = smin(d, cap(p, [0.6, 0.62, -0.92], [0.17, 2.34, -0.5], 0.13, 0.09), 0.2) // 흉쇄유돌근
  d = smin(d, cap(p, [0.1, 1.95, -1.12], [1.75, 2.66, -1.1], 0.34, 0.32), 0.7) // 승모근
  d = smin(d, ell(p, [0, 3.95, -1.12], [2.12, 1.62, 0.86]), 0.55) // 흉곽
  d = smin(d, ell(p, [2.02, 2.95, -1.08], [0.62, 0.56, 0.56]), 0.45) // 어깨
  d = smin(d, cap(p, [2.18, 3.0, -1.08], [2.5, 5.4, -1.05], 0.46, 0.4), 0.3) // 팔
  d = smin(d, cap(p, [0.16, 2.44, -0.46], [1.75, 2.5, -0.86], 0.075, 0.07), 0.16) // 쇄골
  return d
}
/** 저고리: 몸보다 넉넉하고 매끈한 겉옷. 깃은 겉으로 도드라진다 */
function robe(x: number, y: number, z: number) {
  const p: V3 = [Math.abs(x), y, z]
  let d = cap(p, [0, 1.55, -1.0], [0, 2.7, -1.02], 0.66, 0.9)
  d = smin(d, cap(p, [0.1, 2.12, -1.1], [1.75, 2.74, -1.1], 0.36, 0.40), 0.75)
  d = smin(d, ell(p, [0, 4.0, -1.1], [2.16, 1.75, 0.94]), 0.6)
  d = smin(d, cap(p, [2.0, 2.98, -1.08], [2.72, 5.5, -1.05], 0.56, 0.66), 0.42)
  const c = collar(x, y)
  // 앞섶만 벌어진다. 깃과 동정은 두께가 있다
  const front = smooth(-1.25, -0.85, z)
  return d - 0.05 * c.band * front + 0.4 * c.open * front
}
function ear(x: number, y: number, z: number) {
  const p: V3 = [Math.abs(x), y, z]
  let d = ell(p, [1.05, -0.16, -0.86], [0.1, 0.33, 0.2])
  d = smin(d, ell(p, [1.0, 0.2, -0.8], [0.07, 0.2, 0.1]), 0.12) // 길게 내려온 귓불
  const hollow = ell(p, [1.13, -0.17, -0.84], [0.09, 0.2, 0.11])
  return Math.max(d, -hollow)
}
const sdf = (x: number, y: number, z: number) => Math.min(smin(body(x, y, z), ear(x, y, z), 0.06), y > 1.2 ? robe(x, y, z) : 9)

/** 높이별 밀도: 머리는 얼굴 입자만큼 촘촘하게, 가슴 아래는 성글게 */
const dens = (y: number) => (y < 1.3 ? 1 : y < 3.1 ? 1 - ((y - 1.3) / 1.8) * 0.42 : Math.max(0.1, 0.58 - (y - 3.1) * 0.3))
export function generate(count = 76000): Int16Array {
  const r = rng(4242), out = new Int16Array(count * 6), e = 0.01
  let n = 0
  for (let guard = 0; n < count && guard < 3e7; guard++) {
    const x = (r() * 2 - 1) * 2.95, y = -1.95 + r() * 7.0, z = -2.0 + r() * 2.5
    if (r() > dens(y)) continue
    let d = Math.min(body(x, y, z), y > 1.2 ? robe(x, y, z) : 9)
    if (Math.abs(d) > 0.09 && (Math.abs(Math.abs(x) - 1.06) > 0.22 || y < -0.6 || y > 0.55)) continue
    d = sdf(x, y, z)
    if (Math.abs(d) > 0.03) continue
    const nx = sdf(x + e, y, z) - sdf(x - e, y, z), ny = sdf(x, y + e, z) - sdf(x, y - e, z), nz = sdf(x, y, z + e) - sdf(x, y, z - e)
    const l = len(nx, ny, nz) || 1
    if (nz / l < -0.32) continue
    const q = [(x - (nx / l) * d) / 6, (y - (ny / l) * d) / 6, (z - (nz / l) * d) / 6, nx / l, ny / l, nz / l]
    for (let i = 0; i < 6; i++) out[n * 6 + i] = Math.round(Math.max(-1, Math.min(1, q[i])) * 32767)
    n++
  }
  return out.slice(0, n * 6)
}
