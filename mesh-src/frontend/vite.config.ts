import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import viteReact from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const src = fileURLToPath(new URL('./src', import.meta.url))
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

export default defineConfig({
  // 相对基址：同一份产物既能放在站点根目录，也能被 Tauri 的自定义协议直接加载。
  base: './',
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  server: { host: '127.0.0.1', port: 5178, strictPort: false },
  resolve: { alias: { '@': src } },
  plugins: [tailwindcss(), viteReact()],
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
  // 语音 worklet 跑在 AudioWorkletGlobalScope 里，那里没有 self；默认的 IIFE worker 格式会把
  // import.meta.url 改写成 self.location.href，模块因此在 registerProcessor 之前就抛错。
  worker: { format: 'es' },
})
