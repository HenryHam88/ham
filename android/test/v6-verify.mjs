#!/usr/bin/env node
/**
 * v6 行为验证（宿主内核 + mock LLM :18080 + 本脚本内置 mock 生图服务 :18081）：
 * 联网开关持久化/状态、无搜索 Key 时 WebSearch 明确报错、Chat generate_image → 回复附带图片附件、
 * Agent generate_image → 工作目录图片 + 结果文本含路径、生图渠道测试。
 */
import http from 'node:http'
import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { connectProma } from './proma-ws.mjs'

const url = process.argv[2] || 'http://127.0.0.1:28900'
const token = process.argv[3] || 'host-layout-token-0123456789abcdef'
const ids = JSON.parse(readFileSync(process.argv[4] || '/tmp/host-seed.json', 'utf8'))
const out = process.argv[5] || '/tmp/v6-verify.json'
const PNG = readFileSync(new URL('../../apps/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png', import.meta.url))

let imageCalls = 0
const imgServer = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => { body += d })
  req.on('end', () => {
    imageCalls++
    const j = JSON.parse(body || '{}')
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }], prompt: j.prompt, sawMessages: !!j.messages }))
  })
}).listen(18081)

const results = {}
const check = (name, ok, detail) => { results[name] = { ok: !!ok, detail }; console.log(ok ? 'PASS' : 'FAIL', name, detail ? JSON.stringify(detail).slice(0, 300) : '') }
const c = await connectProma(url, token, 'v6-verify')
if (!c) { console.error('连不上内核'); process.exit(2) }

// 联网开关
await c.inv('web-services:set-toggle', { id: ids.conv, enabled: true })
check('web-toggle-persist', (await c.inv('web-services:get-toggle', ids.conv)).v === true)
const st = (await c.inv('web-services:status', { channelId: ids.channel, mode: 'chat', modelId: 'mock-gpt' })).v
check('web-status-no-provider', st && st.native === null && st.searchProvider === null && st.toolsUnsupported === false, st)
const st2 = (await c.inv('web-services:status', { channelId: ids.channel, mode: 'chat', modelId: 'deepseek-r1' })).v
check('web-status-tools-unsupported', st2?.toolsUnsupported === true, st2)

// 生图渠道
const saved = await c.inv('image-gen:save', { name: 'Mock 生图', provider: 'openai', baseUrl: 'http://127.0.0.1:18081/v1', model: 'mock-image', apiKey: 'sk-mock' })
const chId = saved.v?.[0]?.id
check('image-channel-saved-default', saved.ok && saved.v?.[0]?.isDefault, saved.v)
const t = (await c.inv('image-gen:test', chId)).v
check('image-channel-test', t?.ok === true, t)

async function chat(msg) {
  const from = c.events.length
  await c.inv('chat:send-message', { conversationId: ids.conv, userMessage: msg, messageHistory: [], channelId: ids.channel, modelId: 'mock-gpt' })
  await c.waitEv((e) => e.c === 'chat:stream:complete', 90000, from)
  const msgs = (await c.inv('chat:get-messages', ids.conv)).v
  return msgs[msgs.length - 1]
}
const m1 = await chat('[[tool:WebSearch|{"query":"Proma 安卓"}]]')
const wsAct = m1?.toolActivities?.find((a) => a.toolName === 'WebSearch' && a.type === 'result')
check('chat-websearch-no-key-explains', wsAct?.isError === true && /联网搜索/.test(wsAct?.result ?? ''), wsAct?.result)

const before = imageCalls
const m2 = await chat('[[tool:generate_image|{"prompt":"一只橘猫坐在窗台上，水彩风格"}]]')
check('chat-generate-image-attachment', (m2?.attachments?.length ?? 0) === 1 && m2.attachments[0].mediaType === 'image/png' && imageCalls === before + 1, { attachments: m2?.attachments, reply: m2?.content?.slice(0, 80) })

// Agent
const ws0 = (await c.inv('agent:list-workspaces')).v[0]
const from = c.events.length
await c.inv('agent:send-message', { sessionId: ids.session, userMessage: '[[tool:generate_image|{"prompt":"山间日出，扁平插画"}]]', channelId: ids.channel, modelId: 'mock-gpt', workspaceId: ws0.id, startedAt: Date.now() })
await c.waitEv((e) => e.c === 'agent:stream:complete', 120000, from)
const agentMsgs = JSON.stringify((await c.inv('agent:get-sdk-messages', ids.session)).v ?? [])
const path = agentMsgs.match(/文件：([^"\\、。]+\.png)/)?.[1]
check('agent-generate-image-file', !!path && existsSync(path), { path })

writeFileSync(out, JSON.stringify({ results, imagePath: path, convAttachment: m2?.attachments?.[0] }, null, 2))
imgServer.close()
const failed = Object.entries(results).filter(([, r]) => !r.ok)
console.log(failed.length ? `FAILED ${failed.length}` : 'ALL PASS')
process.exit(failed.length ? 1 : 0)
