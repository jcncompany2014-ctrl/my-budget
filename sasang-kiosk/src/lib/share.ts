/**
 * 판독서 가져가기 — 결과를 서버에 저장하지 않는다.
 * 응답과 비율만 짧은 글자열로 접어 주소의 # 뒤에 싣고(서버로 전송되지 않는 부분), 휴대폰에서 다시 계산해 펼친다.
 */
import type { FaceMetrics } from './face'
import type { Engine, Profile } from './scoring'
import { questionsFor } from '../data/questions'

/** 판정 규칙의 판 번호. 배점을 바꾸면 하나 올린다: 키오스크와 휴대폰 쪽 판이 다르면 알려 준다 */
export const RULES = 2
export interface Packed { rules?: number; engine: Engine; profile: Profile; answers: Record<string, number>; metrics: FaceMetrics | null; date: Date }
const M: (keyof FaceMetrics)[] = ['faceRatio', 'foreheadRatio', 'jawRatio', 'eyeOpen', 'eyeGap', 'noseRatio', 'mouthRatio', 'lipRatio', 'upper', 'middle', 'lower', 'symmetry', 'canthus']

export function pack(p: Packed): string {
  const a = questionsFor(p.engine).map((q) => (p.answers[q.id] == null ? '-' : String(p.answers[q.id]))).join('')
  const m = p.metrics ? M.map((k) => Math.round((p.metrics![k] + 60) * 1000).toString(36)).join('.') : ''
  return [(p.engine === 'evidence' ? 'e' : 'c') + RULES, a, p.profile.sex, p.profile.age.toString(36), p.profile.height.toString(36), Math.round(p.profile.weight * 10).toString(36), m, Math.floor(p.date.getTime() / 6e4).toString(36)].join('~')
}
export function unpack(s: string): Packed | null {
  try {
    // 메신저가 주소를 다시 적거나 자르기도 한다
    const [e, a, sex, age, h, w, m, day] = decodeURIComponent(s).split('~')
    const engine: Engine = e[0] === 'c' ? 'classic' : 'evidence', qs = questionsFor(engine)
    if (a.length !== qs.length || (sex !== 'M' && sex !== 'F')) return null
    const answers: Record<string, number> = {}
    qs.forEach((q, i) => { const n = Number(a[i]); if (a[i] !== '-' && Number.isInteger(n) && n < q.options.length) answers[q.id] = n })
    const profile = { sex, age: parseInt(age, 36), height: parseInt(h, 36), weight: parseInt(w, 36) / 10 } as Profile
    if (![profile.age, profile.height, profile.weight].every((v) => Number.isFinite(v) && v > 0)) return null
    let metrics: FaceMetrics | null = null
    if (m) {
      const v = m.split('.').map((x) => parseInt(x, 36) / 1000 - 60)
      if (v.length === M.length && v.every(Number.isFinite)) metrics = Object.fromEntries(M.map((k, i) => [k, v[i]])) as unknown as FaceMetrics
    }
    const at = parseInt(day, 36) * 6e4
    return { rules: Number(e.slice(1)) || 1, engine, profile, answers, metrics, date: at > 0 && at < 4e12 ? new Date(at) : new Date() }
  } catch { return null }
}
