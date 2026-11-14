/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Dev server proxies /api and /ws to the Go backend. The Host header is preserved (no
// changeOrigin), so the backend's same-host Origin check passes without ALLOWED_ORIGINS.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const backend = env.VITE_BACKEND_URL || 'http://localhost:8080'
  return {
    plugins: [react(), tailwindcss()],
    server: {
      host: true, // reachable from phones on the LAN
      // Allow temporary Cloudflare quick tunnels (`cloudflared tunnel --url ...`) for phone tests.
      allowedHosts: ['.trycloudflare.com', ...(env.VITE_ALLOWED_HOSTS ? env.VITE_ALLOWED_HOSTS.split(',') : [])],
      proxy: {
        '/api': { target: backend },
        '/ws': { target: backend, ws: true },
      },
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  }
})
