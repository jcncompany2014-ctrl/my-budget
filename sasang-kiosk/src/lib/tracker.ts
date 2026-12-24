/**
 * 얼굴 추적기 — 카메라(또는 시연용 표준 얼굴)를 렌즈 좌표로 옮기고, 떨림을 걸러 월드에 넘긴다.
 * 영상은 메모리에서 바로 쓰고 버린다. 저장·전송하지 않는다.
 */
import type { NormalizedLandmark } from '@mediapipe/tasks-vision'
import { assessQuality, computeMetrics, dropSegmenter, getLandmarker, getSegmenter, type FaceMetrics, type Quality } from './face'
import { NEUTRAL, NEUTRAL_UNIT } from '../world/facekit'
import { MODELS } from './models'
import type { VideoMap } from '../world/world'
import { clamp, ease, lerp, smooth } from '../world/math'
import { config } from '../config'

export const LENS = { x: 540, y: 790, r: 400 }

export interface Pose {
  /** 얼굴 단위 좌표 468×3 */
  unit: Float32Array
  /** 렌즈 안 위치(논리 px) */
  x: number; y: number; s: number
  /** 고개 기울기(rad) */
  roll: number
  /** 랜드마크의 화면 좌표(계측선용) */
  px: Float32Array
  metrics: FaceMetrics
  quality: Quality
  /** 시연 초상을 돌리는 정도 */
  yaw?: number
}
export interface Tracker {
  demo: boolean
  video: HTMLVideoElement | null
  map: VideoMap
  /** 이번 프레임의 얼굴. 없으면 null */
  read: (t: number) => Pose | null
  /** 사람 분리 마스크가 새로 나올 때 */
  onMask?: (d: Uint8Array | null, w: number, h: number) => void
  stop: () => void
}

/** 카메라 오류를 방문자가 알아들을 말로 */
export function cameraMessage(e: unknown) {
  const n = (e as { name?: string })?.name
  if (n === 'NotAllowedError' || n === 'SecurityError') return '카메라 사용이 허용되지 않았습니다'
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return '연결된 카메라가 없습니다'
  if (n === 'NotReadableError') return '다른 프로그램이 카메라를 쓰고 있습니다'
  return '형상 판독기를 준비하지 못했습니다'
}

/** 두 광대를 잇는 선의 기울기. 거울상이면 좌우가 바뀌므로 ±90° 안으로 접는다 */
const rollOf = (dx: number, dy: number) => { const a = Math.atan2(dy, dx); return Math.abs(a) > Math.PI / 2 ? a - Math.sign(a) * Math.PI : a }

function toUnit(px: Float32Array, zpx: Float32Array, out: Float32Array) {
  const g = (i: number, c: number) => px[i * 2 + c]
  const cx = (g(10, 0) + g(152, 0)) / 2, cy = (g(10, 1) + g(152, 1)) / 2
  const hw = Math.hypot(g(234, 0) - g(454, 0), g(234, 1) - g(454, 1)) / 2 / 0.99
  const z0 = (zpx[234] + zpx[454]) / 2
  for (let i = 0; i < 468; i++) {
    out[i * 3] = (g(i, 0) - cx) / hw
    out[i * 3 + 1] = (g(i, 1) - cy) / hw
    out[i * 3 + 2] = (z0 - zpx[i]) / hw - 0.63
  }
  return { cx, cy, hw, roll: rollOf(g(454, 0) - g(234, 0), g(454, 1) - g(234, 1)) }
}

export async function openCamera(): Promise<Tracker> {
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no camera api'), { name: 'NotFoundError' })
  // 모델을 먼저 받는다: 모델이 실패했는데 카메라만 켜진 채 남는 일이 없게
  const lmk = await getLandmarker()
  const segP = getSegmenter()
  const ask = (id: string) => navigator.mediaDevices.getUserMedia({
    video: { ...(id ? { deviceId: { exact: id } } : { facingMode: 'user' }), width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 30 } }, audio: false,
  })
  // 골라 둔 카메라가 사라졌으면(다른 단자에 꽂아 번호가 바뀐 경우) 기본 카메라로 잇는다
  const stream = await ask(config.cameraId).catch((e: unknown) => {
    if (config.cameraId && ['OverconstrainedError', 'NotFoundError'].includes((e as { name?: string })?.name ?? '')) return ask('')
    throw e
  })
  let gone = false, over = false
  stream.getVideoTracks()[0]?.addEventListener('ended', () => { gone = true })
  const v = document.createElement('video')
  v.muted = true
  v.playsInline = true
  v.srcObject = stream
  try { await v.play() } catch (e) { stream.getTracks().forEach((t) => t.stop()); throw e }
  const map: VideoMap = { ax: 0, bx: 0.5, cy: 0, dy: 0.5, expo: 1 }
  const px = new Float32Array(468 * 2), zpx = new Float32Array(468), sp = new Float32Array(468 * 2), sz = new Float32Array(468)
  const unit = new Float32Array(468 * 3)
  let have = false, lastT = -1, lastPose: Pose | null = null, lastSeen = -9, ts = 0
  let seg: Awaited<typeof segP> = null, segAt = 0, segGap = 0.09, mask: Uint8Array | null = null
  void segP.then((x) => { seg = x })
  const probe = document.createElement('canvas')
  probe.width = probe.height = 16
  const pc = probe.getContext('2d', { willReadFrequently: true })!
  let probeAt = 0, first = true

  const read = (t: number): Pose | null => {
    if (gone) throw Object.assign(new Error('camera ended'), { name: 'CameraGone' })
    const vw = v.videoWidth, vh = v.videoHeight
    if (!vw || !vh || v.readyState < 2) return null
    const sc = 880 / Math.min(vw, vh), sg = config.mirror ? -1 : 1
    map.ax = sg / (vw * sc); map.bx = 0.5 - (sg * LENS.x) / (vw * sc)
    map.cy = 1 / (vh * sc); map.dy = 0.5 - LENS.y / (vh * sc)
    if (v.currentTime === lastT) return t - lastSeen < 0.5 ? lastPose : null
    lastT = v.currentTime
    ts = Math.max(ts + 1, performance.now())
    const lm = lmk.detectForVideo(v, ts).faceLandmarks?.[0]
    if (seg && t > segAt) {
      const t0 = performance.now()
      // 분리기는 거들 뿐이다: 고장 나면 이번에는 없이 가고, 다음 방문자 때 새로 만든다
      try {
        const r = seg.segmentForVideo(v, ts), m = r.confidenceMasks?.[0]
        if (m) {
          const a = m.getAsFloat32Array()
          const first = mask?.length !== a.length
          if (first) mask = new Uint8Array(a.length)
          // 앞 장면과 섞어 윤곽이 떨리지 않게
          for (let i = 0; i < a.length; i++) mask![i] = first ? a[i] * 255 : mask![i] * 0.35 + a[i] * 165.75
          self.onMask?.(mask!, m.width, m.height)
        }
        r.close()
      } catch (e) { console.warn('[seg]', e); seg = null; dropSegmenter(); self.onMask?.(null, 0, 0) }
      segGap = clamp(((performance.now() - t0) / 1000) * 6, 0.07, 0.4)
      segAt = t + segGap
    }
    if (!lm) { if (t - lastSeen > 0.5) { have = false; lastPose = null } return lastPose }
    lastSeen = t
    for (let i = 0; i < 468; i++) {
      px[i * 2] = LENS.x + sg * (lm[i].x - 0.5) * vw * sc
      px[i * 2 + 1] = LENS.y + (lm[i].y - 0.5) * vh * sc
      zpx[i] = lm[i].z * vw * sc
    }
    if (!have) { sp.set(px); sz.set(zpx); have = true } else {
      // 움직임이 클수록 빨리 따라간다(정지 때는 떨림 제거)
      let mv = 0
      for (const i of [1, 33, 263, 61, 291, 152, 10]) mv += Math.hypot(px[i * 2] - sp[i * 2], px[i * 2 + 1] - sp[i * 2 + 1])
      const a = lerp(0.26, 0.92, smooth(2, 26, mv / 7))
      for (let i = 0; i < sp.length; i++) sp[i] += (px[i] - sp[i]) * a
      for (let i = 0; i < sz.length; i++) sz[i] += (zpx[i] - sz[i]) * Math.min(a, 0.4)
    }
    const c = toUnit(sp, sz, unit)
    // 노출 맞춤: 얼굴에서 밝은 쪽(상위 30%)의 밝기를 일정하게. 역광이나 어두운 방에서도 같은 농도로 그려진다
    if (t > probeAt) {
      probeAt = t + 0.3
      const w = c.hw / sc
      pc.drawImage(v, vw / 2 + (sg * (c.cx - LENS.x)) / sc - w * 0.7, vh / 2 + (c.cy - LENS.y) / sc - w * 0.8, w * 1.4, w * 1.7, 0, 0, 16, 16)
      const d = pc.getImageData(0, 0, 16, 16).data, L: number[] = []
      for (let i = 0; i < d.length; i += 4) if (d[i + 3]) L.push((d[i] * 0.52 + d[i + 1] * 0.4 + d[i + 2] * 0.08) / 255)
      L.sort((a, b) => a - b)
      const e = clamp(0.8 / Math.max(0.05, L[Math.floor(L.length * 0.7)] ?? 0.8), 0.6, 3.4)
      map.expo += (e - map.expo) * (first ? 1 : 0.4)
      first = false
    }
    return (lastPose = { unit, x: c.cx, y: c.cy, s: c.hw, roll: c.roll, px: sp, metrics: computeMetrics(lm, vw, vh), quality: assessQuality(lm, vw, vh) })
  }
  const stop = () => {
    if (over) return
    over = true
    const blank = document.createElement('canvas')
    blank.width = v.videoWidth || 2; blank.height = v.videoHeight || 2
    stream.getTracks().forEach((t) => t.stop())
    v.srcObject = null
    // 인식기 안의 그래픽 메모리에 남은 마지막 장면까지 빈 장면으로 덮는다
    blank.getContext('2d')!.fillRect(0, 0, blank.width, blank.height)
    pc.fillRect(0, 0, 16, 16)
    mask?.fill(0)
    ts = Math.max(ts + 1, performance.now())
    try { lmk.detectForVideo(blank, ts) } catch { /* 이미 닫힌 인식기 */ }
    try { seg?.segmentForVideo(blank, ts).close() } catch { /* 이미 닫힌 분리기 */ }
  }
  const self: Tracker = { demo: false, video: v, map, read, stop }
  return self
}

/** 시연: 준비된 초상이 걸어 들어와 자리를 잡는다(카메라 없이 전체 흐름을 볼 때) */
export function openDemo(): Tracker {
  const M = MODELS.m, base = M?.unit ?? NEUTRAL_UNIT
  const lm0: NormalizedLandmark[] = NEUTRAL.map((p) => ({ x: p.x + 0.049, y: p.y, z: -p.z, visibility: 1 }))
  const metrics = M?.metrics ?? computeMetrics(lm0, 1000, 1000)
  const unit = new Float32Array(base), px = new Float32Array(468 * 2)
  let t0 = -1
  return {
    demo: true, video: null, map: { ax: 0, bx: 0, cy: 0, dy: 0, expo: 1 }, stop: () => {},
    read: (t) => {
      if (t0 < 0) t0 = t
      const q = t - t0
      if (q < 0.5) return null
      const k = ease.sine(clamp((q - 0.7) / 2.6)), br = Math.sin(q * 1.25) * 0.004
      const s = lerp(168, 224, k) * (1 + br), x = lerp(470, 540, k) + Math.sin(q * 0.7) * 1.6, y = lerp(850, 806, k) + Math.sin(q * 1.25) * 2
      const yaw = lerp(0.3, 0, ease.sine(clamp((q - 1) / 2.6))) + Math.sin(q * 0.5) * 0.02
      const c = Math.cos(yaw), n = Math.sin(yaw)
      for (let i = 0; i < 468; i++) {
        const X = base[i * 3], Y = base[i * 3 + 1], Z = base[i * 3 + 2] + 0.55
        unit[i * 3] = c * X + n * Z; unit[i * 3 + 1] = Y; unit[i * 3 + 2] = -n * X + c * Z - 0.55
        px[i * 2] = x + unit[i * 3] * s; px[i * 2 + 1] = y + Y * s
      }
      const off = Math.hypot(x - 540, y - 806) / 62, ok = k > 0.985
      return {
        unit, x, y, s, roll: 0, px, metrics, yaw,
        quality: { ok, soft: false, size: lerp(0.2, 0.43, k), yaw: yaw * 0.6, off, tilt: 1.2, message: ok ? '좋습니다. 그대로 계세요' : k < 0.36 ? '조금 더 가까이 다가와 주세요' : Math.abs(yaw) > 0.1 ? '정면을 바라봐 주세요' : '얼굴을 렌즈 가운데에 맞춰 주세요' },
      }
    },
  }
}
