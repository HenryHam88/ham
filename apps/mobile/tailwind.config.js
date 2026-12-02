// 复用桌面版 Tailwind 配置，只把 content 改为绝对路径（Vite root 在 apps/mobile/web）
import base from '../electron/tailwind.config.js'
import { fileURLToPath } from 'node:url'
import { resolve, dirname } from 'node:path'
const here = dirname(fileURLToPath(import.meta.url))
export default {
  ...base,
  content: [resolve(here, '../electron/src/renderer/**/*.{js,ts,jsx,tsx}'), resolve(here, 'src/**/*.{ts,tsx}')],
}
