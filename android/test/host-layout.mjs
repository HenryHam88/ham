#!/usr/bin/env node
/**
 * 补充布局检查（**host-rendered，非设备**）：桌面无头 Chrome 以手机/平板视口加载移动端界面，连接宿主内核（先跑 host-seed.mjs）。
 * 用法：node host-layout.mjs <url> <token> <outDir> <ids.json>
 */
import { chromium } from '/workspace/tools/pw/node_modules/playwright-core/index.mjs'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { connectProma } from './proma-ws.mjs'
import { screens, probe } from './ui-screens.mjs'
const [url = 'http://127.0.0.1:28900', token = 'host-layout-token-0123456789abcdef', out = '/workspace/proma-android-shots/M3-host-rendered', idsFile = '/tmp/host-seed.json'] = process.argv.slice(2)
const ids = JSON.parse(readFileSync(idsFile, 'utf8'))
mkdirSync(out, { recursive: true })
const c = await connectProma(url, token, 'host-layout')
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] })
const report = []
for (const [name, w, h] of [['phone', 360, 800], ['tablet', 600, 960]]) {
  for (const scheme of ['light', 'dark']) {
    await c.inv('settings:update', { themeMode: scheme })
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme, locale: 'zh-CN' })
    await ctx.addInitScript(([u, t]) => { window.PromaAndroid = { getConnection: () => JSON.stringify({ serverUrl: u, token: t }) } }, [url, token])
    const page = await ctx.newPage(); const errors = []
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)))
    await page.goto(url + '/', { waitUntil: 'networkidle' }).catch(() => {})
    await page.waitForTimeout(3500)
    for (const [step, js] of screens(ids)) {
      await page.evaluate(js).catch((e) => errors.push(step + ': ' + e))
      await page.waitForTimeout(2200)
      const tag = `${name}-${w}x${h}-${scheme}-${step}`
      await page.screenshot({ path: `${out}/${tag}.png` })
      const p = await page.evaluate(probe)
      report.push({ tag, ...p }); console.log(tag, JSON.stringify(p))
    }
    report.push({ tag: `${name}-${scheme}-errors`, errors })
    if (errors.length) console.log('errors', errors)
    await ctx.close()
  }
}
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1))
await browser.close(); c.close(); process.exit(0)
