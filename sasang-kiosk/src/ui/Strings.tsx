import { useEffect, useRef, useState } from 'react'
import { sound, tuneOf } from '../audio/sound'
import { questionsFor } from '../data/questions'

/** 열두 줄: 물음 하나가 줄 하나, 고른 답이 안족의 자리다. 누르면 문진 때 울린 가락을 다시 뜯는다 */
export function Strings({ engine, answers }: { engine: 'evidence' | 'classic'; answers: Record<string, number> }) {
  const qs = questionsFor(engine), notes = tuneOf(qs.map((q) => q.id), answers)
  const [on, setOn] = useState(-2)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])
  const play = () => { stop.current?.(); stop.current = sound.replay(notes, (q) => setOn(q < 0 ? -2 : q)) }
  const H = 24 * notes.length + 16
  return (
    <div className="strings">
      <svg viewBox={`0 0 840 ${H}`} role="img" aria-label="답할 때마다 울린 음을 열두 줄 위에 옮긴 그림">
        {notes.map((n, q) => {
          const y = 20 + q * 24, x = n == null ? 0 : 90 + n * 66
          return (
            <g key={q} className={on === q ? 'on' : ''}>
              <line x1="0" x2="840" y1={y} y2={y} strokeWidth={2.6 - (q / notes.length) * 1.6} />
              {n != null && <path d={`M${x - 11} ${y + 9}L${x} ${y - 9}L${x + 11} ${y + 9}Z`} />}
            </g>
          )
        })}
      </svg>
      <button type="button" onClick={play}>{on > -2 ? '처음부터 다시' : '내 가락 듣기'}</button>
    </div>
  )
}
