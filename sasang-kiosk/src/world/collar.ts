/** 저고리 깃 — 흉상의 몸체를 굽는 도구와 화면이 같은 선을 쓴다. 단위: 얼굴 반폭 1, y 아래 + */
import { clamp, smooth } from './math'

/** 깃의 안쪽 선: 위에 덮는 자락(보는 이의 오른쪽 목 → 왼쪽 가슴)과 속 자락 */
const OVER = [0.66, 1.72, -0.62, 3.75] as const
const UNDER = [-0.66, 1.72, 0.18, 3.02] as const

/** 선분까지의 부호 있는 거리(+ 겉옷 쪽, − 벌어진 목 쪽)와 선 위의 자리 */
const side = (x: number, y: number, [x0, y0, x1, y1]: readonly [number, number, number, number], sg: number) => {
  const dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy), t = ((x - x0) * dx + (y - y0) * dy) / l / l
  // 목을 따라 살짝 휜다
  const bow = 0.10 * Math.sin(Math.PI * clamp(t)) * sg
  return { d: (((x - x0) * dy - (y - y0) * dx) / l) * sg + bow * sg, t }
}
export function collar(x: number, y: number) {
  const a = side(x, y, OVER, 1), b = side(x, y, UNDER, -1), w = 0.27
  const over = a.t > -0.12 && a.t < 1.02 ? smooth(-0.02, 0.01, a.d) * (1 - smooth(w - 0.01, w + 0.02, a.d)) : 0
  const under = b.t > -0.12 && a.d < 0 ? smooth(-0.02, 0.01, b.d) * (1 - smooth(w - 0.01, w + 0.02, b.d)) : 0
  // 동정: 깃 안쪽의 흰 띠
  const trim = Math.max(over * (1 - smooth(0.075, 0.09, a.d)) * (a.t < 0.72 ? 1 : 0), under * (1 - smooth(0.075, 0.09, b.d)))
  return { band: Math.max(over, under), trim, open: smooth(0.01, -0.03, a.d) * smooth(0.01, -0.03, b.d) }
}
