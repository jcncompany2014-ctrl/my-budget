/** 기기 점검 — 설치한 자리에서 버튼 하나로 그래픽·화면·카메라·얼굴 찾기·소리를 살핀다. 잰 값은 화면에만 보여 주고 어디에도 남기지 않는다 */
import { config } from '../config'
import { hasVoice, sound } from '../audio/sound'
import type { World } from '../world/world'
import { cameraMessage } from './tracker'
import { limit, openStream, shut, upright, wait } from './camera'
import { getLandmarker } from './face'

export type Level = 'ok' | 'warn' | 'bad'
export interface Check { name: string; level: Level; value: string; tip?: string }


/** 화면이 실제로 새로 그려지는 빠르기(Hz) */
async function refresh(ms = 1200) {
  const d: number[] = []
  await limit(new Promise<void>((done) => { let a = 0; const t0 = performance.now(); const f = (t: number) => { if (a) d.push(t - a); a = t; if (t - t0 < ms) requestAnimationFrame(f); else done() }; requestAnimationFrame(f) }), ms + 4000).catch(() => {})
  d.sort((a, b) => a - b)
  return d.length ? 1000 / d[Math.floor(d.length / 2)] : 0
}

const graphics = (w: World): Check => {
  if (!w.ok) return { name: '그래픽', level: 'bad', value: 'WebGL2를 쓸 수 없습니다', tip: '브라우저의 하드웨어 가속을 켜거나 그래픽 드라이버를 새로 설치하세요. 지금은 간단한 화면으로만 움직입니다.' }
  const n = w.gpu, soft = /swiftshader|llvmpipe|softpipe|basic render|software/i.test(n)
  return { name: '그래픽', level: soft ? 'bad' : 'ok', value: soft ? '그래픽 칩을 쓰지 않고 있습니다' : n || '사용 중', tip: soft ? '하드웨어 가속이 꺼져 있습니다. 그래픽 드라이버를 설치한 뒤 기기를 다시 켜세요.' : undefined }
}
async function speed(w: World): Promise<Check[]> {
  if (!w.ok) return []
  const hz = await refresh(), out: Check[] = []
  const all: { name: string; ms: number }[] = []
  for (const i of [0, 1, 2]) { all.push(w.bench(i)); await wait(30) }
  const worst = all.reduce((a, b) => (a.ms > b.ms ? a : b)), fps = 1000 / worst.ms
  out.push({ name: '그리는 속도', level: fps >= 50 ? 'ok' : fps >= 24 ? 'warn' : 'bad', value: all.map((x) => `${x.name} ${x.ms < 10 ? x.ms.toFixed(1) : Math.round(x.ms)}ms`).join(' · '), tip: fps >= 50 ? undefined : fps >= 24 ? '가장 무거운 장면에서 화질이 조금 낮아집니다. 쓰는 데 지장은 없습니다.' : '장면이 끊길 수 있습니다. 다른 프로그램을 닫거나 더 빠른 그래픽 칩을 권합니다.' })
  out.push({ name: '화면', level: innerHeight > innerWidth ? (hz >= 45 ? 'ok' : 'warn') : 'warn', value: `${Math.round(innerWidth * devicePixelRatio)}×${Math.round(innerHeight * devicePixelRatio)} · ${Math.round(hz)}Hz`, tip: innerHeight <= innerWidth ? '세로로 세운 화면(9:16)에 맞춰 만들었습니다. 화면 회전을 확인하세요.' : hz < 45 ? '화면 주사율이 낮거나 그리기가 밀리고 있습니다. 화면 설정에서 60Hz를 고르세요.' : undefined })
  return out
}
async function camera(alive: () => boolean): Promise<Check[]> {
  if (!isSecureContext || !navigator.mediaDevices?.getUserMedia) return [{ name: '카메라', level: 'bad', value: '이 주소에서는 카메라를 쓸 수 없습니다', tip: 'http://localhost 또는 https 주소로 열어야 합니다.' }]
  let s: MediaStream | null = null
  try {
    const got = await openStream()
    s = got.stream
    if (!alive()) return []
    const v = got.video, t = s.getVideoTracks()[0], i = t.getSettings()
    await wait(1200) // 노출이 자리 잡을 때까지
    const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true })!
    c.width = 48; c.height = 36; g.drawImage(v, 0, 0, 48, 36)
    const px = g.getImageData(0, 0, 48, 36).data
    let lum = 0
    for (let k = 0; k < px.length; k += 4) lum += (px[k] * 0.3 + px[k + 1] * 0.59 + px[k + 2] * 0.11) / (px.length / 4)
    const small = v.videoWidth * v.videoHeight < 640 * 480, dark = lum < 45, glare = lum > 215
    const out: Check[] = [{ name: '카메라', level: small || dark || glare ? 'warn' : 'ok', value: `${v.videoWidth}×${v.videoHeight}${i.frameRate ? ` · 초당 ${Math.round(i.frameRate)}장` : ''}${t.label ? ` · ${t.label}` : ''}`, tip: dark ? '화면이 어둡습니다. 얼굴 앞쪽에 조명을 두세요.' : glare ? '빛이 너무 셉니다. 창을 등지지 않게 놓으세요.' : small ? '해상도가 낮습니다. HD 이상 카메라를 권합니다.' : undefined }]
    try {
      const l = await limit(getLandmarker(), 25_000), flat = document.createElement('canvas')
      if (!alive()) return []
      const look = (turn: number) => { const f = l.detectForVideo(turn ? upright(v, turn, flat) : v, performance.now()).faceLandmarks?.[0]; if (!f) return null; const w = turn % 180 ? v.videoHeight : v.videoWidth, h = turn % 180 ? v.videoWidth : v.videoHeight; return Math.abs(Math.atan2((f[263].y - f[33].y) * h, (f[263].x - f[33].x) * w)) * (180 / Math.PI) }
      const n = 6, t0 = performance.now(), up = (a: number | null) => a !== null && a < 35
      let seen = 0
      for (let k = 0; k < n; k++) { if (up(look(config.turn))) seen++; await wait(40) }
      const ms = (performance.now() - t0) / n - 40
      // 바로 선 얼굴이 없으면 카메라가 누워 있는지 돌려 가며 찾아본다
      let turn = -1
      if (!seen) for (const a of [0, 90, 270, 180]) { if (a === config.turn) continue; let c = 0; for (let k = 0; k < 4; k++) { if (up(look(a))) c++; await wait(40) } if (c > 1) { turn = a; break } }
      out.push(turn >= 0
        ? { name: '얼굴 찾기', level: 'bad', value: '얼굴이 돌아가 보입니다', tip: `위의 '카메라 방향'을 ${turn ? `${turn}°` : '그대로'}로 바꾸고 다시 점검하세요.` }
        : { name: '얼굴 찾기', level: ms > 90 || !seen ? 'warn' : 'ok', value: `${seen ? '얼굴이 보입니다' : '얼굴이 보이지 않습니다'} · 한 번에 ${Math.max(1, Math.round(ms))}ms`, tip: !seen ? '카메라 앞에 서서 다시 점검하세요. 서 있는데도 보이지 않으면 높이와 조명을 살펴보세요.' : ms > 90 ? '얼굴을 따라가는 속도가 느립니다. 다른 프로그램을 닫아 보세요.' : undefined })
      flat.width = flat.height = 1
    } catch { out.push({ name: '얼굴 찾기', level: 'bad', value: '판독 모델을 열지 못했습니다', tip: '설치 폴더의 models 와 wasm 폴더가 빠지지 않았는지 확인하세요.' }) }
    v.srcObject = null
    return out
  } catch (e) {
    return [{ name: '카메라', level: 'bad', value: cameraMessage(e), tip: '연결선을 다시 꽂고, 브라우저의 카메라 권한과 위에서 고른 카메라를 확인하세요. 카메라 없이도 문진만으로 판독할 수 있습니다.' }]
  } finally { shut(s) }
}
function audio(): Check {
  sound.unlock(); sound.bell(330, 1); sound.bell(494, 0.7, 0.5)
  const on = sound.running
  return { name: '소리', level: !on ? 'bad' : sound.volume < 0.05 ? 'warn' : 'ok', value: !on ? '소리 장치가 없습니다' : sound.volume < 0.05 ? '소리 크기가 0입니다' : `방금 종소리가 두 번 났습니다${hasVoice() ? ' · 한국어 음성 있음' : ' · 한국어 음성 없음'}`, tip: on ? '들리지 않으면 기기의 소리 크기와 스피커를 확인하세요.' : '스피커를 연결하고 다시 점검하세요. 소리 없이도 쓸 수 있습니다.' }
}
function input(): Check[] {
  let keep = true
  try { localStorage.setItem('mukgwang.probe', '1'); localStorage.removeItem('mukgwang.probe') } catch { keep = false }
  return [
    { name: '터치', level: navigator.maxTouchPoints > 0 ? 'ok' : 'warn', value: navigator.maxTouchPoints > 0 ? `손가락 ${navigator.maxTouchPoints}개까지` : '터치 화면이 보이지 않습니다', tip: navigator.maxTouchPoints > 0 ? undefined : '마우스로는 쓸 수 있습니다. 터치 화면의 USB 선을 확인하세요.' },
    { name: '설정 저장', level: keep ? 'ok' : 'warn', value: keep ? '됩니다' : '되지 않습니다', tip: keep ? undefined : '시크릿 창이면 설정이 남지 않습니다. 함께 드린 실행 파일로 여세요.' },
  ]
}

/** 차례로 살피며 하나씩 알려 준다. 창을 닫으면(alive=false) 거기서 멈춘다: 대기 화면에서 카메라가 켜지지 않게 */
export async function runChecks(w: World, on: (c: Check[]) => void, alive: () => boolean) {
  const all: Check[] = [], add = (...c: Check[]) => { if (alive()) { all.push(...c); on([...all]) } }
  for (const f of [() => [graphics(w)], () => speed(w), () => camera(alive), () => [audio(), ...input()]] as (() => Check[] | Promise<Check[]>)[]) { if (!alive()) return all; add(...await f()) }
  return all
}
