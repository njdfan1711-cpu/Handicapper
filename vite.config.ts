import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: {
    // pdfjs is loaded from CDN at runtime for PDF upload
    rollupOptions: {
      external: [],
    },
  },
  optimizeDeps: {
    exclude: [],
  },
})
