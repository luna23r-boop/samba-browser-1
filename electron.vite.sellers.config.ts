// 판매처 전용 브라우저 빌드. 삼바브라우저의 out/ 과 섞이지 않게 out-sellers/ 로 낸다
import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {
    build: {
      outDir: 'out-sellers/main',
      rollupOptions: { input: { index: resolve('src/sellers-app/main.ts') } }
    }
  },
  preload: {
    build: {
      outDir: 'out-sellers/preload',
      rollupOptions: { input: { sellers: resolve('src/sellers-app/preload.ts') } }
    }
  },
  renderer: {
    build: {
      outDir: 'out-sellers/renderer',
      rollupOptions: { input: { sellers: resolve('src/renderer/sellers.html') } }
    },
    resolve: {
      alias: { '@renderer': resolve('src/renderer/src'), '@shared': resolve('src/shared') }
    },
    plugins: [react(), tailwindcss()]
  }
})
