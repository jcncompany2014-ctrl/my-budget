/**
 * 형상도(形象圖) — 방문자의 답과 비율로만 그리는 그림. 같은 값이면 언제나 같은 그림이 나온다.
 *  · 짜임은 조선의 천문도(천상열차분야지도)에서 빌렸다: 둘레의 365눈금, 열두 구역, 비켜 앉은 고리
 *  · 구역 하나가 물음 하나, 별 하나가 고른 답이다. 가운데에 가까울수록 결과 체질과 가까운 답이다
 *  · 가운데 얼굴선은 사진이 아니라 잰 비율에 표준 얼굴을 맞춰 그린 것이다
 */
import { CONSTITUTIONS, type TypeKey } from '../data/constitutions'
import { questionsFor } from '../data/questions'
import { NEUTRAL, IDX } from '../world/facekit'
import { dialStars } from '../ui/Dial'
import { brush, clamp, lerp, rng, smooth, smoothPath, type P2 } from '../world/math'
import type { FaceMetrics } from './face'
import type { Result } from './scoring'
import { flat } from './story'

const mean = (...v: number[]) => v.reduce((a, b) => a + b, 0) / v.length

/** 표준 얼굴을 잰 비율에 맞춘다(반폭 1, y 아래 +, 가운데 0) */
export function faceFrom(m: FaceMetrics): P2[] {
  const N = NEUTRAL, W = N[454].x - N[234].x, cx = (N[454].x + N[234].x) / 2
  const P = N.map((p) => ({ x: ((p.x - cx) / W) * 2, y: ((p.y - 0.5) / W) * 2 }))
  // 세로: 이마 끝·눈썹·코밑·턱 끝 네 자리를 삼정 비율에 맞춘다
  const H = 2 * m.faceRatio, tot = H / (m.upper / 1.55 + m.middle + m.lower)
  const from = [P[10].y, mean(P[105].y, P[334].y), P[2].y, P[152].y]
  const to = [0, (m.upper * tot) / 1.55, (m.upper / 1.55 + m.middle) * tot, H].map((v) => v - H / 2)
  const fy = (y: number) => { const i = y < from[1] ? 0 : y < from[2] ? 1 : 2; return to[i] + ((y - from[i]) / (from[i + 1] - from[i])) * (to[i + 1] - to[i]) }
  // 가로: 광대는 그대로 두고 턱과 이마 폭을 맞춘다
  const jaw = (m.jawRatio * 2) / (P[397].x - P[172].x), brow = (m.foreheadRatio * 2) / (P[284].x - P[54].x)
  const cy = P[234].y, jy = P[172].y, by = P[54].y
  const sx = (y: number) => (y > cy ? lerp(1, jaw, smooth(cy, jy, y)) : lerp(1, brow, smooth(cy, by, y)))
  const Q = P.map((p) => ({ x: p.x * sx(p.y), y: fy(p.y) }))
  // 이목구비는 제자리에서 크기와 기울기만 맞춘다
  const local = (ids: number[], c: P2, kx: number, ky: number, rot = 0) => {
    const co = Math.cos(rot), si = Math.sin(rot)
    for (const i of new Set(ids)) { const x = (Q[i].x - c.x) * kx, y = (Q[i].y - c.y) * ky; Q[i] = { x: c.x + x * co - y * si, y: c.y + x * si + y * co } }
  }
  const dist = (a: number, b: number) => Math.hypot(Q[a].x - Q[b].x, Q[a].y - Q[b].y)
  const eyeW = mean(dist(33, 133), dist(362, 263)), span = dist(133, 362) + eyeW, ew = span / (1 + m.eyeGap)
  for (const [s, o, i, up, lo] of [[0, 33, 133, 159, 145], [1, 263, 362, 386, 374]] as const) {
    const c = { x: (Q[o].x + Q[i].x) / 2, y: (Q[o].y + Q[i].y) / 2 }
    const now = Math.atan2(Q[i].y - Q[o].y, Math.abs(Q[i].x - Q[o].x)), want = (m.canthus * Math.PI) / 180
    const ids = [...IDX.lidUp[s], ...IDX.lidLo[s], ...IDX.crease[s]]
    // 눈머리와 눈꼬리를 먼저 눕혀 놓고 크기를 맞춘 뒤 기울인다
    const flip = s ? -1 : 1
    local(ids, c, 1, 1, -now * flip)
    local(ids, c, ew / dist(o, i), (m.eyeOpen * ew) / Math.max(1e-3, dist(up, lo)))
    local(ids, c, 1, 1, want * flip)
    local([...IDX.browUp[s], ...IDX.browLo[s]], { x: c.x, y: mean(...IDX.browUp[s].map((j) => Q[j].y)) }, lerp(1, ew / eyeW, 0.6), 1, (want - now) * flip * 0.5)
  }
  const nose = [129, 358, 98, 327, 48, 278, 64, 294, 219, 439, 240, 460], lips = [...IDX.lipUp, ...IDX.lipLo, ...IDX.mouth, 14]
  local(nose, { x: 0, y: Q[2].y }, (m.noseRatio * 2) / dist(129, 358), 1)
  const mw = m.mouthRatio * 2, mc = { x: 0, y: mean(Q[61].y, Q[291].y) }
  local(lips, mc, mw / dist(61, 291), 1)
  local(lips, mc, 1, (m.lipRatio * mw) / Math.max(1e-3, dist(0, 13) + dist(14, 17)))
  return Q
}

export interface ChartData { result: Result; answers: Record<string, number>; metrics: FaceMetrics | null }
export interface Star { id: string; hanja: string; label: string; ang: number; r: number; /** 문진 때 놓였던 자리(같은 눈금) */ r0: number; size: number; type: TypeKey | null; to: string }

/** 별자리: 물음마다 하나. r 0(결과 체질과 같은 답) → 1(가장 먼 답), 어느 쪽도 아닌 답은 r 1 바깥 고리에 빈 별로 */
export function stars({ result: r, answers }: ChartData): Star[] {
  const list = questionsFor(r.engine), order = [...r.types].sort((a, b) => r.shown[b] - r.shown[a])
  const from = dialStars(list, answers)
  return list.map((q, i) => {
    const o = q.options[answers[q.id]], score = o ? Object.entries(o.score).filter(([k, v]) => v && order.includes(k as TypeKey)) as [TypeKey, number][] : []
    const sum = score.reduce((a, [, v]) => a + v, 0), top = [...score].sort((a, b) => b[1] - a[1] || order.indexOf(a[0]) - order.indexOf(b[0]))[0]
    return {
      id: q.id, hanja: q.categoryHanja, label: q.category, ang: ((i + 0.5) / list.length) * Math.PI * 2 - Math.PI / 2,
      r: sum ? score.reduce((a, [k, v]) => a + order.indexOf(k) * v, 0) / sum / Math.max(1, order.length - 1) : 1.28,
      r0: from[i].c == null ? 1.28 : from[i].none ? 1.28 : (from[i].r - 190) / 28,
      size: top ? Math.min(3, top[1]) : 0, type: top?.[0] ?? null, to: o?.label ?? '',
    }
  })
}

export interface Theme { line: string; faint: string; text: string; paper: string; glow: boolean }
export const INK: Theme = { line: '#2a2018', faint: 'rgba(60,42,24,.34)', text: '#3b2f25', paper: '#f1e2c4', glow: false }
export const NIGHT: Theme = { line: '#e9c88f', faint: 'rgba(217,177,121,.34)', text: '#e8d5b0', paper: '#0b0806', glow: true }

/** (0,0)을 가운데로, 반지름 R 안에 그린다. k 는 0~1 로 자라나는 정도 */
export function drawChart(x: CanvasRenderingContext2D, R: number, d: ChartData, th: Theme = INK, k = 1) {
  const S = stars(d), n = S.length, U = R / 480, r = rng(23)
  const ring = (rad: number, w: number, col: string, a = 1) => { x.save(); x.globalAlpha *= a; x.strokeStyle = col; x.lineWidth = w * U; x.beginPath(); x.arc(0, 0, rad, 0, Math.PI * 2); x.stroke(); x.restore() }
  const at = (a: number, rad: number): P2 => ({ x: Math.cos(a) * rad, y: Math.sin(a) * rad })
  const part = (a: number, b: number) => smooth(a, b, k)
  const inner = R * 0.36, near = R * 0.45, far = R * 0.73, edge = R * 0.835
  x.save()
  x.lineCap = 'round'; x.lineJoin = 'round'
  // 둘레: 겹테와 365눈금
  const rim = part(0, 0.25)
  ring(R * 0.985, 2.4, th.line, rim); ring(R * 0.968, 0.9, th.line, rim); ring(edge, 1.3, th.line, rim); ring(inner, 1.3, th.line, rim)
  x.strokeStyle = th.line
  for (let i = 0; i < 365; i++) {
    if (i / 365 > part(0, 0.4)) break
    const a = (i / 365) * Math.PI * 2 - Math.PI / 2, long = i % 5 === 0
    const p = at(a, R * 0.968), q = at(a, R * (long ? 0.948 : 0.957))
    x.globalAlpha = long ? 0.8 : 0.45; x.lineWidth = (long ? 1.2 : 0.8) * U
    x.beginPath(); x.moveTo(p.x, p.y); x.lineTo(q.x, q.y); x.stroke()
  }
  x.globalAlpha = 1
  // 구역을 가르는 줄과 세 체질의 고리
  x.strokeStyle = th.faint; x.lineWidth = 1.1 * U
  for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2 - Math.PI / 2, g = part(0.08, 0.4), p = at(a, inner), q = at(a, lerp(inner, R * 0.948, g)); x.beginPath(); x.moveTo(p.x, p.y); x.lineTo(q.x, q.y); x.stroke() }
  const types = d.result.types.length
  x.setLineDash([2 * U, 7 * U])
  for (let i = 0; i < types; i++) ring(lerp(near, far, i / (types - 1)), 1.6, th.line, 0.42 * rim)
  x.setLineDash([])
  // 비켜 앉은 고리: 몸의 결(오른쪽일수록 뜨겁고, 위로 갈수록 소화가 튼튼하다)
  const dm = d.result.dims, ox = clamp(dm.heat, -1, 1) * R * 0.09, oy = -clamp(dm.digest, -1, 1) * R * 0.09
  x.save(); x.translate(ox, oy); ring(R * 0.585, 1.5, '#c5311d', 0.55 * part(0.2, 0.5)); x.restore()
  // 물음의 이름
  x.fillStyle = th.text; x.textAlign = 'center'; x.textBaseline = 'middle'
  S.forEach((s, i) => {
    const p = at(s.ang, R * 0.89), a = part(0.1 + (i / n) * 0.3, 0.3 + (i / n) * 0.3), cs = [...s.hanja]
    x.save(); x.globalAlpha = a * (s.type ? 1 : 0.6); x.translate(p.x, p.y); x.rotate(s.ang + Math.PI / 2 + (Math.sin(s.ang) > 0.2 ? Math.PI : 0))
    x.font = `400 ${(cs.length > 1 ? 35 : 39) * U}px "Noto Serif KR", serif`
    cs.forEach((c, j) => x.fillText(c, (j - (cs.length - 1) / 2) * 42 * U, 0))
    x.restore()
  })
  // 별과 별을 잇는 줄
  // 처음에는 문진 때 켜진 자리 그대로였다가, 저마다 제 체질을 찾아 옮겨 간다
  const go = S.map((_, i) => part(0.58 + (i / n) * 0.12, 0.84 + (i / n) * 0.12))
  const pos = S.map((s, i) => at(s.ang, lerp(near, far, lerp(s.r0, s.r, go[i]))))
  const join = part(0.24, 0.55) * n
  x.fillStyle = th.line; x.strokeStyle = th.line
  for (let i = 0; i < n; i++) {
    const g = clamp(join - i); if (!g) break
    const a = pos[i], b = pos[(i + 1) % n]
    x.save(); x.globalAlpha = 0.72; x.lineWidth = 1.7 * U; x.beginPath(); x.moveTo(a.x, a.y); x.lineTo(lerp(a.x, b.x, g), lerp(a.y, b.y, g)); x.stroke(); x.restore()
  }
  S.forEach((s, i) => {
    const g = part(0.2 + (i / n) * 0.32, 0.3 + (i / n) * 0.32), p = pos[i]
    if (!g) return
    const rad = (s.type ? 8.5 + s.size * 3 : 8) * U * g, col = s.type ? CONSTITUTIONS[s.type].color : th.line
    x.save(); x.translate(p.x, p.y)
    if (th.glow && s.type) { const G = x.createRadialGradient(0, 0, 0, 0, 0, rad * 4.2); G.addColorStop(0, `${col}aa`); G.addColorStop(1, `${col}00`); x.fillStyle = G; x.beginPath(); x.arc(0, 0, rad * 4.2, 0, 6.3); x.fill() }
    x.fillStyle = th.paper; x.beginPath(); x.arc(0, 0, rad + 3.5 * U, 0, 6.3); x.fill()
    if (s.type) {
      // 돌가루 물감처럼 조금 고르지 않은 원
      x.fillStyle = '#c98a35'; x.beginPath()
      for (let j = 0; j < 22; j++) { const t = (j / 22) * Math.PI * 2, v = rad * (0.94 + r() * 0.13); x[j ? 'lineTo' : 'moveTo'](Math.cos(t) * v, Math.sin(t) * v) }
      x.closePath(); x.fill(); if (go[i]) { x.save(); x.globalAlpha *= go[i]; x.fillStyle = col; x.fill(); x.restore() }
      if (th.glow) { x.fillStyle = 'rgba(255,248,230,.85)'; x.beginPath(); x.arc(0, 0, rad * 0.34, 0, 6.3); x.fill() }
    }
    x.strokeStyle = th.line; x.lineWidth = (s.type ? 1.4 : 1.8) * U; x.beginPath(); x.arc(0, 0, rad + (s.type ? 3 : 0) * U, 0, 6.3); x.stroke()
    x.restore()
  })
  const f = part(0.45, 1)
  if (f) { x.save(); x.globalAlpha = f; x.beginPath(); x.arc(0, 0, inner - 2 * U, 0, 6.3); x.clip(); if (d.metrics) drawFace(x, faceFrom(d.metrics), inner * 0.5, th); else center(x, inner, d.result, th); x.restore() }
  x.restore()
}

/** 얼굴을 재지 않았으면 체질의 이름을 앉힌다 */
function center(x: CanvasRenderingContext2D, R: number, r: Result, th: Theme) {
  const none = flat(r), a = CONSTITUTIONS[r.primary].hanja, b = CONSTITUTIONS[r.secondary].hanja
  const cols = none ? ['餘白'] : r.mixed ? [a.slice(0, 2), b.slice(0, 2)] : [a]
  x.fillStyle = th.line; x.textAlign = 'center'; x.textBaseline = 'middle'; x.font = `200 ${R * 0.52}px "Noto Serif KR", serif`
  cols.forEach((t, i) => [...t].forEach((c, j) => x.fillText(c, ((cols.length - 1) / 2 - i) * R * 0.62, (j - (t.length - 1) / 2) * R * 0.55 + R * 0.02)))
}

/** 눈을 감은 얼굴을 붓 선으로. s 는 얼굴 반폭 */
export function drawFace(x: CanvasRenderingContext2D, F: P2[], s: number, th: Theme) {
  const m = (F[10].y + F[152].y) / 2 + 0.1, p = (i: number) => ({ x: F[i].x * s, y: (F[i].y - m) * s }), L = (ids: number[]) => ids.map(p)
  const w = s * 0.028, thin = (a: number) => (t: number) => a * Math.sin(Math.PI * clamp(t * 0.94 + 0.03)) ** 0.6
  const tail = (a: number) => (t: number) => a * smooth(0, 0.18, t) * (1 - t * 0.75)
  x.fillStyle = th.line
  // 얼굴선: 귀밑에서 귀밑까지 한 붓. 이마 위로는 가르마를 탄 머리선과 옅은 정수리
  brush(x, L(IDX.jaw), (t) => w * (0.55 + 0.75 * Math.sin(Math.PI * t)), 0.95, 6)
  const top = p(10).y, ear = p(234), eye = p(127).y, arc = (a: number, rise: number, n = 2.15): P2[] => Array.from({ length: 25 }, (_, i) => { const t = Math.PI * (1 - i / 24), c = Math.cos(t), v = Math.sin(t); return { x: Math.sign(c) * Math.abs(c) ** (2 / n) * a, y: eye - v ** (2 / n) * rise } })
  brush(x, arc(-ear.x * 1.05, eye - top + s * 0.36), (t) => w * (0.5 + 0.9 * Math.sin(Math.PI * t)), 0.9, 4)
  for (const e of [-1, 1]) {
    // 빗어 넘긴 머리결: 가르마에서 귀 위로 모인다
    const line = [{ x: 0, y: top - s * 0.08 }, { x: e * s * 0.3, y: top + s * 0.03 }, { x: e * s * 0.62, y: top + s * 0.2 }, { x: e * s * 0.86, y: lerp(top, eye, 0.72) }, { x: -ear.x * e * 0.985, y: eye + s * 0.02 }]
    const crown = arc(-ear.x * 1.05, eye - top + s * 0.36).slice(12), side = crown.map((c) => ({ x: c.x * e, y: c.y })), hem = smoothPath(line, 3)
    for (let i = 1; i < 12; i++) { const f = i / 12; brush(x, hem.map((h, j) => { const c = side[j]; return { x: lerp(h.x, c.x, f), y: lerp(h.y, c.y, f) } }), (t) => w * (0.25 + (i % 3 ? 0.35 : 0.7) * Math.sin(Math.PI * t)), i % 3 ? 0.55 : 0.8, 3) }
    brush(x, line, (t) => w * (0.4 + 1.1 * Math.sin(Math.PI * t)), 0.95, 8)
    brush(x, [{ x: -ear.x * e * 1.02, y: eye + s * 0.04 }, { x: -ear.x * e * 1.13, y: eye + s * 0.12 }, { x: -ear.x * e * 1.09, y: eye + s * 0.36 }, { x: -ear.x * e * 0.99, y: eye + s * 0.46 }], (t) => w * (0.4 + 0.6 * Math.sin(Math.PI * t)), 0.85, 8)
    // 목과 동정
    const cy = p(152).y, jw = p(397).x
    brush(x, [{ x: e * jw * 0.8, y: cy - s * 0.2 }, { x: e * jw * 0.74, y: cy + s * 0.08 }, { x: e * jw * 0.86, y: cy + s * 0.3 }], tail(w), 0.8, 8)
    brush(x, [{ x: e * jw * 0.9, y: cy + s * 0.2 }, { x: e * s * 0.42, y: cy + s * 0.44 }, { x: e * s * -0.06, y: cy + s * 0.92 }], (t) => w * (1.5 - t), e > 0 ? 0.95 : 0.8, 8)
    brush(x, [{ x: e * jw * 0.94, y: cy + s * 0.22 }, { x: e * s * 1.2, y: cy + s * 0.42 }, { x: e * s * 1.9, y: cy + s * 0.62 }], (t) => w * (1.1 - t * 0.6), 0.75, 8)
  }
  for (const e of [0, 1]) {
    brush(x, L([...IDX.browUp[e]]), (t) => w * 2.1 * smooth(0, 0.25, t) * (1 - t) ** 0.7 + w * 0.25, 0.9, 8)
    // 감은 눈: 위아래 눈꺼풀의 사이보다 조금 아래로 처진 한 줄과 옅은 쌍꺼풀
    const up = L(IDX.lidUp[e]), lo = L(IDX.lidLo[e]), shut = up.map((u, i) => ({ x: u.x, y: lerp(u.y, lo[i].y, i === 0 || i === up.length - 1 ? 0.5 : 0.86) }))
    const a = shut[shut.length - 2], b = shut[shut.length - 1]
    shut.push({ x: b.x + (b.x - a.x) * 0.55, y: b.y + (b.y - a.y) * 0.35 })
    brush(x, shut, (t) => w * (0.35 + 1.25 * smooth(0, 0.7, t) * (1 - smooth(0.88, 1, t))), 1, 8)
    brush(x, up.slice(1, -1), thin(w * 0.42), 0.4, 6)
  }
  // 코: 한쪽 콧대와 코밑
  const q = (i: number, dx = 0, dy = 0) => { const v = p(i); return { x: v.x + dx * s, y: v.y + dy * s } }
  brush(x, [q(55, 0.05, 0.02), q(193, 0.01), q(196, -0.03), q(198, 0.0, -0.05)], tail(w * 0.6), 0.42, 8)
  brush(x, [q(129, -0.01, -0.05), q(129, -0.012, 0.012), q(98, 0, 0.012), q(97, 0, -0.004)], tail(w * 0.95), 0.85, 8)
  brush(x, [q(358, 0.01, -0.05), q(358, 0.012, 0.012), q(327, 0, 0.012), q(326, 0, -0.004)], tail(w * 0.95), 0.85, 8)
  brush(x, [q(97, 0.02, 0.012), q(2, 0, 0.022), q(326, -0.02, 0.012)], thin(w * 0.55), 0.7, 8)
  // 입: 다문 선을 진하게, 입술 가장자리는 옅게
  brush(x, L(IDX.mouth), (t) => w * (0.5 + 0.75 * Math.sin(Math.PI * t) ** 0.5), 1, 8)
  brush(x, L(IDX.lipUp), thin(w * 0.5), 0.55, 8)
  brush(x, L(IDX.lipLo.slice(2, -2)), thin(w * 0.95), 0.7, 8)
}
