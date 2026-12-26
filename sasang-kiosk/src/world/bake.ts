/** 한 번만 굽는 재질 텍스처: 한지 섬유 · 노이즈 · 창살 · 매화 그림자 */
import { rng } from './math'

const cv = (w: number, h: number) => {
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  return { c, x: c.getContext('2d', { willReadFrequently: true })! }
}

/** 다 그린 뒤 한 번만 흐린다(획마다 filter를 걸면 수십 초가 걸린다) */
const soften = (c: HTMLCanvasElement, px: number) => {
  const o = cv(c.width, c.height)
  o.x.filter = `blur(${px}px)`
  o.x.drawImage(c, 0, 0)
  return o
}

/** 타일링 fbm 노이즈 512² — R 저주파, G 중주파, B 능선(섬유 결), A 백색 */
export function bakeNoise(S = 512): ImageData {
  const o = new ImageData(S, S)
  const grad = (seed: number, P: number) => { const r = rng(seed), g = new Float32Array(P * P * 2); for (let i = 0; i < P * P; i++) { const a = r() * 6.2832; g[i * 2] = Math.cos(a); g[i * 2 + 1] = Math.sin(a) } return g }
  const layer = (seed: number, base: number, oct: number, ridge = false) => {
    const out = new Float32Array(S * S)
    let amp = 0.5, tot = 0, P = base
    for (let k = 0; k < oct; k++) {
      const g = grad(seed + k * 101, P), st = P / S
      for (let y = 0; y < S; y++) {
        const fy = y * st, y0 = Math.floor(fy), ty = fy - y0, sy = ty * ty * ty * (ty * (ty * 6 - 15) + 10), ya = (y0 % P) * P, yb = ((y0 + 1) % P) * P
        for (let x = 0; x < S; x++) {
          const fx = x * st, x0 = Math.floor(fx), tx = fx - x0, sx = tx * tx * tx * (tx * (tx * 6 - 15) + 10), xa = x0 % P, xb = (x0 + 1) % P
          const d = (i: number, dx: number, dy: number) => g[i * 2] * dx + g[i * 2 + 1] * dy
          const n00 = d(ya + xa, tx, ty), n10 = d(ya + xb, tx - 1, ty), n01 = d(yb + xa, tx, ty - 1), n11 = d(yb + xb, tx - 1, ty - 1)
          const a = n00 + (n10 - n00) * sx, b = n01 + (n11 - n01) * sx
          let v = 0.5 + (a + (b - a) * sy) * 0.75
          if (ridge) v = 1 - Math.abs(v * 2 - 1)
          out[y * S + x] += v * amp
        }
      }
      tot += amp; amp *= 0.55; P *= 2
    }
    let mn = 1e9, mx = -1e9
    for (let i = 0; i < out.length; i++) { out[i] /= tot; mn = Math.min(mn, out[i]); mx = Math.max(mx, out[i]) }
    for (let i = 0; i < out.length; i++) out[i] = (out[i] - mn) / (mx - mn)
    return out
  }
  const a = layer(11, 4, 6), b = layer(37, 16, 5), c = layer(73, 8, 5, true), r = rng(5)
  for (let i = 0; i < S * S; i++) { o.data[i * 4] = a[i] * 255; o.data[i * 4 + 1] = b[i] * 255; o.data[i * 4 + 2] = c[i] * 255; o.data[i * 4 + 3] = r() * 255 }
  return o
}

/** 한지 섬유(타일링) — R 밝은 섬유, G 어두운 섬유·티끌, B 결 두께 */
export function bakeFiber(S = 1024): ImageData {
  const L = cv(S, S), D = cv(S, S), T = cv(S, S)
  const r = rng(31)
  const strand = (x: CanvasRenderingContext2D, n: number, l0: number, l1: number, w0: number, w1: number, a0: number, a1: number) => {
    x.strokeStyle = '#fff'; x.lineCap = 'round'
    for (let i = 0; i < n; i++) {
      const px = r() * S, py = r() * S, a = r() * 6.283, l = l0 + r() * r() * (l1 - l0), cu = (r() - 0.5) * 1.6
      x.lineWidth = w0 + r() * (w1 - w0); x.globalAlpha = a0 + r() * (a1 - a0)
      for (const ox of [0, S, -S]) for (const oy of [0, S, -S]) {
        if (px + ox < -l || px + ox > S + l || py + oy < -l || py + oy > S + l) continue
        x.beginPath(); x.moveTo(px + ox, py + oy)
        x.bezierCurveTo(px + ox + Math.cos(a) * l * 0.35, py + oy + Math.sin(a) * l * 0.35, px + ox + Math.cos(a + cu) * l * 0.7, py + oy + Math.sin(a + cu) * l * 0.7, px + ox + Math.cos(a + cu * 0.6) * l, py + oy + Math.sin(a + cu * 0.6) * l)
        x.stroke()
      }
    }
    x.globalAlpha = 1
  }
  strand(L.x, 2600, 10, 90, 0.5, 1.3, 0.1, 0.42)
  strand(L.x, 90, 60, 220, 0.8, 1.8, 0.2, 0.5)
  strand(D.x, 900, 8, 70, 0.5, 1.2, 0.08, 0.34)
  strand(D.x, 46, 50, 180, 0.8, 1.7, 0.25, 0.6)
  for (let i = 0; i < 260; i++) { D.x.globalAlpha = 0.2 + r() * 0.5; D.x.fillStyle = '#fff'; D.x.beginPath(); D.x.ellipse(r() * S, r() * S, 0.6 + r() * 1.8, 0.5 + r(), r() * 3, 0, 6.283); D.x.fill() }
  strand(T.x, 1500, 20, 130, 2, 7, 0.05, 0.16)
  const o = new ImageData(S, S), a = L.x.getImageData(0, 0, S, S).data, b = D.x.getImageData(0, 0, S, S).data, c = soften(T.c, 5).x.getImageData(0, 0, S, S).data
  for (let i = 0; i < S * S; i++) { o.data[i * 4] = a[i * 4 + 3]; o.data[i * 4 + 1] = b[i * 4 + 3]; o.data[i * 4 + 2] = c[i * 4 + 3]; o.data[i * 4 + 3] = 255 }
  return o
}

/** 창살(780×1180 창 기준) — R 살 앞면, G 뒤에서 비친 흐린 그림자 */
export function bakeLattice(): HTMLCanvasElement {
  const W = 780, H = 1180, k = 1
  const draw = (x: CanvasRenderingContext2D, lw: number) => {
    x.strokeStyle = '#fff'; x.lineCap = 'butt'
    const L = (a: number, b: number, c: number, d: number, w = lw) => { x.lineWidth = w; x.beginPath(); x.moveTo(a, b); x.lineTo(c, d); x.stroke() }
    // 위·아래 띠살 묶음, 가장자리 세로살, 가운데는 비운 용(用)자살 — 얼굴 자리를 비워 둔다
    const xs = [52, 104, W - 104, W - 52]
    for (const v of xs) L(v, 0, v, H)
    for (const v of [38, 76, 114]) { L(0, v, W, v); L(0, H - v, W, H - v) }
    // 완자 고리(네 귀)
    const key = (ox: number, oy: number, sx: number, sy: number) => {
      const p = (a: number, b: number) => [ox + a * sx, oy + b * sy] as const
      const seg = (a: number, b: number, c: number, d: number) => { const [x0, y0] = p(a, b), [x1, y1] = p(c, d); L(x0, y0, x1, y1) }
      seg(104, 176, 196, 176); seg(196, 114, 196, 238); seg(104, 238, 258, 238); seg(258, 114, 258, 300); seg(104, 300, 258, 300); seg(166, 238, 166, 300)
    }
    key(0, 0, 1, 1); key(W, 0, -1, 1); key(0, H, 1, -1); key(W, H, -1, -1)
  }
  const a = cv(W * k, H * k), b = cv(W * k, H * k), o = cv(W * k, H * k)
  draw(a.x, 7)
  draw(b.x, 13)
  const da = a.x.getImageData(0, 0, W, H), db = soften(b.c, 9).x.getImageData(0, 0, W, H).data
  for (let i = 0; i < W * H; i++) { da.data[i * 4] = da.data[i * 4 + 3]; da.data[i * 4 + 1] = db[i * 4 + 3]; da.data[i * 4 + 2] = 0; da.data[i * 4 + 3] = 255 }
  o.x.putImageData(da, 0, 0)
  return o.c
}

/** 매화 가지 그림자 — R 가까운 가지(또렷), G 먼 가지(흐림) */
export function bakeBranch(): HTMLCanvasElement {
  const W = 780, H = 1180
  const draw = (seed: number, blur: number, blossoms: boolean, ox: number, oy: number, dir: number, scale: number) => {
    const C = cv(W, H), x = C.x, r = rng(seed)
    x.strokeStyle = '#fff'; x.fillStyle = '#fff'; x.lineCap = 'round'
    const bloom = (px: number, py: number, s: number) => {
      const a0 = r() * 6.283
      x.globalAlpha = 0.82
      for (let i = 0; i < 5; i++) { const a = a0 + (i / 5) * 6.283; x.beginPath(); x.ellipse(px + Math.cos(a) * s * 0.62, py + Math.sin(a) * s * 0.62, s * 0.52, s * 0.44, a, 0, 6.283); x.fill() }
      x.globalAlpha = 1
    }
    const grow = (px: number, py: number, a: number, l: number, w: number, d: number) => {
      const n = 5 + Math.floor(r() * 3)
      for (let i = 0; i < n; i++) {
        const na = a + (r() - 0.5) * 0.62, st = (l / n) * (0.7 + r() * 0.6), qx = px + Math.cos(na) * st, qy = py + Math.sin(na) * st
        x.lineWidth = Math.max(1.1, w * (1 - (i / n) * 0.55)) * scale
        x.beginPath(); x.moveTo(px, py); x.lineTo(qx, qy); x.stroke()
        px = qx; py = qy; a = na * 0.7 + a * 0.3
        if (d > 0 && r() < 0.72) grow(px, py, a + (r() < 0.5 ? -1 : 1) * (0.5 + r() * 0.7), l * (0.38 + r() * 0.3), w * 0.5, d - 1)
        if (d < 2 && r() < 0.42) (blossoms && r() < 0.62 ? bloom(px, py, (7 + r() * 8) * scale) : (() => { x.beginPath(); x.arc(px + (r() - 0.5) * 6, py + (r() - 0.5) * 6, (2.4 + r() * 2.6) * scale, 0, 6.283); x.fill() })())
      }
    }
    grow(ox, oy, dir, 760 * scale, 17, 3)
    return soften(C.c, blur).x.getImageData(0, 0, W, H).data
  }
  const a = draw(2027, 2.2, true, W + 30, 150, Math.PI * 0.86, 1), b = draw(515, 9, true, -30, 40, Math.PI * 0.2, 0.85)
  const o = cv(W, H), im = o.x.createImageData(W, H)
  for (let i = 0; i < W * H; i++) { im.data[i * 4] = a[i * 4 + 3]; im.data[i * 4 + 1] = b[i * 4 + 3]; im.data[i * 4 + 3] = 255 }
  o.x.putImageData(im, 0, 0)
  return o.c
}

/** 점묘 타일(256² · 32칸, 이어 붙음) — R 점 중심에서의 거리(1 중심 → 0), G 점마다 다른 난수. 어떤 배율로 확대해도 점이 또렷하다 */
export function bakeStipple(S = 256, N = 32): ImageData {
  const o = new ImageData(S, S), r = rng(19), c = S / N, P: { x: number; y: number; v: number }[] = []
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) P.push({ x: (i + 0.5 + (j % 2) * 0.5 + (r() - 0.5) * 0.6) * c, y: (j + 0.5 + (r() - 0.5) * 0.6) * c, v: r() })
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const ci = Math.floor(x / c), cj = Math.floor(y / c)
    let b = 1e9, v = 0
    for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
      const q = P[((cj + dj + N) % N) * N + ((ci + di + N) % N)]
      let dx = Math.abs(q.x - x - 0.5), dy = Math.abs(q.y - y - 0.5)
      dx = Math.min(dx, S - dx % S); dy = Math.min(dy, S - dy % S)
      const d = Math.hypot(dx % S, dy % S)
      if (d < b) { b = d; v = q.v }
    }
    const k = (y * S + x) * 4
    o.data[k] = Math.max(0, 1 - b / (c * 0.72)) * 255; o.data[k + 1] = v * 255; o.data[k + 3] = 255
  }
  return o
}
