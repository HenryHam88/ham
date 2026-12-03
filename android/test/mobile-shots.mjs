#!/usr/bin/env node
/**
 * 手机视口截图（**宿主渲染，非设备**）：无头 Chrome 以手机视口加载移动端界面，连接宿主内核（先跑 host-seed.mjs）。
 * 模拟安卓宿主注入的系统栏/挖孔安全区（window.PromaAndroid.getInsets）并在截图上画出假状态栏与手势条，便于检查遮挡。
 *
 * 用法：node mobile-shots.mjs [--out DIR] [--w 393] [--h 873] [--dpr 2.75] [--top 36] [--bottom 24]
 *        [--scheme dark|light] [--scenes mobile-scenes.mjs] [--only 名1,名2] [--fake-bars 1]
 */
import { chromium } from '/workspace/tools/pw/node_modules/playwright-core/index.mjs'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { resolve, dirname } from 'node:path'
import { connectProma } from './proma-ws.mjs'

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => { if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1]]); return acc }, []))
const url = args.url || 'http://127.0.0.1:28900'
const token = args.token || 'host-layout-token-0123456789abcdef'
const out = args.out || '/workspace/proma-android-shots/mobile-ui-v2'
const W = Number(args.w || 393), H = Number(args.h || 873), DPR = Number(args.dpr || 2.75)
const insets = { top: Number(args.top ?? 36), bottom: Number(args.bottom ?? 24), left: 0, right: 0, ime: 0 }
const scheme = args.scheme || 'dark'
const fakeBars = (args['fake-bars'] ?? '1') !== '0'
const ids = JSON.parse(readFileSync(args.ids || '/tmp/host-seed.json', 'utf8'))
const scenesPath = resolve(dirname(new URL(import.meta.url).pathname), args.scenes || 'mobile-scenes.mjs')
const { scenes } = await import(pathToFileURL(scenesPath).href)
const only = args.only ? new Set(args.only.split(',')) : null
mkdirSync(out, { recursive: true })

const c = await connectProma(url, token, 'mobile-shots')
if (!c) { console.error('连不上宿主内核'); process.exit(2) }
await c.inv('settings:update', { themeMode: scheme })
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--font-render-hinting=none'] })
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DPR, isMobile: true, hasTouch: true, colorScheme: scheme, locale: 'zh-CN',
  userAgent: 'Mozilla/5.0 (Linux; Android 14; 23127PN0CC Build/UKQ1; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 PromaAndroid/0.19.58-android.2' })
await ctx.addInitScript(([u, t, ins, s]) => {
  localStorage.setItem('proma-theme-mode', s)
  window.__promaTestInsets = ins
  window.PromaAndroid = {
    getConnection: () => JSON.stringify({ serverUrl: u, token: t }),
    getInsets: () => JSON.stringify(window.__promaTestInsets),
    getInfo: () => JSON.stringify({ version: '0.19.58-android.2', promaVersion: '0.19.58', sdk: 34, device: 'Xiaomi 23127PN0CC', abi: 'arm64-v8a' }),
    setSystemBars: (bg, dark) => { window.__promaBars = { bg, dark } },
    haptic: () => {}, setVisible: () => {}, openExternal: (x) => { window.__promaOpened = x }, notify: () => {}, exitApp: () => {}, restartCore: () => {},
  }
}, [url, token, insets, scheme])
const page = await ctx.newPage(); const errors = []
page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)))
await page.goto(url + '/', { waitUntil: 'networkidle' }).catch(() => {})
await page.waitForTimeout(4000)

const drawBars = `(() => { if (!${fakeBars}) return; document.getElementById('__fakebars')?.remove(); const t = ${insets.top}, b = ${insets.bottom}; const d = document.createElement('div'); d.id='__fakebars'; d.style.cssText='position:fixed;inset:0;pointer-events:none;z-index:2147483647'; const dark = document.documentElement.classList.contains('dark'); const fg = dark ? '#fff' : '#111';
  const bg = (window.__promaBars && window.__promaBars.bg) || getComputedStyle(document.querySelector('.pm-mobile-shell') || document.body).backgroundColor || (dark ? '#1a1a1a' : '#faf9f7');
  d.innerHTML = '<div style="position:absolute;left:0;right:0;top:0;height:'+t+'px;display:flex;align-items:center;justify-content:space-between;padding:0 18px;font:600 13px system-ui;color:'+fg+';background:'+bg+'"><span>9:41</span><span style="width:12px;height:12px;border-radius:50%;background:#000;box-shadow:0 0 0 2px #333"></span><span>5G ▮▮▮ 80%</span></div>' + '<div style="position:absolute;left:0;right:0;bottom:0;height:'+b+'px;background:'+bg+';display:flex;align-items:center;justify-content:center"><span style="width:120px;height:4px;border-radius:2px;background:'+fg+';opacity:.7"></span></div>';
  document.body.appendChild(d) })()`
const report = []
for (const [name, js, wait = 1800] of scenes(ids)) {
  if (only && !only.has(name)) continue
  let result = null
  try { await page.evaluate(`document.getElementById('__fakebars')?.remove()`); result = await page.evaluate(js) } catch (e) { errors.push(name + ': ' + e) }
  await page.waitForTimeout(wait)
  await page.evaluate(drawBars)
  const file = `${out}/${name}.png`
  await page.screenshot({ path: file })
  const p = await page.evaluate(`(() => { const w = innerWidth; const off = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.right > w + 2 || r.left < -2) && getComputedStyle(e).position !== 'fixed' && e.closest('[data-allow-overflow]') == null }).slice(0, 6).map((e) => (e.tagName + '.' + String(e.className).slice(0, 50))); const small = [...document.querySelectorAll('button, [role=button], [role=switch], [role=tab]')].filter((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0 && cs.visibility !== 'hidden' && (r.width < 30 || r.height < 30) }).length; return { overflowX: document.documentElement.scrollWidth > w + 1, offscreen: off, smallTargets: small, bars: window.__promaBars || null } })()`)
  report.push({ name, result, ...p }); console.log(name, JSON.stringify({ result, ...p }).slice(0, 600))
  const p = await page.evaluate(`(() => { const w = innerWidth; const off = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.right > w + 2 || r.left < -2) && getComputedStyle(e).position !== 'fixed' && e.closest('[data-allow-overflow]') == null }).slice(0, 6).map((e) => (e.tagName + '.' + String(e.className).slice(0, 50))); const small = [...document.querySelectorAll('button, [role=button], [role=switch], [role=tab]')].filter((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0 && cs.visibility !== 'hidden' && (r.width < 30 || r.height < 30) }); return { overflowX: document.documentElement.scrollWidth > w + 1, offscreen: off, smallTargets: small.length, smallList: small.slice(0, 5).map((e) => { const r = e.getBoundingClientRect(); return (e.getAttribute('aria-label') || e.textContent.trim().slice(0, 20) || e.tagName + '.' + String(e.className).slice(0, 60) + '>' + (e.firstElementChild?.getAttribute('class') || '').slice(0, 30)) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) }), bars: window.__promaBars || null } })()`)
  report.push({ name, ...p }); console.log(name, JSON.stringify(p))
}
report.push({ errors })
if (errors.length) console.log('errors', errors)
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1))
await browser.close(); c.close(); process.exit(0)
