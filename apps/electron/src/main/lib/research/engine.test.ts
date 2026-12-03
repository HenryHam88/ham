import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Manuscript, ResearchEvent, ResearchSettings, VerificationReport } from '@proma/shared'
import { ResearchHttp } from './http'
import { createLiteratureClients } from './literature'
import { ResearchStore } from './store'
import { ResearchEngine } from './engine'
import { createMockState, MOCK_BASE, mockScholarResponse } from './__mocks__/mock-scholar'
import { mockResearchReply } from './__mocks__/mock-research-llm'
import { estimateTokens } from './text'

export const TEST_SETTINGS: ResearchSettings = {
  defaultRunMode: 'auto', defaultManuscriptType: 'review', citationStyle: 'gbt7714', stageModels: {},
  sources: { openalex: true, semanticscholar: true, arxiv: true, crossref: true, web: false },
  budget: { maxTokens: 0, maxPapers: 12, maxSubagents: 8 }, maxRefineRounds: 1,
}

function setup(over: Partial<ResearchSettings> = {}, scholarState = createMockState()) {
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), 'research-e2e-')))
  const http = new ResearchHttp({ fetchFn: async (u) => mockScholarResponse(u, scholarState), sleep: async () => {}, maxRetries: 0, intervals: { openalex: 0, semanticscholar: 0, arxiv: 0, crossref: 0, datacite: 0 } })
  const clients = createLiteratureClients(http, { base: MOCK_BASE('http://mock') })
  const events: ResearchEvent[] = []
  const llm = { complete: async (r: { system?: string; prompt: string }) => { const text = mockResearchReply(r.system ?? '', r.prompt); return { text, tokens: estimateTokens(r.prompt) + estimateTokens(text) } } }
  const settings = { ...TEST_SETTINGS, ...over }
  const engine = new ResearchEngine({ store, llm, clients, settings: () => settings, emit: (e) => events.push(e), extractText: async () => 'Uncertainty quantification for agricultural yield models. Maria Garcia. 2021.' })
  return { store, engine, events, scholarState }
}

async function waitIdle(engine: ResearchEngine, id: string, ms = 20000): Promise<void> {
  const t0 = Date.now()
  await new Promise((r) => setTimeout(r, 20))
  while (engine.isRunning(id)) { if (Date.now() - t0 > ms) throw new Error('超时'); await new Promise((r) => setTimeout(r, 20)) }
}

describe('科研流水线（mock 文献接口 + mock 模型）', () => {
  test('全自动：六个阶段跑完，编造的引用与数字被抓住', async () => {
    const { store, engine, events } = setup()
    const p = store.createProject({ title: '', topic: '深度学习在作物估产中的应用', runMode: 'auto', manuscriptType: 'review', citationStyle: 'gbt7714', budgetTokens: 0 })
    const csvDir = store.dir(p.id)
    const csv = 'county,rain,yield\n' + Array.from({ length: 20 }, (_, i) => `c${i},${400 + i * 10},${(4 + i * 0.12 + (i % 3) * 0.1).toFixed(2)}`).join('\n')
    const att = store.addAttachment(p.id, { filename: 'yield.csv', mediaType: 'text/csv', data: Buffer.from(csv) })
    const proj = store.getProject(p.id)!; proj.attachments.push(att); store.saveProject(proj)
    void csvDir
    engine.start(p.id)
    await waitIdle(engine, p.id)
    const done = store.getProject(p.id)!
    expect(done.error).toBeUndefined()
    expect(done.status).toBe('done')
    expect(Object.values(done.stages).every((s) => s.status === 'done')).toBe(true)
    expect(done.title).toBe('深度学习作物估产研究')
    const papers = store.getPapers(p.id)
    expect(papers.filter((x) => x.screen === 'included').length).toBeGreaterThanOrEqual(5)
    expect(papers.filter((x) => x.screen === 'included').every((x) => x.card)).toBe(true)
    // 分支探索：两个方向，选评分高的
    expect(done.branches.length).toBe(2)
    expect(done.branches.every((b) => b.status === 'done')).toBe(true)
    const report = store.getArtifact<VerificationReport>(p.id, 'verification')!.data
    const ghost = report.checks.find((c) => c.citeKey === 'ghost2021soil')!
    expect(ghost.status).toBe('hallucinated')
    const fake = report.checks.find((c) => c.citeKey === 'smith2019ensemble')!
    expect(fake.status).toBe('hallucinated')
    expect(fake.layers.doi).toBe('fail')
    expect(store.getPapers(p.id).some((x) => x.citeKey === 'smith2019ensemble')).toBe(false)
    expect(report.findings.some((f) => f.kind === 'unsupported-number' && f.message.includes('37.5'))).toBe(true)
    const final = store.getArtifact<Manuscript>(p.id, 'manuscript')!.data
    const text = final.sections.map((s) => s.content).join('\n')
    expect(text).not.toContain('ghost2021soil')
    expect(text).not.toContain('smith2019ensemble')
    expect(text).not.toContain('37.5%')
    expect(report.claims.some((c) => c.excerpt && c.support === 'supported')).toBe(true)
    // 数据分析进了方案
    const plans = store.listVersions(p.id, 'plan', done.activeBranchId)
    expect(plans.length).toBe(1)
    expect(store.getKb(p.id).some((k) => k.category === 'decisions')).toBe(true)
    expect(store.getKb(p.id).some((k) => k.category === 'literature')).toBe(true)
    expect(events.some((e) => e.type === 'subagents' && e.run.done > 0)).toBe(true)
    expect(engine.listRuns(p.id).length).toBeGreaterThanOrEqual(5)
    expect(done.usage.tokens).toBeGreaterThan(0)
    expect(store.listVersions(p.id, 'manuscript').length).toBeGreaterThanOrEqual(2)
  })

  test('共同研究：在关口暂停，修改意见触发 REFINE，选想法与分支后继续', async () => {
    const { store, engine } = setup()
    const p = store.createProject({ title: '', topic: '深度学习在作物估产中的应用', runMode: 'copilot', manuscriptType: 'proposal', citationStyle: 'apa', budgetTokens: 0 })
    engine.start(p.id)
    await waitIdle(engine, p.id)
    let cur = store.getProject(p.id)!
    expect(cur.status).toBe('waiting')
    expect(cur.gate?.kind).toBe('scope')
    await engine.respondGate(p.id, { action: 'revise', feedback: '只关注玉米' })
    await waitIdle(engine, p.id)
    cur = store.getProject(p.id)!
    expect(cur.gate?.kind).toBe('scope')
    expect(cur.stages.scoping.refineRounds).toBe(1)
    expect(store.listVersions(p.id, 'scope').length).toBe(2)
    await engine.respondGate(p.id, { action: 'approve' })
    await waitIdle(engine, p.id)
    cur = store.getProject(p.id)!
    expect(cur.gate?.kind).toBe('idea')
    await expect(engine.respondGate(p.id, { action: 'approve', ideaIds: [] })).rejects.toThrow()
    await engine.respondGate(p.id, { action: 'approve', ideaIds: ['i1', 'i2', 'i3'] })
    await waitIdle(engine, p.id)
    cur = store.getProject(p.id)!
    expect(cur.gate?.kind).toBe('plan')
    expect(cur.branches.length).toBe(3)
    await engine.respondGate(p.id, { action: 'approve', branchId: 'b3' })
    await waitIdle(engine, p.id)
    cur = store.getProject(p.id)!
    expect(cur.activeBranchId).toBe('b3')
    expect(cur.gate?.kind).toBe('manuscript')
    await engine.respondGate(p.id, { action: 'approve' })
    expect(store.getProject(p.id)!.status).toBe('done')
  })

  test('预算：用完暂停在预算关口，追加后继续', async () => {
    const { store, engine } = setup()
    const p = store.createProject({ title: '', topic: '深度学习在作物估产中的应用', runMode: 'auto', manuscriptType: 'review', citationStyle: 'ieee', budgetTokens: 3000 })
    engine.start(p.id)
    await waitIdle(engine, p.id)
    const cur = store.getProject(p.id)!
    expect(cur.gate?.kind).toBe('budget')
    await engine.respondGate(p.id, { action: 'approve', extraBudget: 10_000_000 })
    await waitIdle(engine, p.id)
    expect(store.getProject(p.id)!.status).toBe('done')
  })

  test('来源宕机降级 + 停止后继续 + 中断恢复', async () => {
    const st = createMockState(); st.down.add('s2'); st.down.add('arxiv')
    const { store, engine } = setup({}, st)
    const p = store.createProject({ title: '', topic: '深度学习在作物估产中的应用', runMode: 'auto', manuscriptType: 'paper', citationStyle: 'gbt7714', budgetTokens: 0 })
    engine.start(p.id)
    engine.stop(p.id)
    await waitIdle(engine, p.id)
    expect(store.getProject(p.id)!.status).toBe('stopped')
    engine.start(p.id)
    await waitIdle(engine, p.id)
    const done = store.getProject(p.id)!
    expect(done.status).toBe('done')
    expect(store.getMessages(p.id).some((m) => m.role === 'decision' && /降级/.test(m.text))).toBe(true)
    // 中断恢复
    done.status = 'running'; store.saveProject(done)
    engine.recoverInterrupted()
    expect(store.getProject(p.id)!.status).toBe('stopped')
  })

  test('检索不到文献：REFINE 后 PIVOT 回界定', async () => {
    const st = createMockState(); for (const s of ['openalex', 's2', 'arxiv', 'crossref']) st.down.add(s)
    const { store, engine } = setup({}, st)
    const p = store.createProject({ title: '', topic: '深度学习在作物估产中的应用', runMode: 'auto', manuscriptType: 'review', citationStyle: 'gbt7714', budgetTokens: 0 })
    engine.start(p.id)
    await waitIdle(engine, p.id)
    const cur = store.getProject(p.id)!
    const decisions = store.getMessages(p.id).filter((m) => m.role === 'decision').map((m) => m.decision)
    expect(decisions).toContain('REFINE')
    expect(decisions).toContain('PIVOT')
    expect(cur.status).toBe('failed')
    expect(cur.error).toContain('找不到相关文献')
  })

  test('用户附加的论文进入文献库（全文卡片）', async () => {
    const { store, engine } = setup()
    const p = store.createProject({ title: '', topic: '深度学习在作物估产中的应用', runMode: 'auto', manuscriptType: 'review', citationStyle: 'gbt7714', budgetTokens: 0 })
    const a = store.addAttachment(p.id, { filename: 'garcia.pdf', mediaType: 'application/pdf', data: Buffer.from('%PDF-1.4') })
    const cur = store.getProject(p.id)!; cur.attachments.push(a); store.saveProject(cur)
    engine.start(p.id)
    await waitIdle(engine, p.id)
    const up = store.getPapers(p.id).find((x) => x.userAdded)!
    expect(up.card?.basis).toBe('fulltext')
    expect(up.screen).toBe('included')
  })
})
void writeFileSync
