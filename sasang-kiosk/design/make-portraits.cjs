// 준비된 초상 굽기: 개발 서버(5173)를 띄운 뒤 node design/make-portraits.cjs m=그림.png a=그림.png b=그림.png c=그림.png
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path')
;(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }); const p = await b.newPage()
  await p.goto('http://localhost:5173/design/ink.html'); await p.waitForFunction(() => document.title === 'ready', null, { timeout: 40000 })
  const dir = path.join(__dirname, '../src/assets/portraits'), out = {}; fs.mkdirSync(dir, { recursive: true })
  for (const a of process.argv.slice(2)) {
    const [k, f] = a.split('='), r = await p.evaluate((u) => window.INK.bake(u), 'data:image/png;base64,' + fs.readFileSync(f).toString('base64'))
    const buf = Buffer.from(r.webp.split(',')[1], 'base64'); fs.writeFileSync(path.join(dir, k + '.webp'), buf); out[k] = { expo: r.expo, metrics: r.metrics, unit: r.unit }; console.log(k, buf.length, JSON.stringify(r.info), JSON.stringify(r.metrics))
  }
  fs.writeFileSync(path.join(__dirname, '../src/data/models.json'), JSON.stringify(out))
  await b.close()
})().catch((e) => { console.log('FAIL', e.message.split('\n')[0]); process.exit(1) })
