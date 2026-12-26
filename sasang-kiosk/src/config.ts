/** 키오스크 설정: 운영자 패널(localStorage) → URL 파라미터 순으로 덮어쓴다 */
export interface Config {
  /** evidence = 연구 근거에 맞춘 3체질 경향, classic = 기존 4체질 배점 */
  engine: 'evidence' | 'classic'
  mirror: boolean
  /** 카메라를 눕혀 달았을 때 장면을 돌리는 각도(시계 방향) */
  turn: 0 | 90 | 180 | 270
  cameraId: string
  volume: number
  /** 무입력 초기화(초) */
  idle: number
  /** 결과 화면 자동 종료(초) */
  resultIdle: number
  /** 결과를 휴대폰으로 가져갈 때 쓸 공개 주소. 비어 있으면 QR을 띄우지 않는다 */
  shareBase: string
  demo: boolean
  /** 동의서에 적을 운영 주체와 문의처 */
  operator: string
  contact: string
}
/** 웹 시연판(카메라 없이 표준 얼굴로 시작하고, 원하면 내 카메라로 바꾼다) */
export const SHOWCASE = import.meta.env.MODE === 'demo'
const KEY = 'mukgwang.config.v1'
const DEFAULT: Config = {
  engine: 'evidence', mirror: true, turn: 0, cameraId: '', volume: 0.7, idle: 75, resultIdle: 180,
  shareBase: (import.meta.env.VITE_SHARE_BASE as string | undefined) ?? '', demo: import.meta.env.MODE === 'demo',
  operator: '', contact: '',
}
export const params = new URLSearchParams(location.search)

function load(): Config {
  let c = { ...DEFAULT }
  if (!SHOWCASE) try { c = { ...c, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Config>) } } catch { /* 저장소를 못 쓰는 환경 */ }
  if (params.has('demo')) c.demo = params.get('demo') !== '0'
  if (params.has('mirror')) c.mirror = params.get('mirror') !== '0'
  const e = params.get('engine')
  if (e === 'classic' || e === 'evidence') c.engine = e
  return c
}
export const config: Config = load()
/** 바꾼 항목만 저장한다(이번 실행에 URL로 준 값은 저장하지 않는다) */
export function saveConfig(p: Partial<Config>) {
  Object.assign(config, p)
  let old: Partial<Config> = {}
  try { old = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Config> } catch { /* 깨진 설정은 새로 쓴다 */ }
  try { localStorage.setItem(KEY, JSON.stringify({ ...old, ...p })) } catch { /* 저장소를 못 쓰는 환경 */ }
}
