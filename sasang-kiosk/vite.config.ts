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

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'demo' ? [cdnFonts] : [])],
  // 어느 경로에 올려도 동작하도록 상대 경로
  base: './',
  assetsInclude: ['**/*.bin'],
  build: { chunkSizeWarningLimit: 1600, outDir: mode === 'demo' ? 'dist-demo' : 'dist' },
}))
