/** 카메라 열기 — 판독과 기기 점검이 함께 쓴다 */
import { SHOWCASE, config } from '../config'

export const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
export const limit = <T,>(p: Promise<T>, ms: number) => Promise.race([p, wait(ms).then(() => { throw Object.assign(new Error('timeout'), { name: 'Timeout' }) })])
export const shut = (s: MediaStream | null | undefined) => s?.getTracks().forEach((t) => t.stop())

/** 응답하지 않는 카메라는 기다리다 포기한다. 그 뒤에 늦게 열리면 켜진 채 남지 않게 곧바로 끈다 */
async function ask(id: string) {
  let late = false
  const p = navigator.mediaDevices.getUserMedia({
    video: { ...(id ? { deviceId: { exact: id } } : { facingMode: 'user' }), width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 30 } }, audio: false,
  })
  void p.then((x) => { if (late) shut(x) }, () => {})
  // 시연판에서는 방문자가 허용 여부를 고르는 시간도 들어간다
  return limit(p, SHOWCASE ? 60_000 : 12_000).catch((e: unknown) => { late = true; throw e })
}
export async function openStream() {
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no camera api'), { name: 'NotFoundError' })
  // 골라 둔 카메라가 사라졌으면(다른 단자에 꽂아 번호가 바뀐 경우) 기본 카메라로 잇는다
  const stream = await ask(config.cameraId).catch((e: unknown) => {
    if (config.cameraId && ['OverconstrainedError', 'NotFoundError'].includes((e as { name?: string })?.name ?? '')) return ask('')
    throw e
  })
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = stream
  try { await limit(video.play(), 6000) } catch (e) { shut(stream); video.srcObject = null; throw e }
  return { stream, video }
}

/** 옆으로 눕혀 단 카메라의 장면을 바로 세운다. turn은 시계 방향 각도 */
export function upright(v: HTMLVideoElement, turn: number, c: HTMLCanvasElement) {
  const side = turn % 180 !== 0, w = side ? v.videoHeight : v.videoWidth, h = side ? v.videoWidth : v.videoHeight
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h }
  const g = c.getContext('2d')!
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.translate(w / 2, h / 2); g.rotate((turn * Math.PI) / 180)
  g.drawImage(v, -v.videoWidth / 2, -v.videoHeight / 2)
  return c
}
