import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  server: {
    port: 5173,
    // host/protocol is shared with the gateway (whale:// parser); allow serving it in dev.
    fs: { allow: [resolve(__dirname, '..')] },
    proxy: {
      '/gateway': {
        target: process.env.VITE_GATEWAY_URL || 'http://127.0.0.1:3900',
        changeOrigin: true,
      },
      '/whale': {
        target: process.env.VITE_GATEWAY_URL || 'http://127.0.0.1:3900',
        changeOrigin: true,
      },
    },
  },
})
