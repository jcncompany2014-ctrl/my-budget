import { useEffect, useMemo, useRef } from 'react'
import { CONSTITUTIONS } from '../data/constitutions'
import { INK, drawChart, stars, type ChartData } from '../lib/chart'
import { percents } from '../lib/scoring'
import { flat, lineOf } from '../lib/story'
import { sealImage } from './seal'


/** 형상도에 쓰는 글자를 먼저 불러온다(대체 글꼴로 그려지지 않게) */
export const chartFonts = (d: ChartData) => {
  const t = stars(d).map((s) => s.hanja).join('') + CONSTITUTIONS[d.result.primary].hanja + CONSTITUTIONS[d.result.secondary].hanja + '餘白'
  return Promise.all(['400 40px "Noto Serif KR"', '200 80px "Noto Serif KR"'].map((f) => document.fonts.load(f, t))).catch(() => [])
}

/** 화면에 들어오면 둘레부터 별, 얼굴 순으로 그려진다 */
export function Chart({ data, play }: { data: ChartData; play: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const list = useMemo(() => stars(data), [data])
  useEffect(() => {
    const c = ref.current
    if (!c || !play) return
    let raf = 0, t0 = 0, on = true
    const S = Math.round(Math.min(1800, Math.max(700, c.clientWidth * Math.min(2, window.devicePixelRatio || 1))))
    c.width = c.height = S
    const x = c.getContext('2d')!
    const paint = (k: number) => { x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, S, S); x.translate(S / 2, S / 2); drawChart(x, S * 0.495, data, INK, k) }
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const step = (t: number) => { t0 ||= t; const k = Math.min(1, (t - t0) / 4600); paint(k); if (k < 1 && on) raf = requestAnimationFrame(step) }
    const io = new IntersectionObserver((e) => {
      if (!e.some((v) => v.isIntersecting)) return
      io.disconnect()
      void chartFonts(data).then(() => { if (!on) return; if (still) paint(1); else raf = requestAnimationFrame(step) })
    }, { threshold: 0.3 })
    io.observe(c)
    return () => { on = false; io.disconnect(); cancelAnimationFrame(raf) }
  }, [data, play])
  const r = data.result, main = CONSTITUTIONS[r.primary].name
  return <canvas ref={ref} className="chart" role="img" aria-label={`형상도. ${list.map((s) => `${s.label}: ${s.to || '답 없음'}`).join(', ')}. ${main} 쪽 답일수록 가운데에 가깝습니다.`} />
}

/** 간직할 그림: 어둠 속에 걸린 족자 한 폭(1080×1920). 휴대폰 안에서만 그린다 */
export async function keepsake(d: ChartData, date: Date): Promise<Blob | null> {
  const r = d.result, a = CONSTITUTIONS[r.primary], b = CONSTITUTIONS[r.secondary]
  await Promise.all([chartFonts(d), document.fonts.load('200 120px "Noto Serif KR"', a.hanja + b.hanja + '餘白'), document.fonts.load('900 60px "Noto Serif KR"', '觀形墨光'), document.fonts.load('300 80px "Hahmlet"', `${a.name}${b.name}·혼합 경향치우침 없음`), document.fonts.load('500 40px "Hahmlet"', lineOf(r)), document.fonts.load('500 40px "Hahmlet"', '묵광 형상도'), document.fonts.load('200 54px "Noto Serif KR"', '0123456789')]).catch(() => [])
  const W = 1080, H = 1920, c = document.createElement('canvas')
  c.width = W; c.height = H
  const x = c.getContext('2d')
  if (!x) return null
  let s = 11
  const rnd = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646
  const grad = (g: CanvasGradient, st: [number, string][]) => { st.forEach(([p, v]) => g.addColorStop(p, v)); return g }
  // 어둠과 위에서 내리는 빛
  x.fillStyle = '#080605'; x.fillRect(0, 0, W, H)
  x.save(); x.translate(540, 900); x.scale(1, 1.6); x.fillStyle = grad(x.createRadialGradient(0, 0, 60, 0, 0, 540), [[0, 'rgba(190,120,52,.5)'], [0.7, 'rgba(110,62,24,.24)'], [1, 'rgba(60,30,10,0)']]); x.fillRect(-540, -600, W, H); x.restore()
  x.save(); x.globalCompositeOperation = 'lighter'
  for (let i = 0; i < 26; i++) { const w = 90 + rnd() * 420, cx = 540 + (rnd() - 0.5) * 90; x.fillStyle = grad(x.createLinearGradient(0, 0, 0, 900), [[0, 'rgba(255,190,110,.016)'], [1, 'rgba(255,190,110,0)']]); x.beginPath(); x.moveTo(cx - w * 0.16, 0); x.lineTo(cx + w * 0.16, 0); x.lineTo(cx + w, 900); x.lineTo(cx - w, 900); x.fill() }
  x.restore()
  // 비단 바탕과 축
  const SX = 116, SW = 848, SY = 196, SH = 1500
  x.save(); x.shadowColor = 'rgba(0,0,0,.85)'; x.shadowBlur = 70; x.shadowOffsetY = 34
  x.fillStyle = grad(x.createLinearGradient(SX, 0, SX + SW, 0), [[0, '#17261f'], [0.5, '#22392e'], [1, '#152219']]); x.fillRect(SX, SY, SW, SH); x.restore()
  x.save(); x.beginPath(); x.rect(SX, SY, SW, SH); x.clip(); x.strokeStyle = 'rgba(196,170,110,.13)'; x.lineWidth = 1.5
  for (let j = 0; j < 38; j++) for (let i = 0; i < 22; i++) { const px = SX + i * 42 + (j % 2 ? 21 : 0), py = SY + j * 42; x.beginPath(); x.arc(px, py, 13, 0, 6.3); x.stroke(); x.beginPath(); x.arc(px, py, 5, 0, 6.3); x.stroke() }
  x.restore()
  for (const y of [SY - 16, SY + SH - 12]) {
    x.fillStyle = grad(x.createLinearGradient(0, y, 0, y + 30), [[0, '#5a2a18'], [0.35, '#7d3d24'], [1, '#1c0b06']]); x.fillRect(SX - 22, y, SW + 44, 30)
    for (const ex of [SX - 62, SX + SW + 14]) { x.fillStyle = grad(x.createLinearGradient(0, y - 5, 0, y + 35), [[0, '#8f6b32'], [0.3, '#f0cf8c'], [1, '#4d3614']]); x.fillRect(ex, y - 5, 48, 40) }
  }
  // 한지: 가장자리가 익은 종이에 닥 섬유
  const PX = 158, PW = 764, PY = 280, PH = 1332
  x.fillStyle = '#efdfbf'; x.fillRect(PX, PY, PW, PH)
  x.save(); x.beginPath(); x.rect(PX, PY, PW, PH); x.clip()
  x.fillStyle = grad(x.createRadialGradient(540, 860, 260, 540, 940, 860), [[0, 'rgba(255,246,222,.75)'], [0.6, 'rgba(226,196,142,.18)'], [1, 'rgba(120,74,30,.5)']]); x.fillRect(PX, PY, PW, PH)
  for (let i = 0; i < 620; i++) { const px = PX + rnd() * PW, py = PY + rnd() * PH, l = 10 + rnd() * 46, t = rnd() * 6.3; x.strokeStyle = rnd() < 0.5 ? `rgba(255,250,234,${0.1 + rnd() * 0.2})` : `rgba(112,76,36,${0.03 + rnd() * 0.08})`; x.lineWidth = 0.5 + rnd(); x.beginPath(); x.moveTo(px, py); x.quadraticCurveTo(px + Math.cos(t) * l * 0.5 + (rnd() - 0.5) * 14, py + Math.sin(t) * l * 0.5 + (rnd() - 0.5) * 14, px + Math.cos(t) * l, py + Math.sin(t) * l); x.stroke() }
  x.restore()
  // 형상도
  x.save(); x.translate(540, 690); drawChart(x, 356, d, { ...INK, paper: '#f4e7ca' }); x.restore()
  // 이름과 낙관
  const none = flat(r), mix = r.mixed && !none, cols = none ? ['餘白'] : mix ? [a.hanja.slice(0, 2), b.hanja.slice(0, 2)] : [a.hanja]
  x.fillStyle = '#1c1611'; x.textAlign = 'center'; x.textBaseline = 'middle'
  x.font = '200 124px "Noto Serif KR", serif'
  cols.forEach((t, i) => [...t].forEach((ch, j) => x.fillText(ch, 826 - i * 138, 1150 + j * 134)))
  x.textAlign = 'left'; x.textBaseline = 'alphabetic'
  x.fillStyle = '#58483a'; x.font = '400 27px "Pretendard Variable", Pretendard, "Apple SD Gothic Neo", sans-serif'
  x.fillText(new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' }).format(date), 204, 1138)
  x.fillStyle = '#1c1611'; x.font = '300 76px "Hahmlet", "Noto Serif KR", serif'
  const name = none ? ['치우침', '없음'] : mix ? [`${a.name.slice(0, 2)}·${b.name.slice(0, 2)}`, '혼합 경향'] : [a.name, '경향']
  name.forEach((t, i) => x.fillText(t, 200, 1232 + i * 92))
  const pc = percents(r), order = [...r.types].sort((p, q) => pc[q] - pc[p])
  order.forEach((k, i) => {
    const px = 204 + i * (order.length > 3 ? 116 : 146), py = 1480
    x.fillStyle = CONSTITUTIONS[k].color; x.save(); x.translate(px + 8, py - 62); x.rotate(Math.PI / 4); x.fillRect(-7, -7, 14, 14); x.restore()
    x.fillStyle = '#58483a'; x.font = '500 28px "Hahmlet", serif'; x.fillText(CONSTITUTIONS[k].name.slice(0, 2), px + 26, py - 52)
    x.fillStyle = '#1c1611'; x.font = '200 54px "Noto Serif KR", serif'; x.fillText(String(pc[k]), px, py + 12)
  })
  x.fillStyle = '#8c2413'; x.font = '500 42px "Hahmlet", "Noto Serif KR", serif'; x.fillText(lineOf(r), 204, 1566)
  const seal = new Image()
  await new Promise<void>((ok) => { seal.onload = seal.onerror = () => ok(); seal.src = sealImage('觀形', 92) })
  if (seal.width) { x.save(); x.globalCompositeOperation = 'multiply'; x.translate(mix ? 758 : 706, mix ? 1470 : 1466); x.rotate(-0.06); x.drawImage(seal, -46, -46, 92, 92); x.restore() }
  // 이름표
  x.textAlign = 'center'; x.fillStyle = '#d9b179'; x.font = '500 34px "Hahmlet", serif'; x.fillText('묵광 형상도', 540, 1788)
  x.fillStyle = 'rgba(214,192,154,.72)'; x.font = '400 25px "Pretendard Variable", Pretendard, "Apple SD Gothic Neo", sans-serif'; x.fillText('참고용 건강 정보이며 의학적 진단이 아닙니다', 540, 1836)
  return new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.93))
}
