import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // 어느 경로에 올려도 동작하도록 상대 경로
  base: './',
  assetsInclude: ['**/*.bin'],
  build: { chunkSizeWarningLimit: 1600 },
})
