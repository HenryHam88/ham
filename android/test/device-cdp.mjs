#!/usr/bin/env node
/**
 * 设备端界面截图（WebView 在设备上渲染，经 WebView 远程调试 CDP 抓取，不受系统 ANR 对话框遮挡）。
 * 用法：node device-cdp.mjs <outDir> <name> [截图前执行的 JS 表达式] [等待毫秒]
 * 也可 import { cdpPage } 复用。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import WebSocket from '/workspace/proma-android/node_modules/ws/index.js'
const ADB = '/workspace/tools/android-sdk/platform-tools/adb'

export async function cdpPage() {
  const sock = execFileSync(ADB, ['shell', 'cat /proc/net/unix'], { encoding: 'utf8' }).match(/webview_devtools_remote_\d+/g)?.pop()
  if (!sock) throw new Error('未找到 WebView 调试套接字')
  execFileSync(ADB, ['forward', 'tcp:9333', `localabstract:${sock}`])
  const list = await (await fetch('http://127.0.0.1:9333/json')).json()
  const target = list.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1'))
  if (!target) throw new Error('未找到主界面页面')
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 512 * 1024 * 1024 })
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j) })
  let id = 0; const pend = new Map()
  ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id) } })
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
  const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); return r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description ?? r.error }
  const screenshot = async (file) => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(file, Buffer.from(r.result.data, 'base64')) }
  return { send, evaluate, screenshot, close: () => ws.close(), target }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [out = '/workspace/proma-android-shots/device-ui', name = 'ui', expr, wait = '4000'] = process.argv.slice(2)
  mkdirSync(out, { recursive: true })
  const p = await cdpPage()
  if (expr) { console.log('eval:', JSON.stringify(await p.evaluate(expr)).slice(0, 500)); await new Promise((r) => setTimeout(r, Number(wait))) }
  const info = await p.evaluate(`(() => ({ url: location.href, title: document.title, w: innerWidth, h: innerHeight, dpr: devicePixelRatio, dark: document.documentElement.classList.contains('dark'), overflowX: document.documentElement.scrollWidth > innerWidth + 1, text: document.body.innerText.slice(0, 300) }))()`)
  console.log(JSON.stringify(info))
  await p.screenshot(`${out}/${name}.png`)
  writeFileSync(`${out}/${name}.json`, JSON.stringify(info, null, 1))
  console.log('saved', `${out}/${name}.png`)
  p.close(); process.exit(0)
}
