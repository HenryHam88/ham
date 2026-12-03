import { describe, expect, test } from 'bun:test'
import type { SubagentSettings } from '@proma/shared'
import { DEFAULT_SUBAGENT_SETTINGS } from '../subagents/settings-core'
import type { ExternalWork } from '../subagents/manager'
import { Watchdog, type HiveTask } from './hive'
import { SubagentHive } from './hive-android8'
import type { LlmRequest, ResearchLlm } from './llm'
import { mockResearchReply } from './__mocks__/mock-research-llm'
import { setup, waitIdle } from './__mocks__/harness'
import { makeHarness } from '../subagents/test-support/harness'

const S = (over: Partial<SubagentSettings> = {}): SubagentSettings => ({ ...DEFAULT_SUBAGENT_SETTINGS, adaptive: false, ...over })
const ctl = () => new AbortController()
const llmOf = (f: (r: LlmRequest) => Promise<string> | string): ResearchLlm => ({ complete: async (r) => ({ text: await f(r), tokens: 10 }) })
const gateSpy = () => {
  const calls: string[] = []
  return { calls, gate: { waitCooldown: async () => {}, onRateLimit: (ch: string, ms?: number) => { calls.push(`429:${ch}:${ms ?? ''}`) }, onSuccess: (ch: string) => { calls.push(`ok:${ch}`) } } }
}
const task = (id: string, run: HiveTask<string>['run'], extra: Partial<HiveTask<string>> = {}): HiveTask<string> => ({ id, title: id, kind: 'light', run, preview: (r) => r, ...extra })

describe('科研 × android.8 子代理内核（SubagentHive）', () => {
  test('并发受「设置 → 子代理」限制，模型调用经过渠道闸门', async () => {
    let active = 0, peak = 0
    const g = gateSpy()
    const hive = new SubagentHive(llmOf(async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 15)); active--; return 'x' }), new Watchdog(0), { settings: () => S({ lightConcurrency: 3 }), gate: g.gate, channelOf: () => 'ch1' })
    const tasks = Array.from({ length: 10 }, (_, i) => task(`t${i}`, async (c) => (await c.llm.complete({ prompt: `p${i}`, stage: 'literature' })).text))
    const r = await hive.map(tasks, { stage: 'literature', label: '测试', concurrency: 16, signal: ctl().signal })
    expect(r.every((x) => x.ok)).toBe(true)
    expect(peak).toBeLessThanOrEqual(3)
    expect(g.calls.filter((c) => c === 'ok:ch1').length).toBe(10)
  })

  test('429 退避重试并通知闸门；其它错误按重试次数', async () => {
    let n = 0
    const g = gateSpy()
    const hive = new SubagentHive(llmOf(() => { if (++n <= 2) { const e = new Error('openai API 错误 (429): too many') as Error & { retryAfterMs?: number }; e.retryAfterMs = 5; throw e } return 'ok' }), new Watchdog(0), { settings: () => S(), gate: g.gate, channelOf: () => 'ch', timings: { retryBaseMs: 1, retryMaxMs: 5 } })
    const r = await hive.map([task('a', async (c) => (await c.llm.complete({ prompt: 'a', stage: 'writing' })).text)], { stage: 'writing', label: 'x', concurrency: 1, signal: ctl().signal, retries: 0 })
    expect(r[0]!.ok).toBe(true)
    expect(g.calls.filter((c) => c.startsWith('429:ch:5')).length).toBe(2)
    const bad = new SubagentHive(llmOf(() => { throw new Error('章节内容太短') }), new Watchdog(0), { settings: () => S(), channelOf: () => undefined, timings: { retryBaseMs: 1, retryMaxMs: 2 } })
    let calls = 0
    const r2 = await bad.map([task('b', async (c) => { calls++; return (await c.llm.complete({ prompt: 'b', stage: 'writing' })).text })], { stage: 'writing', label: 'x', concurrency: 1, signal: ctl().signal, retries: 1 })
    expect(r2[0]!.ok).toBe(false)
    expect(calls).toBe(2)
  })

  test('质检代理打回 → 带意见重做 → 通过；超过上限记监督提醒', async () => {
    const wd = new Watchdog(0)
    const llm = llmOf((r) => mockResearchReply(r.system ?? '', r.prompt))
    const hive = new SubagentHive(llm, wd, { settings: () => S({ qa: { enabled: true, model: null, sampleRate: 1, maxRedo: 2 } }), channelOf: () => undefined })
    const seen: Array<string | undefined> = []
    const t = task('sec', async (c) => { seen.push(c.feedback); return c.feedback ? '已有研究表明集成方法在部分数据集上更好 [@a]。' : '经典工作表明集成方法总能胜出 [@a]。' }, { qa: { brief: '写一节', summarize: (r) => ({ conclusion: r, sources: ['a'] }) } })
    const r = await hive.map([t], { stage: 'writing', label: '写', concurrency: 1, signal: ctl().signal })
    expect(r[0]!.value).toContain('部分数据集')
    expect(seen[0]).toBeUndefined()
    expect(seen[1]).toContain('绝对化')
    const stubborn = task('s2', async () => '经典工作表明集成方法总能胜出 [@a]。', { qa: { brief: '写一节', summarize: (x) => ({ conclusion: x }) } })
    const r2 = await hive.map([stubborn], { stage: 'writing', label: '写', concurrency: 1, signal: ctl().signal })
    expect(r2[0]!.ok).toBe(true)
    expect(wd.list().some((f) => f.kind === 'unsupported-claim' && /重做 2 次/.test(f.message))).toBe(true)
  })

  test('看门狗：卡住先重新分配，多次卡住后停止', async () => {
    const wd = new Watchdog(0)
    const hive = new SubagentHive(llmOf(() => 'x'), wd, { settings: () => S({ watchdog: { ...DEFAULT_SUBAGENT_SETTINGS.watchdog, stuckSeconds: 0.03 } }), channelOf: () => undefined, timings: { watchdogMs: 10 } })
    let starts = 0
    const hang = task('h', (c) => { starts++; return new Promise((_, rej) => c.signal.addEventListener('abort', () => rej(new Error('aborted')))) })
    const r = await hive.map([hang], { stage: 'literature', label: 'x', concurrency: 1, signal: ctl().signal })
    expect(r[0]!.ok).toBe(false)
    expect(starts).toBe(3)
    expect(r[0]!.error).toMatch(/卡住/)
    expect(wd.list().some((f) => f.kind === 'stall')).toBe(true)
  })

  test('登记到常驻进度通知；「全部停止」停掉这一批', async () => {
    const reg = new Map<string, ExternalWork>()
    let notified = 0
    const hive = new SubagentHive(llmOf(() => 'x'), new Watchdog(0), { settings: () => S({ lightConcurrency: 1 }), channelOf: () => undefined, register: (k, w) => { reg.set(k, w); return () => reg.delete(k) }, notify: () => { notified++ } })
    const slow = (id: string) => task(id, (c) => new Promise((res, rej) => { const t = setTimeout(() => res(id), 200); c.signal.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')) }) }))
    const p = hive.map([slow('a'), slow('b'), slow('c')], { stage: 'literature', label: '批', concurrency: 4, signal: ctl().signal })
    await new Promise((r) => setTimeout(r, 30))
    const w = [...reg.values()][0]!
    expect(w.progress()).toEqual({ running: 1, done: 0, total: 3, queued: 2 })
    w.stop('已从通知栏停止')
    const r = await p
    expect(r.every((x) => !x.ok)).toBe(true)
    expect(reg.size).toBe(0)
    expect(notified).toBeGreaterThan(0)
  })

  test('整条流水线跑在子代理内核上：完成、质检打回绝对化结论、核查仍抓到编造引用', async () => {
    const { store, engine } = setup({}, undefined, { hiveFactory: (llm, wd) => new SubagentHive(llm, wd, { settings: () => S({ qa: { enabled: true, model: null, sampleRate: 1, maxRedo: 1 } }), channelOf: () => undefined }) })
    const p = store.createProject({ title: '', topic: '深度学习在作物估产中的应用', runMode: 'auto', manuscriptType: 'review', citationStyle: 'gbt7714', budgetTokens: 0 })
    engine.start(p.id)
    await waitIdle(engine, p.id)
    const done = store.getProject(p.id)!
    expect(done.status).toBe('done')
    const runs = store.getRuns(p.id)
    expect(runs.length).toBeGreaterThan(3)
    expect(runs.every((r) => r.engine.includes('android.8'))).toBe(true)
    expect(runs.filter((r) => r.label === '分节写作').every((r) => r.failed === 0)).toBe(true)
    expect(runs.some((r) => r.tasks.some((t) => (t.retries ?? 0) > 0))).toBe(true)
    const report = store.getArtifact<{ checks: Array<{ citeKey: string; status: string }> }>(p.id, 'verification')!.data
    expect(report.checks.find((c) => c.citeKey === 'smith2019ensemble')?.status).toBe('hallucinated')
  })

  test('SubagentManager：外部工作计入进度通知，stopAll 一并停止，闸门共享', async () => {
    const h = makeHarness('http://127.0.0.1:9', { pi: false })
    const seen: Array<{ total: number; done: number; running: number }> = []
    h.manager.onProgress((p) => seen.push(p))
    let state = { running: 2, done: 1, total: 5, queued: 2 }, stopped = ''
    const off = h.manager.registerExternal('research:x', { progress: () => state, stop: (why) => { stopped = why } })
    expect(seen.at(-1)).toMatchObject({ runs: 1, running: 2, done: 1, total: 5 })
    state = { ...state, done: 3, running: 1 }
    h.manager.notifyExternalProgress()
    expect(seen.at(-1)).toMatchObject({ done: 3, running: 1 })
    h.manager.stopAll()
    expect(stopped).toBe('已从通知栏停止')
    off()
    expect(seen.at(-1)).toMatchObject({ runs: 0, total: 0 })
    expect(typeof h.manager.gate.waitCooldown).toBe('function')
  })
})
