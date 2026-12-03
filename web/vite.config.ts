import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const apiOrigin = `http://127.0.0.1:${process.env.PORT || '8080'}`

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': apiOrigin, '/mcp': apiOrigin } },
})
