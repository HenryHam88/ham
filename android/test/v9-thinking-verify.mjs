#!/usr/bin/env node
/**
 * v9 思考深度 · 宿主端到端（**mock 模型**，宿主内核 :28911 + mock LLM :18094）。
 * 通过网关走真实的 IPC → chat-service / Agent(Pi) → HTTP，抓 mock 收到的请求体，逐项核对思考参数：
 *   Chat：每个供应商 × 档位（DeepSeek V4 / Claude adaptive & budget / OpenAI / 通义 / 豆包 / 智谱 / 自定义预算 / 不支持 / 总是思考）
 *   Agent：会话显式档位、默认档（全局 / 模型）、自定义声明（Proma 扩展编码）、Pi 编码模型
 *   持久化：对话 / 会话档位写入后重读（--after-restart 阶段在重启内核后再读一次）
 *   检测 IPC：接受 / 拒绝（mock ?rejectThinking=1）/ 无法检测
 * 用法：node v9-thinking-verify.mjs [--after-restart]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { connectProma } from './proma-ws.mjs'

const base = process.env.V9_CORE || 'http://127.0.0.1:28911'
const token = process.env.V9_TOKEN || 'thinking-a-token-0123456789abcdef'
const mock = process.env.V9_MOCK || 'http://127.0.0.1:18094'
const idsPath = '/tmp/v9-thinking-ids.json'
const afterRestart = process.argv.includes('--after-restart')

const c = await connectProma(base, token, 'v9-thinking-verify')
if (!c) { console.error('连不上宿主内核', base); process.exit(2) }
const results = []
const check = (name, ok, info = {}) => { results.push({ name, ok: !!ok, ...info }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' ' + JSON.stringify(info).slice(0, 600)}`) }
const inv = async (ch, ...a) => { const r = await c.inv(ch, ...a); if (!r.ok) throw new Error(`${ch}: ${r.e?.message}`); return r.v }
const requests = async () => (await (await fetch(`${mock}/__requests?clear=1`)).json())
const control = (q) => fetch(`${mock}/__control?${q}`)
const pick = (r) => { if (!r) return null; const { thinking, output_config, reasoning_effort, reasoning, enable_thinking, thinking_budget, max_tokens, model } = r; return { model, thinking, output_config, reasoning_effort, reasoning, enable_thinking, thinking_budget, max_tokens } }
const sub = (actual, expected) => actual && Object.entries(expected).every(([k, v]) => v === undefined ? actual[k] === undefined : JSON.stringify(actual[k]) === JSON.stringify(v))

if (afterRestart) {
  const ids = JSON.parse(readFileSync(idsPath, 'utf8'))
  const convs = await inv('chat:list-conversations')
  const conv = convs.find((x) => x.id === ids.conv)
  check('重启后：Chat 对话保留显式档位', conv?.thinkingLevel === 'xhigh' && conv?.thinkingBudget === undefined, { conv: conv && { thinkingLevel: conv.thinkingLevel } })
  const budgetConv = convs.find((x) => x.id === ids.budgetConv)
  check('重启后：Chat 预算对话保留预算', budgetConv?.thinkingLevel === 'high' && budgetConv?.thinkingBudget === 6144, { budgetConv: budgetConv && { thinkingLevel: budgetConv.thinkingLevel, thinkingBudget: budgetConv.thinkingBudget } })
  const sessions = await inv('agent:list-sessions')
  const s = sessions.find((x) => x.id === ids.session)
  check('重启后：Agent 会话保留显式档位', s?.reasoningLevel === 'low', { reasoningLevel: s?.reasoningLevel })
  const fresh = sessions.find((x) => x.id === ids.freshSession)
  check('重启后：未选择过的会话仍然没有冻结档位', fresh && fresh.reasoningLevel === undefined, { reasoningLevel: fresh?.reasoningLevel })
  // 重启后再发一轮：显式 low 不被默认值弹回
  await requests()
  const ws0 = (await inv('agent:list-workspaces'))[0]
  const from = c.events.length
  void c.inv('agent:send-message', { sessionId: ids.session, userMessage: '重启后再问一次', channelId: ids.deepseek, modelId: 'deepseek-v4-flash', workspaceId: ws0.id, startedAt: Date.now() })
  await c.waitEv((e) => e.c === 'agent:stream:complete' && e.a?.[0]?.sessionId === ids.session, 90000, from)
  const req = (await requests()).filter((r) => r.lastUser.includes('重启后再问一次')).pop()
  check('重启后：Agent 请求仍按会话的「低」发送', sub(pick(req), { thinking: { type: 'enabled' }, output_config: { effort: 'low' } }), { sent: pick(req) })
  finish()
}

// ===== 预置 =====
await inv('settings:update', { onboardingCompleted: true, onboardingVersion: 2, defaultThinkingLevel: null, defaultChatThinkingLevel: 'off' })
const channels = await inv('channel:list')
const ensure = async (name, provider, baseUrl, models) => {
  const old = channels.find((x) => x.name === name)
  if (old) { await inv('channel:update', old.id, { provider, baseUrl, models, enabled: true }); return old.id }
  return (await inv('channel:create', { name, provider, baseUrl, apiKey: 'sk-mock', models, enabled: true })).id
}
const m = (id, extra = {}) => ({ id, name: id, enabled: true, ...extra })
const ids = {}
ids.deepseek = await ensure('V9 DeepSeek', 'deepseek', `${mock}`, [m('deepseek-v4-pro'), m('deepseek-v4-flash'), m('deepseek-reasoner')])
ids.claude = await ensure('V9 Claude', 'anthropic', `${mock}`, [m('claude-sonnet-4-5'), m('claude-opus-4-7')])
ids.openai = await ensure('V9 OpenAI', 'openai', `${mock}/v1`, [m('gpt-5.5'), m('gpt-5.6'), m('gpt-4o')])
ids.qwen = await ensure('V9 Qwen', 'qwen', `${mock}/v1`, [m('qwen-plus')])
ids.doubao = await ensure('V9 Doubao', 'doubao-api', `${mock}/v1`, [m('doubao-seed-1-6-250615')])
ids.zhipu = await ensure('V9 Zhipu', 'zhipu', `${mock}/v1`, [m('glm-4.6')])
ids.custom = await ensure('V9 Custom', 'custom', `${mock}/v1/chat/completions`, [
  m('local-budget', { thinking: { mode: 'budget', budgetMax: 16384, defaultBudget: 4096 } }),
  m('local-toggle', { thinking: { mode: 'toggle' } }),
  m('local-levels', { thinking: { mode: 'levels', levels: ['off', 'low', 'high'], defaultLevel: 'low' } }),
])
await requests()

// ===== Chat：每个供应商 × 档位 =====
let n = 0
async function chat(channelId, modelId, level, extra = {}) {
  const conv = await inv('chat:create-conversation', `v9 ${modelId} ${level}`, modelId, channelId)
  const tag = `v9-chat-${++n}`
  const from = c.events.length
  await inv('chat:send-message', { conversationId: conv.id, userMessage: tag, messageHistory: [], channelId, modelId, thinkingEnabled: level !== 'off', thinkingLevel: level, ...extra })
  await c.waitEv((e) => (e.c === 'chat:stream:complete' || e.c === 'chat:stream:error') && e.a?.[0]?.conversationId === conv.id, 60000, from)
  const req = (await requests()).filter((r) => r.lastUser.includes(tag)).shift()
  return { conv, sent: pick(req) }
}
const chatCases = [
  ['deepseek', 'deepseek-v4-pro', 'off', { thinking: { type: 'disabled' }, output_config: undefined }],
  ['deepseek', 'deepseek-v4-pro', 'low', { thinking: { type: 'enabled' }, output_config: { effort: 'high' } }],
  ['deepseek', 'deepseek-v4-pro', 'high', { thinking: { type: 'enabled' }, output_config: { effort: 'high' } }],
  ['deepseek', 'deepseek-v4-pro', 'xhigh', { thinking: { type: 'enabled' }, output_config: { effort: 'max' } }],
  ['deepseek', 'deepseek-v4-pro', 'max', { thinking: { type: 'enabled' }, output_config: { effort: 'max' } }],
  ['deepseek', 'deepseek-v4-flash', 'low', { output_config: { effort: 'low' } }],
  ['deepseek', 'deepseek-v4-flash', 'xhigh', { output_config: { effort: 'high' } }],
  ['deepseek', 'deepseek-reasoner', 'off', { thinking: undefined, output_config: undefined }],
  ['claude', 'claude-opus-4-7', 'off', { thinking: { type: 'disabled' } }],
  ['claude', 'claude-opus-4-7', 'low', { thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'low' } }],
  ['claude', 'claude-opus-4-7', 'max', { output_config: { effort: 'max' } }],
  ['claude', 'claude-sonnet-4-5', 'off', { thinking: undefined }],
  ['claude', 'claude-sonnet-4-5', 'medium', { thinking: { type: 'enabled', budget_tokens: 8192 }, max_tokens: 8192 + 16384 }],
  ['claude', 'claude-sonnet-4-5', 'max', { thinking: { type: 'enabled', budget_tokens: 32000 } }],
  ['openai', 'gpt-5.5', 'off', { reasoning_effort: 'none' }],
  ['openai', 'gpt-5.5', 'low', { reasoning_effort: 'low' }],
  ['openai', 'gpt-5.5', 'medium', { reasoning_effort: 'medium' }],
  ['openai', 'gpt-5.5', 'xhigh', { reasoning_effort: 'xhigh' }],
  ['openai', 'gpt-5.5', 'max', { reasoning_effort: 'xhigh' }],
  ['openai', 'gpt-5.6', 'max', { reasoning_effort: 'max' }],
  ['openai', 'gpt-4o', 'high', { reasoning_effort: undefined, thinking: undefined, enable_thinking: undefined }],
  ['qwen', 'qwen-plus', 'off', { enable_thinking: false, thinking_budget: undefined }],
  ['qwen', 'qwen-plus', 'low', { enable_thinking: true, thinking_budget: 4096 }],
  ['qwen', 'qwen-plus', 'max', { enable_thinking: true, thinking_budget: 38912 }],
  ['doubao', 'doubao-seed-1-6-250615', 'off', { thinking: { type: 'disabled' }, reasoning_effort: undefined }],
  ['doubao', 'doubao-seed-1-6-250615', 'minimal', { thinking: { type: 'enabled' }, reasoning_effort: 'minimal' }],
  ['doubao', 'doubao-seed-1-6-250615', 'high', { thinking: { type: 'enabled' }, reasoning_effort: 'high' }],
  ['zhipu', 'glm-4.6', 'off', { thinking: { type: 'disabled' } }],
  ['zhipu', 'glm-4.6', 'high', { thinking: { type: 'enabled' }, reasoning_effort: undefined }],
  ['custom', 'local-toggle', 'off', { enable_thinking: false }],
  ['custom', 'local-toggle', 'high', { enable_thinking: true }],
  ['custom', 'local-levels', 'off', { reasoning_effort: 'none' }],
  ['custom', 'local-levels', 'medium', { reasoning_effort: 'low' }],
]
for (const [ch, model, level, expected] of chatCases) {
  const { sent } = await chat(ids[ch], model, level)
  check(`Chat ${model} 「${level}」`, sub(sent, expected), { expected, sent })
}
{
  const { sent } = await chat(ids.custom, 'local-budget', 'high', { thinkingBudget: 6000 })
  check('Chat 自定义预算 6000 → 6144（步长 1024）', sub(sent, { enable_thinking: true, thinking_budget: 6144 }), { sent })
}

// ===== Chat：按对话持久化 =====
{
  const conv = await inv('chat:create-conversation', 'v9 持久化', 'gpt-5.5', ids.openai)
  const updated = await inv('chat:update-conversation-thinking', conv.id, { level: 'xhigh' })
  check('Chat：update-conversation-thinking 返回新档位', updated.thinkingLevel === 'xhigh')
  const listed = (await inv('chat:list-conversations')).find((x) => x.id === conv.id)
  check('Chat：重新读取对话列表仍是「极高」', listed?.thinkingLevel === 'xhigh')
  const budgetConv = await inv('chat:create-conversation', 'v9 预算持久化', 'local-budget', ids.custom)
  await inv('chat:update-conversation-thinking', budgetConv.id, { level: 'high', budgetTokens: 6144 })
  const temp = await inv('chat:create-conversation', 'v9 清除', 'gpt-5.5', ids.openai)
  await inv('chat:update-conversation-thinking', temp.id, { level: 'low' })
  const cleared = await inv('chat:update-conversation-thinking', temp.id, { level: null })
  check('Chat：level=null 清除显式选择（跟随默认）', cleared.thinkingLevel === undefined && cleared.thinkingBudget === undefined, { cleared: { thinkingLevel: cleared.thinkingLevel } })
  const bad = await c.inv('chat:update-conversation-thinking', temp.id, { level: 'ultra' })
  check('Chat：无效档位被拒绝', !bad.ok)
  ids.conv = conv.id; ids.budgetConv = budgetConv.id
}

// ===== Agent =====
const ws0 = (await inv('agent:list-workspaces'))[0]
async function agentTurn(sessionId, channelId, modelId, text) {
  const from = c.events.length
  void c.inv('agent:send-message', { sessionId, userMessage: text, channelId, modelId, workspaceId: ws0.id, startedAt: Date.now() })
  const done = await c.waitEv((e) => (e.c === 'agent:stream:complete' || e.c === 'agent:stream:error') && e.a?.[0]?.sessionId === sessionId, 120000, from)
  const reqs = (await requests()).filter((r) => r.lastUser.includes(text))
  return { done: !!done, sent: pick(reqs[0]) }
}
const newSession = async (title, channelId, modelId) => (await inv('agent:create-session', title, channelId, ws0.id, modelId)).id

{
  // 控件解析 IPC
  const ctl = await inv('agent:get-thinking-control', ids.deepseek, 'deepseek-v4-pro')
  check('Agent 控件：DeepSeek V4 Pro 档位', ctl.kind === 'levels' && JSON.stringify(ctl.levels) === JSON.stringify(['off', 'low', 'high', 'xhigh', 'max']), { ctl: { kind: ctl.kind, levels: ctl.levels, encoding: ctl.encoding } })
  const r1 = await inv('agent:get-thinking-control', ids.deepseek, 'deepseek-reasoner')
  check('Agent 控件：deepseek-reasoner 总是思考', r1.kind === 'always', { kind: r1.kind })
  const none = await inv('agent:get-thinking-control', ids.openai, 'gpt-4o')
  check('Agent 控件：gpt-4o 不支持思考', none.kind === 'none', { kind: none.kind, levels: none.levels })
  const custom = await inv('agent:get-thinking-control', ids.custom, 'local-budget')
  check('Agent 控件：自定义预算模型', custom.kind === 'budget' && custom.budget?.max === 16384 && custom.source === 'custom', { custom })
}

{
  // 新会话：不冻结档位，按模型默认（DeepSeek V4 Flash 默认「高」）
  const sid = await newSession('v9 默认', ids.deepseek, 'deepseek-v4-flash')
  const meta = (await inv('agent:list-sessions')).find((x) => x.id === sid)
  check('Agent：新会话不写 reasoningLevel', meta && meta.reasoningLevel === undefined, { reasoningLevel: meta?.reasoningLevel })
  let t = await agentTurn(sid, ids.deepseek, 'deepseek-v4-flash', 'v9-agent-default')
  check('Agent：无显式选择 → 模型默认「高」', t.done && sub(t.sent, { thinking: { type: 'enabled' }, output_config: { effort: 'high' } }), t)
  // 全局默认「低」
  await inv('settings:update', { defaultThinkingLevel: 'low' })
  t = await agentTurn(sid, ids.deepseek, 'deepseek-v4-flash', 'v9-agent-global-low')
  check('Agent：全局默认改为「低」后未选择过的会话跟随', sub(t.sent, { output_config: { effort: 'low' } }), t)
  // 显式选择「最大」→ 全局默认不再影响
  await inv('agent:update-session-reasoning-level', sid, 'max')
  await inv('settings:update', { defaultThinkingLevel: 'off' })
  t = await agentTurn(sid, ids.deepseek, 'deepseek-v4-flash', 'v9-agent-explicit-max')
  check('Agent：显式「最大」不被默认值弹回', sub(t.sent, { thinking: { type: 'enabled' }, output_config: { effort: 'max' } }), t)
  const settings = await inv('settings:get')
  check('Agent：会话里改档位不再改全局默认', settings.defaultThinkingLevel === 'off', { defaultThinkingLevel: settings.defaultThinkingLevel })
  // 显式关闭
  await inv('agent:update-session-reasoning-level', sid, 'off')
  t = await agentTurn(sid, ids.deepseek, 'deepseek-v4-flash', 'v9-agent-off')
  check('Agent：显式「关闭」→ thinking disabled', sub(t.sent, { thinking: { type: 'disabled' }, output_config: undefined }), t)
  // 清除显式 → 回到全局默认（off）
  const cleared = await inv('agent:update-session-reasoning-level', sid, null)
  check('Agent：null 清除显式选择', cleared.reasoningLevel === undefined)
  await inv('settings:update', { defaultThinkingLevel: null })
  ids.freshSession = await newSession('v9 未选择', ids.deepseek, 'deepseek-v4-flash')
  // 用于重启后检查
  ids.session = await newSession('v9 持久化', ids.deepseek, 'deepseek-v4-flash')
  await inv('agent:update-session-reasoning-level', ids.session, 'low')
}

{
  // 每档：DeepSeek V4 Pro（Pi + DeepSeek 扩展）
  const sid = await newSession('v9 DeepSeek Pro 档位', ids.deepseek, 'deepseek-v4-pro')
  for (const [level, effort] of [['low', 'high'], ['high', 'high'], ['xhigh', 'max'], ['max', 'max']]) {
    await inv('agent:update-session-reasoning-level', sid, level)
    const t = await agentTurn(sid, ids.deepseek, 'deepseek-v4-pro', `v9-agent-pro-${level}`)
    check(`Agent DeepSeek V4 Pro 「${level}」→ effort ${effort}`, sub(t.sent, { thinking: { type: 'enabled' }, output_config: { effort } }), t)
  }
}
{
  // OpenAI（Pi 编码 reasoning_effort）
  const sid = await newSession('v9 GPT 档位', ids.openai, 'gpt-5.5')
  for (const [level, effort] of [['off', 'none'], ['low', 'low'], ['high', 'high'], ['xhigh', 'xhigh']]) {
    await inv('agent:update-session-reasoning-level', sid, level)
    const t = await agentTurn(sid, ids.openai, 'gpt-5.5', `v9-agent-gpt-${level}`)
    check(`Agent GPT-5.5 「${level}」→ reasoning_effort ${effort}`, sub(t.sent, { reasoning_effort: effort }), t)
  }
}
{
  // Pi 不认识的模型 → Proma 扩展编码（通义 enable_thinking / 自定义预算）
  const sid = await newSession('v9 通义', ids.qwen, 'qwen-plus')
  await inv('agent:update-session-reasoning-level', sid, 'medium')
  let t = await agentTurn(sid, ids.qwen, 'qwen-plus', 'v9-agent-qwen-medium')
  check('Agent 通义 qwen-plus 「中」→ enable_thinking + 8192', sub(t.sent, { enable_thinking: true, thinking_budget: 8192 }), t)
  await inv('agent:update-session-reasoning-level', sid, 'off')
  t = await agentTurn(sid, ids.qwen, 'qwen-plus', 'v9-agent-qwen-off')
  check('Agent 通义 qwen-plus 「关闭」→ enable_thinking false', sub(t.sent, { enable_thinking: false, thinking_budget: undefined }), t)
  const sb = await newSession('v9 自定义预算', ids.custom, 'local-budget')
  await inv('agent:update-session-reasoning-level', sb, 'high', 9000)
  t = await agentTurn(sb, ids.custom, 'local-budget', 'v9-agent-budget')
  check('Agent 自定义预算 9000 → 9216，且无 Pi 自带的 reasoning_effort', sub(t.sent, { enable_thinking: true, thinking_budget: 9216, reasoning_effort: undefined }), t)
  // 模型默认档（模型编辑页）
  const sl = await newSession('v9 自定义档位默认', ids.custom, 'local-levels')
  t = await agentTurn(sl, ids.custom, 'local-levels', 'v9-agent-model-default')
  check('Agent 模型默认「低」（模型编辑页）→ reasoning_effort low', sub(t.sent, { reasoning_effort: 'low' }), t)
}
{
  const bad = await c.inv('agent:update-session-reasoning-level', ids.session, 'ultra')
  check('Agent：无效档位被拒绝', !bad.ok)
}

// ===== 检测 IPC =====
{
  await control('rejectThinking=0')
  let r = await inv('channel:probe-thinking', { channelId: ids.qwen, modelId: 'qwen-plus', level: 'high' })
  check('检测：接受 → supported', r.status === 'supported' && r.sentFields.enable_thinking === true, { r })
  await control('rejectThinking=1')
  r = await inv('channel:probe-thinking', { channelId: ids.custom, modelId: 'local-toggle', level: 'high' })
  check('检测：拒绝 → rejected 且带原因', r.status === 'rejected' && r.httpStatus === 400 && /enable_thinking/.test(r.detail ?? '') && r.reason.length > 0, { r })
  r = await inv('channel:probe-thinking', { provider: 'custom', baseUrl: `${mock}/v1/chat/completions`, apiKey: 'sk-draft', modelId: 'draft-model', config: { mode: 'levels', levels: ['off', 'low', 'high'] }, level: 'low' })
  check('检测：未保存的草稿声明也能测（拒绝 reasoning_effort）', r.status === 'rejected' && r.sentFields.reasoning_effort === 'low', { r })
  await control('rejectThinking=0')
  r = await inv('channel:probe-thinking', { channelId: ids.openai, modelId: 'gpt-4o' })
  check('检测：不支持思考 → unavailable', r.status === 'unavailable', { r })
  r = await inv('channel:probe-thinking', { channelId: ids.deepseek, modelId: 'deepseek-reasoner' })
  check('检测：总是思考的模型 → supported（不发思考字段）', r.status === 'supported' && Object.keys(r.sentFields).every((k) => k === 'max_tokens'), { r })
  r = await inv('channel:probe-thinking', { channelId: ids.deepseek, modelId: 'deepseek-v4-pro', level: 'xhigh' })
  check('检测：DeepSeek V4 Pro 「极高」发 effort max', r.status === 'supported' && r.sentFields.output_config?.effort === 'max', { r })
}

writeFileSync(idsPath, JSON.stringify(ids, null, 2))
finish()

function finish() {
  const failed = results.filter((r) => !r.ok)
  writeFileSync(afterRestart ? '/tmp/v9-thinking-verify-restart.json' : '/tmp/v9-thinking-verify.json', JSON.stringify(results, null, 2))
  console.log(`\n${results.length - failed.length}/${results.length} 通过（mock 模型）`)
  c.close()
  process.exit(failed.length ? 1 : 0)
}
