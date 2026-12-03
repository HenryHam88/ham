/**
 * 子代理管理器测试夹具：真实 HTTP mock 模型 + 内存持久化（深拷贝，模拟落盘）+ 广播记录。
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SubagentRunUpdate, SubagentSettings } from '@proma/shared'
import type { FetchFn } from '../../web-tools/search-core'
import { KeyedRateLimiter } from '../keyed-limiter'
import { createCoreLlmCaller, type LlmTarget } from '../llm'
import { SubagentManager, type ManagerDeps, type RunPersistence } from '../manager'
import type { RunSpec, TaskSpec } from '../run-spec'
import { DEFAULT_SUBAGENT_SETTINGS } from '../settings-core'
import type { RunRecord } from '../store'
import type { PiToolFactory } from '../tools'

/** 真实 Pi 工具定义；其它测试文件用 mock.module 替换过该包时（bun 的模块 mock 跨文件生效），按真实文件路径加载 */
async function loadPiTools(): Promise<PiToolFactory> {
  const mod = (await import('@earendil-works/pi-coding-agent')) as unknown as Partial<PiToolFactory>
  if (typeof mod.createReadToolDefinition === 'function') return mod as PiToolFactory
  const path = Bun.resolveSync('@earendil-works/pi-coding-agent', import.meta.dir)
  return (await import(`${path}?real`)) as unknown as PiToolFactory
}

export class MemoryPersistence implements RunPersistence {
  files = new Map<string, { data: string; mtime: number }>()
  saves = 0
  save(run: RunRecord): void { this.saves++; this.files.set(run.runId, { data: JSON.stringify(run), mtime: Date.now() }) }
  load(runId: string): RunRecord | null { const f = this.files.get(runId); return f ? (JSON.parse(f.data) as RunRecord) : null }
  list(): Array<{ runId: string; mtime: number }> { return [...this.files.entries()].map(([runId, f]) => ({ runId, mtime: f.mtime })).sort((a, b) => b.mtime - a.mtime) }
  /** 模拟进程被杀：拿到此刻落盘的快照 */
  snapshot(): MemoryPersistence { const p = new MemoryPersistence(); for (const [k, v] of this.files) p.files.set(k, { ...v }); return p }
}

export interface Harness {
  manager: SubagentManager
  settings: SubagentSettings
  persistence: MemoryPersistence
  updates: SubagentRunUpdate[]
  cwd: string
  spec: (tasks: Array<Partial<TaskSpec> & { brief: string }>, over?: Partial<RunSpec>) => RunSpec
}

export function makeHarness(mockUrl: string, opts: { settings?: Partial<SubagentSettings>; persistence?: MemoryPersistence; searchUrl?: string; models?: number; pi?: boolean } = {}): Harness {
  const settings: SubagentSettings = {
    ...DEFAULT_SUBAGENT_SETTINGS,
    ...opts.settings,
    qa: { ...DEFAULT_SUBAGENT_SETTINGS.qa, ...opts.settings?.qa },
    watchdog: { ...DEFAULT_SUBAGENT_SETTINGS.watchdog, ...opts.settings?.watchdog },
    maxTurns: { ...DEFAULT_SUBAGENT_SETTINGS.maxTurns, ...opts.settings?.maxTurns },
  }
  const persistence = opts.persistence ?? new MemoryPersistence()
  const updates: SubagentRunUpdate[] = []
  const cwd = mkdtempSync(join(tmpdir(), 'proma-sub-'))
  const target = (modelId: string): LlmTarget => ({ channelId: 'mock', channelName: 'Mock', provider: 'openai', baseUrl: `${mockUrl}/v1`, apiKey: 'sk', modelId })
  const models = Array.from({ length: opts.models ?? 2 }, (_, i) => ({ channelId: 'mock', modelId: i === 0 ? 'mock-a' : 'mock-b', label: `Mock · ${i === 0 ? 'A' : 'B'}`, provider: 'openai' }))
  const searchFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = String(input instanceof Request ? input.url : input)
    if (u.includes('api.deepseek.com/v1/tools/search')) return fetch(`${mockUrl}/search`, init)
    return fetch(input, init)
  }) as unknown as FetchFn
  const deps: ManagerDeps = {
    settings: () => settings,
    createCaller: (gate) => createCoreLlmCaller({ gate, timeoutMs: 20_000 }),
    resolveTarget: async (ref) => target(ref.modelId),
    listCandidates: () => models,
    webDeps: {
      resolveProvider: () => [{ id: 'deepseek', kind: 'deepseek', label: 'DeepSeek 搜索', key: 'k' }],
      fetchFn: async () => searchFetch,
      deepseekFetchKey: () => undefined,
      limiter: new KeyedRateLimiter(() => ({ maxConcurrent: 4, minIntervalMs: 0 }), { backoff: { baseMs: 10, maxMs: 50 } }),
    },
    ...(opts.pi !== false ? { piTools: loadPiTools } : {}),
    persistence,
    broadcast: (u) => { updates.push(u) },
    timings: { watchdogMs: 100, broadcastMs: 50, saveMs: 30, pumpMs: 100, confirmTimeoutMs: 5000, retryBaseMs: 20, retryMaxMs: 100 },
  }
  const manager = new SubagentManager(deps)
  const spec = (tasks: Array<Partial<TaskSpec> & { brief: string }>, over: Partial<RunSpec> = {}): RunSpec => ({
    sessionId: 'session-1',
    goal: '测试目标',
    tasks: tasks.map((t, i) => ({ id: t.id ?? `T${i + 1}`, title: t.title ?? `任务 ${i + 1}`, kind: t.kind ?? 'light', ...t })),
    conversationModel: { channelId: 'mock', modelId: 'mock-a' },
    agentCwd: cwd,
    allowedRoots: [],
    permissionMode: 'bypassPermissions',
    ...over,
  })
  return { manager, settings, persistence, updates, cwd, spec }
}
