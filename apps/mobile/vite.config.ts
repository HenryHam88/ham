import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve, join } from 'path'
import { cpSync, existsSync } from 'fs'
import { createRequire } from 'module'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'
import electronPkg from '../electron/package.json' with { type: 'json' }
import mobilePkg from './package.json' with { type: 'json' }
import branding from './branding/branding.json' with { type: 'json' }

const electronDir = resolve(__dirname, '../electron')

/** 界面内 PdfViewer（pdf.js）需要的字符映射表与标准字体：构建时复制到 <out>/pdfjs/，开发服务器直接从 node_modules 提供 */
function pdfjsAssets() {
  const pkgDir = resolve(createRequire(join(electronDir, 'package.json')).resolve('pdfjs-dist/package.json'), '..')
  let outDir = ''
  return {
    name: 'proma-pdfjs-assets',
    configResolved(c: { build: { outDir: string } }) { outDir = c.build.outDir },
    closeBundle() {
      for (const d of ['cmaps', 'standard_fonts']) {
        const from = join(pkgDir, d)
        if (existsSync(from)) cpSync(from, join(outDir, 'pdfjs', d), { recursive: true })
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), pdfjsAssets()],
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
    // 最低支持 Chromium 83 的系统 WebView（运行时 API 见 src/polyfills.ts）
    target: ['chrome83', 'safari14'],
  },
  resolve: {
    alias: [
      { find: /^electron$/, replacement: resolve(__dirname, 'src/electron-renderer-shim.ts') },
      // 移动端外壳：App.tsx 引入的 AppShell 换成按宽度切换的版本（内部再引用桌面原版 .tsx）
      { find: /^\.\/components\/app-shell\/AppShell$/, replacement: resolve(__dirname, 'src/shell/AppShellSwitch.tsx') },
      { find: /^\.\/components\/onboarding\/OnboardingView$/, replacement: resolve(__dirname, 'src/onboarding/OnboardingSwitch.tsx') },
      { find: '@/types', replacement: resolve(electronDir, 'src/types') },
      { find: /^@\//, replacement: resolve(electronDir, 'src/renderer') + '/' },
    ],
  },
  server: { host: '127.0.0.1', port: 5174, fs: { allow: [resolve(__dirname, '../..')] } },
})
