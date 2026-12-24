/**
 * 얼굴 추적기 — 카메라(또는 시연용 표준 얼굴)를 렌즈 좌표로 옮기고, 떨림을 걸러 월드에 넘긴다.
 * 영상은 메모리에서 바로 쓰고 버린다. 저장·전송하지 않는다.
 */
import type { NormalizedLandmark } from '@mediapipe/tasks-vision'
import { assessQuality, computeMetrics, getLandmarker, type FaceMetrics, type Quality } from './face'
import { NEUTRAL, NEUTRAL_UNIT } from '../world/facekit'
import type { VideoMap } from '../world/world'
import { clamp, ease, lerp, smooth } from '../world/math'
import { config } from '../config'

export const LENS = { x: 540, y: 790, r: 400 }

export interface Pose {
  /** 얼굴 단위 좌표 468×3 */
  unit: Float32Array
  /** 렌즈 안 위치(논리 px) */
  x: number; y: number; s: number
  /** 랜드마크의 화면 좌표(계측선용) */
  px: Float32Array
  metrics: FaceMetrics
  quality: Quality
}
export interface Tracker {
  demo: boolean
  video: HTMLVideoElement | null
  map: VideoMap
  /** 이번 프레임의 얼굴. 없으면 null */
  read: (t: number) => Pose | null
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
  return { cx, cy, hw }
}

export async function openCamera(): Promise<Tracker> {
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no camera api'), { name: 'NotFoundError' })
  const [lmk, stream] = await Promise.all([
    getLandmarker(),
    navigator.mediaDevices.getUserMedia({
      video: { ...(config.cameraId ? { deviceId: { exact: config.cameraId } } : { facingMode: 'user' }), width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 30 } }, audio: false,
    }),
  ])
  const v = document.createElement('video')
  v.muted = true
  v.playsInline = true
  v.srcObject = stream
  try { await v.play() } catch (e) { stream.getTracks().forEach((t) => t.stop()); throw e }
  const map: VideoMap = { ax: 0, bx: 0.5, cy: 0, dy: 0.5, mask: 330, mx: LENS.x, my: LENS.y - 10, expo: 1 }
  const px = new Float32Array(468 * 2), zpx = new Float32Array(468), sp = new Float32Array(468 * 2), sz = new Float32Array(468)
  const unit = new Float32Array(468 * 3)
  let have = false, lastT = -1, lastPose: Pose | null = null, lastSeen = -9, ts = 0
  const probe = document.createElement('canvas')
  probe.width = 16; probe.height = 12
  const pc = probe.getContext('2d', { willReadFrequently: true })!
  let probeAt = 0

  const read = (t: number): Pose | null => {
    const vw = v.videoWidth, vh = v.videoHeight
    if (!vw || !vh || v.readyState < 2) return null
    const sc = 880 / Math.min(vw, vh), sg = config.mirror ? -1 : 1
    map.ax = sg / (vw * sc); map.bx = 0.5 - (sg * LENS.x) / (vw * sc)
    map.cy = 1 / (vh * sc); map.dy = 0.5 - LENS.y / (vh * sc)
    // 노출 맞춤: 화면 가운데의 평균 밝기를 일정하게
    if (t > probeAt) {
      probeAt = t + 0.4
      pc.drawImage(v, vw * 0.25, vh * 0.15, vw * 0.5, vh * 0.7, 0, 0, 16, 12)
      const d = pc.getImageData(0, 0, 16, 12).data
      let l = 0
      for (let i = 0; i < d.length; i += 4) l += d[i] * 0.3 + d[i + 1] * 0.56 + d[i + 2] * 0.14
      const m = l / (d.length / 4) / 255
      map.expo += (clamp(0.5 / Math.max(0.08, m), 0.7, 2.6) - map.expo) * 0.5
    }
    if (v.currentTime === lastT) return t - lastSeen < 0.5 ? lastPose : null
    lastT = v.currentTime
    ts = Math.max(ts + 1, performance.now())
    const lm = lmk.detectForVideo(v, ts).faceLandmarks?.[0]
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
    map.mask += (c.hw * 1.62 - map.mask) * 0.25; map.mx += (c.cx - map.mx) * 0.3; map.my += (c.cy - c.hw * 0.12 - map.my) * 0.3
    return (lastPose = { unit, x: c.cx, y: c.cy, s: c.hw, px: sp, metrics: computeMetrics(lm, vw, vh), quality: assessQuality(lm, vw, vh) })
  }
  return { demo: false, video: v, map, read, stop: () => { stream.getTracks().forEach((t) => t.stop()); v.srcObject = null } }
}

/** 시연: 표준 얼굴이 걸어 들어와 자리를 잡는다(카메라 없이 전체 흐름을 볼 때) */
export function openDemo(): Tracker {
  const base = NEUTRAL.slice(0, 468)
  const lm0: NormalizedLandmark[] = NEUTRAL.map((p) => ({ x: p.x + 0.049, y: p.y, z: -p.z, visibility: 1 }))
  const metrics = computeMetrics(lm0, 1000, 1000)
  const unit = new Float32Array(NEUTRAL_UNIT), px = new Float32Array(468 * 2)
  let t0 = -1
  return {
    demo: true, video: null, map: { ax: 0, bx: 0, cy: 0, dy: 0, mask: 300, mx: 540, my: 790, expo: 1 }, stop: () => {},
    read: (t) => {
      if (t0 < 0) t0 = t
      const q = t - t0
      if (q < 0.5) return null
      const k = ease.sine(clamp((q - 0.7) / 2.6)), br = Math.sin(q * 1.25) * 0.004
      const s = lerp(176, 238, k) * (1 + br), x = lerp(478, 540, k) + Math.sin(q * 0.7) * 1.6, y = lerp(842, 800, k) + Math.sin(q * 1.25) * 2
      const yaw = lerp(0.36, 0, ease.sine(clamp((q - 1) / 2.6))) + Math.sin(q * 0.5) * 0.02
      const c = Math.cos(yaw), n = Math.sin(yaw)
      // 가끔 눈을 깜빡인다
      const bl = Math.max(0, 1 - Math.abs(((q + 1.4) % 3.7) - 0.12) / 0.11)
      for (let i = 0; i < 468; i++) {
        const X = NEUTRAL_UNIT[i * 3], Y = NEUTRAL_UNIT[i * 3 + 1], Z = NEUTRAL_UNIT[i * 3 + 2] + 0.55
        unit[i * 3] = c * X + n * Z; unit[i * 3 + 1] = Y; unit[i * 3 + 2] = -n * X + c * Z - 0.55
      }
      if (bl > 0) for (const [ids, lo] of LIDS) ids.forEach((id, j) => { unit[id * 3 + 1] = lerp(unit[id * 3 + 1], NEUTRAL_UNIT[lo[j] * 3 + 1] - 0.012, bl * 0.94) })
      for (let i = 0; i < 468; i++) { px[i * 2] = x + unit[i * 3] * s; px[i * 2 + 1] = y + unit[i * 3 + 1] * s }
      const off = Math.hypot(x - 540, y - 800) / 62, ok = k > 0.985
      void base
      return {
        unit, x, y, s, px, metrics,
        quality: { ok, size: s / 560, yaw: yaw * 0.6, off, tilt: 1.2, message: ok ? '좋습니다. 그대로 계세요' : k < 0.45 ? '조금 더 가까이 다가와 주세요' : Math.abs(yaw) > 0.1 ? '정면을 바라봐 주세요' : '얼굴을 렌즈 가운데에 맞춰 주세요' },
      }
    },
  }
}
const LIDS: [number[], number[]][] = [
  [[246, 161, 160, 159, 158, 157, 173], [7, 163, 144, 145, 153, 154, 155]],
  [[466, 388, 387, 386, 385, 384, 398], [249, 390, 373, 374, 380, 381, 382]],
]
