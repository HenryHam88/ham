#!/usr/bin/env node
/**
 * v9 思考深度截图素材：mock 渠道（官方 OpenAI 协议 + 自定义中转），覆盖各种控件：
 *  gpt-5.2（档位）、deepseek-reasoner（总是思考）、mock-gpt（不支持）；
 *  自定义中转：qwen3-235b-a22b（Token 预算）、glm-4.6（开关）、my-vllm（手动声明档位 off/low/high，默认低）。
 * 各建一个 Agent 会话与 Chat 对话（gpt-5.2），ids 写到 /tmp/v9-thinking-seed.json。
 * 用法：node v9-thinking-seed.mjs [base] [token] [mock]
 */
import { writeFileSync } from 'node:fs'
import { connectProma } from './proma-ws.mjs'
const [base = 'http://127.0.0.1:28920', token = 'host-layout-token-0123456789abcdef', mock = 'http://127.0.0.1:18100'] = process.argv.slice(2)
const c = await connectProma(base, token, 'v9-thinking-seed')
if (!c) { console.error('连不上内核'); process.exit(2) }
const must = (k, r) => { if (!r.ok) { console.error(k, r.e); process.exit(1) } console.log(k, 'ok'); return r.v }
must('settings', await c.inv('settings:update', { onboardingCompleted: true, onboardingVersion: 2 }))
const list = must('list', await c.inv('channel:list'))
const ensure = async (name, input) => { const found = list.find((x) => x.name === name); if (found) return must(`channel ${name} update`, await c.inv('channel:update', found.id, { ...input, enabled: true })); return must(`channel ${name}`, await c.inv('channel:create', { name, ...input, enabled: true })) }
const official = await ensure('Mock OpenAI', { provider: 'openai', baseUrl: `${mock}/v1`, apiKey: 'sk-mock', models: [
  { id: 'gpt-5.2', name: 'GPT-5.2', enabled: true },
  { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', enabled: true },
  { id: 'mock-gpt', name: 'Mock GPT', enabled: true },
] })
const relay = await ensure('自定义中转', { provider: 'custom', baseUrl: `${mock}/v1/chat/completions`, apiKey: 'sk-mock', models: [
  { id: 'qwen3-235b-a22b', name: 'Qwen3 235B', enabled: true, thinking: { mode: 'budget', budgetMax: 32768, defaultBudget: 8192, encoding: 'qwen-thinking' } },
  { id: 'glm-4.6', name: 'GLM-4.6', enabled: true, thinking: { mode: 'toggle', encoding: 'zai-thinking' } },
  { id: 'my-vllm', name: '自建 vLLM', enabled: true, thinking: { mode: 'levels', levels: ['off', 'low', 'high'], defaultLevel: 'low' } },
] })
const ws0 = must('ws', await c.inv('agent:list-workspaces'))[0]
const session = must('session', await c.inv('agent:create-session', '思考深度 · Agent', official.id, ws0.id))
must('session model', await c.inv('agent:update-session-model', session.id, official.id, 'gpt-5.2'))
const conv = must('conv', await c.inv('chat:create-conversation', '思考深度 · Chat', 'gpt-5.2', official.id))
must('settings agent model', await c.inv('settings:update', { agentChannelId: official.id, agentModelId: 'gpt-5.2' }))
const ids = { official: official.id, relay: relay.id, session: session.id, conv: conv.id, workspace: ws0.id, mock }
writeFileSync('/tmp/v9-thinking-seed.json', JSON.stringify(ids))
console.log('seeded', JSON.stringify(ids))
c.close(); process.exit(0)
