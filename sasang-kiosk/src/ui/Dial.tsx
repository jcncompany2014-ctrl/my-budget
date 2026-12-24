import { useMemo } from 'react'
import type { Question } from '../data/questions'

/** 문진의 얼굴 자리: 윤도(輪圖) 한가운데 */
export const DIAL = { x: 540, y: 408, r: 148 }
/** 별이 놓이는 반지름: 고른 답의 차례를 따른다. 어느 쪽도 아니면 바깥에 빈 별 */
const RAD = [190, 204, 218, 211]
export const starY = (choice: number, neutral: boolean) => DIAL.y - (neutral ? 227 : RAD[choice % 4])

const TICKS = (() => { let d = ''; for (let i = 0; i < 365; i++) { const a = (i / 365) * Math.PI * 2, l = i % 5 ? 275 : 270; d += `M${(Math.cos(a) * 281).toFixed(1)} ${(Math.sin(a) * 281).toFixed(1)}L${(Math.cos(a) * l).toFixed(1)} ${(Math.sin(a) * l).toFixed(1)}` } return d })()

/** 답이 놓인 자리(윤도 가운데 기준 px, 도는 정도는 뺀 값) */
export const dialStars = (list: Question[], answers: Record<string, number>) => list.map((q, i) => {
  const c = answers[q.id], a = ((i + 0.5) / list.length) * Math.PI * 2, o = c == null ? null : q.options[c]
  const none = !!o && !Object.keys(o.score).length, r = c == null ? 0 : none ? 227 : RAD[c % 4]
  return { q, c, none, r, x: Math.sin(a) * r, y: -Math.cos(a) * r }
})

/** 도는 나침반: 지금 묻는 구역이 빛 아래로 돌아오고, 답하면 그 자리에 별이 켜진다. 열두 별은 판독서의 형상도로 이어진다 */
export function Dial({ list, answers, idx, closed, push }: { list: Question[]; answers: Record<string, number>; idx: number; closed: boolean; push: boolean }) {
  const n = list.length, step = 360 / n
  const st = useMemo(() => dialStars(list, answers), [list, answers])
  return (
    <div className={`yundo ${closed ? 'closed' : ''} ${push ? 'push' : ''}`} aria-hidden="true">
      <svg viewBox="-300 -300 600 600" width="600" height="600" className="wedge"><defs><radialGradient id="dw" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="290"><stop offset=".56" stopColor="#ffb75a" stopOpacity=".05" /><stop offset="1" stopColor="#ffb75a" stopOpacity=".3" /></radialGradient><radialGradient id="ds"><stop offset="0" stopColor="#ffd9a0" stopOpacity=".95" /><stop offset=".3" stopColor="#ffb04e" stopOpacity=".5" /><stop offset="1" stopColor="#ff9a30" stopOpacity="0" /></radialGradient></defs>
        <path fill="url(#dw)" d={`M${-Math.sin((step / 360) * Math.PI) * 170} ${-Math.cos((step / 360) * Math.PI) * 170}L${-Math.sin((step / 360) * Math.PI) * 285} ${-Math.cos((step / 360) * Math.PI) * 285}A285 285 0 0 1 ${Math.sin((step / 360) * Math.PI) * 285} ${-Math.cos((step / 360) * Math.PI) * 285}L${Math.sin((step / 360) * Math.PI) * 170} ${-Math.cos((step / 360) * Math.PI) * 170}A170 170 0 0 0 ${-Math.sin((step / 360) * Math.PI) * 170} ${-Math.cos((step / 360) * Math.PI) * 170}Z`} />
        <path d="M-7 -299L7 -299L0 -287Z" fill="#ffcf8a" />
      </svg>
      <div className="turn" style={{ transform: `rotate(${-(idx + 0.5) * step}deg)` }}>
        <svg viewBox="-300 -300 600 600" width="600" height="600">
          <g fill="none" stroke="#d9b179"><circle r="287" strokeWidth="2" /><circle r="281" strokeWidth=".8" opacity=".7" /><circle r="237" strokeWidth="1.1" opacity=".8" /><circle r="172" strokeWidth="1.1" opacity=".7" /><circle r="204" strokeWidth="1.2" strokeDasharray="1.5 6" opacity=".5" /><path d={TICKS} strokeWidth=".9" opacity=".6" /></g>
          <g stroke="#d9b179" strokeWidth=".9" opacity=".32">{list.map((q, i) => { const a = (i / n) * Math.PI * 2; return <path key={q.id} d={`M${Math.sin(a) * 172} ${-Math.cos(a) * 172}L${Math.sin(a) * 270} ${-Math.cos(a) * 270}`} /> })}</g>
          {list.map((q, i) => <text key={q.id} transform={`rotate(${(i + 0.5) * step}) translate(0 -253)`} className={i === idx && !closed ? 'on' : st[i].c != null ? 'done' : ''} style={{ fontSize: n > 12 ? 22 : 30 }} textAnchor="middle" dominantBaseline="central">{q.categoryHanja}</text>)}
          <g className="lines">{st.map((s, i) => { const t = st[(i + 1) % n]; return s.c != null && t.c != null && (i < n - 1 || closed) ? <path key={s.q.id} pathLength={1} className={i === n - 1 ? 'last' : ''} d={`M${s.x} ${s.y}L${t.x} ${t.y}`} /> : null })}</g>
          {st.map((s) => s.c != null && (
            <g key={`${s.q.id}${s.c}`} transform={`translate(${s.x} ${s.y})`}><g className="star">{!s.none && <circle r="24" fill="url(#ds)" />}<circle r={s.none ? 5.5 : 6} fill={s.none ? '#0c0907' : '#ffe9c6'} stroke="#f0c98a" strokeWidth={s.none ? 1.8 : 0} /></g></g>
          ))}
        </svg>
      </div>
    </div>
  )
}
