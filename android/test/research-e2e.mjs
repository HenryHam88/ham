#!/usr/bin/env node
/**
 * 科研模式宿主端到端测试（**mock 文献接口 + mock 模型**，见 research-mocks.ts）。
 * 前置：research-mocks.ts 在 :18093；宿主内核在 :28909（独立 HOME，环境变量把学术接口指向 mock）。
 * 流程：建 mock 渠道 → 科研设置 → 共同研究模式建项目（带 CSV）→ 逐个关口确认（选 2 个想法 → 2 个分支）→
 *       核查 → 导出 docx / pdf / md / tex → 检查编造引用被删、存疑数字被标；另建一个全自动项目跑完。
 * 输出 /tmp/research-e2e.json（截图场景用的项目 ID）。
 */
import { connectProma } from './proma-ws.mjs'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
const [base = 'http://127.0.0.1:28909', token = 'research-host-token-0123456789abcdef', mock = 'http://127.0.0.1:18093'] = process.argv.slice(2)
const c = await connectProma(base, token, 'research-e2e')
if (!c) { console.error('连不上内核'); process.exit(2) }
const results = []
const ok = (name, cond, detail = '') => { results.push({ name, ok: !!cond, detail }); console.log(cond ? 'PASS' : 'FAIL', name, detail) }
const inv = async (ch, ...a) => { const r = await c.inv(ch, ...a); if (!r.ok) throw new Error(`${ch}: ${r.e?.message}`); return r.v }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(id, pred, ms = 240000) {
  const t0 = Date.now()
  for (;;) { const d = await inv('research:get', id); if (pred(d)) return d; if (d.project.status === 'failed') throw new Error('项目失败：' + d.project.error); if (Date.now() - t0 > ms) throw new Error('超时：' + d.project.status + ' ' + d.project.currentStage); await sleep(700) }
}

await inv('settings:update', { onboardingCompleted: true, onboardingVersion: 2 })
let ch = (await inv('channel:list')).find((x) => x.name === 'Mock Research')
if (!ch) ch = await inv('channel:create', { name: 'Mock Research', provider: 'openai', baseUrl: `${mock}/v1`, apiKey: 'sk-mock', models: [{ id: 'mock-research', name: 'Mock Research', enabled: true }], enabled: true })
const st = await inv('research:set-settings', { defaultModel: { channelId: ch.id, modelId: 'mock-research' }, contactEmail: 'test@example.com', sources: { web: false }, budget: { maxPapers: 12 } })
ok('设置保存', st.defaultModel?.modelId === 'mock-research' && st.contactEmail === 'test@example.com' && st.sources.web === false)
const health = await inv('research:sources-health')
ok('文献源健康', health.filter((h) => h.state === 'ok').length >= 4, health.map((h) => `${h.source}:${h.state}`).join(' '))

const csv = 'county,region,rain,yield\n' + Array.from({ length: 30 }, (_, i) => `c${i},${['north', 'south', 'east'][i % 3]},${400 + i * 10},${(4 + i * 0.12 + (i % 3) * 0.3).toFixed(2)}`).join('\n')
const t0 = Date.now()
const p = await inv('research:create', { topic: '深度学习在作物估产中的应用', runMode: 'copilot', manuscriptType: 'review', citationStyle: 'gbt7714', attachments: [{ filename: 'county-yield.csv', mediaType: 'text/csv', data: Buffer.from(csv).toString('base64') }] })
let d = await until(p.id, (x) => x.project.gate?.kind === 'scope')
ok('关口 1：界定问题', d.scope?.data.questions.length > 0, d.scope?.data.title)
await inv('research:gate', p.id, { action: 'revise', feedback: '聚焦 2018 年以后的研究' })
d = await until(p.id, (x) => x.project.gate?.kind === 'scope' && x.project.stages.scoping.refineRounds >= 1)
ok('REFINE：按意见重做界定', d.messages.some((m) => m.role === 'decision' && m.decision === 'REFINE'))
await inv('research:gate', p.id, { action: 'approve' })
d = await until(p.id, (x) => x.project.gate?.kind === 'idea')
const inc = d.papers.filter((x) => x.screen === 'included')
ok('文献检索 + 筛选 + 卡片', inc.length >= 5 && inc.every((x) => x.card), `${inc.length}/${d.papers.length} 篇纳入`)
ok('子代理批次', d.runs.length >= 3 && d.runs.every((r) => r.finishedAt), d.runs.map((r) => `${r.label}:${r.done}/${r.total}`).join(' | '))
ok('子代理内核（android.8）', d.runs.every((r) => /android\.8/.test(r.engine)), [...new Set(d.runs.map((r) => r.engine))].join(','))
ok('综述：想法', d.synthesis?.data.ideas.length >= 2)
await inv('research:gate', p.id, { action: 'approve', ideaIds: d.synthesis.data.ideas.slice(0, 2).map((i) => i.id) })
d = await until(p.id, (x) => x.project.gate?.kind === 'plan')
ok('两个分支各做方案', d.project.branches.length === 2 && d.project.branches.every((b) => b.status === 'done'))
const plan = Object.values(d.plans)[0]?.data
ok('数据分析', plan?.analysis?.tests.length > 0, `engine=${plan?.analysis?.engine} tests=${plan?.analysis?.tests.length} charts=${plan?.analysis?.charts.length}`)
const best = [...d.project.branches].sort((a, b) => (b.review?.feasibility ?? 0) - (a.review?.feasibility ?? 0))[0]
await inv('research:gate', p.id, { action: 'approve', branchId: best.id })
d = await until(p.id, (x) => x.project.gate?.kind === 'manuscript')
const rep = d.verification.data
ok('核查：编造引用被删', rep.checks.some((x) => x.status === 'hallucinated' && x.action === 'removed'), JSON.stringify(rep.summary))
ok('核查：未知引用键被抓', rep.findings.some((f) => f.kind === 'unknown-citation'))
ok('核查：无出处数字被标', rep.findings.some((f) => f.kind === 'unsupported-number'))
ok('文稿无编造引用', !JSON.stringify(d.manuscript.data).includes('ghost2021soil') && !JSON.stringify(d.manuscript.data).includes('smith2019ensemble'))
writeFileSync('/tmp/research-e2e.json', JSON.stringify({ copilot: p.id, channel: ch.id }))
await inv('research:gate', p.id, { action: 'approve' })
d = await until(p.id, (x) => x.project.status === 'done')
ok('共同研究模式完成', d.project.status === 'done', `${Math.round((Date.now() - t0) / 1000)} s，${d.project.usage.tokens} tokens，${d.project.usage.subagents} 个子代理`)
for (const f of ['md', 'tex', 'docx', 'pdf']) {
  try { const r = await inv('research:export', p.id, f, {}); const head = readFileSync(r.path).subarray(0, 5).toString('latin1'); ok(`导出 ${f}`, statSync(r.path).size > 500 && (f === 'pdf' ? head === '%PDF-' : f === 'md' ? true : head.startsWith('PK')), `${r.name} ${r.size} B`) } catch (e) { ok(`导出 ${f}`, false, e.message) }
}
// 编辑 + 版本 + 撤回
const ms = d.manuscript.data
await inv('research:save-manuscript', p.id, { ...ms, sections: ms.sections.map((s, i) => (i === 0 ? { ...s, content: s.content + '\n\n（手动补充一句。）' } : s)) }, ms.sections[0].id)
const vers = await inv('research:versions', p.id, 'manuscript')
await inv('research:restore', p.id, 'manuscript', vers[vers.length - 2].version)
const after = await inv('research:artifact', p.id, 'manuscript')
ok('编辑 → 撤回', !after.data.sections[0].content.includes('手动补充') && (await inv('research:versions', p.id, 'manuscript')).length === vers.length + 1)
await inv('research:kb-add', p.id, { category: 'notes', title: '测试笔记', body: '内容' })

// 全自动 + 一个源宕机
await fetch(`${mock}/__down?svc=arxiv&on=1`)
const a = await inv('research:create', { topic: '大语言模型幻觉的检测方法', runMode: 'auto', manuscriptType: 'proposal', citationStyle: 'apa' })
const da = await until(a.id, (x) => x.project.status === 'done', 400000)
ok('全自动模式（arXiv 宕机降级）', da.project.status === 'done' && da.messages.some((m) => /arxiv.*(降级|补足)/.test(m.text)) && da.papers.every((x) => !x.sources.includes('arxiv')), da.messages.filter((m) => /arxiv/.test(m.text)).map((m) => m.text.slice(0, 60)).join(' | '))
await fetch(`${mock}/__down?svc=arxiv&on=0`)
// 停止 / 继续
const s = await inv('research:create', { topic: '城市绿地对居民心理健康的影响', runMode: 'auto' })
await sleep(1500); await inv('research:stop', s.id)
const ds = await until(s.id, (x) => x.project.status === 'stopped', 30000)
ok('停止', ds.project.status === 'stopped')
await inv('research:start', s.id)
await until(s.id, (x) => x.project.status === 'done', 400000)
ok('继续跑完', true)
writeFileSync('/tmp/research-e2e.json', JSON.stringify({ copilot: p.id, auto: a.id, stopped: s.id, channel: ch.id }))
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
writeFileSync('/tmp/research-e2e-results.json', JSON.stringify(results, null, 1))
c.close(); process.exit(failed.length ? 1 : 0)
