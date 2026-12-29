import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// No CORS: pages of other local servers must not reach the bridge, which can start programs.
// The proxy targets the development bridge (`cargo run -p studio-devserver`); unused under Tauri.
const bridge = `http://127.0.0.1:${process.env.STUDIO_PORT ?? 4517}`
const proxy = { '/rpc': bridge, '/events': bridge, '/plugin-view': bridge }

// The Docs panel shows the guide in ../docs.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { host: '127.0.0.1', port: Number(process.env.UI_PORT ?? 5173), strictPort: true, cors: false, proxy, hmr: !process.env.UI_PORT, fs: { allow: ['.', '../docs'] } },
  preview: { host: '127.0.0.1', port: Number(process.env.UI_PORT ?? 5174), strictPort: true, cors: false, proxy },
  build: { target: 'safari16', chunkSizeWarningLimit: 6000 },
})
