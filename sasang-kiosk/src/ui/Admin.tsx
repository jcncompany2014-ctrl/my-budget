import { useEffect, useRef, useState } from 'react'
import { config, saveConfig } from '../config'
import { sound } from '../audio/sound'
import { runChecks, type Check } from '../lib/check'
import { world } from './stage'

/** 운영자 패널: 왼쪽 위 낙관을 3초 누르면 열린다 */
export function Admin({ onClose }: { onClose: () => void }) {
  const [c, setC] = useState({ ...config })
  const [cams, setCams] = useState<MediaDeviceInfo[]>([])
  const box = useRef<HTMLDivElement>(null)
  const [found, setFound] = useState<Check[] | null>(null)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // 카메라를 한 번 열기 전에는 브라우저가 이름을 알려 주지 않는다. 점검이 끝나면 다시 읽는다
  const list = () => { navigator.mediaDevices?.enumerateDevices?.().then((d) => { if (alive.current) setCams(d.filter((x) => x.kind === 'videoinput')) }).catch(() => {}) }
  const check = () => { setBusy(true); setFound([]); void runChecks(world, setFound, () => alive.current).finally(() => { if (alive.current) { setBusy(false); list() } }) }
  const set = (p: Partial<typeof c>) => { setC({ ...c, ...p }); saveConfig(p); if (p.volume != null) sound.setVolume(p.volume) }
  useEffect(() => {
    list()
    box.current?.focus()
  }, [])
  // 열어 둔 채 자리를 떠도 2분 뒤 닫힌다
  const close = useRef(onClose)
  useEffect(() => { close.current = onClose })
  useEffect(() => {
    let t = 0
    const again = () => { window.clearTimeout(t); t = window.setTimeout(() => close.current(), 120_000) }
    again()
    const on = ['pointerdown', 'keydown', 'input'] as const
    on.forEach((e) => window.addEventListener(e, again))
    return () => { window.clearTimeout(t); on.forEach((e) => window.removeEventListener(e, again)) }
  }, [])
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="운영자 설정">
      <div className="card admin" ref={box} tabIndex={-1}>
        <h3>운영자 설정</h3>
        <Row t="판정 방식" d="근거 기준은 태음·소양·소음 세 갈래로 최대 70까지만 표시합니다. 기존 방식은 네 체질 배점입니다.">
          <Seg v={c.engine} o={[['evidence', '근거 기준'], ['classic', '기존 4체질']]} on={(engine) => set({ engine })} />
        </Row>
        <Row t="카메라" d={cams.length > 0 && cams.every((x) => !x.deviceId) ? '기기 점검을 한 번 마치면 카메라 이름이 보입니다.' : undefined}><select value={c.cameraId} onChange={(e) => set({ cameraId: e.target.value })}><option value="">기본 카메라</option>{c.cameraId && !cams.some((d) => d.deviceId === c.cameraId) && <option value={c.cameraId}>골라 둔 카메라(지금 없음)</option>}{cams.filter((x) => x.deviceId).map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `카메라 ${i + 1}`}</option>)}</select></Row>
        <Row t="카메라 방향" d="카메라를 눕혀 달아 얼굴이 옆으로 보이면 돌려 주세요."><Seg v={String(c.turn)} o={[['0', '그대로'], ['90', '90°'], ['180', '180°'], ['270', '270°']]} on={(v) => set({ turn: Number(v) as typeof c.turn })} /></Row>
        <Row t="좌우 반전"><Seg v={String(c.mirror)} o={[['true', '거울처럼'], ['false', '끔']]} on={(v) => set({ mirror: v === 'true' })} /></Row>
        <Row t="촬영"><Seg v={String(c.demo)} o={[['false', '실제 카메라'], ['true', '시연 얼굴']]} on={(v) => set({ demo: v === 'true' })} /></Row>
        <Row t="소리 크기"><input type="range" min="0" max="1" step="0.05" value={c.volume} onChange={(e) => set({ volume: Number(e.target.value) })} aria-label="소리 크기" /></Row>
        <Row t="무입력 초기화"><Seg v={String(c.idle)} o={[['45', '45초'], ['75', '75초'], ['120', '2분']]} on={(v) => set({ idle: Number(v) })} /></Row>
        <Row t="결과 유지"><Seg v={String(c.resultIdle)} o={[['90', '90초'], ['180', '3분'], ['300', '5분']]} on={(v) => set({ resultIdle: Number(v) })} /></Row>
        <Row t="운영 주체" d="동의서에 적힙니다. 개인정보를 다루는 곳의 이름과 연락처를 꼭 채워 주세요."><div className="pair"><input type="text" value={c.operator} placeholder="상호 또는 기관 이름" maxLength={40} onChange={(e) => set({ operator: e.target.value })} aria-label="운영 주체" /><input type="text" value={c.contact} placeholder="전화번호나 전자우편" maxLength={40} onChange={(e) => set({ contact: e.target.value })} aria-label="문의처" /></div></Row>
        <Row t="QR 공개 주소" d="이 앱을 올려 둔 https 주소. 비워 두면 QR을 띄우지 않습니다."><input type="url" value={c.shareBase} placeholder="https://" onChange={(e) => set({ shareBase: e.target.value.trim() })} aria-label="QR 공개 주소" /></Row>
        <Row t="기기 점검" d="그래픽, 화면, 카메라, 얼굴 찾기, 소리를 차례로 살핍니다. 20초쯤 걸리며 결과는 저장하지 않습니다."><button type="button" className="line" disabled={busy} onClick={check}>{busy ? '살피는 중' : found ? '다시 점검' : '점검 시작'}</button></Row>
        {found && (
          <ul className="checks" aria-live="polite">
            {found.map((f) => <li key={f.name} className={f.level}><b>{f.name}</b><em>{{ ok: '좋음', warn: '살펴보세요', bad: '고쳐야 합니다' }[f.level]}</em><p>{f.value}{f.tip && <small>{f.tip}</small>}</p></li>)}
            {!busy && <li className="verdict">{found.some((f) => f.level === 'bad') ? '붉은 항목을 고친 뒤 다시 점검하세요.' : found.some((f) => f.level === 'warn') ? '쓸 수 있습니다. 노란 항목은 틈날 때 살펴보세요.' : '모두 좋습니다. 이대로 쓰시면 됩니다.'}</li>}
          </ul>
        )}
        <p className="fine">화질 {Math.round((world.fixed || world.quality) * 100)}% · {world.ok ? 'WebGL2' : 'WebGL 없음'}</p>
        <button type="button" className="solid" onClick={onClose}>닫기</button>
      </div>
    </div>
  )
}
const Row = ({ t, d, children }: { t: string; d?: string; children: React.ReactNode }) => <div className="arow"><div><b>{t}</b>{d && <small>{d}</small>}</div>{children}</div>
function Seg<T extends string>({ v, o, on }: { v: string; o: [T, string][]; on: (v: T) => void }) {
  return <div className="segm">{o.map(([k, l]) => <button key={k} type="button" aria-pressed={v === k} onClick={() => on(k)}>{l}</button>)}</div>
}
