// 흉상 몸체 점군 굽기: 개발 서버(5173)를 띄운 뒤 node design/make-bust.cjs
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path')
;(async () => {
  const b = await chromium.launch(); const p = await b.newPage()
  await p.goto('http://localhost:5173/design/facelab.html', { waitUntil: 'commit' })
  const s = await p.evaluate(async () => { const { generate } = await import('/design/bust-gen.ts'); const a = new Uint8Array(generate().buffer); let r = ''; for (let i = 0; i < a.length; i += 8192) r += String.fromCharCode(...a.subarray(i, i + 8192)); return btoa(r) })
  const f = path.join(__dirname, '../src/assets/body.bin'); fs.writeFileSync(f, Buffer.from(s, 'base64')); console.log(f, fs.statSync(f).size)
  await b.close()
})()
