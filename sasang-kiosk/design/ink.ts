// 먹 초상 실험대(개발 도구): window.INK.run(이미지 URL) → 얼굴을 찾아 먹 그림·부조를 나란히 그린다
import { FaceLandmarker, FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision'
import { FINE, InkEngine, ROI } from '../src/world/ink'
import { bakeNoise } from '../src/world/bake'
import { bakeFace, bakeZone, subMesh } from '../src/world/facekit'
import { VS_FULL } from '../src/world/shaders'
import { bindTex, program, texFrom } from '../src/world/gl'
const cv = document.getElementById('c') as HTMLCanvasElement
const gl = cv.getContext('webgl2', { preserveDrawingBuffer: true })!
const tex = bakeFace(), noise = texFrom(gl, bakeNoise(), gl.REPEAT), eng = new InkEngine(gl, noise, texFrom(gl, bakeZone(tex)))
const show = program(gl, VS_FULL, `#version 300 es
precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D uT; void main(){ vec2 u=vec2(vUv.x*2.,1.-vUv.y); vec4 t=texture(uT,vec2(fract(u.x),u.y));
 vec3 p=vec3(.86,.74,.56)*exp(-t.r*1.6*vec3(2.75,2.84,2.92)); vec3 a=vec3(1.05,.62,.235)*t.g+vec3(.35,.34,.26)*t.g*t.g; o=vec4(u.x<1.?p:a,1.); }`)
const load = (u: string) => new Promise<HTMLImageElement>((r) => { const i = new Image(); i.onload = () => r(i); i.src = u })
let lm: FaceLandmarker, sg: ImageSegmenter
async function run(url: string, live = false) {
  const fs = await FilesetResolver.forVisionTasks('/wasm')
  lm ??= await FaceLandmarker.createFromOptions(fs, { baseOptions: { modelAssetPath: '/models/face_landmarker.task', delegate: 'CPU' }, runningMode: 'IMAGE', numFaces: 1 })
  sg ??= await ImageSegmenter.createFromOptions(fs, { baseOptions: { modelAssetPath: '/models/selfie_segmenter.tflite', delegate: 'CPU' }, runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false })
  const im = await load(url), W = im.naturalWidth, H = im.naturalHeight
  const f = lm.detect(im).faceLandmarks[0], P = f.map((p) => [p.x * W, p.y * H, p.z * W])
  const cx = (P[10][0] + P[152][0]) / 2, cy = (P[10][1] + P[152][1]) / 2, hw = Math.hypot(P[234][0] - P[454][0], P[234][1] - P[454][1]) / 2 / 0.99, z0 = (P[234][2] + P[454][2]) / 2
  const roll = Math.atan2(P[454][1] - P[234][1], P[454][0] - P[234][0]), c = Math.cos(-roll), s = Math.sin(-roll)
  const unit = new Float32Array(468 * 3)
  for (let i = 0; i < 468; i++) { const x = (P[i][0] - cx) / hw, y = (P[i][1] - cy) / hw; unit.set([c * x - s * y, s * x + c * y, (z0 - P[i][2]) / hw - 0.63], i * 3) }
  const r = sg.segment(im), m = r.confidenceMasks![0], a = m.getAsFloat32Array(), u8 = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u8[i] = a[i] * 255
  eng.setSeg(u8, m.width, m.height)
  const M = subMesh(), pos = new Float32Array(M.n * 3), nor = new Float32Array(M.n * 3); M.eval(unit, pos, nor)
  const vao = gl.createVertexArray()!; gl.bindVertexArray(vao)
  ;[[0, 3, pos], [1, 3, nor], [2, 2, M.uv]].forEach(([l, n, d]) => { gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, d as Float32Array, gl.STATIC_DRAW); gl.enableVertexAttribArray(l as number); gl.vertexAttribPointer(l as number, n as number, gl.FLOAT, false, 0, 0) })
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, M.tri, gl.STATIC_DRAW); gl.bindVertexArray(null)
  // 얼굴 상자의 밝기
  const pc = document.createElement('canvas'); pc.width = pc.height = 16; const px = pc.getContext('2d')!; px.drawImage(im, cx - hw * 0.7, cy - hw * 0.8, hw * 1.4, hw * 1.7, 0, 0, 16, 16)
  const d = px.getImageData(0, 0, 16, 16).data, L: number[] = []; for (let i = 0; i < d.length; i += 4) L.push((d[i] * 0.52 + d[i + 1] * 0.4 + d[i + 2] * 0.08) / 255); L.sort((x, y) => x - y)
  const expo = Math.min(3, Math.max(0.6, 0.8 / L[Math.floor(L.length * 0.7)]))
  const src = texFrom(gl, (() => { const k = document.createElement('canvas'); k.width = W; k.height = H; k.getContext('2d')!.drawImage(im, 0, 0); return k })())
  const out = eng.slot(live), t0 = performance.now()
  eng.paint(out, src, { ax: 1 / W, bx: 0, cy: 1 / H, dy: 0, x: cx, y: cy, s: hw, roll, expo, dens: 1 }, false, { vao, n: M.tri.length }, 0.3); gl.finish()
  const ms = Math.round(performance.now() - t0)
  cv.width = FINE[0] * 2; cv.height = FINE[1]
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, cv.width, cv.height); gl.useProgram(show.p); bindTex(gl, 0, out.t.tex, show.u('uT')); gl.drawArrays(gl.TRIANGLES, 0, 3)
  return { ms, expo, hw, roll, roi: ROI }
}
/** 생성한 초상 → 초상 영역(ROI)으로 잘라 배경을 지운 회색조 WebP + 얼굴 좌표·지표 */
async function bake(url: string, w = 960) {
  const fs = await FilesetResolver.forVisionTasks('/wasm')
  lm ??= await FaceLandmarker.createFromOptions(fs, { baseOptions: { modelAssetPath: '/models/face_landmarker.task', delegate: 'CPU' }, runningMode: 'IMAGE', numFaces: 1 })
  sg ??= await ImageSegmenter.createFromOptions(fs, { baseOptions: { modelAssetPath: '/models/selfie_segmenter.tflite', delegate: 'CPU' }, runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false })
  const im = await load(url), W = im.naturalWidth, H = im.naturalHeight, h = Math.round((w * ROI[3]) / ROI[2])
  const f = lm.detect(im).faceLandmarks[0], P = f.map((p) => [p.x * W, p.y * H, p.z * W])
  const cx = (P[10][0] + P[152][0]) / 2, cy = (P[10][1] + P[152][1]) / 2, hw = Math.hypot(P[234][0] - P[454][0], P[234][1] - P[454][1]) / 2 / 0.99, z0 = (P[234][2] + P[454][2]) / 2
  const roll = Math.atan2(P[454][1] - P[234][1], P[454][0] - P[234][0]), c = Math.cos(-roll), s = Math.sin(-roll), unit: number[] = []
  for (let i = 0; i < 468; i++) { const x = (P[i][0] - cx) / hw, y = (P[i][1] - cy) / hw; unit.push(+(c * x - s * y).toFixed(4), +(s * x + c * y).toFixed(4), +((z0 - P[i][2]) / hw - 0.63).toFixed(4)) }
  // 배경색(네 귀퉁이 위쪽)으로 비는 자리를 채우며 자른다
  const all = document.createElement('canvas'); all.width = W; all.height = H; const ax = all.getContext('2d')!; ax.drawImage(im, 0, 0)
  const b0 = ax.getImageData(4, 4, 24, 24).data, bg = [0, 1, 2].map((k) => { let q = 0; for (let i = k; i < b0.length; i += 4) q += b0[i]; return q / (b0.length / 4) })
  const cv2 = document.createElement('canvas'); cv2.width = w; cv2.height = h; const x = cv2.getContext('2d')!, k = w / ROI[2]
  x.fillStyle = `rgb(${bg})`; x.fillRect(0, 0, w, h); x.imageSmoothingQuality = 'high'
  x.translate(-ROI[0] * k, -ROI[1] * k); x.rotate(-roll); x.scale(k / hw, k / hw); x.drawImage(im, -cx, -cy); x.setTransform(1, 0, 0, 1, 0, 0)
  const m = sg.segment(cv2).confidenceMasks![0], a = m.getAsFloat32Array(), d = x.getImageData(0, 0, w, h)
  const at = (u: number, v: number) => { const X = Math.min(m.width - 1.001, Math.max(0, u * m.width - 0.5)), Y = Math.min(m.height - 1.001, Math.max(0, v * m.height - 0.5)), i = Math.floor(X), j = Math.floor(Y), q = X - i, r = Y - j, g = (e: number, f2: number) => a[f2 * m.width + e]; return (g(i, j) * (1 - q) + g(i + 1, j) * q) * (1 - r) + (g(i, j + 1) * (1 - q) + g(i + 1, j + 1) * q) * r }
  const ss = (e0: number, e1: number, t: number) => { const q = Math.min(1, Math.max(0, (t - e0) / (e1 - e0))); return q * q * (3 - 2 * q) }
  const L: number[] = [], ix = (ux: number, uy: number) => (Math.round((uy - ROI[1]) * k) * w + Math.round((ux - ROI[0]) * k)) * 4
  for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) {
    const o = (y * w + i) * 4, seg = at((i + 0.5) / w, (y + 0.5) / h), bgAt = Math.hypot(d.data[o] - bg[0], d.data[o + 1] - bg[1], d.data[o + 2] - bg[2])
    const X = i / k + ROI[0], Y = y / k + ROI[1], al = Math.max(ss(0.55, 0.9, seg), Math.max(ss(0.08, 0.4, seg), Y < -0.9 && Math.abs(X) < 1.1 ? 1 : 0) * ss(16, 44, bgAt))
    const inside = (() => { const c1 = Math.cos(roll), s1 = Math.sin(roll), px2 = cx + (c1 * X - s1 * Y) * hw, py2 = cy + (s1 * X + c1 * Y) * hw; return ss(1, 14, Math.min(px2, W - px2, H - py2)) })()
    const l = d.data[o] * 0.52 + d.data[o + 1] * 0.4 + d.data[o + 2] * 0.08
    d.data[o] = d.data[o + 1] = d.data[o + 2] = l; d.data[o + 3] = al * inside * 255
  }
  for (let y = -0.8; y < 0.9; y += 0.1) for (let i = -0.7; i < 0.7; i += 0.1) L.push(d.data[ix(i, y)] / 255)
  L.sort((p, q) => p - q)
  x.putImageData(d, 0, 0)
  const { computeMetrics } = await import('../src/lib/face')
  return { webp: cv2.toDataURL('image/webp', 0.86), unit, expo: +(0.8 / L[Math.floor(L.length * 0.7)]).toFixed(3), metrics: Object.fromEntries(Object.entries(computeMetrics(f, W, H)).map(([k2, v]) => [k2, +v.toFixed(4)])), info: { hw, cx, cy, roll } }
}
;(window as unknown as { INK: unknown }).INK = { run, bake }
document.title = 'ready'
