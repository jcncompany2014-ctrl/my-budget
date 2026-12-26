/**
 * 판독서 가져가기 — 결과를 서버에 저장하지 않는다.
 * 응답과 비율만 짧은 글자열로 접어 주소의 # 뒤에 싣고(서버로 전송되지 않는 부분), 휴대폰에서 다시 계산해 펼친다.
 */
import type { FaceMetrics } from './face'
import type { Engine, Profile } from './scoring'
import { questionsFor } from '../data/questions'

/** 판정 규칙의 판 번호. 배점을 바꾸면 하나 올린다: 키오스크와 휴대폰 쪽 판이 다르면 알려 준다 */
export const RULES = 3
export interface Packed { rules?: number; engine: Engine; profile: Profile; answers: Record<string, number>; metrics: FaceMetrics | null; date: Date }
const M: (keyof FaceMetrics)[] = ['faceRatio', 'foreheadRatio', 'jawRatio', 'eyeOpen', 'eyeGap', 'noseRatio', 'mouthRatio', 'lipRatio', 'upper', 'middle', 'lower', 'symmetry', 'canthus']

/** 주소가 중간에 잘리거나 바뀌면 다른 판독이 펼쳐진다. 짧은 검산값으로 가려낸다 */
const sum = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36) }
const int = (s: string) => (/^[0-9a-z]+$/.test(s) ? parseInt(s, 36) : NaN)

export function pack(p: Packed): string {
  const a = questionsFor(p.engine).map((q) => (p.answers[q.id] == null ? '-' : String(p.answers[q.id]))).join('')
  const m = p.metrics ? M.map((k) => Math.round((p.metrics![k] + 60) * 1000).toString(36)).join('.') : ''
  const body = [(p.engine === 'evidence' ? 'e' : 'c') + RULES, a, p.profile.sex, p.profile.age.toString(36), p.profile.height.toString(36), Math.round(p.profile.weight * 10).toString(36), m, Math.floor(p.date.getTime() / 6e4).toString(36)].join('~')
  return `${body}~${sum(body)}`
}
export function unpack(s: string): Packed | null {
  try {
    // 메신저가 주소를 다시 적거나 자르기도 한다
    const all = decodeURIComponent(s).split('~'), [e, a, sex, age, h, w, m, day] = all, rules = Number(e.slice(1)) || 1
    if (all.length !== (rules < 3 ? 8 : 9)) return null
    // 메신저가 주소 끝에 붙인 문장부호는 봐준다
    if (rules >= 3 && all[8].match(/^[0-9a-z]*/)![0] !== sum(all.slice(0, 8).join('~'))) return null
    const engine: Engine = e[0] === 'c' ? 'classic' : 'evidence', qs = questionsFor(engine)
    if (a.length !== qs.length || (sex !== 'M' && sex !== 'F')) return null
    const answers: Record<string, number> = {}
    qs.forEach((q, i) => { const n = Number(a[i]); if (a[i] !== '-' && Number.isInteger(n) && n < q.options.length) answers[q.id] = n })
    const profile = { sex, age: int(age), height: int(h), weight: int(w) / 10 } as Profile
    const inside = (v: number, lo: number, hi: number) => v >= lo && v <= hi
    if (!inside(profile.age, 1, 120) || !inside(profile.height, 100, 230) || !inside(profile.weight, 20, 250)) return null
    let metrics: FaceMetrics | null = null
    if (m) {
      const v = m.split('.').map((x) => int(x) / 1000 - 60)
      if (v.length !== M.length || !v.every(Number.isFinite)) return null
      metrics = Object.fromEntries(M.map((k, i) => [k, v[i]])) as unknown as FaceMetrics
    }
    const at = parseInt(day, 36) * 6e4
    return { rules, engine, profile, answers, metrics, date: at > 0 && at < 4e12 ? new Date(at) : new Date() }
  } catch { return null }
}
