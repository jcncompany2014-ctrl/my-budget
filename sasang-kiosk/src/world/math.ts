export const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v))
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k
export const smooth = (a: number, b: number, v: number) => { const k = clamp((v - a) / (b - a)); return k * k * (3 - 2 * k) }

export type Ease = (k: number) => number
export const ease = {
  lin: (k: number) => k,
  sine: (k: number) => 0.5 - Math.cos(Math.PI * k) / 2,
  out: (k: number) => 1 - (1 - k) ** 3,
  outQ: (k: number) => 1 - (1 - k) ** 5,
  in: (k: number) => k * k,
  inOut: (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2),
  expo: (k: number) => (k >= 1 ? 1 : 1 - 2 ** (-10 * k)),
  back: (k: number) => { const c = 1.4; return 1 + (c + 1) * (k - 1) ** 3 + c * (k - 1) ** 2 },
} satisfies Record<string, Ease>

/** 시드 난수(같은 시드면 같은 그림) */
export function rng(seed = 7) {
  let s = seed % 2147483647
  if (s <= 0) s += 2147483646
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646
}

export type P2 = { x: number; y: number }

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

/** 폴리라인 위 길이 비율 t의 점 */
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

/** 붓선: 폴리라인을 따라 폭 prof(t)px 로 칠한 면 */
export function brush(x: CanvasRenderingContext2D, P0: P2[], prof: (t: number) => number, alpha = 1, n = 8) {
  const P = smoothPath(P0, n)
  if (P.length < 2) return
  const cum = [0]
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y))
  const T = cum[cum.length - 1] || 1
  const L: P2[] = [], R: P2[] = []
  for (let i = 0; i < P.length; i++) {
    const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)]
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1
    const tx = (b.x - a.x) / l, ty = (b.y - a.y) / l, w = Math.max(0, prof(cum[i] / T)) / 2
    L.push({ x: P[i].x - ty * w, y: P[i].y + tx * w })
    R.push({ x: P[i].x + ty * w, y: P[i].y - tx * w })
  }
  x.save()
  x.globalAlpha *= alpha
  x.beginPath()
  x.moveTo(L[0].x, L[0].y)
  for (const p of L) x.lineTo(p.x, p.y)
  for (let i = R.length - 1; i >= 0; i--) x.lineTo(R[i].x, R[i].y)
  x.closePath()
  x.fill()
  x.restore()
}
