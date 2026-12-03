#!/usr/bin/env node
/** 验证：记忆上下文写入 sendMessage；权限模式实际切换 */
import { chromium } from '/workspace/tools/pw/node_modules/playwright-core/index.mjs'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { connectProma } from './proma-ws.mjs'

const url = process.argv[2] || 'http://127.0.0.1:28900'
const token = process.argv[3] || 'host-layout-token-0123456789abcdef'
const ids = JSON.parse(readFileSync(process.argv[4] || '/tmp/host-seed.json', 'utf8'))
const out = process.argv[5] || '/workspace/proma-android-shots/mobile-ui-v5'
mkdirSync(out, { recursive: true })

const c = await connectProma(url, token, 'v5-verify')
if (!c) { console.error('连不上内核'); process.exit(2) }
await c.inv('settings:update', { themeMode: 'dark' })

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--font-render-hinting=none'] })
const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'zh-CN',
  userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36 PromaAndroid/0.19.58-android.5' })
await ctx.addInitScript(([u, t]) => {
  localStorage.setItem('proma-theme-mode', 'dark')
  window.__promaTestInsets = { top: 36, bottom: 24, left: 0, right: 0, ime: 0 }
  window.PromaAndroid = {
    getConnection: () => JSON.stringify({ serverUrl: u, token: t }),
    getInsets: () => JSON.stringify(window.__promaTestInsets),
    getInfo: () => JSON.stringify({ version: '0.19.58-android.5', promaVersion: '0.19.58', sdk: 34, device: 'Pixel', abi: 'arm64-v8a' }),
    setSystemBars: (bg, dark) => { window.__promaBars = { bg, dark } },
    haptic: () => {}, setVisible: () => {}, openExternal: () => {}, notify: () => {}, exitApp: () => {}, restartCore: () => {},
  }
}, [url, token])
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(String(e).slice(0, 240)))
await page.goto(url + '/', { waitUntil: 'networkidle' }).catch(() => {})
await page.waitForTimeout(4000)

const report = { errors }

// install sendMessage spy after app boots (electronAPI exists)
await page.evaluate(() => {
  const api = window.electronAPI
  if (!api?.sendMessage) { window.__spyFail = 'no sendMessage'; return }
  const orig = api.sendMessage.bind(api)
  api.sendMessage = async (input) => {
    window.__capturedSend = input
    return false
  }
  window.__sendOrig = orig
})

// Chat: open context, set to 10, send
report.chatOpen = await page.evaluate(async (id) => {
  const w = (ms) => new Promise((r) => setTimeout(r, ms))
  window.__promaOpenRoute('session:' + id)
  await w(1600)
  const btn = document.querySelector('[data-testid="pm-context"]')
  btn?.click()
  await w(500)
  const sl = document.querySelector('[data-testid="pm-context-sheet"] [role="slider"]')
  if (sl) {
    sl.focus()
    const cur = Number(sl.getAttribute('aria-valuenow') || 4)
    const target = 2
    const dir = target < cur ? 'ArrowLeft' : 'ArrowRight'
    for (let i = 0; i < Math.abs(target - cur); i++) {
      sl.dispatchEvent(new KeyboardEvent('keydown', { key: dir, bubbles: true }))
      await w(40)
    }
  }
  await w(300)
  return {
    visible: !!btn,
    title: document.querySelector('[data-testid="pm-context-sheet-title"]')?.textContent,
    value: window.__promaContextLength,
    data: btn?.getAttribute('data-value'),
  }
}, ids.conv)

// close sheet, type and send
report.send = await page.evaluate(async () => {
  const w = (ms) => new Promise((r) => setTimeout(r, ms))
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  window.__promaMobileBack?.()
  await w(300)
  const ta = document.querySelector('textarea, [contenteditable="true"]')
  if (!ta) return { noInput: true }
  if (ta.tagName === 'TEXTAREA') {
    const proto = window.HTMLTextAreaElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter?.call(ta, 'v5 上下文验证')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  } else {
    ta.focus()
    ta.textContent = 'v5 上下文验证'
    ta.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'v5 上下文验证' }))
  }
  await w(200)
  const send = document.querySelector('[data-testid="pm-send"], button[type="submit"], [aria-label="发送"], [aria-label="Send"]')
    || [...document.querySelectorAll('button')].find((b) => /发送|Submit|Send/.test(b.getAttribute('aria-label') || b.textContent || ''))
  send?.click()
  await w(800)
  const cap = window.__capturedSend
  return { clicked: !!send, contextLength: cap?.contextLength, hasCapture: !!cap, keys: cap ? Object.keys(cap) : [] }
})

// Agent: open permission sheet, pick 计划
report.agent = await page.evaluate(async (id) => {
  const w = (ms) => new Promise((r) => setTimeout(r, ms))
  for (let i = 0; i < 6; i++) { if (!window.__promaMobileBack?.()) break; await w(150) }
  window.__promaOpenRoute('session:' + id)
  await w(1800)
  const before = { mode: window.__promaPermissionMode, data: document.querySelector('[data-testid="pm-permission"]')?.getAttribute('data-mode'), chip: document.querySelector('[data-testid="pm-permission"]')?.textContent?.trim(), hasContextSlider: !!document.querySelector('[data-testid="pm-context"]') }
  document.querySelector('[data-testid="pm-permission"]')?.click()
  await w(500)
  const rows = [...document.querySelectorAll('[data-testid="pm-permission-sheet"] button')].map((b) => b.textContent?.trim())
  document.querySelector('[data-testid="pm-permission-plan"]')?.click()
  await w(800)
  const after = { mode: window.__promaPermissionMode, data: document.querySelector('[data-testid="pm-permission"]')?.getAttribute('data-mode'), chip: document.querySelector('[data-testid="pm-permission"]')?.textContent?.trim(), sheetClosed: !document.querySelector('[data-testid="pm-permission-sheet"]') }
  return { before, rows, after }
}, ids.session)

report.ok = report.chatOpen?.value === 10 && report.send?.contextLength === 10 && report.agent?.after?.mode === 'plan' && report.agent?.after?.data === 'plan'
console.log(JSON.stringify(report, null, 2))
writeFileSync(`${out}/verify.json`, JSON.stringify(report, null, 2))
await browser.close(); c.close()
process.exit(report.ok ? 0 : 1)
