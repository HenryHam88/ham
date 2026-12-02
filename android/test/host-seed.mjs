#!/usr/bin/env node
/** 给宿主内核（布局检查用）预置数据：跳过引导、mock 渠道、一段 Chat、一段带工具卡片的 Agent 会话、一个 Todo/日程 */
import { connectProma } from './proma-ws.mjs'
const [base = 'http://127.0.0.1:28900', token = 'host-layout-token-0123456789abcdef', mock = 'http://127.0.0.1:18080'] = process.argv.slice(2)
const c = await connectProma(base, token, 'host-seed')
const log = (k, r) => console.log(k, r.ok ? 'ok' : 'ERR ' + r.e?.message, r.ok ? JSON.stringify(r.v ?? '').slice(0, 100) : '')
log('settings', await c.inv('settings:update', { onboardingCompleted: true, onboardingVersion: 2 }))
let ch = (await c.inv('channel:list')).v?.find((x) => x.name === 'Mock OpenAI')
if (!ch) { const r = await c.inv('channel:create', { name: 'Mock OpenAI', provider: 'openai', baseUrl: `${mock}/v1`, apiKey: 'sk-mock', models: [{ id: 'mock-gpt', name: 'Mock GPT', enabled: true }], enabled: true }); log('channel', r); ch = r.v }
const conv = await c.inv('chat:create-conversation', '移动端布局检查', 'mock-gpt', ch.id); log('conv', conv)
await c.inv('chat:send-message', { conversationId: conv.v.id, userMessage: '介绍一下 Proma 安卓版的终端能力', messageHistory: [], channelId: ch.id, modelId: 'mock-gpt' })
await c.waitEv((e) => e.c === 'chat:stream:complete', 60000)
const ws0 = (await c.inv('agent:list-workspaces')).v[0]
const s = await c.inv('agent:create-session', 'Agent 工具卡片', ch.id, ws0.id); log('agent', s)
for (const msg of ['[[bash:echo 你好 && ls -la | head -5]]', '[[write:notes/hello.md|# 标题\n\n安卓版布局检查]]']) {
  const from = c.events.length
  await c.inv('agent:send-message', { sessionId: s.v.id, userMessage: msg, channelId: ch.id, modelId: 'mock-gpt', workspaceId: ws0.id, startedAt: Date.now() })
  await c.waitEv((e) => e.c === 'agent:stream:complete', 120000, from)
}
console.log('seeded', JSON.stringify({ conv: conv.v.id, session: s.v.id, channel: ch.id }))
c.close(); process.exit(0)
