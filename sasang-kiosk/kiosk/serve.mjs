#!/usr/bin/env node
// 묵광을 이 기기 안에서만 여는 작은 서버(의존성 없음). node kiosk/serve.mjs [포트] [폴더]
import { createServer } from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.task': 'application/octet-stream', '.tflite': 'application/octet-stream',
}

export function serve(root, port = 4173, host = '127.0.0.1') {
  const base = normalize(root + sep)
  const server = createServer((req, res) => {
    const end = (code, text) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }); res.end(text) }
    if (req.method !== 'GET' && req.method !== 'HEAD') return end(405, 'method not allowed')
    let path
    try { path = decodeURIComponent(new URL(req.url, 'http://x').pathname) } catch { return end(400, 'bad request') }
    if (path.endsWith('/')) path += 'index.html'
    const file = normalize(join(base, path))
    if (path.includes('\0') || !file.startsWith(base)) return end(403, 'forbidden')
    let st
    try { st = statSync(file) } catch { return end(404, 'not found') }
    if (!st.isFile()) return end(404, 'not found')
    res.writeHead(200, {
      'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'content-length': st.size,
      // 이름에 해시가 붙은 파일만 오래 간직한다
      'cache-control': /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    })
    if (req.method === 'HEAD') return res.end()
    createReadStream(file).on('error', () => res.destroy()).pipe(res)
  })
  return new Promise((ok, no) => { server.once('error', no); server.listen(port, host, () => ok(server)) })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const here = fileURLToPath(new URL('.', import.meta.url))
  const root = process.argv[3] ?? [join(here, 'app'), join(here, '..', 'dist')].find((d) => existsSync(join(d, 'index.html')))
  if (!root) { console.error('앱 폴더가 없습니다. 먼저 npm run build 를 실행하세요.'); process.exit(1) }
  const port = Number(process.argv[2] ?? 4173)
  serve(root, port).then(() => console.log(`묵광  http://localhost:${port}   (${root})`), (e) => { console.error(e.code === 'EADDRINUSE' ? `포트 ${port}를 이미 쓰고 있습니다.` : e); process.exit(1) })
}
