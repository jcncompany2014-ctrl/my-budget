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
import { questionsFor } from './data/questions'
import { NEUTRAL_UNIT } from './world/facekit'
import { lineOf } from './lib/story'
import { loadModels } from './lib/models'
import { SHOWCASE, config, params } from './config'
import { hasVoice, hush, notice, say, sayAgain, setVoice, sound, unsay } from './audio/sound'

type Step = 'attract' | 'consent' | 'profile' | 'scan' | 'survey' | 'reading' | 'reveal' | 'report' | 'farewell'
const WARN = 25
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
  /** 얼굴 비추기에 동의했다 */
  const [face, setFace] = useState(true)
  const [scan, setScan] = useState<ScanResult | null>(null)
  const [answers, setAnswers] = useState<Record<string, number>>({})
  const [result, setResult] = useState<Result | null>(null)
  const [portrait, setPortrait] = useState('')
  const [idle, setIdle] = useState<number | null>(null)
  const [admin, setAdmin] = useState(false)
  const [easy, setEasy] = useState(false)
  const [level, setLevel] = useState(1)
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
  // 큰 글씨와 음성. 켠 채로 아무도 시작하지 않으면 대기 화면에서 스스로 꺼진다
  const turnEasy = () => {
    const on = !easy
    setEasy(on); setVoice(on)
    if (!on) return
    sound.unlock()
    const on1 = '큰 글씨와 음성 안내를 켰습니다. 판독 결과도 소리로 읽으니 곁에 있는 분께 들릴 수 있습니다.'
    // 켜기 전에 지나간 안내(지금 물음 등)를 이어서 읽는다
    if (step === 'attract') say(`${on1} 화면을 누르면 시작합니다.`)
    else notice(on1, step !== 'report')
  }
  useEffect(() => { if (step !== 'attract' || !easy) return; const t = setTimeout(() => { setEasy(false); setVoice(false) }, 45_000); return () => clearTimeout(t) }, [step, easy])
  const louder = (d: number) => { sound.setLevel(level + d); setLevel(sound.level); sound.bell(440, 0.6) }
  const warned = idle != null
  // 안내 창이 닫히면 끊긴 물음을 다시 읽는다
  useEffect(() => {
    if (!warned) return
    notice('계속하시겠습니까? 화면을 누르면 이어집니다.')
    // 숫자판으로 답하던 분은 아무 글쇠나 눌러 이어 간다. 그 글쇠가 뒤의 물음에 답이 되지 않게 손을 뗄 때 닫는다
    const up = () => setIdle(null)
    window.addEventListener('keyup', up)
    return () => { window.removeEventListener('keyup', up); sayAgain() }
  }, [warned])

  // 개발 중에만: ?at=report&a=0,0,1,…&f=1 로 원하는 화면을 바로 연다(배포판에는 들어가지 않는다)
  useEffect(() => {
    if (!import.meta.env.DEV || !params.has('at')) return
    const qs = questionsFor(config.engine), v = (params.get('a') ?? '').split(',').map(Number)
    const a = Object.fromEntries(qs.map((q, i) => [q.id, v[i] || 0])), s = params.has('f') ? { unit: NEUTRAL_UNIT, pose: NEUTRAL_UNIT, metrics: { faceRatio: 1.16, foreheadRatio: 0.9, jawRatio: 0.76, canthus: 7, eyeGap: 1.1, eyeOpen: 0.34, noseRatio: 0.27, mouthRatio: 0.38, lipRatio: 0.36, upper: 0.23, middle: 0.42, lower: 0.35 }, portrait: '' } as ScanResult : null
    setEasy(params.has('easy')); setAnswers(a); setScan(s); setResult(computeResult(a, START, s?.metrics ?? null, config.engine)); setStep(params.get('at') as Step)
  }, [])

  const reset = useCallback(() => {
    world.forget()
    sound.hush(); hush(); unsay(); sound.setLevel(1); setLevel(1)
    setProfile(START); setScan(null); setAnswers({}); setResult(null); setPortrait(''); setIdle(null); setEasy(false); setVoice(false); setFace(true)
    setRun((n) => n + 1)
    setStep('attract')
  }, [])

  // 무입력 초기화(대기·연출·결과 화면은 스스로 넘어간다)
  useEffect(() => {
    last.current = performance.now() // 시계를 맞춰도 흔들리지 않는 시간
    // 안내 창은 누르는 순간이 아니라 손을 뗄 때 닫는다(아래 있던 버튼이 눌리지 않게)
    const touch = () => { last.current = performance.now() }
    window.addEventListener('pointerdown', touch)
    window.addEventListener('keydown', touch)
    const t = setInterval(() => {
      if (!['consent', 'profile', 'scan', 'survey'].includes(step) || admin) { setIdle(null); return }
      const s = (performance.now() - last.current) / 1000, lim = config.idle * (easy || step === 'scan' ? 2 : 1) // 촬영 중에는 움직이지 말라고 하므로 더 기다린다
      if (s > lim + WARN) reset()
      else if (s > lim) setIdle(Math.ceil(lim + WARN - s)) // 닫는 것은 손을 떼는 클릭만 한다: 누른 채로 창이 사라지면 뒤의 버튼이 눌린다
    }, 500)
    return () => { clearInterval(t); window.removeEventListener('pointerdown', touch); window.removeEventListener('keydown', touch) }
  }, [step, reset, admin, easy])

  // 몇 달씩 켜 두는 기기라, 하루가 지나거나 그래픽이 끊긴 적이 있으면 아무도 없는 대기 화면에서 한 번 새로 연다
  useEffect(() => {
    if (SHOWCASE || step !== 'attract' || admin) return
    const t = setInterval(() => { const up = performance.now(), quiet = up - last.current; if ((up > DAY && quiet > 60_000) || (world.resets > 0 && up > 60_000 && quiet > 5_000)) location.reload() }, 30_000)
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
            {step === 'consent' && <Consent onBack={reset} onNext={(f) => { setFace(f); if (!f) setScan(null); setStep('profile') }} />}
            {step === 'profile' && <ProfileScreen profile={profile} setProfile={setProfile} face={face} onBack={() => setStep('consent')} onNext={() => setStep(face ? 'scan' : 'survey')} />}
            {step === 'scan' && <Scan sex={profile.sex} onBack={() => setStep('profile')} onSkip={() => { setScan(null); setStep('survey') }} onNext={(r) => { setScan(r); setStep('survey') }} />}
            {step === 'survey' && <Survey answers={answers} setAnswers={setAnswers} hasFace={!!scan} onBack={() => setStep(face ? 'scan' : 'profile')} onDone={read} />}
            {step === 'reading' && result && <Reading scan={scan} result={result} answers={answers} profile={profile} onDone={() => setStep('reveal')} />}
            {step === 'reveal' && result && <Reveal result={result} calm={easy} onNext={() => setStep('report')} />}
            {step === 'report' && result && <Report result={result} metrics={scan?.metrics ?? null} profile={profile} answers={answers} portrait={portrait} easy={easy} onClose={() => { world.forget(); setStep('farewell') }} />}
            {step === 'farewell' && <Farewell line={result ? lineOf(result) : ''} onDone={reset} />}
          </Safe>
          {!['farewell', 'reveal', 'reading'].includes(step) && (
            <footer className={`foot at-${step}`}>
              <button type="button" aria-pressed={easy} onClick={turnEasy}>{easy ? '큰 글씨 끄기' : hasVoice() ? '큰 글씨 · 음성 안내' : '큰 글씨'}</button>
              {easy && hasVoice() && <>{step !== 'report' && <button type="button" onClick={sayAgain}>다시 듣기</button>}<button type="button" className="vol" disabled={level === 0} onClick={() => louder(-1)} aria-label="소리 작게">소리 −</button><button type="button" className="vol" disabled={level === 2} onClick={() => louder(1)} aria-label="소리 크게">소리 +</button></>}
              {step === 'attract' ? !easy && <span>{SHOWCASE ? '화면을 터치하면 가상 인물의 초상으로 시연합니다' : '화면 속 얼굴은 가상 인물입니다 · 의학적 진단이 아닙니다'}</span> : step !== 'report' && <span>참고용이며 의학적 진단이 아닙니다</span>}
            </footer>
          )}
          <Corner onOpen={() => setAdmin(true)} />
          {idle != null && (
            <div className="modal tap" role="alertdialog" aria-modal="true" aria-label="계속하시겠습니까?" onClick={() => setIdle(null)}>
              <div className="card idle"><b>{idle}</b><h3>계속하시겠습니까?</h3><p>곧 처음으로 돌아가고, 입력한 내용은 지워집니다.</p><button type="button" className="solid" autoFocus onClick={() => setIdle(null)}>계속하기</button></div>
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
  const off = () => { window.clearTimeout(t.current) }
  return <div className="corner" aria-hidden="true" onPointerDown={() => { off(); t.current = window.setTimeout(onOpen, 3000) }} onPointerUp={off} onPointerLeave={off} onPointerCancel={off} />
}

/** 화면 하나가 넘어져도 키오스크는 스스로 처음으로 돌아간다 */
class Safe extends Component<{ children: ReactNode; onFail: () => void }, { bad: boolean }> {
  state = { bad: false }
  static getDerivedStateFromError() { return { bad: true } }
  componentDidCatch(e: unknown) { console.error('[screen]', e); setTimeout(this.props.onFail, 1800) }
  render() { return this.state.bad ? <section className="screen farewell"><h2>잠시 후 처음으로 돌아갑니다</h2></section> : this.props.children }
}
