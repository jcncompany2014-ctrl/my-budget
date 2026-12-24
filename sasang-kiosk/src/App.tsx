import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Stage, mountWorld, world } from './ui/stage'
import { Admin } from './ui/Admin'
import { Attract } from './screens/Attract'
import { Consent } from './screens/Consent'
import { ProfileScreen } from './screens/Profile'
import { Scan, type ScanResult } from './screens/Scan'
import { Survey } from './screens/Survey'
import { Reading } from './screens/Reading'
import { Reveal } from './screens/Reveal'
import { Report } from './screens/Report'
import { Farewell } from './screens/Farewell'
import { computeResult, type Profile, type Result } from './lib/scoring'
import { dropModels, getLandmarker, getSegmenter } from './lib/face'
import { loadModels } from './lib/models'
import { SHOWCASE, config } from './config'
import { hasVoice, setVoice, sound } from './audio/sound'

type Step = 'attract' | 'consent' | 'profile' | 'scan' | 'survey' | 'reading' | 'reveal' | 'report' | 'farewell'
const WARN = 15
const DAY = 24 * 3600_000
const START: Profile = { sex: 'F', age: 40, height: 165, weight: 60 }

void loadModels()

export default function App() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [ready, setReady] = useState(false)
  const [gl, setGl] = useState(true)
  const [step, setStep] = useState<Step>('attract')
  const [run, setRun] = useState(0)
  const [profile, setProfile] = useState<Profile>(START)
  const [scan, setScan] = useState<ScanResult | null>(null)
  const [answers, setAnswers] = useState<Record<string, number>>({})
  const [result, setResult] = useState<Result | null>(null)
  const [portrait, setPortrait] = useState('')
  const [idle, setIdle] = useState<number | null>(null)
  const [admin, setAdmin] = useState(false)
  const [easy, setEasy] = useState(false)
  const last = useRef(0)

  useEffect(() => {
    const stop = mountWorld(canvas.current!)
    setGl(world.ok)
    // 그래픽이 끊기면 얼굴 인식기의 그래픽도 함께 끊겼을 수 있다. 다음에 새로 만든다
    world.onGl = (ok) => { setGl(ok); if (!ok) dropModels() }
    sound.volume = config.volume
    setReady(true)
    const boot = document.getElementById('boot')
    if (boot) { boot.style.opacity = '0'; setTimeout(() => boot.remove(), 900) }
    // 모델은 대기 화면에서 미리 읽어 둔다
    if (!config.demo) { const t = setTimeout(() => { getLandmarker().then(getSegmenter).catch(() => {}) }, 2500); return () => { clearTimeout(t); stop() } }
    return stop
  }, [])
  useEffect(() => { setVoice(easy) }, [easy])

  const reset = useCallback(() => {
    world.forget()
    sound.hush()
    setProfile(START); setScan(null); setAnswers({}); setResult(null); setPortrait(''); setIdle(null); setEasy(false)
    setRun((n) => n + 1)
    setStep('attract')
  }, [])

  // 무입력 초기화(대기·연출·결과 화면은 스스로 넘어간다)
  useEffect(() => {
    last.current = Date.now()
    // 안내 창은 누르는 순간이 아니라 손을 뗄 때 닫는다(아래 있던 버튼이 눌리지 않게)
    const touch = () => { last.current = Date.now() }
    window.addEventListener('pointerdown', touch)
    window.addEventListener('keydown', touch)
    const t = setInterval(() => {
      if (!['consent', 'profile', 'scan', 'survey'].includes(step) || admin) { setIdle(null); return }
      const s = (Date.now() - last.current) / 1000, lim = config.idle * (easy ? 2 : 1)
      if (s > lim + WARN) reset()
      else if (s > lim) setIdle(Math.ceil(lim + WARN - s)) // 닫는 것은 손을 떼는 클릭만 한다: 누른 채로 창이 사라지면 뒤의 버튼이 눌린다
    }, 500)
    return () => { clearInterval(t); window.removeEventListener('pointerdown', touch); window.removeEventListener('keydown', touch) }
  }, [step, reset, admin, easy])

  // 몇 달씩 켜 두는 기기라, 하루가 지나거나 그래픽이 끊긴 적이 있으면 아무도 없는 대기 화면에서 한 번 새로 연다
  useEffect(() => {
    if (SHOWCASE || step !== 'attract' || admin) return
    const t = setInterval(() => { const up = performance.now(), quiet = Date.now() - last.current; if ((up > DAY && quiet > 60_000) || (world.resets > 0 && up > 60_000 && quiet > 5_000)) location.reload() }, 30_000)
    return () => clearInterval(t)
  }, [step, admin])

  const start = () => { document.documentElement.requestFullscreen?.().catch(() => {}); setStep('consent') }
  const read = (answers: Record<string, number>) => {
    const r = computeResult(answers, profile, scan?.metrics ?? null, config.engine)
    setResult(r)
    setPortrait(scan?.portrait ?? '')
    setStep('reading')
  }

  return (
    <>
      <canvas ref={canvas} className="world" aria-hidden="true" />
      {!gl && <div className="nogl" aria-hidden="true" />}
      {ready && (
        <Stage className={`${easy ? 'easy' : ''} ${gl ? '' : 'flat'}`}>
          <Safe key={run} onFail={reset}>
            {step === 'attract' && <Attract onStart={start} />}
            {step === 'consent' && <Consent onBack={reset} onNext={() => setStep('profile')} />}
            {step === 'profile' && <ProfileScreen profile={profile} setProfile={setProfile} onBack={() => setStep('consent')} onNext={() => setStep('scan')} />}
            {step === 'scan' && <Scan sex={profile.sex} onBack={() => setStep('profile')} onSkip={() => { setScan(null); setStep('survey') }} onNext={(r) => { setScan(r); setStep('survey') }} />}
            {step === 'survey' && <Survey answers={answers} setAnswers={setAnswers} hasFace={!!scan} onBack={() => setStep('scan')} onDone={read} />}
            {step === 'reading' && result && <Reading scan={scan} result={result} onDone={() => setStep('reveal')} />}
            {step === 'reveal' && result && <Reveal result={result} onNext={() => setStep('report')} />}
            {step === 'report' && result && <Report result={result} metrics={scan?.metrics ?? null} profile={profile} answers={answers} portrait={portrait} onClose={() => { world.forget(); setStep('farewell') }} />}
            {step === 'farewell' && <Farewell onDone={reset} />}
          </Safe>
          {!['attract', 'farewell', 'reveal', 'reading', 'report'].includes(step) && (
            <footer className="foot">
              <button type="button" aria-pressed={easy} onClick={() => setEasy(!easy)}>{easy ? '편한 화면 켜짐' : hasVoice() ? '편한 화면 · 음성' : '편한 화면'}</button>
              <span>참고용 건강 정보이며 의학적 진단이 아닙니다</span>
            </footer>
          )}
          <Corner onOpen={() => setAdmin(true)} />
          {idle != null && (
            <div className="modal" role="alertdialog" aria-modal="true" aria-label="계속하시겠어요?" onClick={() => setIdle(null)}>
              <div className="card idle"><b>{idle}</b><h3>계속하시겠어요?</h3><p>곧 처음으로 돌아가고, 입력한 내용은 지워집니다.</p><button type="button" className="solid" autoFocus onClick={() => setIdle(null)}>계속하기</button></div>
            </div>
          )}
          {admin && <Admin onClose={() => { setAdmin(false); reset() }} />}
        </Stage>
      )}
    </>
  )
}

/** 왼쪽 위 모서리 3초 누르기 → 운영자 설정 */
function Corner({ onOpen }: { onOpen: () => void }) {
  const t = useRef(0)
  const off = () => window.clearTimeout(t.current)
  return <div className="corner" aria-hidden="true" onPointerDown={() => { t.current = window.setTimeout(onOpen, 3000) }} onPointerUp={off} onPointerLeave={off} onPointerCancel={off} />
}

/** 화면 하나가 넘어져도 키오스크는 스스로 처음으로 돌아간다 */
class Safe extends Component<{ children: ReactNode; onFail: () => void }, { bad: boolean }> {
  state = { bad: false }
  static getDerivedStateFromError() { return { bad: true } }
  componentDidCatch(e: unknown) { console.error('[screen]', e); setTimeout(this.props.onFail, 1800) }
  render() { return this.state.bad ? <section className="screen farewell"><h2>잠시 후 처음으로 돌아갑니다</h2></section> : this.props.children }
}
