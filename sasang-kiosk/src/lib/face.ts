import { FaceLandmarker, FilesetResolver, ImageSegmenter, type NormalizedLandmark } from '@mediapipe/tasks-vision'

let landmarkerPromise: Promise<FaceLandmarker> | null = null

/** 모델과 WASM은 public/ 아래에 번들되어 있어 오프라인 키오스크에서도 동작 */
export function getLandmarker(): Promise<FaceLandmarker> {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const base = import.meta.env.BASE_URL
      const fileset = await FilesetResolver.forVisionTasks(`${base}wasm`)
      const make = (delegate: 'GPU' | 'CPU') =>
        FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: `${base}${(import.meta.env.VITE_MODEL as string | undefined) ?? 'models/face_landmarker.task'}`, delegate },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: false,
        })
      try {
        return await make('GPU')
      } catch {
        return await make('CPU')
      }
    })()
    landmarkerPromise.catch(() => (landmarkerPromise = null))
  }
  return landmarkerPromise
}

let segmenterPromise: Promise<ImageSegmenter | null> | null = null
/** 사람만 남기는 분리기(없어도 판독은 된다: 실패하면 null) */
export function getSegmenter(): Promise<ImageSegmenter | null> {
  segmenterPromise ??= (async () => {
    try {
      const base = import.meta.env.BASE_URL
      const fileset = await FilesetResolver.forVisionTasks(`${base}wasm`)
      return await ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: `${base}${(import.meta.env.VITE_SEG as string | undefined) ?? 'models/selfie_segmenter.tflite'}`, delegate: 'CPU' },
        runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false,
      })
    } catch (e) { console.warn('[seg]', e); segmenterPromise = null; return null }
  })()
  return segmenterPromise
}

/** 고장 났을 때 다음 시도에서 새로 만들게 한다 */
export function dropSegmenter() {
  const p = segmenterPromise
  segmenterPromise = null
  void p?.then((s) => s?.close()).catch(() => {})
}
export function dropModels() {
  const p = landmarkerPromise
  landmarkerPromise = null
  void p?.then((l) => l.close()).catch(() => {})
  dropSegmenter()
}

export { FaceLandmarker }

type P = { x: number; y: number }

/** 측정 지표 (모두 얼굴 폭 등으로 정규화된 무차원 값) */
export interface FaceMetrics {
  faceRatio: number // 얼굴 길이 / 폭
  foreheadRatio: number // 이마 폭 / 광대 폭
  jawRatio: number // 하악 폭 / 광대 폭
  eyeOpen: number // 눈 높이 / 눈 길이
  eyeGap: number // 미간(눈 사이) / 눈 길이
  noseRatio: number // 코볼 폭 / 얼굴 폭
  mouthRatio: number // 입 폭 / 얼굴 폭
  lipRatio: number // 입술 두께 / 입 폭
  upper: number // 삼정: 상정 비율
  middle: number // 중정
  lower: number // 하정
  symmetry: number // 0~100
  canthus: number // 눈꼬리 각도(도, + 올라감). 한국인은 대개 4~10도로 올라가 있다. 표시만 하고 판정에는 쓰지 않는다
}

export const METRIC_INFO: Record<
  keyof Omit<FaceMetrics, 'upper' | 'middle' | 'lower' | 'symmetry' | 'canthus'>,
  { label: string; hanja: string; mean: number; sd: number; low: string; high: string }
> = {
  faceRatio: { label: '안면 종횡비', hanja: '面長', mean: 1.18, sd: 0.07, low: '넓고 둥근', high: '길고 갸름' },
  foreheadRatio: { label: '이마 폭', hanja: '額廣', mean: 0.83, sd: 0.04, low: '좁음', high: '넓음' },
  jawRatio: { label: '턱 폭', hanja: '頤廣', mean: 0.78, sd: 0.04, low: '갸름', high: '넓고 각짐' },
  eyeOpen: { label: '눈 크기', hanja: '目大', mean: 0.27, sd: 0.06, low: '가늘고 작음', high: '크고 또렷' },
  eyeGap: { label: '미간 거리', hanja: '眉間', mean: 1.38, sd: 0.1, low: '좁음', high: '넓음' },
  noseRatio: { label: '코볼 폭', hanja: '鼻廣', mean: 0.26, sd: 0.03, low: '좁고 오똑', high: '넓고 큼' },
  mouthRatio: { label: '입 폭', hanja: '口廣', mean: 0.36, sd: 0.04, low: '작음', high: '큼' },
  lipRatio: { label: '입술 두께', hanja: '脣厚', mean: 0.29, sd: 0.07, low: '얇음', high: '두꺼움' },
}

const d = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y)
const mid = (a: P, b: P): P => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

/** 정규화 좌표를 실제 픽셀 비율로 (가로세로 비가 다르므로) */
function toPx(lm: NormalizedLandmark[], w: number, h: number): P[] {
  return lm.map((p) => ({ x: p.x * w, y: p.y * h }))
}

export function computeMetrics(lm: NormalizedLandmark[], w: number, h: number): FaceMetrics {
  const p = toPx(lm, w, h)
  const faceW = d(p[234], p[454])
  const top = p[10]
  const chin = p[152]
  const faceH = d(top, chin)

  // 얼굴 수직축에 투영해서 삼정 계산
  const axis = { x: (chin.x - top.x) / faceH, y: (chin.y - top.y) / faceH }
  const proj = (q: P) => (q.x - top.x) * axis.x + (q.y - top.y) * axis.y
  const brow = mid(p[105], p[334])
  const noseBase = p[2]
  // 랜드마크 10은 실제 발제선보다 아래에 있으므로 상정은 보정 계수 적용 (추정치)
  const upperRaw = proj(brow) * 1.55
  const middleRaw = proj(noseBase) - proj(brow)
  const lowerRaw = faceH - proj(noseBase)
  const tot = upperRaw + middleRaw + lowerRaw

  const eyeWL = d(p[33], p[133])
  const eyeWR = d(p[362], p[263])
  const eyeHL = d(p[159], p[145])
  const eyeHR = d(p[386], p[374])
  const eyeW = (eyeWL + eyeWR) / 2

  const mouthW = d(p[61], p[291])
  const lipH = d(p[0], p[13]) + d(p[14], p[17])

  // 대칭: 중심선(168-152)에서 좌우 대응점 거리 비교
  const pairs: [number, number][] = [
    [234, 454], [33, 263], [133, 362], [61, 291], [172, 397], [70, 300], [129, 358], [50, 280],
  ]
  const a = p[168]
  const b = chin
  const len = d(a, b)
  const signed = (q: P) => ((b.x - a.x) * (a.y - q.y) - (a.x - q.x) * (b.y - a.y)) / len
  let asym = 0
  for (const [l, r] of pairs) {
    const dl = Math.abs(signed(p[l]))
    const dr = Math.abs(signed(p[r]))
    asym += Math.abs(dl - dr) / ((dl + dr) / 2 + 1e-6)
  }
  asym /= pairs.length
  const symmetry = Math.max(0, Math.min(100, 100 - asym * 260))

  return {
    faceRatio: faceH / faceW,
    foreheadRatio: d(p[54], p[284]) / faceW,
    jawRatio: d(p[172], p[397]) / faceW,
    eyeOpen: (eyeHL / eyeWL + eyeHR / eyeWR) / 2,
    eyeGap: d(p[133], p[362]) / eyeW,
    noseRatio: d(p[129], p[358]) / faceW,
    mouthRatio: mouthW / faceW,
    lipRatio: lipH / mouthW,
    upper: upperRaw / tot,
    middle: middleRaw / tot,
    lower: lowerRaw / tot,
    symmetry,
    canthus: canthusDeg(p),
  }
}

/** 눈머리→눈꼬리 기울기(고개 기울임은 두 눈 축으로 상쇄) */
function canthusDeg(p: P[]): number {
  const roll = Math.atan2(p[263].y - p[33].y, p[263].x - p[33].x)
  const l = Math.atan2(p[133].y - p[33].y, p[133].x - p[33].x) - roll, r = Math.atan2(p[362].y - p[263].y, p[263].x - p[362].x) + roll
  return (((l + r) / 2) * 180) / Math.PI
}

/** 여러 프레임의 중앙값 */
export function medianMetrics(list: FaceMetrics[]): FaceMetrics {
  const keys = Object.keys(list[0]) as (keyof FaceMetrics)[]
  const out = {} as FaceMetrics
  for (const k of keys) {
    const v = list.map((m) => m[k]).sort((x, y) => x - y)
    // 휴대폰으로 옮길 때 쓰는 자릿수로 여기서 맞춘다: 키오스크와 휴대폰이 같은 값으로 셈하게
    out[k] = Math.round((v[Math.floor(v.length / 2)] + 60) * 1000) / 1000 - 60
  }
  return out
}

/** 촬영 품질: 정면 여부, 거리, 중앙 정렬 */
export interface Quality {
  ok: boolean
  message: string
  /** 얼굴 폭 / 화면 짧은 변 */
  size: number
  /** 좌우 돌림 −1..1 */
  yaw: number
  /** 화면 중심에서 벗어난 정도 */
  off: number
  /** 기울임(도) */
  tilt: number
  /** 조금만 벗어났다(오래 못 맞추면 그대로 진행) */
  soft: boolean
}

/** cx·cy: 렌즈 가운데가 장면의 어디인지(0..1), zoom: 당긴 배율 */
export function assessQuality(lm: NormalizedLandmark[], w: number, h: number, cx = 0.5, cy = 0.5, zoom = 1): Quality {
  const p = toPx(lm, w, h)
  const faceW = d(p[234], p[454])
  const size = (faceW / Math.min(w, h)) * zoom
  const left = d(p[1], p[234])
  const right = d(p[1], p[454])
  const yaw = (left - right) / (left + right) // -1..1
  const c = mid(p[234], p[454])
  const offX = (c.x / w - cx) * zoom
  const offY = (mid(p[10], p[152]).y / h - cy) * zoom
  const lean = Math.abs(Math.atan2(p[263].y - p[33].y, p[263].x - p[33].x)) * (180 / Math.PI), tilt = Math.min(lean, 180 - lean)
  const off = Math.max(Math.abs(offX) / 0.14, Math.abs(offY) / 0.16)
  // 웃거나 말하면 턱과 입 비율이 달라진다
  const mouth = d(p[13], p[14]) / Math.max(1e-6, d(p[61], p[291]))

  const message = size < 0.28 ? '조금 더 가까이 다가와 주세요'
    : size > 0.78 ? '조금 뒤로 물러나 주세요'
    : off > 1 ? '얼굴을 렌즈 가운데에 맞춰 주세요'
    : Math.abs(yaw) > 0.14 ? '정면을 바라봐 주세요'
    : tilt > 9 ? '고개를 똑바로 세워 주세요'
    : mouth > 0.1 ? '입을 다물고 편안한 표정을 지어 주세요' : ''
  // 앉은 분, 고개를 바로 세우기 어려운 분: 재는 데 지장이 없을 만큼만 벗어났으면 오래 기다리게 하지 않는다
  const soft = !!message && size > 0.23 && size < 0.86 && off < 1.8 && Math.abs(yaw) < 0.19 && tilt < 18
  return { ok: !message, soft, message: message || '좋습니다. 그대로 계세요', size, yaw, off, tilt }
}

/** 오행형(五行形) 얼굴형 분류 */
export interface FiveShape {
  key: '木' | '火' | '土' | '金' | '水'
  name: string
  desc: string
  scores: Record<'木' | '火' | '土' | '金' | '水', number>
}

export function classifyFiveShape(m: FaceMetrics): FiveShape {
  const z = (k: keyof typeof METRIC_INFO) => (m[k] - METRIC_INFO[k].mean) / METRIC_INFO[k].sd
  const long = z('faceRatio')
  const jaw = z('jawRatio')
  const fore = z('foreheadRatio')
  const taper = fore - jaw // 위가 넓고 아래가 좁으면 +
  const s = {
    木: long * 1.1 - Math.abs(taper) * 0.3 - Math.max(0, jaw) * 0.4,
    火: taper * 0.9 + Math.max(0, -jaw) * 0.5 - Math.max(0, -long) * 0.3,
    土: -taper * 0.8 + Math.max(0, jaw) * 0.5 - long * 0.3,
    金: jaw * 0.6 + fore * 0.4 - Math.abs(long) * 0.4,
    水: -long * 1.0 - Math.abs(taper) * 0.3 + (z('lipRatio') + z('noseRatio')) * 0.15,
  }
  const key = (Object.keys(s) as FiveShape['key'][]).reduce((a, b) => (s[a] >= s[b] ? a : b))
  const info: Record<FiveShape['key'], { name: string; desc: string }> = {
    木: { name: '목형 (木形)', desc: '길고 곧은 얼굴. 위아래로 뻗는 기운, 사고형' },
    火: { name: '화형 (火形)', desc: '이마가 넓고 턱이 뾰족한 역삼각. 발산하는 기운, 열정형' },
    土: { name: '토형 (土形)', desc: '아래가 넓고 두툼한 얼굴. 받치고 모으는 기운, 안정형' },
    金: { name: '금형 (金形)', desc: '이마와 턱이 반듯한 사각. 단단하고 맺는 기운, 결단형' },
    水: { name: '수형 (水形)', desc: '둥글고 부드러운 얼굴. 스며들고 저장하는 기운, 유연형' },
  }
  return { key, ...info[key], scores: s }
}
