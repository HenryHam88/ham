#!/usr/bin/env node
/** 截图用：再建两个共同研究项目，分别停在「选想法」与「选方案」关口（mock）；ID 合并进 /tmp/research-e2e.json */
import { connectProma } from './proma-ws.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
const [base = 'http://127.0.0.1:28909', token = 'research-host-token-0123456789abcdef'] = process.argv.slice(2)
const c = await connectProma(base, token, 'research-seed')
const inv = async (ch, ...a) => { const r = await c.inv(ch, ...a); if (!r.ok) throw new Error(`${ch}: ${r.e?.message}`); return r.v }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (id, kind) => { for (let i = 0; i < 400; i++) { const d = await inv('research:get', id); if (d.project.gate?.kind === kind) return d; await sleep(500) } throw new Error('超时 ' + kind) }
const ids = JSON.parse(readFileSync('/tmp/research-e2e.json', 'utf8'))
const csv = 'county,region,rain,yield\n' + Array.from({ length: 30 }, (_, i) => `c${i},${['north', 'south', 'east'][i % 3]},${400 + i * 10},${(4 + i * 0.12 + (i % 3) * 0.3).toFixed(2)}`).join('\n')
const a = await inv('research:create', { topic: '深度学习在作物估产中的应用：遥感与气象数据融合', runMode: 'copilot', attachments: [{ filename: 'county-yield.csv', mediaType: 'text/csv', data: Buffer.from(csv).toString('base64') }] })
await until(a.id, 'scope'); await inv('research:gate', a.id, { action: 'approve' })
const d = await until(a.id, 'idea')
const b = await inv('research:create', { topic: '作物估产模型的不确定性量化', runMode: 'copilot', attachments: [{ filename: 'county-yield.csv', mediaType: 'text/csv', data: Buffer.from(csv).toString('base64') }] })
await until(b.id, 'scope'); await inv('research:gate', b.id, { action: 'approve' })
const db = await until(b.id, 'idea'); await inv('research:gate', b.id, { action: 'approve', ideaIds: db.synthesis.data.ideas.slice(0, 2).map((i) => i.id) })
await until(b.id, 'plan')
writeFileSync('/tmp/research-e2e.json', JSON.stringify({ ...ids, ideaGate: a.id, planGate: b.id, firstPaper: d.papers[0]?.id }))
console.log('seeded', a.id, b.id); c.close(); process.exit(0)
