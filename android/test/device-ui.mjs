#!/usr/bin/env node
/**
 * 设备端主界面截图（**设备上 WebView 真实渲染**，经 CDP 抓取）：
 * 预置数据（跳过引导、mock 渠道、Chat 一轮流式回复、Agent 带工具卡片）→ 重新加载界面 → 按 ui-screens 序列截图。
 * 用法：node device-ui.mjs [outDir] [themes=light,dark]
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { connectProma } from './proma-ws.mjs'
import { cdpPage } from './device-cdp.mjs'
import { screens, probe } from './ui-screens.mjs'
const ADB = '/workspace/tools/android-sdk/platform-tools/adb'
const [out = '/workspace/proma-android-shots/device-ui', themes = 'light,dark'] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const prefs = execFileSync(ADB, ['shell', 'run-as ai.proma.android cat shared_prefs/proma-core.xml'], { encoding: 'utf8' })
const port = Number(prefs.match(/name="port" value="(\d+)"/)[1]); const token = prefs.match(/name="token">([^<]+)</)[1]
execFileSync(ADB, ['forward', 'tcp:28787', `tcp:${port}`])
const c = await connectProma('http://127.0.0.1:28787', token, 'device-ui')
const log = (k, v) => console.log(new Date().toTimeString().slice(0, 8), k, v)
await c.inv('settings:update', { onboardingCompleted: true, onboardingVersion: 2 })
let ch = (await c.inv('channel:list')).v?.find((x) => x.name === 'Mock OpenAI')
if (!ch) ch = (await c.inv('channel:create', { name: 'Mock OpenAI', provider: 'openai', baseUrl: 'http://10.0.2.2:18080/v1', apiKey: 'sk-mock-key-123', models: [{ id: 'mock-gpt', name: 'Mock GPT', enabled: true }], enabled: true })).v
const ws0 = (await c.inv('agent:list-workspaces')).v[0]
const conv = (await c.inv('chat:create-conversation', '安卓端 Chat 演示', 'mock-gpt', ch.id)).v
let from = c.events.length
await c.inv('chat:send-message', { conversationId: conv.id, userMessage: '你好！请用一句话介绍 Proma 安卓版。', messageHistory: [], channelId: ch.id, modelId: 'mock-gpt' })
await c.waitEv((e) => e.c === 'chat:stream:complete' && e.a?.[0]?.conversationId === conv.id, 180000, from)
log('chat chunks', c.events.slice(from).filter((e) => e.c === 'chat:stream:chunk').length)
const sess = (await c.inv('agent:create-session', '安卓端 Agent 演示', ch.id, ws0.id)).v
for (const msg of ['[[bash:echo "Proma on Android: $(uname -m)"; git --version; ls ~ | head -5]]', '[[write:notes/安卓.md|# Proma 安卓版\n\n- 终端、Agent、文件都在手机本地运行]]']) {
  from = c.events.length
  await c.inv('agent:send-message', { sessionId: sess.id, userMessage: msg, channelId: ch.id, modelId: 'mock-gpt', workspaceId: ws0.id, startedAt: Date.now() })
  const d = await c.waitEv((e) => (e.c === 'agent:stream:complete' || e.c === 'agent:stream:error') && JSON.stringify(e.a).includes(sess.id), 400000, from)
  log('agent', d?.c)
}
const ids = { conv: conv.id, session: sess.id }
writeFileSync(`${out}/ids.json`, JSON.stringify(ids))
const report = []
for (const theme of themes.split(',')) {
  await c.inv('settings:update', { themeMode: theme })
  const p = await cdpPage()
  await p.send('Page.reload', { ignoreCache: false })
  await sleep(90000)
  for (const [step, js] of screens(ids)) {
    await p.evaluate(js); await sleep(12000)
    const tag = `${theme}-${step}`
    await p.screenshot(`${out}/${tag}.png`)
    const info = await p.evaluate(probe)
    report.push({ tag, ...info }); log(tag, JSON.stringify(info).slice(0, 160))
  }
  p.close()
}
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1))
c.close(); process.exit(0)
