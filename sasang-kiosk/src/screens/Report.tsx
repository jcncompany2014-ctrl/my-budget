import { useEffect, useMemo, useRef, useState } from 'react'
import qrcode from 'qrcode-generator'
import { Chart } from '../ui/Chart'
import { Strings } from '../ui/Strings'
import { Ghost, Lamp, Seal, useLeave, useScene, world } from '../ui/stage'
import { hasVoice, hush, read, say, sound } from '../audio/sound'
import { config } from '../config'
import { ease } from '../world/math'
import { CONSTITUTIONS, ORGANS, ORGAN_EFFECT, type TypeKey } from '../data/constitutions'
import { MIXED, VERSES } from '../data/verses'
import { questionsFor } from '../data/questions'
import { CARE, fit } from '../lib/care'
import { classifyFiveShape, type FaceMetrics } from '../lib/face'
import { PRIOR_E, percents, type Factor, type Profile, type Result } from '../lib/scoring'
import { flat, lineOf, PRIVATE, reasons, story, titleOf } from '../lib/story'
import { pack } from '../lib/share'

const kor = (k: TypeKey) => CONSTITUTIONS[k].name
const heatOf = (v: number) => (v > 0.25 ? '열이 많은 쪽으로 답하셨습니다' : v < -0.25 ? '몸이 찬 쪽으로 답하셨습니다' : '한쪽으로 치우치지 않았습니다')
const digestOf = (v: number) => (v > 0.25 ? '잘 먹고 소화도 무난한 쪽으로 답하셨습니다' : v < -0.25 ? '적게 먹거나 소화가 약한 쪽으로 답하셨습니다' : '한쪽으로 치우치지 않았습니다')
const sweatOf = (v: number) => (v > 0.25 ? '땀을 흘리면 개운하다고 답하셨습니다' : v < -0.25 ? '땀을 흘리면 지친다고 답하셨습니다' : '한쪽으로 치우치지 않았습니다')

/** 눈으로 보는 분께 적어 둔 주의는 듣는 분께도 들려준다 */
const WARN = '체질에 따른 효과가 연구로 확인된 것은 아닙니다. 알레르기가 있는 음식은 피하고, 드시는 약이나 앓는 병이 있으면 의료진의 말을 먼저 따르세요.'
/** 소리로 읽을 대목: 화면의 구역(data-s)과 짝을 이룬다 */
function speech(r: Result, answers: Record<string, number>, m: FaceMetrics | null, profile: Profile): [string, string][] {
  const pc = percents(r), order = [...r.types].sort((x, y) => pc[y] - pc[x]), c = CARE[r.primary], w = reasons(r, answers, m)
  const names = (f: Factor[]) => [...new Set(f.filter((x) => !PRIVATE.has(x.id ?? '')).map((x) => x.label))].join(', ')
  return [
    ['top', `판독서입니다. ${titleOf(r)}. ${lineOf(r)}. ${story(r, answers)}`],
    ['dist', `체질별 경향은 ${order.map((k) => `${kor(k)} ${pc[k]}`).join(', ')}입니다. 정확도가 아니라, 답과 측정이 어느 쪽에 가까운지를 나타냅니다.`],
    ['why', flat(r) ? '어느 한쪽을 뚜렷하게 가리킨 것은 없었습니다.' : `${w.pro.length ? `${kor(r.primary)} 쪽을 가리킨 것은 ${names(w.pro)}입니다.` : ''}${w.con.length ? ` 다른 쪽을 가리킨 것은 ${names(w.con)}입니다.` : ''}`],
    ['grain', `몸의 결입니다. ${heatOf(r.dims.heat)}. ${digestOf(r.dims.digest)}. ${sweatOf(r.dims.sweat)}.`],
    ['care', flat(r) ? `전통 양생에 바탕을 둔 제안은 체질별로 화면에 나누어 적었습니다. ${WARN}` : `전통 양생에서 ${kor(r.primary)}에게 권하는 것입니다. 가까이할 음식은 ${c.eat}. 줄일 음식은 ${c.less}. 움직임은 ${c.move}. ${fit(r.primary, answers, profile, r.engine).join(' ')} ${WARN}`],
    ['end', '이 판독서는 참고용 건강 정보이며 의학적 진단이 아닙니다. 몸이 불편하면 진료를 받으세요.'],
  ]
}

/** 키오스크 판독서: 족자 위에서 펼쳐지고, 손으로 민다. 글이 지나가면 종이와 축이 함께 감긴다 */
export function Report({ result, metrics, profile, answers, portrait, easy, onClose }: {
  result: Result; metrics: FaceMetrics | null; profile: Profile; answers: Record<string, number>; portrait: string; easy: boolean; onClose: () => void
}) {
  const { out, leave, busy } = useLeave()
  const limit = config.resultIdle * (easy ? 2 : 1)
  const [left, setLeft] = useState(limit)
  const [open, setOpen] = useState(false)
  const [end, setEnd] = useState(false)
  const [qr, setQr] = useState(false)
  const [talk, setTalk] = useState(false)
  const [date] = useState(() => new Date())
  const box = useRef<HTMLDivElement>(null)

  useScene((cue) => {
    const w = world
    // 바닥의 금빛 선에서 족자가 아래로 풀린다
    w.set({ px: 540, py: 176, pw: 492, ph: 8, pr: 2, glow: 0, silk: 0, pool: 0, ink: 0, pearl: 0, wood: 0, branch: 0, floor: 0, camy: 0, zoom: 1, beamX: 540, flat: 0.8, wind: 0, wound: 0 })
    w.to({ roll: 1, glow: 0.4 }, 0.4)
    w.to({ py: 938, ph: 770 }, 1.7, ease.inOut, 0.1)
    w.to({ glow: 0.985 }, 1.5, ease.sine, 0.4)
    w.to({ beam: 0.6, beamDrop: 0.06, beamW: 0.3, bokeh: 0.5 }, 1.2, ease.sine, 0.4)
    cue(0.1, () => { sound.paper(1.4) })
    cue(0.55, () => setOpen(true))
    // 글은 축이 지나간 만큼만 드러난다
    const clip = () => { const e = box.current; if (!e) return; const cut = Math.max(0, 176 + 1500 - (w.s.py + w.s.ph - 6)); e.style.clipPath = cut > 0 ? `inset(0 0 ${cut}px 0)` : ''; if (cut <= 0) w.ticks.delete(clip) }
    w.ticks.add(clip)
    cue(2.4, () => { if (easy && hasVoice()) aloud(); else say('판독서입니다. 위로 밀어 자세한 내용을 볼 수 있습니다.') })
    return () => { w.ticks.delete(clip) }
  })
  const touched = useRef(-1e9)
  const go = (top: number) => { const b = box.current; if (b) b.scrollTo({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) }
  const topOf = (e: HTMLElement) => e.offsetTop + (e.offsetParent === box.current ? 0 : (e.offsetParent as HTMLElement).offsetTop)
  /** 대목을 읽는 동안 그 자리가 화면에 온다. 손으로 밀고 있으면 따라가지 않는다 */
  const aloud = () => {
    const parts = speech(result, answers, metrics, profile)
    read(parts.map((p) => p[1]), (i) => {
      setLeft(limit)
      const e = box.current?.querySelector<HTMLElement>(`[data-s=${parts[i][0]}]`)
      if (e && performance.now() - touched.current > 8000) go(i ? topOf(e) - 10 : 0)
    }, () => setTalk(false))
    setTalk(true)
  }
  const quiet = () => { hush(); setTalk(false) }
  const wind = () => { const b = box.current; if (!b) return; const k = b.scrollTop / Math.max(1, b.scrollHeight - b.clientHeight); world.set({ wind: b.scrollTop, wound: Math.max(0, Math.min(1, k)) }); setEnd(k > 0.985) }
  /** 다음 대목의 머리까지 감는다 */
  const more = () => {
    const b = box.current
    if (!b) return
    touched.current = performance.now(); sound.paper(0.7)
    if (end) { go(0); return }
    const next = [...b.querySelectorAll<HTMLElement>('[data-s]')].map((e) => topOf(e) - 10).find((y) => y > b.scrollTop + 60)
    // 한 대목이 화면보다 길면 화면만큼만 넘긴다
    go(Math.min(next ?? 1e9, b.scrollTop + b.clientHeight * 0.84))
  }
  const close = () => {
    if (busy.current) return
    hush()
    leave(1.7, onClose, () => {
      sound.swallow()
      world.lampsOff(0.4)
      world.set({ swx: 540, swy: 300 }); world.to({ swallow: 1 }, 1.6, ease.inOut)
    })
  }
  const closeR = useRef(close)
  useEffect(() => { closeR.current = close })
  useEffect(() => {
    const touch = () => { setLeft(limit); touched.current = performance.now() }
    const on = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const
    on.forEach((e) => window.addEventListener(e, touch, { passive: true }))
    const t = setInterval(() => setLeft((l) => l - 1), 1000)
    return () => { clearInterval(t); on.forEach((e) => window.removeEventListener(e, touch)) }
  }, [limit])
  useEffect(() => { if (left <= 0) closeR.current() }, [left])

  const url = config.shareBase ? `${config.shareBase.replace(/#.*$/, '')}#r-${pack({ engine: result.engine, profile, answers, metrics, date })}` : ''
  return (
    <section className={`screen report ${out ? 'out' : ''}`} aria-label="판독서">
      <div className={`sheet ${open ? 'open' : ''}`} ref={box} tabIndex={0} onScroll={wind}>
        <ReportBody result={result} metrics={metrics} profile={profile} answers={answers} portrait={portrait} play={open} date={date} kiosk />
      </div>
      {easy && hasVoice() && open && <button type="button" className="talk" onClick={talk ? quiet : aloud}>{talk ? '읽기 멈추기' : '소리로 읽어 주기'}</button>}
      <div className={`row bottom ${open ? '' : 'wait'}`}>
        <Ghost onPress={close}>마치기</Ghost>
        <Lamp i={1} glow={open ? 0.8 : 0} className="cta more" onPress={more}>{end ? '맨 위로' : '더 읽기'}</Lamp>
        {url && <Lamp i={2} glow={open ? 0.95 : 0} className="cta" onPress={() => { sound.bell(440, 0.5); say('휴대폰 카메라로 화면의 큐알 코드를 비춰 주세요. 이 주소에는 성별과 나이, 키, 몸무게, 고르신 답과 얼굴 비율이 들어 있습니다. 사진은 없습니다.'); setQr(true) }}>휴대폰으로</Lamp>}
      </div>
      {left <= 20 && <p className="left" role="status">{left}초 뒤 기록이 지워집니다. 더 보시려면 화면을 터치하세요</p>}
      {qr && (
        <div className="modal" role="dialog" aria-modal="true" aria-label="휴대폰으로 가져가기" onClick={() => setQr(false)}>
          <div className="card" onClick={(e) => e.stopPropagation()}>
            <h3>휴대폰 카메라로 비춰 주세요</h3>
            <Qr text={url} />
            <p>이 주소에는 성별과 나이, 키, 몸무게, 고르신 답{metrics ? '과 얼굴 비율' : ''}이 들어 있습니다. 사진은 없습니다.<br />다른 분께는 휴대폰에서 그림을 저장해 보내 주세요.</p>
            <button type="button" className="solid" onClick={() => setQr(false)}>닫기</button>
          </div>
        </div>
      )}
    </section>
  )
}
function Qr({ text }: { text: string }) {
  const q = useMemo(() => { const c = qrcode(0, 'M'); c.addData(text); c.make(); return c }, [text])
  const n = q.getModuleCount()
  let d = ''
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`
  return <svg className="qr" data-url={text} viewBox={`-4 -4 ${n + 8} ${n + 8}`} width="520" height="520" shapeRendering="crispEdges" role="img" aria-label="판독서 QR 코드"><rect x="-4" y="-4" width={n + 8} height={n + 8} fill="#fff" /><path d={d} fill="#14110e" /></svg>
}

const REFS = [
  ['Do J.H. 외, 2012', '얼굴·체형·음성·설문을 합친 사상체질 통합 판별', 'BMC Complement Altern Med 12:85'],
  ['Nam J. 외, 2017', '통합 판별 모형의 수정(모달리티 가중·체질 비율 반영)', 'Evid Based Complement Alternat Med, 9180159'],
  ['Pham D.D. 외, 2011', '체질량지수와 얼굴 지표의 체질별 차이(주로 태음인과 비태음인)', 'Evid Based Complement Alternat Med, 749209'],
  ['Jin H.J. 외, 2015', '한의원 다기관 체질 정보은행(KCMB)의 체질 분포', 'BMC Complement Altern Med 15:46'],
  ['Baek Y. 외, 2015', '단축형 사상체질 진단설문지 KS-15의 개발과 타당도', '사상체질의학회지 27(2):211–221'],
  ['노민영 외, 2017', '체질 진단용 안면 특징의 반복성 예비 연구(2명 반복 촬영)', '사상체질의학회지 29(1):29–39'],
  ['사상체질의학회지, 2022', 'KS-15로 예측한 체질이 2년 뒤 얼마나 달라지는지', '34(2):1–14'],
]

/** 판독서 본문 — 키오스크와 휴대폰이 함께 쓴다 */
export function ReportBody({ result: r, metrics: m, profile, answers, portrait, play, date: day, kiosk = false }: { result: Result; metrics: FaceMetrics | null; profile: Profile; answers: Record<string, number>; portrait: string; play: boolean; date: Date; /** 여럿이 볼 수 있는 큰 화면 */ kiosk?: boolean }) {
  const a = CONSTITUTIONS[r.primary], b = CONSTITUTIONS[r.secondary], pc = percents(r), ev = r.engine === 'evidence'
  const none = flat(r), mixed = r.mixed && !none
  const why = useMemo(() => { const w = reasons(r, answers, m), ok = (f: Factor) => !kiosk || !PRIVATE.has(f.id ?? ''); return { pro: w.pro.filter(ok), con: w.con.filter(ok) } }, [r, answers, m, kiosk])
  const chart = useMemo(() => ({ result: r, answers, metrics: m }), [r, answers, m])
  const mx = Math.max(...[...why.pro, ...why.con].map((f) => Math.abs(f.value)), 0.01)
  const shape = m ? classifyFiveShape(m) : null
  const [tab, setTab] = useState<TypeKey>(r.primary)
  const [refs, setRefs] = useState(false)
  const c = CONSTITUTIONS[tab], n = questionsFor(r.engine).length
  const date = useMemo(() => new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' }).format(day), [day])
  const group = (t: string, list: Factor[]) => (list.length ? (
    <>
      <h3>{t}</h3>
      <ul className="why">
        {list.map((f, i) => { const d = 10 + 22 * Math.sqrt(Math.abs(f.value) / mx); return (
          <li key={i}>
            <i className="dot" aria-hidden="true"><s style={{ width: `calc(${d}*var(--u))`, height: `calc(${d}*var(--u))` }} /></i>
            <div><b>{f.label}</b><p>{f.detail}</p></div>
            <small>{f.source}<br />{f.backed ? '연구에 보고됨' : '이론·참고'}</small>
          </li>
        ) })}
      </ul>
    </>
  ) : null)
  return (
    <article className={`rp ${play ? 'play' : ''}`} style={{ ['--c' as string]: a.color }}>
      <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}><defs><filter id="pig" x="-10%" y="-10%" width="120%" height="120%"><feTurbulence type="fractalNoise" baseFrequency=".55" numOctaves="2" seed="8" result="n" /><feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.1 1.75" result="m" /><feComposite in="SourceGraphic" in2="m" operator="in" result="g" /><feTurbulence type="fractalNoise" baseFrequency=".04" numOctaves="2" seed="3" result="w" /><feDisplacementMap in="g" in2="w" scale="5" /></filter></defs></svg>
      <header className={`rp-h ${portrait ? 'pic' : ''} ${mixed ? 'mix' : ''}`} data-s="top">
        {portrait && <img className="rp-pic" src={portrait} alt="방문자의 먹 초상" />}
        <div className={`rp-name ${mixed ? 'mix' : ''}`} lang="zh-Hant">{(none ? ['餘白'] : mixed ? [a.hanja.slice(0, 2), b.hanja.slice(0, 2)] : [a.hanja]).map((h) => <span key={h}>{h}</span>)}</div>
        <Seal chars="觀形" size={108} className="rp-seal" />
        <div className="rp-t">
          <p className="kick">판독서 · {date}</p>
          <h1>{titleOf(r)}</h1>
          <p className="rp-line">{lineOf(r)}</p>
          <p className="lead">{story(r, answers)}</p>
          {mixed && <p className="lead">{MIXED[[r.primary, r.secondary].sort().join('+')]?.ko}</p>}
          {portrait && kiosk && <p className="fine">{config.demo ? '시연용으로 만든 가상 인물의 초상입니다.' : '사진으로 남기셔도 됩니다. 마치면 이 기기에는 남지 않습니다.'}</p>}
        </div>
      </header>

      <section className="rp-dist" data-s="dist">
        <h2>{r.types.length === 3 ? '세 체질' : '네 체질'}의 경향</h2>
        <Strokes r={r} pc={pc} />
        <p className="body">이 숫자는 정확도가 아니라, 답과 측정이 어느 쪽에 가까운지를 나타냅니다.</p>
        <p className="fine">{ev ? '세로선은 답을 듣기 전의 출발점입니다. 연구에서 추정한 체질 분포(태음인 39, 소양인 34, 소음인 27)를 썼습니다. 숫자는 70까지만 적습니다.' : '네 체질을 모두 견주는 배점으로 계산했습니다. 연구로 뒷받침된 배점은 아닙니다.'}</p>
      </section>

      <section className="rp-chart" data-s="chart">
        <h2>나의 형상도 <em lang="zh-Hant">形象圖</em></h2>
        <Chart data={chart} play={play} />
        <p className="body">별 하나가 고르신 답 하나입니다. {none ? '' : `가운데에 가까울수록 ${kor(r.primary)} 쪽 답이고, `}빈 별은 뚜렷하지 않다고 하신 답입니다. 붉은 고리는 더위를 탈수록 오른쪽으로, 소화가 튼튼할수록 위로 옮겨 갑니다.</p>
        <p className="fine">{m ? '가운데 얼굴은 사진이 아니라, 잰 비율에 맞춰 그린 선입니다. ' : ''}그림의 짜임은 조선의 천문도인 천상열차분야지도에서 빌렸습니다. 답과 몸{m ? ', 얼굴 비율' : ''}이 같으면 언제나 같은 그림이 됩니다.</p>
      </section>

      <section data-s="why">
        <h2>이렇게 읽은 까닭</h2>
        <p className="body">문진 {Math.round(r.weights.survey * 100)}, 체격 {Math.round(r.weights.body * 100)}{m ? `, 얼굴 ${Math.round(r.weights.face * 100)}` : ''}의 비중으로 합쳤습니다. 먹점이 클수록 결과에 더 크게 작용했습니다.</p>
        {none ? group('조금씩 영향을 준 것', [...why.pro, ...why.con]) : <>{group(`${kor(r.primary)} 쪽을 가리킨 것`, why.pro)}{group('다른 쪽을 가리킨 것', why.con)}</>}
        {ev && <p className="fine">‘연구에 보고됨’은 체질별로 차이가 있었다는 뜻이며, 그 답만으로 체질을 가릴 수 있다는 뜻은 아닙니다. 땀 뒤의 개운함은 체질 사이에 차이가 없었다는 연구도 있습니다.</p>}
      </section>

      <section data-s="grain">
        <h2>몸의 결</h2>
        <div className="grain">
          <Pole l="차가움" r="뜨거움" v={r.dims.heat} t={heatOf(r.dims.heat)} />
          <Pole l="소화 여림" r="소화 튼튼" v={r.dims.digest} t={digestOf(r.dims.digest)} />
          <Pole l="땀 뒤 지침" r="땀 뒤 개운" v={r.dims.sweat} t={sweatOf(r.dims.sweat)} />
        </div>
        <p className="fine">같은 체질 안에서도 찬 편과 뜨거운 편이 나뉩니다. 위 결은 답을 옮긴 것이며 체질 경향에 다시 더하지 않았습니다.</p>
      </section>

      <section data-s="care">
        <h2>전통 양생에 바탕을 둔 제안</h2>
        {none && <p className="body">어느 쪽도 뚜렷하지 않아, 체질마다 권하는 것을 나누어 적습니다. 어느 하나를 따르실 필요는 없습니다.</p>}
        {(mixed || none) && <div className="tabs" role="tablist">{(none ? r.types : [r.primary, r.secondary]).map((k) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{CONSTITUTIONS[k].name}</button>)}</div>}
        <div className="care">
          <div><h3>가까이할 음식</h3><p>{CARE[c.key].eat}</p></div>
          <div><h3>줄일 음식</h3><p>{CARE[c.key].less}</p></div>
          <div><h3>움직임</h3><p>{CARE[c.key].move}</p></div>
          <div><h3>마음가짐</h3><p>{CARE[c.key].mind}</p></div>
        </div>
        {fit(c.key, answers, profile, r.engine).map((t) => <p key={t} className="fit">{t}</p>)}
        <p className="sign"><b>이론에서 보는 편안한 신호</b>{c.healthSign}</p>
        <p className="fine">전통 체질 양생법에 요즘의 건강 상식을 더해 적은 것으로, 체질에 따른 효과가 연구로 확인된 것은 아닙니다. 알레르기가 있는 음식은 체질과 상관없이 피하고, 드시는 약이나 앓는 병이 있으면 의료진의 말을 먼저 따르세요.</p>
      </section>

      <section data-s="tune">
        <h2>{n === 12 ? '열두 줄의 가락' : '답으로 엮은 가락'}</h2>
        <p className="body">답을 고를 때마다 가야금 한 음이 울렸습니다. 줄 하나가 물음 하나입니다. 고르신 답에 따라 줄을 받치는 기러기발의 자리가 달라지고, 차례로 이으면 이 가락이 됩니다.{ev && ' 나올 수 있는 가락은 모두 1,677만\u00a07,216가지입니다.'}</p>
        <Strings engine={r.engine} answers={answers} />
      </section>

      {!none && (
        <section className="rp-verse" data-s="verse">
          <h2>옛글 한 줄</h2>
          <p className="han" lang="zh-Hant">{VERSES[c.key].nature.hanja.split(' ').map((h) => <span key={h}>{h}</span>)}</p>
          <p className="ko">{VERSES[c.key].nature.ko}</p>
          <p className="fine">이제마, 『동의수세보원』 「확충론」. 옮김은 묵광이 했습니다. 옛 이론의 표현이며 연구로 확인된 사실이 아닙니다.</p>
          <p className="sign"><b>글귀에 빗대어, 오늘의 한 가지</b>{VERSES[c.key].today}</p>
        </section>
      )}

      {m && (
        <section className="rp-face" data-s="face">
          <h2>얼굴 형상</h2>
          <dl>
            <Mark t="얼굴 길이비" v={m.faceRatio.toFixed(2)} d="길이 ÷ 광대 폭" k={(m.faceRatio - 1.18) / 0.07} lo="둥글다" hi="갸름하다" />
            <Mark t="턱 폭" v={m.jawRatio.toFixed(2)} d="턱 폭 ÷ 광대 폭" k={(m.jawRatio - 0.78) / 0.04} lo="좁다" hi="넓다" />
            <Mark t="눈꼬리" v={`${m.canthus >= 0 ? '+' : '−'}${Math.abs(m.canthus).toFixed(1)}°`} d="눈머리에서 눈꼬리까지의 기울기" k={(m.canthus - 7) / 3.5} lo="내려감" hi="올라감" />
            <div className="mk3"><dt>삼정 비율</dt><dd><div className="three">{([['上', m.upper], ['中', m.middle], ['下', m.lower]] as const).map(([h, v]) => <i key={h} style={{ flex: v }}><b lang="zh-Hant">{h}</b>{v.toFixed(2)}</i>)}</div></dd></div>
          </dl>
          {shape && <p className="theory"><b>이론으로 읽으면</b> {shape.name}에 가깝습니다. {shape.desc}으로 봅니다. 오행형과 삼정은 전통 이론의 해석이며 체질 경향 계산에는 {ev ? '쓰지 않았습니다' : '일부만 썼습니다'}. 위(上)는 이마 끝을 직접 재지 못해 추정한 값입니다.</p>}
        </section>
      )}

      {!none && (
        <section className="rp-org" data-s="organ">
          <h2>장부 이론 도식</h2>
          <div>
            <Organs k={r.primary} />
            <p className="body">사상의학은 폐·비·간·신의 크고 작음으로 체질을 나눕니다. {a.name}은 <b>{a.organ}</b>(<span lang="zh-Hant">{a.organHanja}</span>)라고 봅니다. 장기를 잰 값이 아니라 이론을 그린 그림입니다.</p>
          </div>
        </section>
      )}

      <section className="rp-end" data-s="end">
        <h2>이 판독서의 한계</h2>
        <ul>
          <li>설문과 얼굴, 체형을 합친 연구용 도구도 전문가 진단과 일치한 비율이 대체로 55~69%였습니다. 이 기기는 아직 그만큼도 검증되지 않았습니다.</li>
          <li>체질 판정은 바뀔 수 있습니다. 설문 판정은 2년 뒤 약 24%가 달라졌다는 보고가 있습니다.</li>
          {ev && <li>태양인은 인구의 0.1% 미만으로 추정되어 이 기기는 판별하지 않습니다. 확인하고 싶으시면 한방병원 사상체질과나 한의원에 문의하세요.</li>}
          {!ev && r.primary === 'taeyang' && <li>태양인은 인구의 0.1% 미만으로 추정될 만큼 드뭅니다. 태양인으로 나온 결과는 특히 조심해서 보세요.</li>}
          {profile.age >= 70 && <li>70세 이상에서는 설문 판정과 전문가 진단이 잘 맞지 않았다는 보고가 있습니다.</li>}
          <li>참고한 연구는 대부분 한국 한의원 내원자를 대상으로 했고, 얼굴 기준값은 한국인 평균이 아니라 표준 얼굴 모형에서 잡은 잠정값입니다. 다른 인종이나 연령대에는 맞지 않을 수 있습니다.</li>
          <li>이 기기의 문항은 연구에서 쓰는 진단 설문(KS-15)이 아니라 따로 만든 것이며, 배점과 비중도 사람이 정한 잠정값입니다.</li>
        </ul>
        <button type="button" className="fold" aria-expanded={refs} onClick={() => setRefs(!refs)}>참고한 연구 {REFS.length}편 {refs ? '접기' : '보기'}</button>
        {refs && <ol>{REFS.map(([w, t, j]) => <li key={w}><b>{w}</b> {t}. <i>{j}</i></li>)}</ol>}
        <div className="colo"><Seal chars="觀形" size={92} /><p className="last">이 판독서는 참고용 건강 정보이며<br />의학적 진단이 아닙니다.</p></div>
      </section>
    </article>
  )
}

function Mark({ t, v, d, k, lo, hi }: { t: string; v: string; d: string; k: number; lo: string; hi: string }) {
  const x = 50 + Math.max(-3, Math.min(3, k)) * 15
  return <div className="mk"><dt>{t}<small>{d}</small></dt><dd><b>{v}</b><div className="rl"><i style={{ left: `${x}%` }} /></div><p><span>{lo}</span><span>{hi}</span></p></dd></div>
}
function Pole({ l, r, v, t }: { l: string; r: string; v: number; t: string }) {
  return <div className="pole"><p><span>{l}</span><b>{t}</b><span>{r}</span></p><div><i style={{ left: `${50 + Math.max(-1, Math.min(1, v)) * 46}%` }} /></div></div>
}
/** 석채로 한 번에 그은 획. 끝으로 갈수록 붓이 마른다 */
function Strokes({ r, pc }: { r: Result; pc: Record<TypeKey, number> }) {
  const ev = r.engine === 'evidence', full = ev ? 76 : 100, W = 560
  return (
    <ul className="strokes">
      {[...r.types].sort((x, y) => pc[y] - pc[x]).map((k, i) => {
        const w = Math.max(20, (pc[k] / full) * W), base = (PRIOR_E[k] * 100 * W) / full, c = CONSTITUTIONS[k]
        return (
          <li key={k} className={k === r.primary && !flat(r) ? 'on' : ''}>
            <b>{c.name}</b><em lang="zh-Hant">{c.hanja.slice(0, 2)}</em>
            <svg viewBox={`0 0 ${W} 72`} preserveAspectRatio="none" aria-hidden="true">
              <line x1="0" x2={W} y1="60" y2="60" stroke="rgba(60,42,24,.2)" strokeWidth="1.5" />
              <g className="sk" style={{ animationDelay: `${0.35 + i * 0.28}s` }}>
                <g fill={c.color} filter="url(#pig)">
                  <path d={`M4 30C10 14 22 12 34 15L${w * 0.72} 17C${w * 0.86} 17 ${w * 0.95} 19 ${w} 21L${w * 0.93} 27L${w - 3} 32L${w * 0.9} 37L${w - 8} 42L${w * 0.8} 46L26 50C12 50 2 44 4 30Z`} />
                </g>
                <path d={`M30 24L${w * 0.86} 26M46 41L${w * 0.7} 40`} stroke="rgba(241,226,196,.34)" strokeWidth="1.6" strokeDasharray="60 14 120 22" fill="none" />
              </g>
              {ev && <line x1={base} x2={base} y1="4" y2="66" stroke="#2a2018" strokeWidth="2" />}
            </svg>
            <strong>{pc[k]}</strong>
          </li>
        )
      })}
    </ul>
  )
}
/** 그 체질의 장부 크기를 이론대로 그린다. 방문자의 장기를 잰 것이 아니다 */
function Organs({ k }: { k: TypeKey }) {
  const pos: Record<string, [number, number]> = { lung: [150, 46], spleen: [254, 150], liver: [150, 254], kidney: [46, 150] }
  return (
    <svg viewBox="0 0 300 300" width="300" height="300" aria-hidden="true">
      <circle cx="150" cy="150" r="104" fill="none" stroke="rgba(60,42,24,.3)" strokeDasharray="2 7" />
      {ORGANS.map((o) => { const [x, y] = pos[o.key], v = 0.5 + ORGAN_EFFECT[k][o.key] * 0.42, s = 17 + v * 27; return <g key={o.key}><circle cx={x} cy={y} r={s} fill="#2a2018" opacity={0.24 + v * 0.62} filter="url(#pig)" /><text x={x} y={y + 9} textAnchor="middle" className="o" fill={v > 0.4 ? '#f7ecd6' : '#2a2018'}>{o.hanja}</text></g> })}
    </svg>
  )
}
