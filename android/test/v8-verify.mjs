#!/usr/bin/env node
/**
 * v8 子代理端到端验证（宿主内核 + mock LLM）：
 * Agent 调用 dispatch_subagents → 子代理经 mock 模型提交结构化结果 → 质检 → 汇总 → 工具结果回到主 Agent；
 * 检查：运行登记的 toolUseIds 与持久化 SDK 消息里的 tool_use id 一致（界面面板靠它找运行）、
 * subagents:update 广播（完整快照 + 增量）、GET_RUN_BY_TOOL / GET_TASK、设置读写。
 * 用法：node v8-verify.mjs <base> <token> <seed.json> [out.json]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { connectProma } from './proma-ws.mjs'

const url = process.argv[2] || 'http://127.0.0.1:28910'
const token = process.argv[3] || 'host-layout-token-0123456789abcdef'
const ids = JSON.parse(readFileSync(process.argv[4] || '/tmp/v8-seed.json', 'utf8'))
const out = process.argv[5] || '/tmp/v8-verify.json'
const results = {}
const check = (name, ok, detail) => { results[name] = { ok: !!ok, detail }; console.log(ok ? 'PASS' : 'FAIL', name, detail ? JSON.stringify(detail).slice(0, 400) : '') }
const c = await connectProma(url, token, 'v8-verify')
if (!c) { console.error('连不上内核'); process.exit(2) }

const st = (await c.inv('subagents:get-settings')).v
check('settings-read', st?.settings?.enabled === true && st.settings.lightConcurrency === 8, { light: st?.settings?.lightConcurrency, models: st?.models?.length })
const st2 = (await c.inv('subagents:set-settings', { lightConcurrency: 600, fullConcurrency: 40 })).v
check('settings-clamp', st2?.settings?.lightConcurrency === 500 && st2.settings.fullConcurrency === 16, st2?.settings && { l: st2.settings.lightConcurrency, f: st2.settings.fullConcurrency })
await c.inv('subagents:set-settings', { lightConcurrency: 8, fullConcurrency: 4 })

const ws0 = (await c.inv('agent:list-workspaces')).v[0]
const args = { goal: '比较三种移动端数据库', tasks: [
  { id: 'T1', title: 'SQLite 调研', brief: '调研 SQLite 在安卓上的优缺点', kind: 'light' },
  { id: 'T2', title: 'Realm 调研', brief: '调研 Realm 在安卓上的优缺点', kind: 'light', important: true },
  { id: 'T3', title: 'ObjectBox 调研', brief: '调研 ObjectBox [[sa-low]]', kind: 'light' },
  { id: 'T4', title: '整理本地文件', brief: '列出工作目录文件', kind: 'full' },
] }
const from = c.events.length
await c.inv('agent:send-message', { sessionId: ids.session, userMessage: `[[tool:dispatch_subagents|${JSON.stringify(args)}]]`, channelId: ids.channel, modelId: 'mock-gpt', workspaceId: ws0.id, startedAt: Date.now() })
const done = await c.waitEv((e) => e.c === 'agent:stream:complete', 180000, from)
check('agent-complete', !!done)
const updates = c.events.slice(from).filter((e) => e.c === 'subagents:update').map((e) => e.a[0])
check('broadcast-full-snapshot', updates.some((u) => u.full && u.changed.length === 4), { n: updates.length })
check('broadcast-light-views', updates.filter((u) => !u.full).every((u) => u.changed.every((t) => t.light === true && t.brief === '')), {})
const last = updates[updates.length - 1]?.summary
check('run-done', last && (last.status === 'done' || last.status === 'partial') && last.counts.done === 4, last && { status: last.status, counts: last.counts, qa: last.qaStats, tokens: last.tokens })

const msgs = (await c.inv('agent:get-sdk-messages', ids.session)).v ?? []
const toolUses = []; const toolResults = []
for (const m of msgs) {
  const content = m?.message?.content
  if (!Array.isArray(content)) continue
  for (const b of content) {
    if (b?.type === 'tool_use' && /dispatch_subagents$/.test(b.name ?? '')) toolUses.push(b.id)
    if (b?.type === 'tool_result') toolResults.push({ id: b.tool_use_id, text: JSON.stringify(b.content).slice(0, 300) })
  }
}
check('sdk-tool-use-recorded', toolUses.length === 1, { toolUses })
check('tool-use-id-matches-run', !!last && toolUses.length === 1 && last.toolUseIds.includes(toolUses[0]), { runToolUseIds: last?.toolUseIds, toolUses })
const byTool = toolUses[0] ? (await c.inv('subagents:get-run-by-tool', toolUses[0])).v : null
check('get-run-by-tool', byTool?.runId === last?.runId && byTool?.tasks?.length === 4, { runId: byTool?.runId })
const res = toolResults.find((r) => r.id === toolUses[0])
check('tool-result-has-report', !!res && res.text.includes(last?.runId ?? '@@'), res)
const task = last ? (await c.inv('subagents:get-task', { runId: last.runId, taskId: 'T2' })).v : null
check('get-task-full', task?.brief?.includes('Realm') && task?.result?.sources?.length === 1 && task.light !== true, task && { status: task.status, qa: task.qa?.verdict, result: task.result })
check('qa-reviewed-important', task?.qa?.verdict === 'pass', task?.qa)
const t4 = last ? (await c.inv('subagents:get-task', { runId: last.runId, taskId: 'T4' })).v : null
check('full-kind-done', t4?.status === 'done' && t4?.kind === 'full', t4 && { status: t4.status, err: t4.error })

writeFileSync(out, JSON.stringify(results, null, 2))
const failed = Object.entries(results).filter(([, r]) => !r.ok).map(([k]) => k)
console.log(failed.length ? `FAILED: ${failed.join(', ')}` : 'ALL PASS', `${Object.keys(results).length - failed.length}/${Object.keys(results).length}`)
c.close(); process.exit(failed.length ? 1 : 0)
