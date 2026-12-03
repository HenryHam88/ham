#!/usr/bin/env node
/**
 * v8 截图素材：在宿主内核里用 mock 模型跑几次真实的子代理派发（不是伪造数据）。
 *  - 500 个（全力模式，跑完）；60 个（等待确认）；24 个（运行中：慢任务 + 失败 + 完整子代理）。
 * 输出各会话 id 到 /tmp/v8-seed-ids.json（合并 host-seed 的 ids）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { connectProma } from './proma-ws.mjs'
const [base = 'http://127.0.0.1:28910', token = 'host-layout-token-0123456789abcdef', seedPath = '/tmp/v8-seed.json'] = process.argv.slice(2)
const ids = JSON.parse(readFileSync(seedPath, 'utf8'))
const c = await connectProma(base, token, 'v8-seed')
const ws0 = (await c.inv('agent:list-workspaces')).v[0]
const newSession = async (title) => (await c.inv('agent:create-session', title, ids.channel, ws0.id)).v.id
const dispatch = async (sid, args) => {
  const from = c.events.length
  // send-message 要等这一轮结束才返回：不等它（运行中 / 待确认的场景需要保持进行中）
  void c.inv('agent:send-message', { sessionId: sid, userMessage: `[[tool:dispatch_subagents|${JSON.stringify(args)}]]`, channelId: ids.channel, modelId: 'mock-gpt', workspaceId: ws0.id, startedAt: Date.now() })
  return from
}
const topics = ['SQLite', 'Realm', 'ObjectBox', 'Room', 'MMKV', 'DataStore', 'LevelDB', 'RocksDB', 'DuckDB', 'LiteDB', 'Couchbase Lite', 'WatermelonDB']

const only = process.env.V8_ONLY ? new Set(process.env.V8_ONLY.split(',')) : null
const prev = only ? JSON.parse(readFileSync('/tmp/v8-seed-ids.json', 'utf8')) : {}
let s500 = prev.s500, sConfirm = prev.sConfirm, sRun = prev.sRun
let from
// 1) 500 个（全力模式）
if (!only || only.has('500')) {
await c.inv('subagents:set-settings', { fullPower: true, fullPowerWarned: true, lightConcurrency: 500 })
s500 = await newSession('子代理 · 500 个并行')
from = await dispatch(s500, { goal: '为 500 个开源仓库各写一句话简介', tasks: Array.from({ length: 500 }, (_, i) => ({ id: `R${i + 1}`, title: `仓库 #${i + 1} 简介`, brief: `用一句话介绍第 ${i + 1} 个仓库 [[sa-slow:${800 + (i % 9) * 300}]]${i % 47 === 3 ? ' [[sa-fail]]' : ''}`, kind: 'light' })) })
console.log('500 done:', !!(await c.waitEv((e) => e.c === 'agent:stream:complete', 240000, from)))
await c.inv('subagents:set-settings', { fullPower: false, fullPowerWarned: false, lightConcurrency: 8 })
}

// 2) 60 个：等待确认
if (!only || only.has('confirm')) {
sConfirm = await newSession('子代理 · 待确认')
await dispatch(sConfirm, { goal: '逐个核对 60 篇论文的引用格式', tasks: Array.from({ length: 60 }, (_, i) => ({ id: `P${i + 1}`, title: `论文 ${i + 1}`, brief: `核对论文 ${i + 1} 的引用格式`, kind: i < 4 ? 'full' : 'light' })) })
}

// 3) 24 个：运行中
if (!only || only.has('run')) {
sRun = await newSession('子代理 · 移动端数据库调研')
await dispatch(sRun, { goal: '比较 12 种移动端本地数据库，给出选型建议', context: '目标平台：Android 8+，Kotlin + Flutter 双端', tasks: [
  ...topics.map((t, i) => ({ id: `T${i + 1}`, title: `${t} 调研`, brief: `调研 ${t} 在安卓上的性能、体积、许可证和维护状况 [[sa-slow:${i < 5 ? 1500 : 600000}]]${i === 2 ? ' [[sa-fail]]' : ''}`, kind: 'light', ...(i === 0 ? { important: true } : {}) })),
  { id: 'B1', title: '写基准测试脚本', brief: '在工作区写一个插入 10 万行的基准测试脚本 [[sa-slow:600000]]', kind: 'full' },
  { id: 'B2', title: '整理对比表', brief: '把结果整理成 Markdown 对比表 [[sa-slow:600000]]', kind: 'full' },
  { id: 'V', title: '推荐哪一个', brief: '只考虑 Kotlin 项目，推荐哪个数据库？只答名字 [[sa-slow:600000]]', kind: 'light', votes: 3 },
  ...Array.from({ length: 7 }, (_, i) => ({ id: `X${i + 1}`, title: `补充调研 ${i + 1}`, brief: `补充调研第 ${i + 1} 项 [[sa-slow:600000]]`, kind: 'light' })),
] })
}
await new Promise((r) => setTimeout(r, 6000))
writeFileSync('/tmp/v8-seed-ids.json', JSON.stringify({ ...ids, s500, sConfirm, sRun }))
console.log('seeded', JSON.stringify({ s500, sConfirm, sRun }))
c.close(); process.exit(0)
