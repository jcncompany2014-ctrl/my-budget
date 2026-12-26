// 월드 실험대(개발 도구): window.LAB.shot({상태}, 시각, 준비함수문자열)
import { World } from '../src/world/world'
const w = new World(document.getElementById('c') as HTMLCanvasElement)
w.fixed = 1
;(window as unknown as { LAB: unknown }).LAB = {
  w,
  shot(patch: Record<string, number>, t = 10, prep = '') {
    w.time = 0
    w.set(patch)
    if (prep) new Function('w', prep)(w)
    w.time = t
    ;(w as unknown as { step: () => void }).step()
    const t0 = performance.now()
    w.render()
    ;(w as unknown as { gl: WebGL2RenderingContext }).gl.finish()
    return Math.round(performance.now() - t0)
  },
}
document.title = 'ready'
