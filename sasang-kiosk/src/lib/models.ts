/**
 * 준비된 초상 네 점 — 실존 인물이 아니라 생성 모델로 만든 가상의 얼굴이다(design/portraits.md).
 * 카메라 없이 보여 줄 때(여성 m · 남성 b)와 대기 화면의 세 형상(a 태음 · b 소양 · c 소음)에 쓴다. 방문자의 초상과 똑같은 먹 엔진을 지난다.
 */
import type { FaceMetrics } from './face'
import data from '../data/models.json'

export interface Model { image: HTMLImageElement; unit: Float32Array; metrics: FaceMetrics; expo: number }
type Key = 'm' | 'a' | 'b' | 'c'
const urls = import.meta.glob<string>('../assets/portraits/*.webp', { eager: true, query: '?url', import: 'default' })

/** 다 읽힌 초상만 담긴다. 비어 있으면 메시 초상으로 대신한다 */
export const MODELS: Partial<Record<Key, Model>> = {}

/** 카메라 없이 시연할 때 걸어 들어오는 사람 */
export const stand = (sex: 'M' | 'F') => (sex === 'M' ? MODELS.b : MODELS.m) ?? MODELS.m

export function loadModels() {
  return Promise.all((['m', 'a', 'b', 'c'] as const).map(async (k) => {
    const url = urls[`../assets/portraits/${k}.webp`], d = (data as unknown as Record<string, { expo: number; metrics: FaceMetrics; unit: number[] }>)[k]
    if (!url || !d) return
    const image = new Image()
    image.src = url
    try { await image.decode(); MODELS[k] = { image, unit: new Float32Array(d.unit), metrics: d.metrics, expo: d.expo } } catch { /* 이 초상 없이 간다 */ }
  }))
}
