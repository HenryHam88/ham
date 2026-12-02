import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'
import electronPkg from '../electron/package.json' with { type: 'json' }
import mobilePkg from './package.json' with { type: 'json' }
import branding from './branding/branding.json' with { type: 'json' }

const electronDir = resolve(__dirname, '../electron')

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(electronPkg.version),
    __MOBILE_VERSION__: JSON.stringify(mobilePkg.version),
    __BRANDING__: JSON.stringify(branding),
  },
  root: resolve(__dirname, 'web'),
  base: './',
  css: {
    postcss: { plugins: [tailwindcss({ config: resolve(__dirname, 'tailwind.config.js') }), autoprefixer()] },
  },
  build: {
    outDir: process.env.PROMA_WEB_OUT || resolve(__dirname, 'web-dist'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 8000,
  },
  resolve: {
    alias: [
      { find: /^electron$/, replacement: resolve(__dirname, 'src/electron-renderer-shim.ts') },
      { find: '@/types', replacement: resolve(electronDir, 'src/types') },
      { find: /^@\//, replacement: resolve(electronDir, 'src/renderer') + '/' },
    ],
  },
  server: { host: '127.0.0.1', port: 5174, fs: { allow: [resolve(__dirname, '../..')] } },
})
