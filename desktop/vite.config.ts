import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import svgLoader from 'vite-svg-loader'

// Tauri expects a fixed port in development and no clearing of the console.
export default defineConfig({
  plugins: [
    vue(),
    // Axolotl's icons are imported as Vue components. Preserve their viewBox
    // attributes so CSS-sized icons scale instead of clipping. (The NeoLuna logo
    // is imported with the `?url` suffix, which this loader passes through.)
    svgLoader({ svgo: false }),
  ],
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  build: { target: 'es2022', emptyOutDir: true },
})
