import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/catalog': 'http://127.0.0.1:8787',
    },
  },
  build: {
    rollupOptions: {
      input: { main: 'index.html', validate: 'validate.html', viewer: 'viewer.html' },
    },
  },
})
