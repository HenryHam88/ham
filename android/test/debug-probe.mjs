// 调试探针：dump 终端事件与 Agent bash 事件（结果写 /workspace/proma-android-logs/probe-*.json）
import { execFileSync } from 'node:child_process'
import { writeFileSync, readFileSync } from 'node:fs'
import WebSocket from '/workspace/proma-android/node_modules/ws/index.js'
const ADB = '/workspace/tools/android-sdk/platform-tools/adb'
const prefs = execFileSync(ADB, ['shell', 'run-as ai.proma.android cat shared_prefs/proma-core.xml'], { encoding: 'utf8' })
const port = Number(prefs.match(/name="port" value="(\d+)"/)[1]); const token = prefs.match(/name="token">([^<]+)</)[1]
execFileSync(ADB, ['forward', 'tcp:28787', `tcp:${port}`])
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ws = new WebSocket('ws://127.0.0.1:28787/api/ws'); const events = []; const pending = new Map(); let n = 0
await new Promise((res) => { ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', token, clientId: 'probe', protocol: 1, device: { platform: 'verify' } }))); ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'welcome') res(); else if (m.t === 'res') { pending.get(m.i)?.(m) } else if (m.t === 'ev') { events.push({ at: Date.now(), ...m }); const p = m.a?.[0]; if (m.c === 'terminal:output' && p?.sequence) ws.send(JSON.stringify({ t: 'send', c: 'terminal:ack-output', a: [{ terminalId: p.terminalId, sequence: p.sequence }] })) } else events.push({ raw: m }) }) })
const inv = (c, ...a) => new Promise((res) => { const i = ++n; pending.set(i, res); ws.send(JSON.stringify({ t: 'inv', i, c, a })) })
const mode = process.argv[2]
if (mode === 'term') {
  const ws0 = (await inv('agent:list-workspaces')).v[0]; const s = await inv('agent:create-session', 'probe', undefined, ws0.id)
  const t0 = Date.now(); const cr = await inv('terminal:create', { terminalId: 'p-t1', sessionId: s.v.id, cols: 100, rows: 30 }); console.log('create', Date.now() - t0, 'ms', JSON.stringify(cr).slice(0, 300))
  await sleep(5000); await inv('terminal:input', { terminalId: 'p-t1', data: 'echo PROBE_$((40+2))\r' }); await sleep(40000)
  const snap = await inv('terminal:snapshot', 'p-t1'); console.log('snapshot', JSON.stringify(snap).slice(0, 600))
}
if (mode === 'agent') {
  const ch = JSON.parse(readFileSync('/tmp/verify-channel.json', 'utf8')); const ws0 = (await inv('agent:list-workspaces')).v[0]
  const s = await inv('agent:create-session', 'probe-agent', ch.id, ws0.id)
  await inv('agent:send-message', { sessionId: s.v.id, userMessage: '[[bash:echo AGENT_$((6*7))]]', channelId: ch.id, modelId: 'mock-gpt', workspaceId: ws0.id, startedAt: Date.now() })
  for (let i = 0; i < 400 && !events.some((e) => e.c === 'agent:stream:complete'); i++) await sleep(1000)
  const sdk = await inv('agent:get-sdk-messages', s.v.id); writeFileSync('/workspace/proma-android-logs/probe-agent-sdk.json', JSON.stringify(sdk, null, 1))
}
writeFileSync(`/workspace/proma-android-logs/probe-${mode}.json`, JSON.stringify(events, null, 1))
console.log('events', events.length, [...new Set(events.map((e) => e.c))].join(','))
process.exit(0)
