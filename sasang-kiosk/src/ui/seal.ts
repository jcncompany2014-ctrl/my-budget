/** 주사 낙관: 인주가 고르지 않게 묻은 도장 */
const sealCache = new Map<string, string>()
export function sealImage(chars: string, size: number, ghost = false) {
  const key = `${chars}|${size}|${ghost}`
  const hit = sealCache.get(key)
  if (hit) return hit
  const S = size * 2, c = document.createElement('canvas')
  c.width = c.height = S
  const x = c.getContext('2d')!
  let s = 41
  const r = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646
  const col = '#C5311D', pad = S * 0.045
  x.fillStyle = col; x.strokeStyle = col
  // 살짝 닳은 네모
  x.beginPath()
  const n = 26
  for (let i = 0; i < n * 4; i++) {
    const e = Math.floor(i / n), t = (i % n) / n, w = (r() - 0.5) * S * 0.012, a = pad + (S - 2 * pad) * t
    const p = [[a, pad + w], [S - pad + w, a], [S - a, S - pad + w], [pad + w, S - a]][e]
    if (i) x.lineTo(p[0], p[1]); else x.moveTo(p[0], p[1])
  }
  x.closePath()
  if (ghost) { x.globalAlpha = 0.8; x.lineWidth = S * 0.012; x.setLineDash([S * 0.05, S * 0.035]); x.stroke(); x.setLineDash([]) } else x.fill()
  const cs = [...chars]
  x.fillStyle = ghost ? col : '#fff'
  if (!ghost) x.globalCompositeOperation = 'destination-out'
  else x.globalAlpha = 0.75
  x.textAlign = 'center'; x.textBaseline = 'middle'
  const f = cs.length > 2 ? 0.36 : cs.length === 2 ? 0.4 : 0.62
  x.font = `900 ${S * f}px "Noto Serif KR", serif`
  const pos = cs.length === 1 ? [[0.5, 0.5]] : cs.length === 2 ? [[0.5, 0.29], [0.5, 0.7]] : [[0.7, 0.3], [0.7, 0.7], [0.3, 0.3], [0.3, 0.7]]
  cs.forEach((ch, i) => { x.save(); x.translate(pos[i][0] * S, pos[i][1] * S + S * 0.012); x.scale(cs.length === 2 ? 1.45 : 1.12, 1); x.fillText(ch, 0, 0); x.restore() })
  if (!ghost) {
    x.lineWidth = S * 0.016; x.globalAlpha = 0.9; x.strokeRect(pad + S * 0.045, pad + S * 0.045, S - 2 * pad - S * 0.09, S - 2 * pad - S * 0.09)
    for (let i = 0; i < 420; i++) { x.globalAlpha = 0.15 + r() * 0.55; x.beginPath(); x.arc(r() * S, r() * S, r() * r() * S * 0.011 + 0.4, 0, 6.283); x.fill() }
  }
  const url = c.toDataURL()
  sealCache.set(key, url)
  return url
}
