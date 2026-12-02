#!/usr/bin/env node
/**
 * 补充布局检查（宿主渲染，非设备）：桌面无头 Chrome 以手机/平板视口加载移动端界面，连接宿主上运行的内核。
 * 结果仅用于布局对照，报告中标注「host-rendered」。设备证据以 device-run.sh 截图为准。
 * 用法：node host-layout.mjs <url> <token> <outDir>
 */
import { chromium } from '/workspace/tools/pw/node_modules/playwright-core/index.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
const [url = 'http://127.0.0.1:28900/', token = 'host-layout-token-0123456789abcdef', out = '/workspace/proma-android-shots/M3-host-rendered'] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] })
const report = []
for (const [name, w, h] of [['phone', 360, 800], ['tablet', 600, 960]]) {
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme, locale: 'zh-CN' })
    await ctx.addInitScript(([u, t]) => { window.PromaAndroid = { getConnection: () => JSON.stringify({ serverUrl: u, token: t }) } }, [url.replace(/\/$/, ''), token])
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.goto(url, { waitUntil: 'networkidle' }).catch(() => {})
    await page.waitForTimeout(4000)
    const tag = `${name}-${w}x${h}-${scheme}`
    await page.screenshot({ path: `${out}/${tag}-01-home.png` })
    // 引导流程：逐步点击（每步截图），直到进入主界面
    for (let step = 0; step < 8; step++) {
      const btn = page.getByRole('button', { name: /跳过|进入|下一步|完成|开始使用|继续|稍后/ }).first()
      if (!(await btn.count())) break
      const label = ((await btn.textContent()) || '').trim()
      await btn.click({ timeout: 3000 }).catch(() => {})
      await page.waitForTimeout(2000)
      await page.screenshot({ path: `${out}/${tag}-00-onboard-${step}-${label.replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 12)}.png` })
    }
    await page.screenshot({ path: `${out}/${tag}-01-main.png` })
    const overflowX = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    const buttons = await page.evaluate(() => [...document.querySelectorAll('nav button, [role=tab], [data-mobile-nav] button')].map((b) => (b.getAttribute('aria-label') || b.textContent || '').trim()).filter(Boolean).slice(0, 12))
    let i = 2
    for (const label of buttons.slice(0, 6)) {
      const loc = page.locator('nav button, [role=tab], [data-mobile-nav] button').filter({ hasText: label }).first()
      if (await loc.count()) { await loc.click({ timeout: 3000 }).catch(() => {}); await page.waitForTimeout(1500); await page.screenshot({ path: `${out}/${tag}-0${i++}-${label.replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 20)}.png` }) }
    }
    report.push({ tag, overflowX, navButtons: buttons, pageErrors: errors.slice(0, 5) })
    console.log(tag, 'overflowX=', overflowX, 'nav=', buttons.join('|'), 'errors=', errors.length)
    await ctx.close()
  }
}
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1))
await browser.close()
