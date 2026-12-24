import { useEffect, useMemo, useRef, useState } from 'react'
import qrcode from 'qrcode-generator'
import { Ghost, Lamp, Seal, useLeave, useScene, world } from '../ui/stage'
import { say, sound } from '../audio/sound'
import { config } from '../config'
import { ease } from '../world/math'
import { CONSTITUTIONS, ORGANS, type TypeKey } from '../data/constitutions'
import { classifyFiveShape, type FaceMetrics } from '../lib/face'
import { explain, percents, type Profile, type Result } from '../lib/scoring'
import { pack } from '../lib/share'

/** 가운뎃점 앞에서 줄이 끊기지 않게 */
const list = (a: string[]) => a.join(', ').replace(/·/g, '\u2060·')
const kor = (k: TypeKey) => CONSTITUTIONS[k].name.replace('인', '')

/** 키오스크 판독서: 족자 위에서 펼쳐지고, 손으로 민다 */
export function Report({ result, metrics, profile, answers, portrait, onClose }: {
  result: Result; metrics: FaceMetrics | null; profile: Profile; answers: Record<string, number>; portrait: string; onClose: () => void
}) {
  const { out, leave, busy } = useLeave()
  const [left, setLeft] = useState(config.resultIdle)
  const [open, setOpen] = useState(false)
  const [qr, setQr] = useState(false)
  const [date] = useState(() => new Date())
  const box = useRef<HTMLDivElement>(null)

  useScene((cue) => {
    const w = world
    // 바닥의 금빛 선에서 족자가 아래로 풀린다
    w.set({ px: 540, py: 176, pw: 492, ph: 8, pr: 2, glow: 0, silk: 0, roll: 0, ink: 0, pearl: 0, wood: 0, branch: 0, floor: 0, camy: 0, zoom: 1, beamX: 540, flat: 0.8 })
    w.to({ roll: 1, glow: 0.4 }, 0.4)
    w.to({ py: 938, ph: 770 }, 1.7, ease.inOut, 0.25)
    w.to({ glow: 0.985 }, 1.5, ease.sine, 0.4)
    w.to({ beam: 0.6, beamDrop: 0.06, beamW: 0.3, bokeh: 0.5 }, 1.2, ease.sine, 0.4)
    cue(0.25, () => { sound.paper(1.4) })
    cue(0.7, () => setOpen(true))
    // 글은 축이 지나간 만큼만 드러난다
    const clip = () => { const e = box.current; if (!e) return; const cut = Math.max(0, 176 + 1500 - (w.s.py + w.s.ph - 6)); e.style.clipPath = cut > 0 ? `inset(0 0 ${cut}px 0)` : ''; if (cut <= 0) w.ticks.delete(clip) }
    w.ticks.add(clip)
    cue(2.4, () => say('판독서입니다. 위로 밀어 자세한 내용을 볼 수 있습니다.'))
    return () => { w.ticks.delete(clip) }
  })
  const close = () => {
    if (busy.current) return
    leave(1.7, onClose, () => {
      sound.swallow()
      world.lampsOff(0.4)
      world.set({ swx: 540, swy: 300 }); world.to({ swallow: 1 }, 1.6, ease.inOut)
    })
  }
  const closeR = useRef(close)
  useEffect(() => { closeR.current = close })
  useEffect(() => {
    const touch = () => setLeft(config.resultIdle)
    const on = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const
    on.forEach((e) => window.addEventListener(e, touch, { passive: true }))
    const t = setInterval(() => setLeft((l) => l - 1), 1000)
    return () => { clearInterval(t); on.forEach((e) => window.removeEventListener(e, touch)) }
  }, [])
  useEffect(() => { if (left <= 0) closeR.current() }, [left])

  const url = config.shareBase ? `${config.shareBase.replace(/#.*$/, '')}#r-${pack({ engine: result.engine, profile, answers, metrics, date })}` : ''
  return (
    <section className={`screen report ${out ? 'out' : ''}`} aria-label="판독서">
      <div className={`sheet ${open ? 'open' : ''}`} ref={box} tabIndex={0}>
        <ReportBody result={result} metrics={metrics} profile={profile} answers={answers} portrait={portrait} play={open} date={date} />
      </div>
      <div className={`row bottom ${open ? '' : 'wait'}`}>
        <Ghost onPress={close}>마치기</Ghost>
        {url
          ? <Lamp i={2} glow={open ? 0.95 : 0} className="cta" onPress={() => { sound.bell(440, 0.5); setQr(true) }}>휴대폰으로 가져가기</Lamp>
          : <Lamp i={2} glow={open ? 0.95 : 0} className="cta" onPress={() => { sound.paper(0.7); const b = box.current; if (b) b.scrollBy({ top: b.scrollTop + b.clientHeight > b.scrollHeight - 40 ? -b.scrollTop : b.clientHeight * 0.82, behavior: 'smooth' }) }}>더 읽기</Lamp>}
      </div>
      {left <= 20 && <p className="left" role="status">{left}초 뒤 기록이 지워집니다. 더 보시려면 화면을 터치하세요</p>}
      {qr && (
        <div className="modal" role="dialog" aria-modal="true" aria-label="휴대폰으로 가져가기" onClick={() => setQr(false)}>
          <div className="card" onClick={(e) => e.stopPropagation()}>
            <h3>휴대폰으로 비춰 주세요</h3>
            <Qr text={url} />
            <p>판독서는 어디에도 저장되지 않습니다.<br />이 무늬 안에만 담겨 있습니다.</p>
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
export function ReportBody({ result: r, metrics: m, profile, answers, portrait, play, date: day }: { result: Result; metrics: FaceMetrics | null; profile: Profile; answers: Record<string, number>; portrait: string; play: boolean; date: Date }) {
  const a = CONSTITUTIONS[r.primary], b = CONSTITUTIONS[r.secondary], pc = percents(r), ev = r.engine === 'evidence'
  const factors = useMemo(() => explain(r, answers, m), [r, answers, m])
  const top = factors.slice(0, 6), mx = Math.max(...top.map((f) => Math.abs(f.value)), 0.01)
  const heat = r.dims.heat, dg = r.dims.digest, sw = r.dims.sweat
  const shape = m ? classifyFiveShape(m) : null
  const [tab, setTab] = useState<TypeKey>(r.primary)
  const c = CONSTITUTIONS[tab]
  const date = useMemo(() => new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' }).format(day), [day])
  return (
    <article className={`rp ${play ? 'play' : ''}`} style={{ ['--c' as string]: a.color }}>
      <header className="rp-h">
        <div>
          <p className="kick">판독서 · {date}</p>
          <h1>{r.mixed ? `${kor(r.primary)}·${kor(r.secondary)} 혼합 경향` : `${a.name} 경향`}</h1>
          <p className="lead">{r.mixed ? `한쪽으로 뚜렷하게 기울지 않아 두 경향을 함께 적습니다. ${a.name}과 ${b.name}의 설명 가운데 평소 모습과 가까운 쪽을 참고하세요.` : a.summary}</p>
        </div>
        <div className="rp-name" lang="zh-Hant">{(r.mixed ? [a.hanja.slice(0, 2), b.hanja.slice(0, 2)] : [a.hanja]).map((h) => <span key={h}>{h}</span>)}</div>
        <Seal chars="觀形" size={108} className="rp-seal" />
      </header>

      <section className="rp-dist">
        <Arcs r={r} pc={pc} />
        <div>
          <h2>{r.types.length === 3 ? '세 체질' : '네 체질'}의 경향</h2>
          <ul>{[...r.types].sort((x, y) => pc[y] - pc[x]).map((k) => <li key={k} className={k === r.primary ? 'on' : ''}><i style={{ background: CONSTITUTIONS[k].color }} /><b>{CONSTITUTIONS[k].name}</b><em lang="zh-Hant">{CONSTITUTIONS[k].hanja.slice(0, 2)}</em><strong>{pc[k]}<small>%</small></strong></li>)}</ul>
          <p className="fine">이 숫자는 정확도가 아니라 응답과 측정이 어느 쪽에 가까운지를 나타냅니다. {ev ? '70을 넘겨 표시하지 않습니다.' : '기존 4체질 배점으로 계산했습니다.'}</p>
        </div>
      </section>

      <section>
        <h2>무엇을 보고 그렇게 읽었나</h2>
        <p className="body">설문 {Math.round(r.weights.survey * 100)}, 체격 {Math.round(r.weights.body * 100)}{m ? `, 안면 ${Math.round(r.weights.face * 100)}` : ''}의 비중으로 합쳤습니다. {ev && '출발점은 연구에서 추정한 체질 분포(태음 39, 소양 34, 소음 27)입니다. '}{kor(r.primary)} 쪽으로 기울게 한 것과 그 반대를 큰 순서로 적습니다.</p>
        <ul className="why">
          {top.map((f, i) => (
            <li key={i} className={f.value < 0 ? 'neg' : ''}>
              <span className="src">{f.source}</span>
              <div><b>{f.label}</b><p>{f.detail}</p></div>
              <div className="bar"><i style={{ width: `${(Math.abs(f.value) / mx) * 50}%`, transitionDelay: `${0.3 + i * 0.09}s` }} /></div>
              <small>{f.backed ? '연구에 보고됨' : '이론·참고'}</small>
            </li>
          ))}
        </ul>
        <p className="fine axis"><span>← 반대</span><span>{kor(r.primary)} 쪽 →</span></p>
        {ev && <p className="fine">‘연구에 보고됨’은 체질별로 차이가 있었다는 뜻이며, 그 답만으로 체질을 가릴 수 있다는 뜻은 아닙니다.</p>}
      </section>

      {m && (
        <section className="rp-face">
          <h2>얼굴 형상</h2>
          <div className="fc">
            <figure>{portrait ? <img src={portrait} alt="방문자의 먹 초상" /> : <span className="noimg" lang="zh-Hant">形</span>}<figcaption>{!portrait ? '초상 없이 잰 값만 싣습니다' : config.demo ? '시연용으로 만든 가상 인물의 초상입니다' : '렌즈에 비친 모습을 먹으로 옮긴 초상입니다. 마치면 지워집니다'}</figcaption></figure>
            <dl>
              <Mark t="얼굴 길이비" v={m.faceRatio.toFixed(2)} d="길이 ÷ 광대 폭" k={(m.faceRatio - 1.18) / 0.07} lo="둥글다" hi="갸름하다" />
              <Mark t="턱 폭" v={m.jawRatio.toFixed(2)} d="턱 폭 ÷ 광대 폭" k={(m.jawRatio - 0.78) / 0.04} lo="갸름하다" hi="각지다" />
              <Mark t="눈꼬리" v={`${m.canthus >= 0 ? '+' : '−'}${Math.abs(m.canthus).toFixed(1)}°`} d="눈머리에서 눈꼬리까지의 기울기" k={(m.canthus - 7) / 3.5} lo="내려감" hi="올라감" />
              <div className="mk3"><dt>삼정 비율</dt><dd><div className="three">{([['上', m.upper], ['中', m.middle], ['下', m.lower]] as const).map(([h, v]) => <i key={h} style={{ flex: v }}><b lang="zh-Hant">{h}</b>{v.toFixed(2)}</i>)}</div></dd></div>
            </dl>
          </div>
          {shape && <p className="theory"><b>이론으로 읽으면</b> {shape.name}에 가깝습니다. {shape.desc}으로 봅니다. 오행형과 삼정은 전통 이론의 해석이며 체질 경향 계산에는 {ev ? '쓰지 않았습니다' : '일부만 썼습니다'}. 위(上)는 이마 끝을 직접 재지 못해 추정한 값입니다.</p>}
        </section>
      )}

      <section>
        <h2>몸의 결</h2>
        <div className="grain">
          <Pole l="차가움" r="뜨거움" v={heat} t={heat > 0.25 ? '열이 많은 편입니다' : heat < -0.25 ? '몸이 찬 편입니다' : '한쪽으로 치우치지 않습니다'} />
          <Pole l="소화 여림" r="소화 튼튼" v={dg} t={dg > 0.25 ? '소화가 잘되는 편입니다' : dg < -0.25 ? '소화가 약한 편이라고 답하셨습니다' : '무난한 편입니다'} />
          <Pole l="땀 뒤 지침" r="땀 뒤 개운" v={sw} t={sw > 0.25 ? '땀을 흘리면 개운한 편입니다' : sw < -0.25 ? '땀을 흘리면 지치는 편입니다' : '한쪽으로 치우치지 않습니다'} />
        </div>
        <p className="fine">같은 체질 안에서도 찬 편과 뜨거운 편이 나뉩니다. 위 결은 응답을 옮긴 것이며 체질 경향에 다시 더하지 않았습니다.</p>
      </section>

      <section>
        <h2>양생 제안</h2>
        {r.mixed && <div className="tabs" role="tablist">{[r.primary, r.secondary].map((k) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{CONSTITUTIONS[k].name}</button>)}</div>}
        <div className="care">
          <div><h3>가까이할 음식</h3><p>{list(c.foodGood)}</p></div>
          <div><h3>줄일 음식</h3><p>{list(c.foodAvoid)}</p></div>
          <div><h3>움직임</h3><p>{list(c.exercise)}</p></div>
          <div><h3>마음가짐</h3><p>{list(c.lifestyle)}</p></div>
        </div>
        <p className="sign"><b>이론에서 보는 편안한 신호</b>{c.healthSign}</p>
        <p className="fine">전통 체질 양생법에 요즘의 건강 상식을 더해 적은 것으로, 체질에 따른 효과가 연구로 확인된 것은 아닙니다. 알레르기가 있는 음식은 체질과 상관없이 피하고, 드시는 약이나 앓는 병이 있으면 의료진의 말을 먼저 따르세요.</p>
      </section>

      <section className="rp-org">
        <h2>장부 이론 도식</h2>
        <div>
          <Organs r={r} />
          <p className="body">사상의학은 폐·비·간·신의 크고 작음으로 체질을 나눕니다. {a.name}은 <b>{a.organ}</b>(<span lang="zh-Hant">{a.organHanja}</span>)라고 봅니다. 장기를 잰 값이 아니라 이론을 그린 그림입니다.</p>
        </div>
      </section>

      <section className="rp-end">
        <h2>읽기 전에 알아 둘 것</h2>
        <ul>
          <li>비슷한 연구에서 여러 정보를 합친 도구와 전문가 진단이 일치한 비율은 대체로 55~69%였습니다. 이 기기는 아직 그 수준으로도 검증되지 않았습니다.</li>
          <li>체질 판정은 바뀔 수 있습니다. 설문 판정은 2년 뒤 약 24%가 달라졌다는 보고가 있습니다.</li>
          {ev && <li>태양인은 인구의 0.1% 미만으로 추정되어 이 기기는 판별하지 않습니다. 해당한다고 느끼면 사상체질 전문의의 진찰을 받아 보세요.</li>}
          {!ev && r.primary === 'taeyang' && <li>태양인은 인구의 0.1% 미만으로 추정될 만큼 드뭅니다. 태양인으로 나온 결과는 특히 조심해서 보세요.</li>}
          {profile.age >= 70 && <li>일흔이 넘으면 설문 판정과 전문가 진단이 잘 맞지 않는 경향이 있습니다. 참고로만 보세요.</li>}
          <li>참고한 연구는 대부분 한국 한의원 내원자를 대상으로 했고, 얼굴 기준값은 한국인 평균이 아니라 표준 얼굴 모형에서 잡은 잠정값입니다. 다른 인종이나 연령대에는 맞지 않을 수 있습니다.</li>
        </ul>
        <h3>참고한 연구</h3>
        <ol>{REFS.map(([w, t, j]) => <li key={w}><b>{w}</b> {t}. <i>{j}</i></li>)}</ol>
        <p className="fine">이 기기의 문항은 KS-15가 아니라 따로 만든 것이며, 배점과 비중도 연구에서 학습한 값이 아니라 결과를 참고해 손으로 정한 값입니다.</p>
        <p className="last">이 판독서는 참고용 건강 정보이며 의학적 진단이 아닙니다.</p>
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
/** 석채로 그은 호 */
function Arcs({ r, pc }: { r: Result; pc: Record<TypeKey, number> }) {
  const list = [...r.types].sort((x, y) => pc[y] - pc[x])
  return (
    <svg className="arcs" viewBox="0 0 400 400" width="380" height="380" role="img" aria-label={list.map((k) => `${CONSTITUTIONS[k].name} ${pc[k]}퍼센트`).join(', ')}>
      <defs><filter id="pig" x="-10%" y="-10%" width="120%" height="120%"><feTurbulence type="fractalNoise" baseFrequency=".55" numOctaves="2" seed="8" result="n" /><feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.1 1.75" result="m" /><feComposite in="SourceGraphic" in2="m" operator="in" result="g" /><feTurbulence type="fractalNoise" baseFrequency=".04" numOctaves="2" seed="3" result="w" /><feDisplacementMap in="g" in2="w" scale="5" /></filter></defs>
      {list.map((k, i) => {
        const R = 172 - i * 40, L = 2 * Math.PI * R
        return (
          <g key={k} transform="rotate(-90 200 200)">
            <circle cx="200" cy="200" r={R} fill="none" stroke="rgba(60,42,24,.14)" strokeWidth="2" />
            <circle className="arc" cx="200" cy="200" r={R} fill="none" stroke={CONSTITUTIONS[k].color} strokeWidth={i ? 20 : 27} strokeDasharray={`${(L * pc[k]) / 100} ${L}`} filter="url(#pig)" style={{ ['--l' as string]: `${(L * pc[k]) / 100}`, animationDelay: `${0.3 + i * 0.2}s` }} />
          </g>
        )
      })}
      <text x="200" y="222" textAnchor="middle" className="n">{pc[r.primary]}</text>
    </svg>
  )
}
function Organs({ r }: { r: Result }) {
  const pos: Record<string, [number, number]> = { lung: [150, 46], spleen: [254, 150], liver: [150, 254], kidney: [46, 150] }
  return (
    <svg viewBox="0 0 300 300" width="300" height="300" aria-hidden="true">
      <circle cx="150" cy="150" r="104" fill="none" stroke="rgba(60,42,24,.3)" strokeDasharray="2 7" />
      {ORGANS.map((o) => { const [x, y] = pos[o.key], s = 17 + (r.organs[o.key] / 100) * 27; return <g key={o.key}><circle cx={x} cy={y} r={s} fill="#2a2018" opacity={0.18 + (r.organs[o.key] / 100) * 0.62} filter="url(#pig)" /><text x={x} y={y + 9} textAnchor="middle" className="o" fill={r.organs[o.key] > 46 ? '#f3e8d2' : '#2a2018'}>{o.hanja}</text></g> })}
    </svg>
  )
}
