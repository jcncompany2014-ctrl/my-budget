import { ORGANS, ORGAN_EFFECT, TYPE_KEYS, type OrganKey, type TypeKey } from '../data/constitutions'
import { questionsFor, type Dim, type Question } from '../data/questions'
import { METRIC_INFO, type FaceMetrics } from './face'

export type Dist = Record<TypeKey, number>

export interface Profile {
  sex: 'M' | 'F'
  age: number
  height: number // cm
  weight: number // kg
}

const zero = (): Dist => ({ taeyang: 0, soyang: 0, taeeum: 0, soeum: 0 })

function normalize(d: Dist): Dist {
  const s = TYPE_KEYS.reduce((a, k) => a + Math.max(0, d[k]), 0) || 1
  const o = zero()
  for (const k of TYPE_KEYS) o[k] = Math.max(0, d[k]) / s
  return o
}

function softmax(d: Dist, temp = 1): Dist {
  const m = Math.max(...TYPE_KEYS.map((k) => d[k]))
  const o = zero()
  let s = 0
  for (const k of TYPE_KEYS) { o[k] = Math.exp((d[k] - m) / temp); s += o[k] }
  for (const k of TYPE_KEYS) o[k] /= s
  return o
}

/** 설문: 선택지 점수를 문항별 최대치 대비 비율로 누적 */
export type Engine = 'evidence' | 'classic'

function surveyRaw(answers: Record<string, number>, list: Question[]): { raw: Dist; base: Dist; dims: Record<Dim, number> } {
  const raw = zero()
  /** 답한 문항의 평균 배점: 아무 답이나 골랐을 때 저절로 쌓이는 점수 */
  const base = zero()
  const dims: Record<Dim, number> = { heat: 0, extro: 0, digest: 0, sweat: 0 }
  const dimMax: Record<Dim, number> = { heat: 0, extro: 0, digest: 0, sweat: 0 }
  for (const q of list) {
    for (const dk of Object.keys(dimMax) as Dim[]) {
      dimMax[dk] += Math.max(0, ...q.options.map((o) => Math.abs(o.dim?.[dk] ?? 0)))
    }
    const idx = answers[q.id]
    if (idx == null) continue
    const opt = q.options[idx]
    for (const k of TYPE_KEYS) raw[k] += opt.score[k] ?? 0
    if (Object.keys(opt.score).length) {
      const told = q.options.filter((o) => Object.keys(o.score).length)
      for (const k of TYPE_KEYS) base[k] += told.reduce((v, o) => v + (o.score[k] ?? 0), 0) / told.length
    }
    for (const dk of Object.keys(dims) as Dim[]) dims[dk] += opt.dim?.[dk] ?? 0
  }
  for (const dk of Object.keys(dims) as Dim[]) dims[dk] = dimMax[dk] ? dims[dk] / dimMax[dk] : 0 // -1..1
  return { raw, base, dims }
}

/** 안면 형상: 각 지표의 표준점수(z)에 체질별 가중치 */
const FACE_CLASSIC: Record<TypeKey, Partial<Record<keyof FaceMetrics, number>>> = {
  taeyang: { foreheadRatio: 1.0, upper: 0.8, eyeOpen: 0.3, jawRatio: -0.4, lower: -0.4 },
  soyang: { jawRatio: -0.9, lipRatio: -0.6, foreheadRatio: 0.4, mouthRatio: -0.2, faceRatio: 0.2, eyeOpen: 0.2 },
  taeeum: { faceRatio: -0.9, jawRatio: 0.8, noseRatio: 0.8, lipRatio: 0.6, mouthRatio: 0.5, eyeOpen: 0.2 },
  soeum: { faceRatio: 0.5, noseRatio: -0.6, mouthRatio: -0.5, eyeOpen: -0.5, lower: 0.4, jawRatio: -0.3 },
}

// 기준값: MediaPipe 표준 얼굴 모델(canonical face mesh)에서 산출 후 카메라 원근 보정
export const ZONE_REF = { upper: { mean: 0.26, sd: 0.03 }, middle: { mean: 0.36, sd: 0.025 }, lower: { mean: 0.38, sd: 0.03 } }

export function metricZ(m: FaceMetrics, k: keyof FaceMetrics): number {
  if (k in METRIC_INFO) {
    const r = METRIC_INFO[k as keyof typeof METRIC_INFO]
    return clamp((m[k] - r.mean) / r.sd, -3, 3)
  }
  if (k in ZONE_REF) {
    const r = ZONE_REF[k as keyof typeof ZONE_REF]
    return clamp((m[k] - r.mean) / r.sd, -3, 3)
  }
  return 0
}

function faceClassic(m: FaceMetrics): Dist {
  const raw = zero()
  for (const t of TYPE_KEYS) {
    for (const [k, w] of Object.entries(FACE_CLASSIC[t])) raw[t] += w! * metricZ(m, k as keyof FaceMetrics)
  }
  return softmax(raw, 1.6)
}

/** 체격: BMI */
function bodyClassic(p: Profile): { dist: Dist; bmi: number } {
  const bmi = p.weight / (p.height / 100) ** 2
  const raw = zero()
  // 아시아 기준 BMI 구간
  raw.taeeum = clamp((bmi - 21.5) / 3, -1.5, 2)
  raw.soeum = clamp((20.5 - bmi) / 2.5, -1.5, 2)
  raw.soyang = 0.4 - Math.abs(bmi - 21.5) / 4
  raw.taeyang = 0.2 - Math.abs(bmi - 21.5) / 5
  return { dist: softmax(raw, 0.9), bmi }
}

// 임의로 정한 값(태양인을 드물게만 둔다). 실제 태양인은 이보다 훨씬 드물다
const PRIOR_CLASSIC: Dist = { taeyang: 0.35, soyang: 1.0, taeeum: 1.1, soeum: 1.0 }


/* ───── 근거 기준 엔진 ─────
 * · 태음·소양·소음 세 갈래. 태양인은 표본이 너무 적어 대부분의 연구가 제외하므로 판별하지 않는다
 * · 사전 분포: 한의원 다기관 은행(KCMB) 직접표준화 추정 39 : 34 : 27
 * · 세 가닥(설문 0.5 · 체격 0.3 · 안면 0.2)을 로그-선형으로 합친다. 비중은 잠정치
 * · 얼굴은 문헌이 받쳐 주는 두 지표(얼굴 길이비·턱 폭)만, 태음–소음 축으로만 쓴다
 */
const E3: TypeKey[] = ['taeeum', 'soyang', 'soeum']
/** 아무것도 묻기 전의 자리 */
export const PRIOR_E: Dist = { taeyang: 0, soyang: 0.337, taeeum: 0.392, soeum: 0.271 }
export const SHOW_CAP = 0.7

const FACE_EVIDENCE: Record<TypeKey, Partial<Record<keyof FaceMetrics, number>>> = {
  taeyang: {}, soyang: {},
  taeeum: { faceRatio: -0.3, jawRatio: 0.3 },
  soeum: { faceRatio: 0.5, jawRatio: -0.6 },
}
function soft3(l: Partial<Dist>): Dist {
  const m = Math.max(...E3.map((k) => l[k] ?? 0)), o = zero()
  let t = 0
  for (const k of E3) { o[k] = Math.exp((l[k] ?? 0) - m); t += o[k] }
  for (const k of E3) o[k] /= t
  return o
}
function faceEvidence(m: FaceMetrics): Dist {
  const l: Partial<Dist> = {}
  for (const t of E3) l[t] = Object.entries(FACE_EVIDENCE[t]).reduce((a, [k, w]) => a + w! * metricZ(m, k as keyof FaceMetrics), 0)
  return soft3(l)
}
function bodyEvidence(p: Profile): { dist: Dist; bmi: number } {
  const bmi = p.weight / (p.height / 100) ** 2, d = clamp(bmi, 16, 35) - 23
  const [te, sy] = p.sex === 'M' ? [0.55, 0.22] : [0.48, 0.19]
  return { dist: soft3({ taeeum: te * d, soyang: sy * d, soeum: 0 }), bmi }
}

export interface Result {
  engine: Engine
  /** 이 엔진이 판별하는 체질(표시 순서) */
  types: TypeKey[]
  final: Dist
  /** 화면 표시용 경향(%): 근거 기준 엔진은 70을 넘기지 않는다 */
  shown: Dist
  primary: TypeKey
  secondary: TypeKey
  /** 한쪽으로 기울지 않아 두 경향을 함께 보여 준다 */
  mixed: boolean
  components: { survey: Dist; face: Dist | null; body: Dist }
  weights: { survey: number; face: number; body: number }
  /** 장부 대소 이론 도식(측정값 아님) 0~100 */
  organs: Record<OrganKey, number>
  dims: Record<Dim, number>
  bmi: number
}

export function computeResult(answers: Record<string, number>, profile: Profile, face: FaceMetrics | null, engine: Engine = 'evidence'): Result {
  const q = surveyRaw(answers, questionsFor(engine))
  const types: TypeKey[] = engine === 'evidence' ? E3 : ['taeeum', 'soyang', 'soeum', 'taeyang']
  let final: Dist, survey: Dist, f: Dist | null, body: Dist, bmi: number
  let weights: Result['weights']
  if (engine === 'evidence') {
    // 체질마다 배점의 합이 다르므로 문항 평균을 빼고 견준다(아무렇게나 답하면 어느 쪽으로도 기울지 않는다)
    survey = soft3(Object.fromEntries(E3.map((k) => [k, (q.raw[k] - q.base[k]) / 6])) as Partial<Dist>)
    f = face ? faceEvidence(face) : null
    const b = bodyEvidence(profile)
    body = b.dist; bmi = b.bmi
    weights = f ? { survey: 0.5, face: 0.2, body: 0.3 } : { survey: 0.6, face: 0, body: 0.4 }
    const L: Partial<Dist> = {}
    const lg = (v: number) => Math.log(Math.max(v, 1e-4))
    for (const k of E3) L[k] = lg(PRIOR_E[k]) + weights.survey * lg(survey[k]) + weights.body * lg(body[k]) + (f ? weights.face * lg(f[k]) : 0)
    final = soft3(L)
  } else {
    survey = softmax(q.raw, 4.5)
    f = face ? faceClassic(face) : null
    const b = bodyClassic(profile)
    body = b.dist; bmi = b.bmi
    weights = f ? { survey: 0.55, face: 0.3, body: 0.15 } : { survey: 0.78, face: 0, body: 0.22 }
    const mix = zero()
    for (const k of TYPE_KEYS) mix[k] = (survey[k] * weights.survey + (f ? f[k] * weights.face : 0) + body[k] * weights.body) * PRIOR_CLASSIC[k]
    final = normalize(mix)
  }
  const [primary, secondary] = [...types].sort((a, z) => final[z] - final[a])
  const lead = final[primary] - final[secondary]
  const mixed = engine === 'evidence' ? final[primary] < 0.5 || lead < 0.1 : lead < 0.06
  const shown = { ...final }
  if (engine === 'evidence' && final[primary] > SHOW_CAP) {
    const rest = 1 - final[primary]
    for (const k of types) shown[k] = k === primary ? SHOW_CAP : rest > 1e-6 ? (final[k] / rest) * (1 - SHOW_CAP) : (1 - SHOW_CAP) / (types.length - 1)
  }
  const organs = {} as Record<OrganKey, number>
  for (const o of ORGANS) organs[o.key] = Math.round(50 + types.reduce((v, k) => v + shown[k] * ORGAN_EFFECT[k][o.key], 0) * 42)
  return { engine, types, final, shown, primary, secondary, mixed, components: { survey, face: f, body }, weights, organs, dims: q.dims, bmi }
}

/** 합이 100이 되도록 반올림한 표시 퍼센트 */
export function percents(r: Result): Dist {
  const o = zero(), raw = r.types.map((k) => ({ k, v: r.shown[k] * 100 }))
  let left = 100
  for (const x of raw) { o[x.k] = Math.floor(x.v); left -= o[x.k] }
  for (const x of raw.sort((a, b) => (b.v % 1) - (a.v % 1))) { if (left-- <= 0) break; o[x.k]++ }
  return o
}

export function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v))
}

/* ───────────── 판정 근거 (설명 가능성) ───────────── */

export interface Factor {
  /** 문진에서 온 근거면 그 물음 */
  id?: string
  source: '얼굴' | '문진' | '체격'
  label: string
  detail: string
  /** 판정 체질 방향 기여도(+ 지지, − 반대) */
  value: number
  /** 체질별 차이가 연구에 보고된 신호인지(그것만으로 체질을 가릴 수 있다는 뜻은 아니다) */
  backed: boolean
}

const FACE_LABEL: Partial<Record<keyof FaceMetrics, string>> = {
  faceRatio: '얼굴 길이비', foreheadRatio: '이마 폭', jawRatio: '턱 폭', eyeOpen: '눈 크기',
  noseRatio: '코볼 폭', mouthRatio: '입 폭', lipRatio: '입술 두께', upper: '상정 비율', lower: '하정 비율',
}

export function explain(r: Result, answers: Record<string, number>, face: FaceMetrics | null): Factor[] {
  const t = r.primary, out: Factor[] = [], ev = r.engine === 'evidence'
  const others = r.types.filter((k) => k !== t)
  if (face) {
    for (const [k, w] of Object.entries((ev ? FACE_EVIDENCE : FACE_CLASSIC)[t])) {
      const key = k as keyof FaceMetrics, z = metricZ(face, key)
      if (Math.abs(z) < 0.35) continue
      out.push({ source: '얼굴', label: FACE_LABEL[key] ?? k, detail: `${face[key].toFixed(2)} · 기준보다 ${Math.abs(z) < 1 ? '조금 ' : ''}${z >= 0 ? '큼' : '작음'}`, value: w! * z * r.weights.face * 2.2, backed: ev })
    }
  }
  for (const q of questionsFor(r.engine)) {
    const i = answers[q.id]
    if (i == null || !q.options[i]) continue
    const o = q.options[i], mine = o.score[t] ?? 0, other = Math.max(0, ...others.map((k) => o.score[k] ?? 0))
    const v = (mine - other * 0.6) * r.weights.survey * 0.55
    if (v !== 0) out.push({ id: q.id, source: '문진', label: q.category, detail: o.label, value: v, backed: ev && !!o.seen && (v > 0 ? o.seen.includes(t) : !o.seen.includes(t)) })
  }
  out.push({ source: '체격', label: '체질량지수', detail: `BMI ${r.bmi.toFixed(1)}`, value: (r.components.body[t] - 1 / r.types.length) * r.weights.body * 4, backed: ev && t !== 'soyang' })
  return out.sort((a, z) => Math.abs(z.value) - Math.abs(a.value))
}
