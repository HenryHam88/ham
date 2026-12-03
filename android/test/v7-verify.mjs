#!/usr/bin/env node
/**
 * v7 行为验证（宿主内核 + mock LLM + 本脚本内置 mock 生图/模型列表服务 :18088）：
 * 生图配置（自定义 OpenAI 兼容）保存 / 拉取模型 / 测试连接 / 默认模型；generate_image 默认模型、指定模型、停用模型被拒；
 * Agent generate_image 写出文件；文档预览（真实样例文件经 file:doc-to-html / file:office-to-html）；PDF 文件地址可读。
 */
import http from 'node:http'
import { readFileSync, existsSync, writeFileSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { connectProma } from './proma-ws.mjs'

const [url = 'http://127.0.0.1:28907', token = 'host-layout-token-0123456789abcdef', idsFile = '/tmp/v7-seed.json', out = '/tmp/v7-verify.json'] = process.argv.slice(2)
const ids = JSON.parse(readFileSync(idsFile, 'utf8'))
const PNG = readFileSync(new URL('../../apps/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png', import.meta.url))
const FIX = new URL('../../apps/electron/src/main/lib/__fixtures__/docs/', import.meta.url).pathname

const imageModelsSeen = []
const imgServer = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => { body += d })
  req.on('end', () => {
    if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }, { id: 'mock-image' }, { id: 'flux-mock' }, { id: 'text-embedding-3' }] }))
      return
    }
    const j = JSON.parse(body || '{}')
    imageModelsSeen.push(j.model)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }))
  })
}).listen(18088)

if (process.env.V7_SERVE_ONLY === '1') { console.log('mock image server :18088'); await new Promise(() => {}) }
const results = {}
const check = (name, ok, detail) => { results[name] = { ok: !!ok, detail }; console.log(ok ? 'PASS' : 'FAIL', name, detail ? JSON.stringify(detail).slice(0, 300) : '') }
const c = await connectProma(url, token, 'v7-verify')
if (!c) { console.error('连不上内核'); process.exit(2) }
const BASE = 'http://127.0.0.1:18088/v1'

// 生图配置（先清掉上次运行留下的配置，脚本可重复跑）
for (const ch of (await c.inv('image-gen:list')).v?.channels ?? []) await c.inv('image-gen:delete', ch.id)
const fetched = (await c.inv('image-gen:fetch-models', { provider: 'custom', baseUrl: BASE, apiKey: 'sk-mock' })).v
check('fetch-models-unsaved-draft', fetched?.success && fetched.models[0]?.isImage && fetched.models.map((m) => m.id).slice(0, 2).sort().join() === 'flux-mock,mock-image', fetched)
const saved = await c.inv('image-gen:save', { name: 'Mock 生图', provider: 'custom', baseUrl: BASE, apiKey: 'sk-mock', enabled: true, models: [{ id: 'mock-image', enabled: true, source: 'fetched' }, { id: 'flux-mock', enabled: false, source: 'fetched' }] })
const chId = saved.v?.channels?.[0]?.id
check('save-sets-default-model', saved.ok && saved.v.effectiveDefault?.modelId === 'mock-image' && saved.v.channels[0].hasKey, saved.v?.effectiveDefault)
const refetch = (await c.inv('image-gen:fetch-models', { channelId: chId, provider: 'custom', baseUrl: BASE })).v
check('fetch-models-uses-saved-key', refetch?.success === true, refetch?.message)
const t = (await c.inv('image-gen:test', { channelId: chId, provider: 'custom', baseUrl: BASE, modelId: 'mock-image' })).v
check('test-connection', t?.ok === true && typeof t.ms === 'number', t)
const tBad = (await c.inv('image-gen:test', { channelId: chId, provider: 'custom', baseUrl: 'http://127.0.0.1:1/v1', modelId: 'mock-image' })).v
check('test-connection-error-is-exact', tBad?.ok === false && !!tBad.error, tBad)

async function chat(msg) {
  const from = c.events.length
  await c.inv('chat:send-message', { conversationId: ids.conv, userMessage: msg, messageHistory: [], channelId: ids.channel, modelId: 'mock-gpt' })
  await c.waitEv((e) => e.c === 'chat:stream:complete', 90000, from)
  const msgs = (await c.inv('chat:get-messages', ids.conv)).v
  return msgs[msgs.length - 1]
}
let n = imageModelsSeen.length
const m1 = await chat('[[tool:generate_image|{"prompt":"一只橘猫"}]]')
check('chat-default-model', (m1?.attachments?.length ?? 0) === 1 && imageModelsSeen[n] === 'mock-image', { model: imageModelsSeen[n], att: m1?.attachments?.length })
n = imageModelsSeen.length
const m2 = await chat('[[tool:generate_image|{"prompt":"山水","model":"flux-mock"}]]')
const act2 = m2?.toolActivities?.find((a) => a.toolName === 'generate_image' && a.type === 'result')
check('chat-disabled-model-refused', imageModelsSeen.length === n && /flux-mock/.test(act2?.result ?? m2?.content ?? ''), act2?.result ?? m2?.content)
await c.inv('image-gen:save', { id: chId, name: 'Mock 生图', provider: 'custom', baseUrl: BASE, enabled: true, models: [{ id: 'mock-image', enabled: true }, { id: 'flux-mock', enabled: true }] })
n = imageModelsSeen.length
const m3 = await chat('[[tool:generate_image|{"prompt":"山水","model":"flux-mock"}]]')
check('chat-explicit-model', imageModelsSeen[n] === 'flux-mock' && (m3?.attachments?.length ?? 0) === 1, { model: imageModelsSeen[n] })
await c.inv('image-gen:save', { id: chId, name: 'Mock 生图', provider: 'custom', baseUrl: BASE, enabled: false, models: [{ id: 'mock-image', enabled: true }, { id: 'flux-mock', enabled: true }] })
n = imageModelsSeen.length
const m4 = await chat('[[tool:generate_image|{"prompt":"x"}]]')
check('config-disabled-never-used', imageModelsSeen.length === n, m4?.content?.slice(0, 120))
await c.inv('image-gen:save', { id: chId, name: 'Mock 生图', provider: 'custom', baseUrl: BASE, enabled: true, models: [{ id: 'mock-image', enabled: true }, { id: 'flux-mock', enabled: true }] })
await c.inv('image-gen:set-default', chId, 'mock-image')

// Agent（同时为 scene 04 复现「工具结果 + 助手文字提到文件名」）
const ws0 = (await c.inv('agent:list-workspaces')).v[0]
let from = c.events.length
await c.inv('agent:send-message', { sessionId: ids.session, userMessage: '[[tool:generate_image|{"prompt":"东方美女图"}]]', channelId: ids.channel, modelId: 'mock-gpt', workspaceId: ws0.id, startedAt: Date.now() })
await c.waitEv((e) => e.c === 'agent:stream:complete', 120000, from)
const agentMsgs = JSON.stringify((await c.inv('agent:get-sdk-messages', ids.session)).v ?? [])
const path = agentMsgs.match(/文件：([^"\\、。]+\.png)/)?.[1]
check('agent-generate-image-file', !!path && existsSync(path), { path, textMentionsFile: path ? agentMsgs.includes(`工具完成`) : false })

// 文档：复制真实样例到会话工作目录（与手机上「Agent 生成文件 → 点文件芯片 → 预览」同一授权路径）
const cwd = dirname(dirname(path))
const docDir = join(cwd, 'docs'); mkdirSync(docDir, { recursive: true })
for (const f of readdirSync(FIX)) copyFileSync(join(FIX, f), join(docDir, f))
copyFileSync(join(FIX, 'sample.pdf'), join(cwd, '数学分析-不定积分知识点.pdf'))
const access = { sessionId: ids.session }
for (const ext of ['doc', 'xls', 'ppt', 'rtf', 'odt', 'ods', 'epub', 'csv']) {
  const r = (await c.inv('file:doc-to-html', join(docDir, `sample.${ext}`), access)).v
  check(`doc-to-html-${ext}`, r?.ok && r.result.html.length > 200 && /张三|不定积分|要点/.test(r.result.html), r?.ok ? r.result.kind : r)
}
for (const ext of ['docx', 'xlsx', 'pptx']) {
  const r = (await c.inv('file:office-to-html', join(docDir, `sample.${ext}`), access)).v
  check(`office-to-html-${ext}`, !!r && (r.html?.length > 200 || !!r.htmlUrl), r?.kind)
}
const outside = (await c.inv('file:doc-to-html', '/etc/passwd.csv', access)).v
check('doc-to-html-unauthorized', outside?.ok === false && /找不到|范围/.test(outside.error), outside)
const pdf = (await c.inv('file:resolve-path', join(cwd, '数学分析-不定积分知识点.pdf'), access)).v
let pdfBytes = 0
if (pdf?.url) { const u = pdf.url.replace('proma-file://', url + '/proma-file/'); const r = await fetch(u, { headers: { authorization: `Bearer ${token}` } }); pdfBytes = r.ok ? (await r.arrayBuffer()).byteLength : -r.status }
check('pdf-url-readable', pdfBytes === readFileSync(join(FIX, 'sample.pdf')).length, { url: pdf?.url, pdfBytes })
const prep = (await c.inv('file:prepare-pdf-preview', join(cwd, '数学分析-不定积分知识点.pdf'), access)).v
check('core-pdfjs-runtime-present', !!prep?.tmpHtmlUrl, prep)

writeFileSync(out, JSON.stringify({ results, imagePath: path, cwd }, null, 2))
imgServer.close()
const failed = Object.entries(results).filter(([, r]) => !r.ok)
console.log(failed.length ? `FAILED ${failed.length}` : 'ALL PASS')
process.exit(failed.length ? 1 : 0)
