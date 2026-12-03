#!/usr/bin/env node
/**
 * 手机版新手引导截图素材：给独立的宿主内核（干净数据目录）预置真实感数据。
 * 依赖 mock-llm.mjs 以 MOCK_CANNED=android/onboarding/mock-canned.json 启动。
 * 用法：node seed.mjs <base> <token> <mockBase>；输出 ids JSON 到 stdout 最后一行。
 */
import { connectProma } from '../test/proma-ws.mjs'
const [base = 'http://127.0.0.1:28901', token = 'onboarding-shots-token-0123456789ab', mock = 'http://127.0.0.1:18081'] = process.argv.slice(2)
const c = await connectProma(base, token, 'onboarding-seed')
if (!c) { console.error('连不上内核'); process.exit(2) }
const ok = (k, r) => { if (!r.ok) console.error(k, r.e?.message); return r.v }
ok('settings', await c.inv('settings:update', { onboardingCompleted: true, onboardingVersion: 2, userName: '小林' }))
let ch = (await c.inv('channel:list')).v?.find((x) => x.name === '我的 DeepSeek')
if (!ch) ch = ok('channel', await c.inv('channel:create', { name: '我的 DeepSeek', provider: 'openai', baseUrl: `${mock}/v1`, apiKey: 'sk-demo', models: [{ id: 'ds-v3', name: 'DeepSeek V3', enabled: true }], enabled: true }))
const chat = async (title, text) => {
  const conv = ok('conv', await c.inv('chat:create-conversation', title, 'ds-v3', ch.id))
  const from = c.events.length
  await c.inv('chat:send-message', { conversationId: conv.id, userMessage: text, messageHistory: [], channelId: ch.id, modelId: 'ds-v3' })
  await c.waitEv((e) => e.c === 'chat:stream:complete', 60000, from)
  await c.inv('chat:update-title', conv.id, title)
  return conv.id
}
const conv = await chat('RAG 的搜索原理', '用通俗的话解释一下 RAG 的搜索原理')
let wss = ok('ws', await c.inv('agent:list-workspaces'))
const ensureWs = async (name) => wss.find((w) => w.name === name) ?? ok('create-ws ' + name, await c.inv('agent:create-workspace', name))
const research = await ensureWs('市场调研')
await ensureWs('个人笔记')
const agent = async (ws, title, text) => {
  const s = ok('agent', await c.inv('agent:create-session', title, ch.id, ws.id))
  const from = c.events.length
  await c.inv('agent:send-message', { sessionId: s.id, userMessage: text, channelId: ch.id, modelId: 'ds-v3', workspaceId: ws.id, startedAt: Date.now() })
  await c.waitEv((e) => e.c === 'agent:stream:complete', 120000, from)
  await c.inv('agent:update-session-title', s.id, title)
  return s.id
}
const tools = await agent(research, '检查手机上的开发工具', '看看手机上装了哪些工具')
const sub = await agent(research, '年轻人“躺平”现象研究', '启动 3 个子会话，分别研究躺平现象的表现、成因和国际对比')
const rag = await agent(research, '调研 RAG 并写成报告', '帮我研究一下 RAG，然后把研究结果写成一个文件放到会话文件里')
const autos = ok('autos', await c.inv('automation:list')) ?? []
if (!autos.length) {
  for (const a of [
    { name: '每日新闻简报', prompt: '每天早上 8 点，整理科技与财经要闻，生成 5 条以内的简报', scheduleType: 'daily', intervalMinutes: 1440, timeOfDay: '08:00' },
    { name: '每周学习复盘', prompt: '每周日晚上回顾本周的笔记，总结三条收获和下周计划', scheduleType: 'weekly', intervalMinutes: 10080, timeOfDay: '21:00', dayOfWeek: 0 },
  ]) {
    const r = await c.inv('automation:create', { ...a, workspaceId: research.id, channelId: ch.id, modelId: 'ds-v3', active: true })
    if (!r.ok) console.error('automation', r.e?.message)
  }
}
console.log(JSON.stringify({ conv, rag, tools, sub, research: research.id, channel: ch.id }))
c.close(); process.exit(0)
