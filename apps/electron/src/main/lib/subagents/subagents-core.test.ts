/**
 * 子代理运行内核：纯逻辑单元测试（设置、退避、AIMD / 调度、共享限流、联网访问、结果解析、看门狗、质检、投票、汇总、提示词、运行规格）
 */
import { describe, expect, test } from 'bun:test'
import { SUBAGENT_HARD_MAX } from '@proma/shared'
import type { FetchFn } from '../web-tools/search-core'
import { aggregateResults, chunk, type AggregateItem } from './aggregate'
import { Blackboard } from './blackboard'
import { AimdController, Scheduler } from './concurrency'
import { KeyedRateLimiter } from './keyed-limiter'
import type { LlmCaller, LlmTurnOutput } from './llm'
import { accumulateUsage, withIncludeUsage } from './llm'
import { buildSubagentSystemPrompt, buildTaskUserMessage, DISPATCH_TOOL_DESCRIPTION } from './prompts'
import { parseQaVerdict, shouldReview, stableFraction } from './qa'
import { extractJsonObject, resultFromText, validateResult } from './result-schema'
import { backoffDelay, classifyError, parseRetryAfter, RateLimitedError } from './retry'
import { expandTasks, parseDispatchInput, specHash } from './run-spec'
import { applySettingsPatch, DEFAULT_SUBAGENT_SETTINGS, normalizeSubagentSettings } from './settings-core'
import { findDuplicateBriefs, similarity, Watchdog, type WatchedTask } from './watchdog'
import { RunWebAccess } from './web-access'
import { tallyVotes } from './vote'

const out = (content: string, extra: Partial<LlmTurnOutput> = {}): LlmTurnOutput => ({ content, reasoning: '', thinkingBlocks: [], toolCalls: [], serverBlocks: [], usage: { input: 10, output: 5, cached: 0, estimated: false }, ...extra })

describe('settings-core', () => {
  test('默认值：轻量 8、完整 4、未开全力', () => {
    expect(DEFAULT_SUBAGENT_SETTINGS.lightConcurrency).toBe(8)
    expect(DEFAULT_SUBAGENT_SETTINGS.fullConcurrency).toBe(4)
    expect(DEFAULT_SUBAGENT_SETTINGS.fullPower).toBe(false)
  })
  test('夹紧：轻量 ≤500，完整未开全力 ≤16，开全力 ≤500', () => {
    const a = applySettingsPatch(DEFAULT_SUBAGENT_SETTINGS, { lightConcurrency: 9999, fullConcurrency: 99 })
    expect(a.lightConcurrency).toBe(SUBAGENT_HARD_MAX)
    expect(a.fullConcurrency).toBe(16)
    const b = applySettingsPatch(a, { fullPower: true, fullConcurrency: 9999 })
    expect(b.fullConcurrency).toBe(500)
    const c = applySettingsPatch(b, { fullPower: false })
    expect(c.fullConcurrency).toBeLessThanOrEqual(16)
  })
  test('嵌套补丁只改对应字段；非法值回落', () => {
    const a = applySettingsPatch(DEFAULT_SUBAGENT_SETTINGS, { qa: { sampleRate: 5 } })
    expect(a.qa.sampleRate).toBeLessThanOrEqual(1)
    expect(a.qa.enabled).toBe(DEFAULT_SUBAGENT_SETTINGS.qa.enabled)
    expect(normalizeSubagentSettings({ lightConcurrency: 'x' }).lightConcurrency).toBe(8)
    expect(normalizeSubagentSettings({ lightConcurrency: 0 }).lightConcurrency).toBeGreaterThanOrEqual(1)
  })
})

describe('retry', () => {
  test('指数退避 + 抖动，封顶，尊重 Retry-After', () => {
    expect(backoffDelay(1, { baseMs: 1000, jitter: 0, random: () => 0.5 })).toBe(1000)
    expect(backoffDelay(3, { baseMs: 1000, jitter: 0 })).toBe(4000)
    expect(backoffDelay(20, { baseMs: 1000, maxMs: 30_000, jitter: 0 })).toBe(30_000)
    const lo = backoffDelay(2, { baseMs: 1000, jitter: 0.5, random: () => 0 })
    const hi = backoffDelay(2, { baseMs: 1000, jitter: 0.5, random: () => 1 })
    expect(lo).toBe(1500); expect(hi).toBe(2500)
    expect(backoffDelay(1, { baseMs: 100 }, 5000)).toBe(5000)
  })
  test('Retry-After 解析与错误分类', () => {
    expect(parseRetryAfter('3')).toBe(3000)
    expect(parseRetryAfter(new Date(Date.now() + 10_000).toUTCString())).toBeGreaterThan(5000)
    expect(parseRetryAfter(null)).toBeUndefined()
    expect(classifyError(new RateLimitedError('x'))).toBe('rate_limit')
    expect(classifyError(Object.assign(new Error('a'), { name: 'AbortError' }))).toBe('abort')
    expect(classifyError(new Error('fetch failed: ECONNRESET'))).toBe('network')
  })
})

describe('AIMD 与调度', () => {
  test('慢启动 +1；429 减半（同一窗口只减一次）；之后线性增长', () => {
    let t = 0
    const a = new AimdController({ max: 64, initial: 4, now: () => t })
    for (let i = 0; i < 4; i++) a.onSuccess()
    expect(a.limit).toBe(8)
    a.onRateLimit(); a.onRateLimit()
    expect(a.limit).toBe(4)
    expect(a.cooldownRemaining()).toBeGreaterThan(0)
    t += 3000
    a.onRateLimit()
    expect(a.limit).toBe(2)
    a.onSuccess(); a.onSuccess()
    expect(a.limit).toBe(2)
    a.onSuccess()
    expect(a.limit).toBe(3)
  })
  test('全力模式：并发恒为上限，只短暂冷却', () => {
    const t = 0
    const a = new AimdController({ max: 500, fullPower: true, now: () => t })
    expect(a.limit).toBe(500)
    expect(a.onRateLimit()).toBe(1500)
    expect(a.limit).toBe(500)
  })
  test('调度器：按种类上限放行，完整名额满时轻量仍可运行', () => {
    const started: string[] = []
    const s = new Scheduler((k) => (k === 'full' ? 1 : 2), () => 100, () => false)
    for (const [id, kind] of [['f1', 'full'], ['f2', 'full'], ['l1', 'light'], ['l2', 'light'], ['l3', 'light']] as const) s.enqueue({ id, kind, channelId: 'c', start: () => started.push(id) })
    s.pump()
    expect(started).toEqual(['f1', 'l1', 'l2'])
    s.done('l1'); s.pump()
    expect(started).toContain('l3')
    s.done('f1'); s.pump()
    expect(started).toContain('f2')
    expect(s.cancel('nope')).toBe(false)
  })
})

describe('共享限流队列（搜索服务）', () => {
  test('并发上限：同时最多 2 个', async () => {
    const lim = new KeyedRateLimiter(() => ({ maxConcurrent: 2, minIntervalMs: 0 }))
    let active = 0; let peak = 0
    await Promise.all(Array.from({ length: 10 }, () => lim.run('k', async () => { active++; peak = Math.max(peak, active); await Bun.sleep(5); active-- })))
    expect(peak).toBe(2)
  })
  test('429：冷却退避后自动重试成功；并发减半', async () => {
    const lim = new KeyedRateLimiter(() => ({ maxConcurrent: 4, minIntervalMs: 0 }), { backoff: { baseMs: 5, maxMs: 20 } })
    let calls = 0
    const waits: number[] = []
    const r = await lim.run('svc', async () => { if (++calls <= 2) throw new RateLimitedError('429'); return 'ok' }, undefined, ({ attempt }) => waits.push(attempt))
    expect(r).toBe('ok')
    expect(waits).toEqual([1, 2])
    const st = lim.stats().find((x) => x.key === 'svc')!
    expect(st.rateLimited).toBe(2)
    expect(st.current).toBe(1)
  })
  test('超过重试上限把限流错误交回调用方', async () => {
    const lim = new KeyedRateLimiter(() => ({ maxConcurrent: 1, minIntervalMs: 0 }), { maxRetries: 2, backoff: { baseMs: 1, maxMs: 2 } })
    await expect(lim.run('x', async () => { throw new RateLimitedError('429') })).rejects.toBeInstanceOf(RateLimitedError)
  })
  test('最小间隔', async () => {
    const lim = new KeyedRateLimiter(() => ({ maxConcurrent: 5, minIntervalMs: 30 }))
    const starts: number[] = []
    await Promise.all(Array.from({ length: 3 }, () => lim.run('q', async () => { starts.push(Date.now()) })))
    expect(starts[2]! - starts[0]!).toBeGreaterThanOrEqual(55)
  })
  test('取消排队中的调用', async () => {
    const lim = new KeyedRateLimiter(() => ({ maxConcurrent: 1, minIntervalMs: 0 }))
    const ctrl = new AbortController()
    const first = lim.run('a', () => Bun.sleep(30))
    const second = lim.run('a', async () => 'never', ctrl.signal)
    ctrl.abort()
    await expect(second).rejects.toThrow()
    await first
    expect(lim.stats()[0]!.active).toBe(0)
  })
})

function mockFetch(handler: (url: string) => Response | Promise<Response>): { fn: FetchFn; calls: string[] } {
  const calls: string[] = []
  const fn = (async (input: string | URL | Request) => { const url = String(input instanceof Request ? input.url : input); calls.push(url); return handler(url) }) as unknown as FetchFn
  return { fn, calls }
}
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } })

describe('子代理联网（RunWebAccess）', () => {
  const fastLimiter = () => new KeyedRateLimiter(() => ({ maxConcurrent: 3, minIntervalMs: 0 }), { backoff: { baseMs: 5, maxMs: 20 } })
  test('搜索服务 429 → 共享队列退避重试 → 成功', async () => {
    let n = 0
    const m = mockFetch(() => (++n <= 2 ? json({ error: 'rate' }, 429, { 'retry-after': '0' }) : json({ results: [{ title: 'A', url: 'https://a.com', snippet: 's' }] })))
    const waits: string[] = []
    const web = new RunWebAccess({ resolveProvider: () => [{ id: 'deepseek', kind: 'deepseek' as const, label: 'deepseek', key: 'k' }], fetchFn: async () => m.fn, deepseekFetchKey: () => undefined, limiter: fastLimiter() })
    const text = await web.search('安卓 数据库', 5, undefined, { onWait: (t) => waits.push(t) })
    expect(text).toContain('https://a.com')
    expect(m.calls.length).toBe(3)
    expect(waits.length).toBe(2)
    expect(waits[0]).toContain('限流')
  })
  test('持续 429 → 明确的「持续限流」错误（不无限重试）', async () => {
    const m = mockFetch(() => json({}, 429))
    const lim = new KeyedRateLimiter(() => ({ maxConcurrent: 3, minIntervalMs: 0 }), { maxRetries: 2, backoff: { baseMs: 1, maxMs: 2 } })
    const web = new RunWebAccess({ resolveProvider: () => [{ id: 'tavily', kind: 'tavily' as const, label: 'tavily', key: 'k' }], fetchFn: async () => m.fn, deepseekFetchKey: () => undefined, limiter: lim })
    await expect(web.search('q', 5)).rejects.toThrow(/持续限流/)
  })
  test('运行内相同搜索词合并（只请求一次），统计重复', async () => {
    const m = mockFetch(() => json({ results: [{ title: 'A', url: 'https://a.com', snippet: 's' }] }))
    const web = new RunWebAccess({ resolveProvider: () => [{ id: 'deepseek', kind: 'deepseek' as const, label: 'deepseek', key: 'k' }], fetchFn: async () => m.fn, deepseekFetchKey: () => undefined, limiter: fastLimiter() })
    await Promise.all([web.search('Same  Query', 5), web.search('same query', 5), web.search('same query ', 5)])
    expect(m.calls.length).toBe(1)
    expect(web.duplicateSearches).toBe(2)
  })
  test('没有搜索服务 → 明确提示', async () => {
    const web = new RunWebAccess({ resolveProvider: () => [], fetchFn: async () => mockFetch(() => json({})).fn, deepseekFetchKey: () => undefined, limiter: fastLimiter() })
    await expect(web.search('q', 5)).rejects.toThrow(/尚未配置搜索服务/)
  })
  test('WebFetch 拦截本机 / 局域网地址', async () => {
    const m = mockFetch(() => new Response('<html><title>x</title><body>hi</body></html>', { headers: { 'content-type': 'text/html' } }))
    const web = new RunWebAccess({ resolveProvider: () => [], fetchFn: async () => m.fn, deepseekFetchKey: () => undefined, limiter: fastLimiter() })
    for (const u of ['http://127.0.0.1:8080/', 'http://192.168.1.2/', 'http://localhost/', 'http://10.0.0.1/a']) await expect(web.fetch(u)).rejects.toThrow()
    expect(m.calls.length).toBe(0)
  })
  test('WebFetch 429 后重试成功', async () => {
    let n = 0
    const m = mockFetch(() => (++n === 1 ? new Response('busy', { status: 429 }) : new Response('<html><title>T</title><body><p>正文内容</p></body></html>', { headers: { 'content-type': 'text/html' } })))
    const web = new RunWebAccess({ resolveProvider: () => [], fetchFn: async () => m.fn, deepseekFetchKey: () => undefined, limiter: fastLimiter() })
    expect(await web.fetch('https://example.com/a')).toContain('正文内容')
    expect(n).toBe(2)
  })
})

describe('结构化结果', () => {
  test('宽松校验：字符串转数组、百分比置信度', () => {
    const v = validateResult({ conclusion: 'c', evidence: 'e', sources: 'https://a', confidence: 80 })
    expect(v.ok).toBe(true)
    expect(v.result?.evidence).toEqual(['e'])
    expect(v.result?.confidence).toBe(0.8)
  })
  test('缺结论 / 投票缺答案 → 失败', () => {
    expect(validateResult({ evidence: [] }).ok).toBe(false)
    expect(validateResult({ conclusion: 'c', evidence: [], sources: [], confidence: 0.5 }, { requireAnswer: true }).ok).toBe(false)
  })
  test('从文本提取 JSON / 纯文本兜底', () => {
    expect(extractJsonObject('前言 ```json\n{"a":1}\n``` 后记')).toEqual({ a: 1 })
    const r = resultFromText('只是一段文字')
    expect(r.formatOk).toBe(false)
    expect(r.result.confidence).toBe(0.3)
  })
})

describe('看门狗', () => {
  const cfg = { stuckMs: 1000, timeoutMs: 60_000, perTaskTokenBudget: 1000, burnRatePerMinute: 0, runTokenBudget: 0, fullPower: false }
  const task = (over: Partial<WatchedTask>): WatchedTask => ({ id: 'T1', status: 'running', brief: '调研安卓数据库', startedAt: 1, lastProgressAt: 1, attemptsStuck: 0, tokens: 0, tools: [], ...over })
  test('卡住 → 重新分配；多次卡住 → 停止', () => {
    const w = new Watchdog(cfg)
    expect(w.check([task({})], 0, 2000)[0]).toMatchObject({ kind: 'stuck', action: 'reassign' })
    expect(w.check([task({ attemptsStuck: 2 })], 0, 2000)[0]).toMatchObject({ kind: 'stuck', action: 'stop' })
  })
  test('超时、超预算 → 停止', () => {
    const w = new Watchdog(cfg)
    expect(w.check([task({ lastProgressAt: 70_000 })], 0, 70_001)[0]).toMatchObject({ kind: 'timeout', action: 'stop' })
    expect(w.check([task({ lastProgressAt: 10, tokens: 5000 })], 0, 20)[0]).toMatchObject({ kind: 'budget', action: 'stop' })
  })
  test('原地打转：3 次提醒（带 nudge，只提醒一次），5 次停止', () => {
    const w = new Watchdog(cfg)
    const sig = (n: number) => Array.from({ length: n }, (_, i) => ({ name: 'WebSearch', key: 'same', text: '安卓数据库', at: i }))
    const a = w.check([task({ lastProgressAt: 10, tools: sig(3) })], 0, 20)
    expect(a[0]).toMatchObject({ kind: 'loop', action: 'warn' })
    expect(a[0]!.nudge).toContain('submit_result')
    expect(w.check([task({ lastProgressAt: 10, tools: sig(3) })], 0, 20)).toHaveLength(0)
    expect(w.check([task({ lastProgressAt: 10, tools: sig(5) })], 0, 20)[0]).toMatchObject({ kind: 'loop', action: 'stop' })
  })
  test('跑偏：连续 4 次与任务无关的搜索 → 提醒', () => {
    const w = new Watchdog(cfg)
    const tools = ['足球比分', '明星八卦', '天气预报', '股票行情'].map((q, i) => ({ name: 'WebSearch', key: q, text: q, at: i }))
    expect(w.check([task({ lastProgressAt: 10, tools })], 0, 20)[0]).toMatchObject({ kind: 'drift', action: 'warn' })
  })
  test('运行预算与消耗速度', () => {
    const w = new Watchdog({ ...cfg, runTokenBudget: 100, burnRatePerMinute: 1000 })
    w.check([], 0, 0)
    const acts = w.check([], 200, 10_000)
    expect(acts.map((x) => x.kind).sort()).toEqual(['budget', 'burn_rate'])
    expect(acts.find((x) => x.kind === 'burn_rate')!.action).toBe('throttle')
  })
  test('重复任务说明检测（同投票组除外）', () => {
    expect(similarity('调研 SQLite 在安卓上的优缺点', '调研 SQLite 在安卓上的优缺点')).toBe(1)
    const d = findDuplicateBriefs([{ id: 'a', brief: '调研 SQLite 在安卓上的优缺点' }, { id: 'b', brief: '调研 SQLite 在安卓上的优缺点。' }, { id: 'c', brief: '完全不同的任务内容描述' }, { id: 'v1', brief: 'x y z', voteGroup: 'V' }, { id: 'v2', brief: 'x y z', voteGroup: 'V' }])
    expect(d).toEqual([['a', 'b']])
  })
})

describe('质检', () => {
  test('抽查：重要 / 少量 / 低置信 / 格式错 / 联网无来源 必查，其余按比例', () => {
    const base = { taskId: 'x', formatOk: true, usedWeb: false, sourcesCount: 1, confidence: 0.9 }
    expect(shouldReview({ ...base, important: true }, { total: 100, sampleRate: 0 })).toBe(true)
    expect(shouldReview(base, { total: 5, sampleRate: 0 })).toBe(true)
    expect(shouldReview({ ...base, confidence: 0.2 }, { total: 100, sampleRate: 0 })).toBe(true)
    expect(shouldReview({ ...base, usedWeb: true, sourcesCount: 0 }, { total: 100, sampleRate: 0 })).toBe(true)
    expect(shouldReview(base, { total: 100, sampleRate: 0 })).toBe(false)
    const ids = Array.from({ length: 1000 }, (_, i) => `T${i}`)
    const frac = ids.filter((id) => stableFraction(id) < 0.3).length / ids.length
    expect(frac).toBeGreaterThan(0.2); expect(frac).toBeLessThan(0.4)
  })
  test('解析结论：pass 但有检查项不合格 → fail；乱码 → unsure', () => {
    expect(parseQaVerdict('{"verdict":"pass","checks":{"on_task":true,"no_fabrication":false},"reasons":["编造了数字"]}').verdict).toBe('fail')
    expect(parseQaVerdict('```json\n{"verdict":"fail","checks":{},"reasons":["缺少来源"]}\n```').reasons).toEqual(['缺少来源'])
    expect(parseQaVerdict('看不懂').verdict).toBe('unsure')
  })
})

describe('投票', () => {
  test('严格多数（≥2 票）', () => {
    expect(tallyVotes([{ taskId: 'a', answer: '42' }, { taskId: 'b', answer: ' 42。' }, { taskId: 'c', answer: '41' }])).toMatchObject({ agreed: true, winner: '42' })
    expect(tallyVotes([{ taskId: 'a', answer: 'A' }, { taskId: 'b', answer: 'B' }, { taskId: 'c', answer: 'C' }]).agreed).toBe(false)
    expect(tallyVotes([{ taskId: 'a', answer: 'A' }, { taskId: 'b', answer: 'A' }, { taskId: 'c', answer: 'B' }, { taskId: 'd', answer: 'B' }]).agreed).toBe(false)
  })
})

describe('汇总', () => {
  const items = (n: number, len = 50): AggregateItem[] => Array.from({ length: n }, (_, i) => ({ id: `T${i}`, title: `任务${i}`, status: 'done', result: { conclusion: `结论${i} ${'x'.repeat(len)}`, evidence: [], sources: [`https://s${i}.com`], confidence: 0.8 } }))
  test('结果少：直接交给主 Agent，不调用模型', async () => {
    let calls = 0
    const call: LlmCaller = async () => { calls++; return out('x') }
    const r = await aggregateResults(items(3), { goal: 'g', call, target: { channelId: 'c', channelName: 'c', provider: 'openai', baseUrl: '', apiKey: '', modelId: 'm' } })
    expect(r.mode).toBe('direct'); expect(calls).toBe(0)
  })
  test('结果多：分层 map-reduce', async () => {
    const seen: string[] = []
    const call: LlmCaller = async (_t, i) => {
      if (i.system.includes('merge several')) { seen.push('map'); return out(JSON.stringify({ summary: '部分汇总', key_findings: ['f'], sources: ['https://s.com'], conflicts: [], gaps: [] })) }
      seen.push('final'); return out('最终报告')
    }
    const r = await aggregateResults(items(120, 400), { goal: 'g', call, target: { channelId: 'c', channelName: 'c', provider: 'openai', baseUrl: '', apiKey: '', modelId: 'm' }, batchSize: 10 })
    expect(r.mode).toBe('map-reduce')
    expect(r.text).toContain('最终报告')
    expect(r.levels).toBeGreaterThanOrEqual(2)
    expect(seen.filter((s) => s === 'map').length).toBeGreaterThanOrEqual(12)
    expect(seen[seen.length - 1]).toBe('final')
  })
  test('汇总模型失败 → 兜底拼接，不丢结果', async () => {
    const call: LlmCaller = async () => { throw new Error('boom') }
    const r = await aggregateResults(items(80, 400), { goal: 'g', call, target: { channelId: 'c', channelName: 'c', provider: 'openai', baseUrl: '', apiKey: '', modelId: 'm' } })
    expect(r.mode).toBe('fallback')
    expect(r.text).toContain('T79')
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
  })
})

describe('提示词与运行规格', () => {
  test('同一运行同一种类的系统提示词逐字节相同（DeepSeek 前缀缓存）', () => {
    const c = { goal: 'g', context: 'ctx', kind: 'light' as const, nativeWeb: false, searchAvailable: true, date: '2026-12-03' }
    expect(buildSubagentSystemPrompt(c)).toBe(buildSubagentSystemPrompt({ ...c }))
    expect(buildSubagentSystemPrompt(c)).not.toContain('T1')
    expect(buildSubagentSystemPrompt({ ...c, kind: 'full' })).toContain('Bash')
    expect(buildTaskUserMessage({ id: 'T1', title: 't', brief: 'b', kind: 'light' })).toContain('T1')
    expect(DISPATCH_TOOL_DESCRIPTION).toMatch(/effort|简单|simple/i)
  })
  test('参数校验：缺 goal / 空 brief / 超过 500（含投票展开）', () => {
    expect(parseDispatchInput({ tasks: [{ brief: 'x' }] })).toHaveProperty('error')
    expect(parseDispatchInput({ goal: 'g', tasks: [{ brief: '' }] })).toHaveProperty('error')
    expect(parseDispatchInput({ goal: 'g', tasks: Array.from({ length: 200 }, (_, i) => ({ brief: `b${i}`, votes: 3 })) })).toHaveProperty('error')
    const ok = parseDispatchInput({ goal: 'g', tasks: [{ id: 'A', brief: 'x', votes: 9 }, { id: 'A', brief: 'y', kind: 'full' }] })
    if ('error' in ok) throw new Error(ok.error)
    expect(ok.tasks[0]!.votes).toBe(5)
    expect(ok.tasks[1]!.id).toBe('A_2')
    expect(ok.expandedCount).toBe(6)
    expect(expandTasks(ok.tasks).map((t) => t.id)).toEqual(['A.v1', 'A.v2', 'A.v3', 'A.v4', 'A.v5', 'A_2'])
    expect(specHash('s', 'g', ok.tasks)).toBe(specHash('s', 'g', ok.tasks))
    expect(specHash('s2', 'g', ok.tasks)).not.toBe(specHash('s', 'g', ok.tasks))
  })
  test('黑板：同任务同主题覆盖，按关键词读取', () => {
    const b = new Blackboard()
    b.write('T1', '定价', '每月 10 元')
    b.write('T1', '定价', '每月 12 元')
    b.write('T2', '性能', '读写快')
    expect(b.read({}).length).toBe(2)
    expect(b.read({ query: '定价' })[0]!.note).toBe('每月 12 元')
    expect(b.read({ excludeTask: 'T1' }).map((e) => e.taskId)).toEqual(['T2'])
  })
  test('usage 累积与 include_usage 白名单', () => {
    const acc = { input: 0, output: 0, cached: 0, seen: false }
    accumulateUsage(acc, { usage: { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 80 } })
    expect(acc).toMatchObject({ input: 100, output: 20, seen: true })
    expect(JSON.parse(withIncludeUsage('{"stream":true,"messages":[]}', 'openai')).stream_options).toEqual({ include_usage: true })
    expect(withIncludeUsage('{"stream":true}', 'anthropic')).toBe('{"stream":true}')
  })
})
