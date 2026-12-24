import { CONSTITUTIONS, type TypeKey } from '../data/constitutions'
import { MIXED, NONE, VERSES } from '../data/verses'
import { questionsFor } from '../data/questions'
import { explain, percents, type Factor, type Result } from './scoring'
import type { FaceMetrics } from './face'

/** 답을 문장으로: 뒤에 '고 하셨습니다'를 붙여 읽는다(근거 기준 12문항) */
const SAID: Record<string, [string, string, string]> = {
  sweat: ['땀이 많이 나고 흘린 뒤에 개운하다', '얼굴과 가슴에 열이 오르며 땀이 난다', '땀을 흘리고 나면 기운이 빠진다'],
  temp: ['더위를 많이 탄다', '추위를 많이 탄다', '더위도 추위도 다 힘들다'],
  hands: ['손발이 늘 따뜻하다', '손발이 땀으로 축축하다', '손발이 차고 시리다'],
  appetite: ['식욕이 좋고 많이 먹는다', '잘 먹고 빨리 먹는다', '조금만 먹어도 배가 부르다'],
  digest: ['소화는 웬만해서는 탈이 없다', '소화는 잘되는데 속이 화끈거리곤 한다', '자주 체하고 더부룩하다'],
  stool: ['대변이 규칙적이고 양이 많다', '대변이 단단하고 거르는 날이 있다', '대변이 무르거나 설사가 잦다'],
  first: ['처음 만난 사람에게 먼저 말을 건다', '처음 만난 자리에서는 천천히 어울린다', '처음 만난 자리에서는 주로 듣는다'],
  work: ['일은 빨리 정하고 빨리 시작한다', '일은 느긋해도 한번 잡으면 끝까지 한다', '일은 계획을 세우고 꼼꼼히 확인한다'],
  stress: ['욱해도 금방 털어낸다', '스트레스는 먹거나 쉬면서 넘긴다', '스트레스는 속으로 삭이며 오래 생각한다'],
  sleep: ['잠이 많고 깊이 잔다', '짧게 자도 개운하다', '예민해서 자주 깬다'],
  voice: ['목소리가 굵고 낮다', '말이 빠르고 목소리가 또렷하다', '목소리가 작고 차분하다'],
  build: ['골격이 크고 허리가 굵다', '어깨와 가슴이 넓고 하체가 가볍다', '아담하고 하체가 더 발달했다'],
}
/** 같은 갈래의 답만 되풀이되지 않게 갈래마다 하나씩 고른다 */
const THEME: Record<string, 'mind' | 'heat' | 'gut' | 'rest'> = { first: 'mind', work: 'mind', stress: 'mind', voice: 'mind', sweat: 'heat', temp: 'heat', hands: 'heat', appetite: 'gut', digest: 'gut', stool: 'gut', sleep: 'rest', build: 'rest' }
/** 큰 화면에 크게 쓰지 않을 답 */
/** 큰 화면과 소리에는 내지 않는 답 */
export const PRIVATE = new Set(['stool', 'urine'])
const QUIET = new Set([...PRIVATE, 'build'])

interface Said { id: string; text: string; top: TypeKey; gain: number }

/** 체질 t 쪽으로 기울인 답을 큰 순서로. 크기가 같으면 연구에 보고된 답, 기질 답을 앞에 둔다 */
function toward(r: Result, answers: Record<string, number>, t: TypeKey): Said[] {
  return questionsFor(r.engine).flatMap((q): Said[] => {
    const i = answers[q.id], o = i == null ? undefined : q.options[i]
    // 문항이 다른 4체질 배점에서는 고른 말을 그대로 옮긴다
    const text = o && (r.engine === 'evidence' ? SAID[q.id]?.[i] : `‘${q.text}’에 ‘${o.label}’${batchim(o.label) ? '이라' : '라'}`)
    if (!o || !text || QUIET.has(q.id)) return []
    const mine = o.score[t] ?? 0, other = Math.max(0, ...r.types.filter((k) => k !== t).map((k) => o.score[k] ?? 0))
    if (mine <= other) return []
    return [{ id: q.id, text, top: t, gain: mine - other + (o.seen?.includes(t) ? 0.3 : 0) + (THEME[q.id] === 'mind' ? 0.2 : 0) }]
  }).sort((a, b) => b.gain - a.gain)
}
const kor = (k: TypeKey) => CONSTITUTIONS[k].name
const short = (k: TypeKey) => CONSTITUTIONS[k].name.replace('인', '')
/** 받침이 있으면 true: ‘…편’이라고 / ‘…다’라고 */
const batchim = (t: string) => { const c = t.trimEnd().charCodeAt(t.trimEnd().length - 1) - 0xac00; return c >= 0 && c < 11172 && c % 28 > 0 }
/** 답이 어느 체질도 가리키지 않았다(모두 '뚜렷하지 않다'이거나 서로 지웠다) */
const silent = (r: Result) => { const s = r.types.map((k) => r.components.survey[k]); return Math.max(...s) - Math.min(...s) < 0.04 }

/** 뚜렷한 답이 너무 적거나 셋이 거의 같으면 어느 쪽이라고 말하지 않는다 */
export function flat(r: Result): boolean {
  const pc = percents(r), v = r.types.map((k) => pc[k])
  if (Math.max(...v) - Math.min(...v) < 8) return true
  // 답이 아무 말도 하지 않았으면 출발점의 차이를 결과처럼 적지 않는다
  return silent(r) && pc[r.primary] < 45
}
export const titleOf = (r: Result) => (flat(r) ? '치우침 없음' : r.mixed ? `${short(r.primary)}·${short(r.secondary)} 혼합 경향` : `${kor(r.primary)} 경향`)
export function lineOf(r: Result): string {
  if (flat(r)) return NONE.line
  if (silent(r)) return '답보다 몸에서 보인 경향'
  return r.mixed ? MIXED[[r.primary, r.secondary].sort().join('+')]?.line ?? VERSES[r.primary].line : VERSES[r.primary].line
}

/** 판독서 첫 문단: 방문자가 한 말로 쓴다 */
export function story(r: Result, answers: Record<string, number>): string {
  if (flat(r)) return NONE.ko
  const a = toward(r, answers, r.primary), b = toward(r, answers, r.secondary)
  const body = r.components.face ? '키와 몸무게, 얼굴 비율' : '키와 몸무게'
  if (r.mixed) {
    const s: string[] = []
    if (a[0]) s.push(`${a[0].text}고 하셨습니다. ${kor(r.primary)} 쪽으로 읽는 답입니다.`)
    if (b[0]) s.push(a[0] ? `그런데 ${b[0].text}고도 하셨습니다. 이쪽은 ${kor(r.secondary)}에 가깝습니다.` : `${b[0].text}고 하셨습니다. ${kor(r.secondary)} 쪽으로 읽는 답입니다.`)
    if (a[0] && b[0]) s.push('그래서 한쪽으로 몰지 않고 두 경향을 함께 적습니다.')
    else if (!s.length && silent(r)) s.push(`고르신 답만으로는 어느 쪽인지 알기 어려웠고, ${body}에서는 두 경향이 비슷하게 보여 함께 적습니다.`)
    else s.push(`${s.length ? '다른 답과 ' : '고르신 답에 '}${body}까지 합치니 ${s.length ? `${kor(a[0] ? r.secondary : r.primary)} 경향도` : '두 경향이'} 비슷하게 보여 함께 적습니다.`)
    return s.join(' ')
  }
  const two = a[0] ? [a[0], a.find((x) => THEME[x.id] !== THEME[a[0].id])].filter((x): x is Said => !!x) : []
  const s: string[] = []
  if (two.length === 2) s.push(`${two[0].text}고 하셨고, ${two[1].text}고 하셨습니다. 이 판독에서는 두 답을 모두 ${kor(r.primary)} 쪽으로 읽습니다.`)
  else if (two[0]) s.push(`${two[0].text}고 하셨습니다. 이 판독에서는 이 답을 ${kor(r.primary)} 쪽으로 읽습니다.`)
  else if (silent(r)) s.push(`고르신 답만으로는 어느 쪽인지 알기 어려웠고, ${body}에서 ${kor(r.primary)} 쪽이 보였습니다.`)
  else s.push(`고르신 답에 ${body}까지 합치니 ${kor(r.primary)} 쪽이 앞섰습니다.`)
  const others = r.types.filter((k) => k !== r.primary).flatMap((k) => toward(r, answers, k)).sort((x, y) => y.gain - x.gain)
  if (others[0]) s.push(`다만 ${others[0].text}고${two.length ? '도' : ''} 하셨는데, 이것은 ${kor(others[0].top)}에 가까운 답입니다.`)
  return s.join(' ')
}

/** 근거 목록: 설문만 줄줄이 서지 않게 체격과 안면을 한 줄씩 꼭 넣고, 기울인 쪽과 다른 쪽을 나눈다 */
export function reasons(r: Result, answers: Record<string, number>, face: FaceMetrics | null): { pro: Factor[]; con: Factor[] } {
  const all = explain(r, answers, face)
  const keep = [...all.filter((f) => f.source === '문진').slice(0, 5), ...all.filter((f) => f.source === '체격'), ...all.filter((f) => f.source === '얼굴').slice(0, 1)]
  return { pro: keep.filter((f) => f.value > 0), con: keep.filter((f) => f.value <= 0) }
}

/** 먹의 농담: 숫자 대신 앞에 세우는 말 */
export function tone(r: Result): { name: string; hanja: string; ko: string } {
  const p = percents(r)[r.primary]
  if (flat(r)) return { name: '여백', hanja: '餘白', ko: '경향이 고르게 놓임' }
  if (silent(r)) return { name: '중묵', hanja: '中墨', ko: '몸에서 한쪽으로 기움' }
  if (r.mixed) return { name: '담묵', hanja: '淡墨', ko: '두 경향이 옅게 겹침' }
  return p >= 60 ? { name: '농묵', hanja: '濃墨', ko: '한쪽으로 짙게 기움' } : { name: '중묵', hanja: '中墨', ko: '한쪽으로 기움' }
}
