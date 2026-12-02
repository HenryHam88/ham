// 探索脚本：登录并截图（PW_PATH 指向 playwright-core 安装目录）
const { chromium } = require(process.env.PW_PATH || 'playwright-core')
const BASE = process.env.BASE || 'http://127.0.0.1:8787'
const TOKEN = process.env.TOKEN || 'test-token-1234567890'
const OUT = process.env.OUT || '/workspace/proma-mobile-release/screenshots'
;(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] })
  const mode = process.env.MODE || 'mobile'
  const ctx = await browser.newContext(mode === 'mobile' ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN' } : { viewport: { width: 1400, height: 900 }, locale: 'zh-CN' })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 300)) })
  await page.goto(BASE)
  await page.waitForSelector('.pm-setup')
  await page.screenshot({ path: `${OUT}/${mode}-01-setup.png` })
  await page.fill('input[type=password]', TOKEN)
  await page.click('.pm-setup .pm-btn.primary')
  await page.waitForTimeout(6000)
  await page.screenshot({ path: `${OUT}/${mode}-02-home.png` })
  console.log(errors.slice(0, 30).join('\n'))
  await browser.close()
})()
