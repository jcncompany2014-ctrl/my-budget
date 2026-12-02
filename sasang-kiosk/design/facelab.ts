// 얼굴 화법 실험대 (개발 도구): /design/facelab.html?m=ink|amber|pearl|idx|tone&w=560
import { C, H, W, clear, ctx, drawFace, face, faceGB, faceInk, hanji, mono, resetPool, setCtx, vignette } from './engine'

const cv = document.getElementById('c') as HTMLCanvasElement
setCtx(cv.getContext('2d')!)
function render(m: string, w: number) {
  resetPool()
  clear()
  const f = face(540, 860, w)
  if (m === 'ink') {
    hanji(110, 300, 860, 1200, 1)
    const k = faceInk(f)
    ctx.save(); ctx.globalCompositeOperation = 'multiply'; ctx.drawImage(k.c, k.x, k.y, k.w, k.h); ctx.restore()
  } else if (m === 'amber') {
    drawFace(f, 'amber', { glow: 0.8 })
  } else if (m === 'pearl') {
    drawFace(f, 'pearl', { rim: '#4F8F6A', focusY: f.cy })
  } else if (m === 'tone' || m === 'sil' || m === 'cav' || m === 'mask' || m === 'id') {
    const G = faceGB(f, 1)
    const img = ctx.createImageData(G.w, G.h)
    for (let i = 0; i < G.w * G.h; i++) {
      const v = !G.id[i] ? 0 : m === 'tone' ? G.tone[i] : m === 'sil' ? G.sil[i] : m === 'mask' ? G.mask[i] : m === 'id' ? G.id[i] / 5 : G.cav[i]
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = Math.round(v * 255); img.data[i * 4 + 3] = 255
    }
    ctx.putImageData(img, G.x0, G.y0)
  } else if (m === 'idx') {
    hanji(110, 300, 860, 1200, 1)
    const k = faceInk(f)
    ctx.save(); ctx.globalCompositeOperation = 'multiply'; ctx.globalAlpha = 0.5; ctx.drawImage(k.c, k.x, k.y, k.w, k.h); ctx.restore()
    const want = new URLSearchParams(location.search).get('ids')
    const ids = want ? want.split(',').map(Number) : f.lm.map((_, i) => i)
    for (const i of ids) {
      const p = f.lm[i]
      ctx.fillStyle = C.cinnabar; ctx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3)
      mono(String(i), p.x + 3, p.y - 2, '#1a3a8a', 9)
    }
  }
  vignette(0.3)
  mono(`facelab · ${m} · w=${w}`, 60, H - 60, C.ash, 18)
  void W
}
;(async () => {
  await document.fonts.load(`300 20px "IBM Plex Mono"`)
  const q = new URLSearchParams(location.search)
  render(q.get('m') ?? 'ink', Number(q.get('w') ?? 560))
  document.title = 'ready'
})()
