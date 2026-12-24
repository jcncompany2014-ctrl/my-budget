import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/** 웹 시연판(vite build --mode demo): 수백 개의 글꼴 조각 대신 CDN 스타일시트를 쓴다 */
const cdnFonts: Plugin = {
  name: 'cdn-fonts',
  enforce: 'pre',
  load: (id) => (id.endsWith('/src/fonts.ts') ? 'export {}' : null),
  transformIndexHtml: () => [
    { tag: 'link', attrs: { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' }, injectTo: 'head' },
    { tag: 'link', attrs: { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@1,400&family=Hahmlet:wght@300;500&family=Noto+Serif+KR:wght@200;400;900&display=swap' }, injectTo: 'head' },
    { tag: 'link', attrs: { rel: 'stylesheet', href: 'https://cdn.jsdelivr.net/npm/pretendard@1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css' }, injectTo: 'head' },
  ],
}

/**
 * MediaPipe는 60초마다 사용 기록(사진은 아니다)을 구글로 보내려 한다. 이 키오스크는 아무것도 내보내지 않기로 약속했으므로
 * ① 보낼 주소를 빈 data: 주소로 바꾸고 ② 배포본에는 바깥으로 나가는 연결 자체를 막는 정책을 건다.
 */
const noTelemetry: Plugin = {
  name: 'no-telemetry',
  apply: 'build',
  transform: (code, id) => (id.includes('@mediapipe/tasks-vision') ? { code: code.replaceAll('https://odml.pa.googleapis.com/v1/log', 'data:,'), map: null } : null),
}
const POLICY = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:",
  "connect-src 'self' data: blob:", "media-src 'self' blob: mediastream:", "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ')
const lockdown: Plugin = {
  name: 'lockdown',
  apply: 'build',
  transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: POLICY }, injectTo: 'head-prepend' }],
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react(), noTelemetry, mode === 'demo' ? cdnFonts : lockdown],
  // 어느 경로에 올려도 동작하도록 상대 경로
  base: './',
  assetsInclude: ['**/*.bin'],
  build: { chunkSizeWarningLimit: 1600, outDir: mode === 'demo' ? 'dist-demo' : 'dist' },
}))
