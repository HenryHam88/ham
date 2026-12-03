#!/usr/bin/env node
/**
 * 生成手机版新手引导配图（宿主渲染的真实手机界面）：每步截图 + 高亮区域（归一化坐标）→ webp + manifest。
 * 先运行 seed.mjs（干净数据目录的宿主内核 :28901），把其输出写到 /tmp/onboarding-ids.json。
 * 输出：apps/mobile/src/onboarding/assets/<step>-<dark|light>.webp 与 shots.json
 */
import { chromium } from '/workspace/tools/pw/node_modules/playwright-core/index.mjs'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { connectProma } from '../test/proma-ws.mjs'

const url = 'http://127.0.0.1:28901', token = 'onboarding-shots-token-0123456789ab'
const ids = JSON.parse(readFileSync('/tmp/onboarding-ids.json', 'utf8'))
const outDir = new URL('../../apps/mobile/src/onboarding/assets/', import.meta.url).pathname
const rawDir = '/workspace/proma-android-shots/mobile-ui-v4/onboarding-raw'
mkdirSync(outDir, { recursive: true }); mkdirSync(rawDir, { recursive: true })
const W = 393, H = 852, DPR = 2, BAR = 30

const w = 'const w = (ms) => new Promise((r) => setTimeout(r, ms));'
const backAll = `for (let i = 0; i < 6; i++) { if (!window.__promaMobileBack?.()) break; await w(250) }`
const nav = (k) => `document.querySelector('[data-testid="pm-nav-${k}"]')?.click()`
// 页面内工具：按文字找元素、求并集矩形
const helpers = `
  window.__byText = (t, sel = '*') => [...document.querySelectorAll(sel)].filter((e) => e.offsetParent !== null && e.textContent.trim() === t).pop();
  window.__has = (t, sel = '*') => [...document.querySelectorAll(sel)].filter((e) => e.offsetParent !== null && e.textContent.includes(t)).pop();
  window.__rect = (els, pad = 6) => { const rs = els.filter(Boolean).map((e) => e.getBoundingClientRect()); if (!rs.length) return null; const x = Math.min(...rs.map((r) => r.left)) - pad, y = Math.min(...rs.map((r) => r.top)) - pad, r = Math.max(...rs.map((r) => r.right)) + pad, b = Math.max(...rs.map((r) => r.bottom)) + pad; return { x: Math.max(0, x), y: Math.max(0, y), w: Math.min(innerWidth, r) - Math.max(0, x), h: Math.min(innerHeight, b) - Math.max(0, y) } };`

/** [步骤, 进入界面的 JS, 计算高亮矩形的 JS] */
const openDrawer = `window.__promaDrawer?.open?.() || document.querySelector('[data-testid="pm-menu"]')?.click()`
const steps = [
  ['guide', `(async () => { ${w} ${backAll}; window.__promaOpenRoute('session:${ids.conv}'); await w(1200); return true })()`,
    `__rect([document.querySelector('[data-testid="pm-menu"]'), document.querySelector('.pm-topbar')])`],
  ['project', `(async () => { ${w} ${backAll}; ${openDrawer}; await w(700); return true })()`,
    `__rect([document.querySelector('[data-testid="pm-drawer"]'), document.querySelector('[data-testid="pm-menu"]')])`],
  ['files', `(async () => { ${w} ${backAll}; window.__promaOpenRoute('session:${ids.rag}'); await w(2200); document.querySelector('[data-testid="pm-more"]')?.click(); await w(600); document.querySelector('[data-testid="pm-action-panel"]')?.click(); await w(1800); return true })()`,
    `__rect([__byText('文件'), __byText('改动'), __has('RAG 调研报告')])`],
  ['subagent', `(async () => { ${w} ${backAll}; window.__promaOpenRoute('session:${ids.sub}'); await w(2500); return true })()`,
    `__rect([__has('好的，我会启动 3 个子会话', 'p')?.parentElement ?? __has('好的，我会启动')])`],
  ['automation', `(async () => { ${w} ${backAll}; ${openDrawer}; await w(600); [...document.querySelectorAll('[data-testid="pm-drawer"] button')].find((x) => x.getAttribute('aria-label') === '定时任务')?.click(); await w(1200); return true })()`,
    `__rect([__has('每日新闻简报', 'div'), __has('每周学习复盘', 'div')].map((e) => e?.closest('[class*=rounded]') ?? e))`],
  ['memory', `(async () => { ${w} ${backAll}; ${openDrawer}; await w(600); [...document.querySelectorAll('[data-testid="pm-drawer"] button')].find((x) => x.getAttribute('aria-label') === 'MCP/Skills')?.click(); await w(1200); return true })()`,
    `__rect([__has('Agent 技能'), [...document.querySelectorAll('[role=tab],button')].find((x) => x.textContent.trim().startsWith('Skills')), [...document.querySelectorAll('[role=tab],button')].find((x) => x.textContent.trim().startsWith('记忆'))])`],
  ['tools', `(async () => { ${w} ${backAll}; window.__promaOpenRoute('session:${ids.tools}'); await w(2200); document.querySelector('[data-testid="pm-more"]')?.click(); await w(900); return true })()`,
    `__rect([document.querySelector('[data-testid="pm-action-new"]'), document.querySelector('[data-testid="pm-action-panel"]'), document.querySelector('[data-testid="pm-action-faq"]')])`],
]


const c = await connectProma(url, token, 'onboarding-capture')
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] })
const manifest = {}
for (const scheme of ['dark', 'light']) {
  await c.inv('settings:update', { themeMode: scheme })
  const ctx = await browser.newContext({ viewport: { width: W, height: H - BAR }, deviceScaleFactor: DPR, isMobile: true, hasTouch: true, colorScheme: scheme, locale: 'zh-CN' })
  await ctx.addInitScript(([u, t, s]) => {
    localStorage.setItem('proma-theme-mode', s)
    window.PromaAndroid = { getConnection: () => JSON.stringify({ serverUrl: u, token: t }), getInsets: () => '{"top":0,"bottom":0,"imeVisible":false}', getInfo: () => '{"version":"0.19.58-android.4"}', setSystemBars: () => {}, haptic: () => {}, setVisible: () => {}, openExternal: () => {} }
  }, [url, token, scheme])
  const page = await ctx.newPage()
  await page.goto(url + '/', { waitUntil: 'networkidle' }).catch(() => {})
  await page.waitForTimeout(4000)
  await page.evaluate(helpers)
  for (const [step, enter, hl] of steps) {
    await page.evaluate(enter)
    await page.waitForTimeout(800)
    await page.evaluate(helpers)
    const rect = await page.evaluate(hl).catch(() => null)
    const raw = `${rawDir}/${step}-${scheme}.png`
    await page.screenshot({ path: raw })
    // 合成状态栏（时间 / 挖孔 / 电量），模拟真实手机截图
    const bg = scheme === 'dark' ? '#1a1a1a' : '#ffffff', fg = scheme === 'dark' ? 'white' : 'black'
    const out = `${outDir}${step}-${scheme}.webp`
    execFileSync('python3', ['-c', `
from PIL import Image, ImageDraw, ImageFont
im = Image.open('${raw}').convert('RGB'); s = ${DPR}; bar = ${BAR} * s
c = Image.new('RGB', (im.width, im.height + bar), '${bg}'); c.paste(im, (0, bar)); d = ImageDraw.Draw(c)
try: f = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 13 * s)
except Exception: f = None
d.text((20 * s, 8 * s), '9:41', fill='${fg}', font=f)
cx = c.width // 2; d.ellipse((cx - 6 * s, 9 * s, cx + 6 * s, 21 * s), fill='black')
d.rounded_rectangle((c.width - 46 * s, 10 * s, c.width - 22 * s, 21 * s), radius=3 * s, outline='${fg}', width=s)
d.rectangle((c.width - 44 * s, 12 * s, c.width - 30 * s, 19 * s), fill='${fg}')
c = c.resize((c.width * 3 // 4, c.height * 3 // 4), Image.LANCZOS)
c.save('${out}', 'WEBP', quality=80, method=6)
`])
    const fullH = H
    manifest[step] = manifest[step] ?? {}
    manifest[step][scheme] = rect ? { x: +(rect.x / W).toFixed(4), y: +((rect.y + BAR) / fullH).toFixed(4), w: +(rect.w / W).toFixed(4), h: +(rect.h / fullH).toFixed(4) } : null
    console.log(step, scheme, JSON.stringify(manifest[step][scheme]))
  }
  await ctx.close()
}
writeFileSync(`${outDir}shots.json`, JSON.stringify({ width: W, height: H, highlights: manifest }, null, 1))
await c.inv('settings:update', { themeMode: 'dark' })
await browser.close(); c.close(); process.exit(0)
