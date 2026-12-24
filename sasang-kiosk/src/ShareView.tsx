import { useEffect, useMemo, useState } from 'react'
import { ReportBody } from './screens/Report'
import { keepsake } from './ui/Chart'
import { computeResult } from './lib/scoring'
import { RULES, type Packed } from './lib/share'

/** 휴대폰에서 펼친 판독서 — 주소에 담긴 응답을 그 자리에서 다시 계산한다 */
export default function ShareView({ data }: { data: Packed }) {
  const [play, setPlay] = useState(false)
  const result = useMemo(() => computeResult(data.answers, data.profile, data.metrics, data.engine), [data])
  const [card, setCard] = useState<{ url: string; file: File } | null>(null)
  const [note, setNote] = useState('')
  useEffect(() => { const t = setTimeout(() => setPlay(true), 150); return () => clearTimeout(t) }, [])
  // 누르자마자 공유 창이 뜨도록 그림을 미리 그려 둔다. 모두 이 휴대폰 안에서만 한다
  useEffect(() => {
    let on = true, url = ''
    void keepsake({ result, answers: data.answers, metrics: data.metrics }, data.date).then((b) => {
      if (!b || !on) return
      url = URL.createObjectURL(b)
      setCard({ url, file: new File([b], 'mukgwang-chart.jpg', { type: 'image/jpeg' }) })
    }).catch(() => {})
    return () => { on = false; if (url) URL.revokeObjectURL(url) }
  }, [data, result])
  const canShare = !!card && !!navigator.canShare?.({ files: [card.file] })
  const save = () => {
    if (!card) return
    const a = document.createElement('a')
    a.href = card.url; a.download = card.file.name; document.body.append(a); a.click(); a.remove()
    setNote('저장되지 않으면 위 그림을 길게 눌러 저장하세요.')
  }
  const share = () => { if (card) navigator.share({ files: [card.file] }).catch((e: Error) => { if (e.name !== 'AbortError') save() }) }
  return (
    <main className="share">
      <section className="keep" aria-label="간직할 그림">
        <div className={`hang ${card ? 'on' : ''}`}>{card && <img src={card.url} width="1080" height="1920" alt="족자에 담은 형상도와 체질 경향" />}</div>
        <div className="acts">
          <button type="button" disabled={!card} onClick={save}>그림 저장</button>
          {canShare && <button type="button" onClick={share}>보내기</button>}
        </div>
        <p role="status">{note || `그림에는 체질 경향과 날짜, 답을 별로 옮긴 형상도가 담깁니다. ${data.metrics ? '얼굴은 비율로 그린 선만 들어가고 ' : ''}사진은 들어가지 않습니다`}</p>
      </section>
      {data.rules !== RULES && <p className="fine">키오스크와 이 페이지의 계산 방식이 달라, 키오스크에서 본 숫자와 조금 다를 수 있습니다.</p>}
      <ReportBody result={result} metrics={data.metrics} profile={data.profile} answers={data.answers} portrait="" play={play} date={data.date} />
      <p className="fine">이 판독서는 주소 안에만 담겨 있고 서버에 저장되지 않습니다. 주소에는 성별과 나이, 키, 몸무게, 고르신 답{data.metrics ? '과 얼굴 비율' : ''}이 들어 있고, 휴대폰의 방문 기록에도 이 주소가 남습니다. 다른 분께는 주소 대신 그림을 보내 주세요.</p>
    </main>
  )
}

/** 주소가 잘렸거나 바뀌었을 때 */
export function ShareBroken() {
  return (
    <main className="share broken">
      <h1>주소가 온전하지 않습니다</h1>
      <p>판독서는 주소 안에만 담깁니다. 메신저가 주소를 잘랐을 수 있으니, 키오스크의 QR을 다시 비추거나 받은 주소를 통째로 붙여 넣어 주세요.</p>
    </main>
  )
}
