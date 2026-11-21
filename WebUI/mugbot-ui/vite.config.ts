import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Duet RRF 2.x doesn't send CORS headers, so the browser talks to the Duet through this proxy:
// /duet/rr_status -> http://<duet>/rr_status. Override the address with DUET_HOST=http://x.x.x.x
const duetHost = process.env.DUET_HOST || 'http://192.168.86.231'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/duet': {
        target: duetHost,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/duet/, ''),
      },
    },
  },
})
