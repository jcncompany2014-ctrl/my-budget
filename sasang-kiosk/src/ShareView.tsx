import { useEffect, useState } from 'react'
import { ReportBody } from './screens/Report'
import { computeResult } from './lib/scoring'
import type { Packed } from './lib/share'

/** 휴대폰에서 펼친 판독서 — 주소에 담긴 응답을 그 자리에서 다시 계산한다 */
export default function ShareView({ data }: { data: Packed }) {
  const [play, setPlay] = useState(false)
  useEffect(() => { const t = setTimeout(() => setPlay(true), 150); return () => clearTimeout(t) }, [])
  return (
    <main className="share">
      <ReportBody result={computeResult(data.answers, data.profile, data.metrics, data.engine)} metrics={data.metrics} profile={data.profile} answers={data.answers} portrait="" play={play} date={data.date} />
      <p className="fine">이 주소 안에만 담긴 판독서입니다. 서버에 저장되지 않으며, 주소를 아는 사람은 누구나 볼 수 있습니다.</p>
    </main>
  )
}
