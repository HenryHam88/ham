/**
 * 子代理运行管理器（运行内核）
 *
 * 负责：全局调度（轻量 / 完整两种并发上限 + 按渠道 AIMD 自适应）、单个子代理执行与重试、
 * 质检打回重做、看门狗、自洽性投票（含可选辩论）、分层汇总、检查点与断点续跑、界面广播、安卓常驻通知进度。
 *
 * 所有外部依赖（模型调用、渠道解析、联网、文件工具、持久化、广播）都经 ManagerDeps 注入，
 * 单元测试与 mock 模型服务测试直接替换；dispatch_subagents 工具和之后的科研模式共用 startRun()。
 */
import { randomUUID } from 'node:crypto'
import {
  SUBAGENT_CONFIRM_THRESHOLD,
  type SubagentModelRef, type SubagentRunDetail, type SubagentRunSummary, type SubagentRunUpdate,
  type SubagentSettings, type SubagentTaskView, type SubagentVoteOutcome, type WatchdogWarning,
} from '@proma/shared'
import { aggregateResults, type AggregateItem } from './aggregate'
import { Blackboard } from './blackboard'
import { AimdController, Scheduler } from './concurrency'
import type { LlmCaller, LlmGate, LlmTarget } from './llm'
import { buildSubagentSystemPrompt, buildTaskUserMessage } from './prompts'
import { createQaReviewer, DEFAULT_QA_RUBRIC, shouldReview, type QaReviewer } from './qa'
import { abortError, classifyError, sleep } from './retry'
import { expandTasks, specHash, type RunSpec, type TaskSpec } from './run-spec'
import { runSubagent } from './runner'
import type { RunRecord, TaskRecord } from './store'
import { buildBlackboardTools, buildFileShellTools, buildWebTools, type PiToolFactory, type SubagentTool } from './tools'
import { buildDebateMessage, tallyVotes } from './vote'
import { findDuplicateBriefs, Watchdog, type ToolSignature, type WatchedTask } from './watchdog'
import { RunWebAccess, type WebAccessDeps } from './web-access'

export interface ModelCandidate extends SubagentModelRef { label: string; provider: string }

export interface RunPersistence {
  save(run: RunRecord): void
  load(runId: string): RunRecord | null
  list(): Array<{ runId: string; mtime: number }>
}

export interface ManagerDeps {
  settings: () => SubagentSettings
  /** 生成模型调用函数（拿到管理器提供的渠道闸门） */
  createCaller: (gate: LlmGate) => LlmCaller
  resolveTarget: (ref: SubagentModelRef) => Promise<LlmTarget>
  /** 可用作子代理 / 质检的模型（已启用且供应商受支持） */
  listCandidates: () => ModelCandidate[]
  webDeps: WebAccessDeps
  piTools?: () => Promise<PiToolFactory>
  runtimeEnv?: () => Promise<{ env?: Record<string, string>; shellPath?: string } | undefined>
  /** 官方 DeepSeek 渠道（子代理使用服务端联网） */
  isNativeDeepSeek?: (target: LlmTarget) => boolean
  nativeServerTools?: Array<Record<string, unknown>>
  persistence: RunPersistence
  broadcast: (update: SubagentRunUpdate) => void
  now?: () => number
  /** 测试可缩短 */
  timings?: { watchdogMs?: number; broadcastMs?: number; saveMs?: number; pumpMs?: number; confirmTimeoutMs?: number; retryBaseMs?: number; retryMaxMs?: number }
}

export interface StartRunOptions {
  toolUseId?: string
  signal?: AbortSignal
  resumeRunId?: string
  rerunFailed?: boolean
}

export interface RunOutcome { record: RunRecord; report: string }

export interface SubagentProgress { runs: number; running: number; done: number; total: number; queued: number }

/** 运行内核之外、但共用渠道闸门 / 常驻进度通知 / 「全部停止」的工作（科研模式的子代理批次） */
export interface ExternalWork {
  progress(): { running: number; done: number; total: number; queued: number }
  stop(why: string): void
}

interface TaskRuntime {
  abort?: AbortController
  reason?: 'user' | 'watchdog' | 'reassign' | 'run'
  reasonMessage?: string
  lastProgressAt: number
  tools: ToolSignature[]
  attemptsStuck: number
  nudges: string[]
  attemptStartedAt?: number
}

interface ActiveRun {
  record: RunRecord
  spec?: RunSpec
  abort: AbortController
  tasks: Map<string, TaskRuntime>
  board: Blackboard
  web: RunWebAccess
  watchdog: Watchdog
  target?: LlmTarget
  qaTarget?: LlmTarget
  aggTarget?: LlmTarget
  qa?: QaReviewer
  toolsLight?: SubagentTool[]
  toolsFull?: SubagentTool[]
  webTools?: SubagentTool[]
  waiters: Array<{ resolve: (o: RunOutcome) => void; reject: (e: unknown) => void }>
  confirm?: (accept: boolean) => void
  changed: Set<string>
  fullSnapshot: boolean
  broadcastTimer?: ReturnType<typeof setTimeout>
  saveTimer?: ReturnType<typeof setTimeout>
  watchTimer?: ReturnType<typeof setInterval>
  finalizing: boolean
  debated: Set<string>
}

const TERMINAL = new Set(['done', 'failed', 'stopped'])
const MAX_WARNINGS = 100

function emptyTask(t: TaskSpec & { voteGroup?: string }): TaskRecord {
  return {
    id: t.id, title: t.title, brief: t.brief, kind: t.kind,
    ...(t.important ? { important: true } : {}),
    ...(t.voteGroup ? { voteGroup: t.voteGroup } : {}),
    ...(t.files?.length ? { files: t.files } : {}),
    status: 'queued', attempts: 0, qaRedos: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0,
  }
}

function errText(error: unknown): string {
  let m = (error as Error)?.message ?? String(error)
  // 「openai API 错误 (400): {"error":{"message":"..."}}」→ 只留状态码和服务端说明
  const inner = m.match(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1]
  const status = m.match(/\((\d{3})\)/)?.[1]
  if (inner) m = `${status ? `HTTP ${status}：` : ''}${inner.replace(/\\"/g, '"')}`
  return m.length > 300 ? `${m.slice(0, 300)}…` : m
}

export class SubagentManager {
  private runs = new Map<string, ActiveRun>()
  private aimd = new Map<string, AimdController>()
  private scheduler: Scheduler
  private pumpTimer?: ReturnType<typeof setInterval>
  private progressListeners = new Set<(p: SubagentProgress) => void>()
  private lastProgressKey = ''
  private externals = new Map<string, ExternalWork>()
  /** 渠道级 AIMD 闸门（限流冷却 / 降并发）；科研模式的模型调用也走它，和 dispatch_subagents 共享同一渠道的限流状态 */
  readonly gate: LlmGate
  private toolIndex: Map<string, string> | null = null
  private caller: LlmCaller
  private readonly now: () => number

  constructor(private readonly deps: ManagerDeps) {
    this.now = deps.now ?? Date.now
    this.scheduler = new Scheduler(
      (kind) => {
        const s = deps.settings()
        return kind === 'light' ? s.lightConcurrency : s.fullConcurrency
      },
      (channelId) => this.aimdFor(channelId).limit,
      (channelId) => this.aimdFor(channelId).cooldownRemaining() > 0,
    )
    const gate: LlmGate = this.gate = {
      waitCooldown: async (channelId, signal) => {
        const ms = this.aimdFor(channelId).cooldownRemaining()
        if (ms > 0) await sleep(ms, signal)
      },
      onRateLimit: (channelId, retryAfterMs) => {
        const pause = this.aimdFor(channelId).onRateLimit(retryAfterMs)
        setTimeout(() => this.scheduler.pump(), pause + 20).unref?.()
        this.markAllSummariesChanged()
      },
      onSuccess: (channelId) => {
        const a = this.aimdFor(channelId)
        const before = a.limit
        a.onSuccess()
        if (a.limit > before) this.scheduler.pump()
      },
    }
    this.caller = deps.createCaller(gate)
  }

  // ===== AIMD =====

  private aimdFor(channelId: string): AimdController {
    const s = this.deps.settings()
    const max = s.lightConcurrency + s.fullConcurrency
    let a = this.aimd.get(channelId)
    if (!a || a.fullPower !== s.fullPower || a.adaptive !== (s.adaptive && !s.fullPower)) {
      a = new AimdController({ max, fullPower: s.fullPower, adaptive: s.adaptive, initial: Math.min(max, 4), now: this.now })
      this.aimd.set(channelId, a)
    } else if (a.cap !== max) {
      a.setMax(max)
    }
    return a
  }

  /** 设置变化后调用：更新上限并放行排队 */
  onSettingsChanged(): void {
    for (const id of this.aimd.keys()) this.aimdFor(id)
    this.scheduler.pump()
    this.markAllSummariesChanged()
  }

  // ===== 公共 API =====

  onProgress(listener: (p: SubagentProgress) => void): () => void {
    this.progressListeners.add(listener)
    return () => this.progressListeners.delete(listener)
  }

  /** 启动时调用：把上次没跑完的运行标记为「已中断」 */
  recoverInterrupted(): number {
    let n = 0
    for (const f of this.deps.persistence.list()) {
      const r = this.deps.persistence.load(f.runId)
      if (!r) continue
      if (r.status === 'running' || r.status === 'aggregating' || r.status === 'awaiting_confirmation') {
        r.status = 'interrupted'
        for (const t of r.tasks) {
          if (t.status === 'running' || t.status === 'retrying' || t.status === 'reviewing') { t.status = 'queued'; t.activity = '应用重启，等待继续' }
        }
        this.deps.persistence.save(r)
        n++
      }
    }
    return n
  }

  getRunDetail(runId: string, light = false): SubagentRunDetail | null {
    const active = this.runs.get(runId)
    const r = active?.record ?? this.deps.persistence.load(runId)
    if (!r) return null
    return { ...this.summaryOf(r), tasks: r.tasks.map((t) => (light ? this.lightViewOf(t) : this.viewOf(t))) }
  }

  findRunByToolUseId(toolUseId: string): SubagentRunDetail | null {
    for (const a of this.runs.values()) if (a.record.toolUseIds.includes(toolUseId)) return this.getRunDetail(a.record.runId, true)
    if (!this.toolIndex) {
      // 首次查询时建索引（之后新运行在创建 / 续跑时登记）
      this.toolIndex = new Map()
      for (const f of this.deps.persistence.list()) {
        const r = this.deps.persistence.load(f.runId)
        if (r) for (const id of r.toolUseIds) if (!this.toolIndex.has(id)) this.toolIndex.set(id, r.runId)
      }
    }
    const runId = this.toolIndex.get(toolUseId)
    return runId ? this.getRunDetail(runId, true) : null
  }

  listRuns(sessionId?: string): SubagentRunSummary[] {
    const out: SubagentRunSummary[] = []
    for (const f of this.deps.persistence.list().slice(0, 60)) {
      const active = this.runs.get(f.runId)
      const r = active?.record ?? this.deps.persistence.load(f.runId)
      if (r && (!sessionId || r.sessionId === sessionId)) out.push(this.summaryOf(r))
    }
    return out
  }

  confirm(runId: string, accept: boolean): boolean {
    const a = this.runs.get(runId)
    if (!a?.confirm) return false
    a.confirm(accept)
    return true
  }

  stopRun(runId: string, why = '已停止'): boolean {
    const a = this.runs.get(runId)
    if (!a) return false
    if (a.confirm) { a.confirm(false); return true }
    for (const t of a.record.tasks) {
      if (TERMINAL.has(t.status)) continue
      const rt = this.rt(a, t.id)
      if (this.scheduler.cancel(this.key(a, t.id)) || t.status === 'queued' || t.status === 'redo') {
        t.status = 'stopped'; t.error = why; t.activity = undefined
        this.markChanged(a, t.id)
      } else {
        rt.reason = 'user'; rt.reasonMessage = why
        rt.abort?.abort()
      }
    }
    this.maybeFinish(a)
    return true
  }

  stopAll(): void {
    for (const id of [...this.runs.keys()]) this.stopRun(id, '已从通知栏停止')
    for (const w of [...this.externals.values()]) { try { w.stop('已从通知栏停止') } catch { /* 忽略 */ } }
  }

  /** 登记外部工作：计入常驻进度通知，「全部停止」时一并停止。返回注销函数 */
  registerExternal(key: string, work: ExternalWork): () => void {
    this.externals.set(key, work)
    this.emitProgress()
    return () => { if (this.externals.get(key) === work) { this.externals.delete(key); this.emitProgress() } }
  }

  /** 外部工作进度有变化时调用 */
  notifyExternalProgress(): void { this.emitProgress() }

  stopTask(runId: string, taskId: string): boolean {
    const a = this.runs.get(runId)
    const t = a?.record.tasks.find((x) => x.id === taskId)
    if (!a || !t || TERMINAL.has(t.status)) return false
    if (this.scheduler.cancel(this.key(a, t.id)) || t.status === 'queued' || t.status === 'redo') {
      t.status = 'stopped'; t.error = '已停止'; t.activity = undefined
      this.markChanged(a, t.id)
      this.maybeFinish(a)
    } else {
      const rt = this.rt(a, t.id)
      rt.reason = 'user'; rt.reasonMessage = '已停止'
      rt.abort?.abort()
    }
    return true
  }

  /** 重跑一个（失败 / 停止 / 已完成的都可以）；运行已结束时在后台重新打开运行 */
  async rerunTask(runId: string, taskId: string): Promise<boolean> {
    const a = this.runs.get(runId) ?? await this.reopen(runId)
    const t = a?.record.tasks.find((x) => x.id === taskId)
    if (!a || !t || !TERMINAL.has(t.status)) return false
    this.resetTask(t)
    if (a.record.status !== 'running') this.setRunStatus(a, 'running')
    this.enqueue(a, t)
    return true
  }

  async rerunFailed(runId: string): Promise<number> {
    const a = this.runs.get(runId) ?? await this.reopen(runId)
    if (!a) return 0
    const targets = a.record.tasks.filter((t) => t.status === 'failed' || t.status === 'stopped')
    if (targets.length === 0) return 0
    for (const t of targets) this.resetTask(t)
    if (a.record.status !== 'running') this.setRunStatus(a, 'running')
    for (const t of targets) this.enqueue(a, t)
    return targets.length
  }

  /** 在后台继续一个中断 / 停止的运行（不需要主 Agent 在等） */
  async resumeRun(runId: string): Promise<boolean> {
    if (this.runs.has(runId)) return true
    const a = await this.reopen(runId)
    if (!a) return false
    this.setRunStatus(a, 'running')
    for (const t of a.record.tasks) if (!TERMINAL.has(t.status) || t.status === 'stopped') { if (t.status === 'stopped') this.resetTask(t); this.enqueue(a, t) }
    this.maybeFinish(a)
    return true
  }

  /** 运行内核入口：dispatch_subagents 与科研模式共用 */
  async startRun(spec: RunSpec, opts: StartRunOptions = {}): Promise<RunOutcome> {
    let active: ActiveRun | undefined
    // 1) 续跑：显式 run id，或相同会话 + 相同任务集的中断运行
    const hash = specHash(spec.sessionId, spec.goal, spec.tasks)
    const resumeId = opts.resumeRunId ?? this.findResumable(spec.sessionId, hash)
    if (resumeId) {
      active = this.runs.get(resumeId) ?? await this.reopen(resumeId, spec)
      if (!active) throw new Error(`找不到可继续的子代理运行：${resumeId}`)
      if (active.record.sessionId !== spec.sessionId) throw new Error('该子代理运行属于其他会话，不能在这里继续')
      if (opts.toolUseId && !active.record.toolUseIds.includes(opts.toolUseId)) {
        active.record.toolUseIds.push(opts.toolUseId)
        this.toolIndex?.set(opts.toolUseId, active.record.runId)
      }
      const unfinished = active.record.tasks.filter((t) => !TERMINAL.has(t.status) || (opts.rerunFailed && (t.status === 'failed' || t.status === 'stopped')) || (active!.record.status === 'stopped' && t.status === 'stopped'))
      if (unfinished.length === 0 && TERMINAL_RUN.has(active.record.status) && active.record.finalReport) {
        return { record: active.record, report: active.record.finalReport }
      }
      for (const t of unfinished) if (TERMINAL.has(t.status)) this.resetTask(t)
      this.setRunStatus(active, 'running')
      this.markChanged(active)
      const done = this.waitFor(active, opts.signal)
      for (const t of unfinished) this.enqueue(active, t)
      this.maybeFinish(active)
      return done
    }

    // 2) 新运行
    if (spec.tasks.length === 0) throw new Error('没有子代理任务')
    const record = await this.createRecord(spec, hash, opts.toolUseId)
    active = this.activate(record, spec)
    await this.prepare(active)
    this.save(active, true)
    this.markChanged(active)

    // 3) 超过阈值请用户确认（全力模式跳过）
    const s = this.deps.settings()
    if (record.tasks.length > SUBAGENT_CONFIRM_THRESHOLD && !s.fullPower) {
      this.setRunStatus(active, 'awaiting_confirmation')
      const accepted = await this.awaitConfirmation(active, opts.signal)
      if (!accepted) {
        for (const t of record.tasks) { t.status = 'stopped'; t.error = '用户取消' }
        this.setRunStatus(active, 'cancelled')
        record.finalReport = `用户取消了这次派出（${record.tasks.length} 个子代理）。可以减少子代理数量（≤${SUBAGENT_CONFIRM_THRESHOLD}）后重试，或直接自己完成任务。`
        this.finish(active)
        return { record, report: record.finalReport }
      }
    }
    this.setRunStatus(active, 'running')
    record.startedAt = this.now()
    const dupes = findDuplicateBriefs(record.tasks)
    if (dupes.length > 0) this.warn(active, { kind: 'duplicate', action: 'warn', at: this.now(), message: `有 ${dupes.length} 对子代理任务说明几乎相同（如 ${dupes.slice(0, 3).map((d) => d.join('≈')).join('，')}），可能重复劳动` })
    const done = this.waitFor(active, opts.signal)
    for (const t of record.tasks) this.enqueue(active, t)
    return done
  }

  // ===== 内部：运行生命周期 =====

  private key(a: ActiveRun, taskId: string): string { return `${a.record.runId}::${taskId}` }

  private rt(a: ActiveRun, taskId: string): TaskRuntime {
    let r = a.tasks.get(taskId)
    if (!r) { r = { lastProgressAt: this.now(), tools: [], attemptsStuck: 0, nudges: [] }; a.tasks.set(taskId, r) }
    return r
  }

  private resetTask(t: TaskRecord): void {
    t.status = 'queued'; t.error = undefined; t.activity = undefined; t.finishedAt = undefined
    t.result = undefined; t.rawText = undefined; t.qa = undefined; t.qaUnresolved = undefined; t.qaFeedback = undefined; t.qaRedos = 0
  }

  private findResumable(sessionId: string, hash: string): string | undefined {
    for (const a of this.runs.values()) if (a.record.sessionId === sessionId && a.record.specHash === hash && !TERMINAL_RUN.has(a.record.status)) return a.record.runId
    for (const f of this.deps.persistence.list().slice(0, 30)) {
      const r = this.deps.persistence.load(f.runId)
      if (r && r.sessionId === sessionId && r.specHash === hash && (r.status === 'interrupted' || r.status === 'stopped')) return r.runId
    }
    return undefined
  }

  private async createRecord(spec: RunSpec, hash: string, toolUseId?: string): Promise<RunRecord> {
    const s = this.deps.settings()
    const modelRef = s.model && this.deps.listCandidates().some((c) => c.channelId === s.model!.channelId && c.modelId === s.model!.modelId) ? s.model : spec.conversationModel
    const tasks = expandTasks(spec.tasks).map(emptyTask)
    const kinds = { light: tasks.filter((t) => t.kind === 'light').length, full: tasks.filter((t) => t.kind === 'full').length }
    const label = this.labelOf(modelRef)
    const qaRef = s.qa.enabled ? this.pickQaModel(modelRef, spec.conversationModel, s.qa.model) : undefined
    const aggRef = this.deps.listCandidates().some((c) => c.channelId === spec.conversationModel.channelId && c.modelId === spec.conversationModel.modelId) ? spec.conversationModel : modelRef
    return {
      version: 1,
      runId: `sa-${this.now().toString(36)}-${randomUUID().slice(0, 6)}`,
      sessionId: spec.sessionId,
      toolUseIds: toolUseId ? [toolUseId] : [],
      specHash: hash,
      goal: spec.goal,
      ...(spec.context ? { context: spec.context } : {}),
      date: new Date(this.now()).toISOString().slice(0, 10),
      status: 'running',
      createdAt: this.now(),
      ...(spec.agentCwd ? { agentCwd: spec.agentCwd } : {}),
      allowedRoots: spec.allowedRoots ?? [],
      ...(spec.permissionMode ? { permissionMode: spec.permissionMode } : {}),
      model: { ...modelRef, label },
      ...(qaRef ? { qaModel: { ...qaRef, label: this.labelOf(qaRef) } } : {}),
      aggregateModel: { ...aggRef, label: this.labelOf(aggRef) },
      tasks,
      blackboard: [],
      warnings: [],
      tokens: { input: 0, output: 0, cached: 0, qa: 0, aggregate: 0 },
      qaStats: { reviewed: 0, passed: 0, failed: 0, redos: 0 },
      kinds,
    }
  }

  private labelOf(ref: SubagentModelRef): string {
    return this.deps.listCandidates().find((c) => c.channelId === ref.channelId && c.modelId === ref.modelId)?.label ?? ref.modelId
  }

  /** 质检模型：用户指定 > 与子代理不同的模型（优先当前对话模型）> 同一个 */
  pickQaModel(sub: SubagentModelRef, conversation: SubagentModelRef, configured: SubagentModelRef | null): SubagentModelRef {
    const cands = this.deps.listCandidates()
    const has = (r: SubagentModelRef): boolean => cands.some((c) => c.channelId === r.channelId && c.modelId === r.modelId)
    if (configured && has(configured)) return configured
    const same = (r: SubagentModelRef): boolean => r.channelId === sub.channelId && r.modelId === sub.modelId
    if (!same(conversation) && has(conversation)) return conversation
    const other = cands.find((c) => c.modelId !== sub.modelId)
    return other ? { channelId: other.channelId, modelId: other.modelId } : sub
  }

  private activate(record: RunRecord, spec?: RunSpec): ActiveRun {
    const s = this.deps.settings()
    const a: ActiveRun = {
      record,
      spec,
      abort: new AbortController(),
      tasks: new Map(),
      board: new Blackboard(record.blackboard),
      web: new RunWebAccess(this.deps.webDeps),
      watchdog: new Watchdog({
        stuckMs: s.watchdog.stuckSeconds * 1000,
        timeoutMs: s.watchdog.timeoutMinutes * 60_000,
        perTaskTokenBudget: s.watchdog.perTaskTokenBudget,
        burnRatePerMinute: s.watchdog.burnRatePerMinute,
        runTokenBudget: s.watchdog.runTokenBudget,
        fullPower: s.fullPower,
      }),
      waiters: [],
      changed: new Set(),
      fullSnapshot: true,
      finalizing: false,
      debated: new Set(record.debated ?? []),
    }
    this.runs.set(record.runId, a)
    for (const id of record.toolUseIds) this.toolIndex?.set(id, record.runId)
    this.ensurePumpTimer()
    if (s.watchdog.enabled) {
      a.watchTimer = setInterval(() => this.watch(a), this.deps.timings?.watchdogMs ?? 2000)
      a.watchTimer.unref?.()
    }
    return a
  }

  private async reopen(runId: string, spec?: RunSpec): Promise<ActiveRun | undefined> {
    const r = this.deps.persistence.load(runId)
    if (!r) return undefined
    const a = this.activate(r, spec)
    await this.prepare(a)
    return a
  }

  /** 解析模型与 Key、构建共享工具 */
  private async prepare(a: ActiveRun): Promise<void> {
    const r = a.record
    a.target = await this.deps.resolveTarget(r.model)
    if (r.qaModel) {
      try { a.qaTarget = await this.deps.resolveTarget(r.qaModel) } catch { a.qaTarget = a.target }
      a.qa = createQaReviewer(this.caller, a.qaTarget, a.spec?.rubric ?? DEFAULT_QA_RUBRIC)
    }
    try { a.aggTarget = r.aggregateModel ? await this.deps.resolveTarget(r.aggregateModel) : a.target } catch { a.aggTarget = a.target }
    a.webTools = buildWebTools(a.web)
    const board = buildBlackboardTools(a.board)
    const native = this.isNative(a)
    a.toolsLight = [...(native ? [] : a.webTools), ...board]
    if (r.kinds.full > 0) {
      if (r.permissionMode === 'plan') throw new Error('计划模式下不能派出「完整」子代理（会修改文件或运行命令）。请只用轻量子代理，或在计划获批后再派。')
      if (!this.deps.piTools || !r.agentCwd) throw new Error('当前会话没有工作目录，不能派出「完整」子代理')
      const sdk = await this.deps.piTools()
      const env = await this.deps.runtimeEnv?.()
      a.toolsFull = [...(native ? [] : a.webTools), ...buildFileShellTools(sdk, { cwd: r.agentCwd, allowedRoots: r.allowedRoots, env: env?.env, shellPath: env?.shellPath }), ...board]
    }
  }

  private isNative(a: ActiveRun): boolean {
    return !a.record.nativeWebDisabled && !!a.target && !!this.deps.isNativeDeepSeek?.(a.target) && !!this.deps.nativeServerTools
  }

  private waitFor(a: ActiveRun, signal?: AbortSignal): Promise<RunOutcome> {
    return new Promise<RunOutcome>((resolve, reject) => {
      const waiter = { resolve, reject }
      a.waiters.push(waiter)
      if (signal) {
        const onAbort = (): void => {
          a.waiters = a.waiters.filter((w) => w !== waiter)
          // 主 Agent 被停止：一并停止子代理
          this.stopRun(a.record.runId, '主 Agent 已停止')
          reject(abortError())
        }
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }

  private awaitConfirmation(a: ActiveRun, signal?: AbortSignal): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false
      const settle = (v: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        a.confirm = undefined
        resolve(v)
      }
      a.confirm = settle
      const timer = setTimeout(() => settle(false), this.deps.timings?.confirmTimeoutMs ?? 15 * 60_000)
      timer.unref?.()
      signal?.addEventListener('abort', () => settle(false), { once: true })
    })
  }

  private enqueue(a: ActiveRun, t: TaskRecord): void {
    if (TERMINAL.has(t.status)) return
    if (t.status !== 'redo') t.status = 'queued'
    t.activity = t.status === 'redo' ? '等待重做' : undefined
    this.markChanged(a, t.id)
    this.scheduler.enqueue({
      id: this.key(a, t.id),
      kind: t.kind,
      channelId: a.record.model.channelId,
      start: () => { void this.execute(a, t) },
    })
  }

  private async execute(a: ActiveRun, t: TaskRecord): Promise<void> {
    const rt = this.rt(a, t.id)
    const ctrl = new AbortController()
    rt.abort = ctrl
    rt.reason = undefined
    rt.reasonMessage = undefined
    rt.lastProgressAt = this.now()
    rt.attemptStartedAt = this.now()
    const onRunAbort = (): void => { rt.reason ??= 'run'; ctrl.abort() }
    a.abort.signal.addEventListener('abort', onRunAbort, { once: true })
    let requeue = false
    const r = a.record
    try {
      t.status = 'running'
      t.attempts++
      t.startedAt ??= this.now()
      t.error = undefined
      t.activity = '启动中…'
      this.markChanged(a, t.id)
      if (!a.target) throw new Error('子代理模型不可用')
      const native = this.isNative(a)
      const kind = t.kind
      const tools = (kind === 'full' ? a.toolsFull : a.toolsLight) ?? []
      const extra = a.spec?.extraTools?.({ id: t.id, title: t.title, brief: t.brief, kind }) ?? []
      const system = buildSubagentSystemPrompt({ goal: r.goal, context: r.context, kind, nativeWeb: native, searchAvailable: a.web.searchAvailable, date: r.date })
        + (a.spec?.systemPromptAddendum ? `\n\n${a.spec.systemPromptAddendum}` : '')
      const out = await runSubagent({
        taskId: t.id,
        target: a.target,
        call: this.caller,
        system,
        userMessage: buildTaskUserMessage({ id: t.id, title: t.title, brief: t.brief, kind, voteTask: !!t.voteGroup, files: t.files, qaFeedback: t.qaFeedback, debate: t.debate }),
        tools: [...tools, ...extra],
        serverTools: native ? this.deps.nativeServerTools : undefined,
        fallbackWebTools: native ? a.webTools : undefined,
        maxTurns: this.deps.settings().maxTurns[kind],
        ...(this.deps.timings?.retryBaseMs ? { retryBackoff: { baseMs: this.deps.timings.retryBaseMs, maxMs: this.deps.timings.retryMaxMs ?? this.deps.timings.retryBaseMs * 8 } } : {}),
        requireAnswer: !!t.voteGroup,
        requireSources: a.spec?.requireSources,
        signal: ctrl.signal,
        hooks: {
          setActivity: (text) => { t.activity = text; rt.lastProgressAt = this.now(); this.markChanged(a, t.id) },
          progress: () => { rt.lastProgressAt = this.now() },
          onTool: (sig) => {
            rt.tools.push({ ...sig, at: this.now() })
            if (rt.tools.length > 60) rt.tools.splice(0, rt.tools.length - 60)
            t.toolCalls++
            t.recentTools = [...(t.recentTools ?? []), sig.text ? `${sig.name}: ${sig.text.slice(0, 60)}` : sig.name].slice(-6)
            this.markChanged(a, t.id)
          },
          onUsage: (u) => {
            t.inputTokens += u.input; t.outputTokens += u.output; t.cachedTokens += u.cached
            r.tokens.input += u.input; r.tokens.output += u.output; r.tokens.cached += u.cached
            this.markChanged(a, t.id)
          },
          onRetryWait: ({ attempt, delayMs, reason }) => {
            t.status = 'retrying'
            t.activity = `${reason}，${Math.ceil(delayMs / 1000)} 秒后重试（第 ${attempt} 次）`
            this.markChanged(a, t.id)
          },
          onRetryDone: () => { t.status = 'running'; this.markChanged(a, t.id) },
          takeNudges: () => rt.nudges.splice(0),
          onNativeWebRejected: () => {
            if (!r.nativeWebDisabled) {
              r.nativeWebDisabled = true
              a.toolsLight = [...(a.webTools ?? []), ...(a.toolsLight ?? [])]
              if (a.toolsFull) a.toolsFull = [...(a.webTools ?? []), ...a.toolsFull]
              this.warn(a, { kind: 'drift', action: 'warn', at: this.now(), message: 'DeepSeek 服务端联网被拒绝，子代理已改用「设置 → 联网搜索」里的搜索服务' })
            }
          },
        },
      })
      t.result = out.result
      t.rawText = out.rawText
      t.formatOk = out.formatOk
      t.usedWeb = out.usedWeb
      // 质检
      const s = this.deps.settings()
      if (s.qa.enabled && a.qa && shouldReview({ taskId: t.id, important: t.important, confidence: out.result.confidence, formatOk: out.formatOk, usedWeb: out.usedWeb, sourcesCount: out.result.sources.length }, { total: r.tasks.length, sampleRate: s.qa.sampleRate })) {
        t.status = 'reviewing'
        t.activity = '质检中…'
        this.markChanged(a, t.id)
        try {
          const { review, usage } = await a.qa.review({ brief: t.brief, result: out.result, rawText: out.formatOk ? undefined : out.rawText, signal: ctrl.signal })
          r.tokens.qa += usage.input + usage.output
          r.qaStats.reviewed++
          t.qa = review
          if (review.verdict === 'fail') {
            r.qaStats.failed++
            if (t.qaRedos < s.qa.maxRedo) {
              t.qaRedos++
              r.qaStats.redos++
              t.qaFeedback = review.reasons
              t.status = 'redo'
              requeue = true
              return
            }
            t.qaUnresolved = true
          } else if (review.verdict === 'pass') {
            r.qaStats.passed++
          }
        } catch (error) {
          if (ctrl.signal.aborted) throw error
          // 质检本身失败不影响结果，只记录
          t.qa = { verdict: 'unsure', reasons: [`质检请求失败：${errText(error)}`], at: this.now() }
        }
      }
      t.status = 'done'
      t.activity = undefined
      t.finishedAt = this.now()
    } catch (error) {
      const reason = rt.reason
      if (reason === 'reassign') {
        t.status = 'queued'
        t.activity = '看门狗重新分配'
        requeue = true
      } else if (reason === 'user' || reason === 'run' || reason === 'watchdog') {
        t.status = 'stopped'
        t.error = rt.reasonMessage ?? (reason === 'run' ? '运行已停止' : '已停止')
        t.activity = undefined
        t.finishedAt = this.now()
      } else {
        t.status = 'failed'
        const cls = classifyError(error)
        t.error = cls === 'rate_limit' ? `持续限流，重试多次仍失败：${errText(error)}` : cls === 'network' ? `网络错误：${errText(error)}` : errText(error)
        t.activity = undefined
        t.finishedAt = this.now()
      }
    } finally {
      a.abort.signal.removeEventListener('abort', onRunAbort)
      rt.abort = undefined
      this.scheduler.done(this.key(a, t.id))
      this.markChanged(a, t.id)
      this.save(a)
      if (requeue && !a.abort.signal.aborted && TERMINAL_RUN.has(a.record.status) === false) this.enqueue(a, t)
      this.maybeFinish(a)
    }
  }

  private watch(a: ActiveRun): void {
    if (a.record.status !== 'running') return
    const watched: WatchedTask[] = a.record.tasks.map((t) => {
      const rt = this.rt(a, t.id)
      return { id: t.id, status: t.status, brief: t.brief, voteGroup: t.voteGroup, startedAt: t.status === 'running' || t.status === 'retrying' ? rt.attemptStartedAt : undefined, lastProgressAt: rt.lastProgressAt, attemptsStuck: rt.attemptsStuck, tokens: t.inputTokens + t.outputTokens, tools: rt.tools }
    })
    const r = a.record
    const actions = a.watchdog.check(watched, r.tokens.input + r.tokens.output + r.tokens.qa, this.now(), { searches: a.web.searches, duplicates: a.web.duplicateSearches })
    for (const act of actions) {
      this.warn(a, act)
      if (!act.taskId) {
        if (act.action === 'stop') this.stopRun(r.runId, act.message)
        if (act.action === 'throttle') { this.aimdFor(r.model.channelId).onRateLimit(0) }
        continue
      }
      const rt = this.rt(a, act.taskId)
      if (act.nudge) rt.nudges.push(act.nudge)
      if (act.action === 'stop') { rt.reason = 'watchdog'; rt.reasonMessage = act.message; rt.abort?.abort() }
      if (act.action === 'reassign') { rt.attemptsStuck++; rt.reason = 'reassign'; rt.abort?.abort() }
    }
  }

  private warn(a: ActiveRun, w: WatchdogWarning): void {
    a.record.warnings.push({ kind: w.kind, ...(w.taskId ? { taskId: w.taskId } : {}), message: w.message, action: w.action, at: w.at })
    if (a.record.warnings.length > MAX_WARNINGS) a.record.warnings.splice(0, a.record.warnings.length - MAX_WARNINGS)
    this.markChanged(a)
  }

  private maybeFinish(a: ActiveRun): void {
    const r = a.record
    if (r.status !== 'running' || a.finalizing) return
    if (!r.tasks.every((t) => TERMINAL.has(t.status))) return
    a.finalizing = true
    void this.finalize(a).finally(() => { a.finalizing = false })
  }

  private async finalize(a: ActiveRun): Promise<void> {
    const r = a.record
    const s = this.deps.settings()
    try {
      // 自洽性投票
      const groups = new Map<string, TaskRecord[]>()
      for (const t of r.tasks) if (t.voteGroup) groups.set(t.voteGroup, [...(groups.get(t.voteGroup) ?? []), t])
      const votes: SubagentVoteOutcome[] = []
      for (const [group, members] of groups) {
        const ballots = members.filter((m) => m.status === 'done' && m.result?.answer).map((m) => ({ taskId: m.id, answer: m.result!.answer! }))
        const tally = tallyVotes(ballots)
        if (tally.agreed) { votes.push({ group, answers: ballots, agreed: true, winner: tally.winner, decidedBy: 'majority' }); continue }
        if (ballots.length === 0) { votes.push({ group, answers: [], agreed: false, decidedBy: 'none', note: '没有有效答案' }); continue }
        // 分歧 → 质检裁决
        let decided: SubagentVoteOutcome | undefined
        if (a.qa) {
          try {
            const cands = ballots.map((b) => { const m = members.find((x) => x.id === b.taskId)!; return { answer: b.answer, conclusion: m.result!.conclusion, sources: m.result!.sources } })
            const j = await a.qa.judge({ brief: members[0]?.brief ?? '', candidates: cands, signal: a.abort.signal })
            r.tokens.qa += j.usage.input + j.usage.output
            if (j.winner != null) decided = { group, answers: ballots, agreed: false, winner: cands[j.winner]?.answer, decidedBy: 'qa', note: j.reason }
          } catch (error) {
            if (a.abort.signal.aborted) throw error
          }
        }
        if (!decided && s.debate && !a.debated.has(group)) {
          // 辩论（最后手段）：每个投票者看到其他答案后重做一次
          a.debated.add(group)
          r.debated = [...a.debated]
          for (const m of members) {
            if (m.status !== 'done' || !m.result) continue
            const others = members.filter((x) => x !== m && x.result).map((x) => ({ answer: x.result!.answer ?? '', conclusion: x.result!.conclusion }))
            m.debate = buildDebateMessage({ answer: m.result.answer ?? '', conclusion: m.result.conclusion }, others)
            m.status = 'redo'
            this.enqueue(a, m)
          }
          r.votes = votes
          return // 等辩论重做完成后再次进入 finalize
        }
        votes.push(decided ?? { group, answers: ballots, agreed: false, decidedBy: a.debated.has(group) ? 'debate' : 'none', note: '答案分歧，无法判断' })
      }
      // 辩论重做后再次多数决
      for (const v of votes) {
        if (a.debated.has(v.group) && v.decidedBy === 'none') {
          const t = tallyVotes(v.answers)
          if (t.agreed) { v.agreed = true; v.winner = t.winner; v.decidedBy = 'debate' }
        }
      }
      if (votes.length > 0) r.votes = votes

      // 分层汇总
      this.setRunStatus(a, 'aggregating')
      const items = this.aggregateItems(r)
      const agg = await aggregateResults(items, {
        goal: r.goal,
        call: this.caller,
        target: a.aggTarget ?? a.target,
        signal: a.abort.signal,
        onProgress: (text) => this.progressText(a, text),
      })
      r.tokens.aggregate += agg.usage.input + agg.usage.output
      r.finalSummary = agg.text
      r.aggregateProgress = undefined
      const failed = r.tasks.filter((t) => t.status === 'failed' || t.status === 'stopped').length
      const anyDone = r.tasks.some((t) => t.status === 'done')
      const userStopped = r.tasks.some((t) => t.status === 'stopped' && t.error && !/看门狗|超过|反复|卡住|token/.test(t.error))
      this.setRunStatus(a, !anyDone ? (userStopped ? 'stopped' : 'failed') : failed > 0 ? (userStopped ? 'stopped' : 'partial') : 'done')
      r.finalReport = buildReport(r, agg.mode)
    } catch (error) {
      if (a.abort.signal.aborted) {
        this.setRunStatus(a, 'stopped')
        r.finalReport = buildReport(r, 'fallback')
      } else {
        r.error = errText(error)
        this.setRunStatus(a, 'failed')
        r.finalReport = buildReport(r, 'fallback')
      }
    }
    this.finish(a)
  }

  private progressText(a: ActiveRun, text: string): void {
    a.record.aggregateProgress = text
    this.markChanged(a)
  }

  private aggregateItems(r: RunRecord): AggregateItem[] {
    const items: AggregateItem[] = []
    const seenGroups = new Set<string>()
    for (const t of r.tasks) {
      if (t.voteGroup) {
        if (seenGroups.has(t.voteGroup)) continue
        seenGroups.add(t.voteGroup)
        const v = r.votes?.find((x) => x.group === t.voteGroup)
        const members = r.tasks.filter((x) => x.voteGroup === t.voteGroup)
        const winnerTask = members.find((m) => v?.winner && m.result?.answer && m.result.answer.trim() === v.winner.trim()) ?? members.find((m) => m.result)
        items.push({
          id: t.voteGroup,
          title: `${t.title}（投票 ${members.length} 个：${v?.agreed ? `一致 → ${v.winner}` : v?.winner ? `分歧，${v.decidedBy === 'qa' ? '质检' : '辩论'}裁定 → ${v.winner}` : '分歧未决'}）`,
          status: winnerTask?.status ?? 'failed',
          result: winnerTask?.result,
          qa: winnerTask?.qa?.verdict,
          error: winnerTask?.error,
        })
        continue
      }
      items.push({ id: t.id, title: t.title, status: t.status, result: t.status === 'done' ? t.result : undefined, qa: t.qa ? `${t.qa.verdict}${t.qaUnresolved ? '（重做后仍未通过）' : ''}` : undefined, error: t.error })
    }
    return items
  }

  private finish(a: ActiveRun): void {
    const r = a.record
    r.finishedAt = this.now()
    if (a.watchTimer) clearInterval(a.watchTimer)
    this.save(a, true)
    this.flush(a)
    const outcome: RunOutcome = { record: r, report: r.finalReport ?? buildReport(r, 'fallback') }
    for (const w of a.waiters.splice(0)) w.resolve(outcome)
    this.runs.delete(r.runId)
    this.emitProgress()
    if (this.runs.size === 0 && this.pumpTimer) { clearInterval(this.pumpTimer); this.pumpTimer = undefined }
  }

  private setRunStatus(a: ActiveRun, status: RunRecord['status']): void {
    a.record.status = status
    if (status === 'running') a.record.finishedAt = undefined
    this.markChanged(a)
    this.save(a, true)
  }

  // ===== 持久化 / 广播 =====

  private save(a: ActiveRun, immediate = false): void {
    const doSave = (): void => {
      a.saveTimer = undefined
      a.record.blackboard = a.board.toJSON()
      try { this.deps.persistence.save(a.record) } catch (error) { console.error('[子代理] 保存检查点失败:', error) }
    }
    if (immediate) { if (a.saveTimer) clearTimeout(a.saveTimer); doSave(); return }
    if (!a.saveTimer) { a.saveTimer = setTimeout(doSave, this.deps.timings?.saveMs ?? 1500); a.saveTimer.unref?.() }
  }

  private markChanged(a: ActiveRun, taskId?: string): void {
    if (taskId) a.changed.add(taskId)
    if (!a.broadcastTimer) {
      a.broadcastTimer = setTimeout(() => this.flush(a), this.deps.timings?.broadcastMs ?? 400)
      a.broadcastTimer.unref?.()
    }
  }

  private markAllSummariesChanged(): void { for (const a of this.runs.values()) this.markChanged(a) }

  private flush(a: ActiveRun): void {
    if (a.broadcastTimer) { clearTimeout(a.broadcastTimer); a.broadcastTimer = undefined }
    const changed = a.fullSnapshot ? a.record.tasks : a.record.tasks.filter((t) => a.changed.has(t.id))
    const update: SubagentRunUpdate = { summary: this.summaryOf(a.record), changed: changed.map((t) => this.lightViewOf(t)), ...(a.fullSnapshot ? { full: true } : {}) }
    a.fullSnapshot = false
    a.changed.clear()
    try { this.deps.broadcast(update) } catch (error) { console.error('[子代理] 广播失败:', error) }
    this.emitProgress()
  }

  private emitProgress(): void {
    const p: SubagentProgress = { runs: 0, running: 0, done: 0, total: 0, queued: 0 }
    for (const a of this.runs.values()) {
      if (a.record.status !== 'running' && a.record.status !== 'aggregating') continue
      p.runs++
      for (const t of a.record.tasks) {
        p.total++
        if (TERMINAL.has(t.status)) p.done++
        else if (t.status === 'queued' || t.status === 'redo') p.queued++
        else p.running++
      }
    }
    for (const w of this.externals.values()) {
      let x: ReturnType<ExternalWork['progress']>
      try { x = w.progress() } catch { continue }
      if (x.total <= 0 || x.done >= x.total) continue
      p.runs++; p.running += x.running; p.done += x.done; p.total += x.total; p.queued += x.queued
    }
    const key = `${p.runs}|${p.running}|${p.done}|${p.total}`
    if (key === this.lastProgressKey) return
    this.lastProgressKey = key
    for (const l of this.progressListeners) { try { l(p) } catch { /* 忽略 */ } }
  }

  private ensurePumpTimer(): void {
    if (this.pumpTimer) return
    this.pumpTimer = setInterval(() => this.scheduler.pump(), this.deps.timings?.pumpMs ?? 1000)
    this.pumpTimer.unref?.()
  }

  summaryOf(r: RunRecord): SubagentRunSummary {
    const counts = { total: r.tasks.length, queued: 0, running: 0, done: 0, failed: 0, stopped: 0 }
    for (const t of r.tasks) {
      if (t.status === 'done') counts.done++
      else if (t.status === 'failed') counts.failed++
      else if (t.status === 'stopped') counts.stopped++
      else if (t.status === 'queued' || t.status === 'redo') counts.queued++
      else counts.running++
    }
    const s = this.deps.settings()
    const aimd = this.aimd.get(r.model.channelId)
    return {
      runId: r.runId,
      sessionId: r.sessionId,
      toolUseIds: r.toolUseIds,
      status: r.status,
      goal: r.goal,
      counts,
      kinds: r.kinds,
      tokens: r.tokens,
      model: r.model.label,
      ...(r.qaModel ? { qaModel: r.qaModel.label } : {}),
      concurrency: {
        light: s.lightConcurrency,
        full: s.fullConcurrency,
        effective: Math.min(aimd?.limit ?? s.lightConcurrency + s.fullConcurrency, s.lightConcurrency + s.fullConcurrency),
        adaptive: s.adaptive && !s.fullPower,
        fullPower: s.fullPower,
      },
      qaStats: r.qaStats,
      warnings: r.warnings.slice(-30),
      ...(r.votes ? { votes: r.votes } : {}),
      createdAt: r.createdAt,
      ...(r.startedAt ? { startedAt: r.startedAt } : {}),
      ...(r.finishedAt ? { finishedAt: r.finishedAt } : {}),
      ...(r.status === 'awaiting_confirmation' ? { confirmation: { count: r.tasks.length, light: r.kinds.light, full: r.kinds.full, threshold: SUBAGENT_CONFIRM_THRESHOLD } } : {}),
      ...(r.finalSummary ? { finalSummary: r.finalSummary.slice(0, 20_000) } : {}),
      ...(r.aggregateProgress && r.status === 'aggregating' ? { aggregateProgress: r.aggregateProgress } : {}),
      ...(r.error ? { error: r.error } : {}),
    }
  }

  viewOf(t: TaskRecord): SubagentTaskView {
    const { files: _f, qaFeedback: _q, debate: _d, formatOk: _fo, usedWeb: _u, ...view } = t
    return view
  }

  /** 精简视图：广播用，去掉任务说明与结果原文（几百个子代理时控制推送体积） */
  lightViewOf(t: TaskRecord): SubagentTaskView {
    const { files: _f, qaFeedback: _q, debate: _d, formatOk: _fo, usedWeb: _u, brief: _b, result, rawText: _r, qa, ...rest } = t
    return {
      ...rest,
      brief: '',
      light: true,
      ...(result ? { confidence: result.confidence } : {}),
      ...(qa ? { qa: { verdict: qa.verdict, reasons: qa.reasons.slice(0, 2), at: qa.at } } : {}),
    }
  }

  getTask(runId: string, taskId: string): SubagentTaskView | null {
    const active = this.runs.get(runId)
    const r = active?.record ?? this.deps.persistence.load(runId)
    const t = r?.tasks.find((x) => x.id === taskId)
    return t ? this.viewOf(t) : null
  }

  /** 给 subagent_results 工具用：按 ID / 状态取完整结果 */
  formatResults(runId: string, opts: { taskIds?: string[]; status?: string; offset?: number; limit?: number }): string {
    const d = this.getRunDetail(runId)
    if (!d) return `找不到子代理运行 ${runId}`
    let list = d.tasks
    if (opts.taskIds?.length) list = list.filter((t) => opts.taskIds!.includes(t.id) || (t.voteGroup && opts.taskIds!.includes(t.voteGroup)))
    if (opts.status) list = list.filter((t) => t.status === opts.status)
    const offset = Math.max(0, opts.offset ?? 0)
    const limit = Math.min(50, Math.max(1, opts.limit ?? 10))
    const page = list.slice(offset, offset + limit)
    const body = page.map((t) => [
      `### ${t.id} ${t.title} — ${t.status}${t.qa ? ` · 质检 ${t.qa.verdict}` : ''}`,
      t.result ? JSON.stringify(t.result, null, 1) : t.error ? `错误：${t.error}` : '（无结果）',
      t.qa?.reasons?.length ? `质检意见：${t.qa.reasons.join('；')}` : '',
    ].filter(Boolean).join('\n')).join('\n\n')
    return `运行 ${runId}：共 ${list.length} 条匹配，显示 ${offset + 1}–${offset + page.length}${offset + page.length < list.length ? `（用 offset=${offset + page.length} 取后面的）` : ''}\n\n${body}`
  }
}

const TERMINAL_RUN = new Set(['done', 'partial', 'failed', 'stopped', 'cancelled'])

/** 交给主 Agent 的最终报告 */
export function buildReport(r: RunRecord, mode: 'direct' | 'map-reduce' | 'fallback'): string {
  const c = { done: 0, failed: 0, stopped: 0 }
  for (const t of r.tasks) if (t.status === 'done') c.done++; else if (t.status === 'failed') c.failed++; else if (t.status === 'stopped') c.stopped++
  const secs = r.startedAt ? Math.round(((r.finishedAt ?? Date.now()) - r.startedAt) / 1000) : 0
  const tok = r.tokens.input + r.tokens.output
  const lines: string[] = []
  lines.push(`子代理运行 ${r.runId}：共 ${r.tasks.length} 个（完成 ${c.done}，失败 ${c.failed}，停止 ${c.stopped}），用时 ${secs >= 60 ? `${Math.floor(secs / 60)} 分 ${secs % 60} 秒` : `${secs} 秒`}。`)
  lines.push(`token：子代理 ${tok}（其中缓存命中 ${r.tokens.cached}），质检 ${r.tokens.qa}，汇总 ${r.tokens.aggregate}。模型：${r.model.label}${r.qaModel ? `；质检：${r.qaModel.label}` : ''}。`)
  if (r.qaStats.reviewed > 0) {
    const unresolved = r.tasks.filter((t) => t.qaUnresolved).map((t) => t.id)
    lines.push(`质检：审核 ${r.qaStats.reviewed}，通过 ${r.qaStats.passed}，打回重做 ${r.qaStats.redos}${unresolved.length ? `，重做后仍未通过：${unresolved.join('、')}（使用其结论时要谨慎）` : ''}。`)
  }
  if (r.votes?.length) {
    lines.push('投票：' + r.votes.map((v) => `${v.group} ${v.agreed ? `一致 → ${v.winner}` : v.winner ? `分歧，${v.decidedBy === 'qa' ? '质检' : '辩论'}裁定 → ${v.winner}` : '分歧未决'}（${v.answers.map((a) => a.answer).join(' / ')}）`).join('；'))
  }
  const importantWarnings = r.warnings.filter((w) => w.action !== 'warn' || w.kind === 'duplicate' || w.kind === 'burn_rate').slice(-10)
  if (importantWarnings.length) lines.push(`看门狗：\n${importantWarnings.map((w) => `- ${w.message}`).join('\n')}`)
  lines.push('')
  lines.push(mode === 'map-reduce' ? '## 汇总（分层汇总）' : '## 结果')
  lines.push(r.finalSummary ?? '（无）')
  if (mode === 'map-reduce') {
    lines.push('')
    lines.push('## 索引')
    const shown = r.tasks.slice(0, 120)
    for (const t of shown) {
      const one = t.result ? t.result.conclusion.replace(/\s+/g, ' ').slice(0, 90) : t.error ?? ''
      lines.push(`- ${t.id} · ${t.status}${t.result ? ` · 置信度 ${t.result.confidence}` : ''} · ${one}`)
    }
    if (r.tasks.length > shown.length) lines.push(`- …另有 ${r.tasks.length - shown.length} 个`)
  }
  const failed = r.tasks.filter((t) => t.status === 'failed' || t.status === 'stopped')
  if (failed.length) {
    lines.push('')
    lines.push(`未完成的子代理（${failed.length}）：${failed.slice(0, 20).map((t) => `${t.id}（${t.error ?? t.status}）`).join('；')}${failed.length > 20 ? ' …' : ''}`)
    lines.push(`如需重试：dispatch_subagents({"resume_run_id":"${r.runId}","rerun_failed":true})`)
  }
  lines.push(`需要某个子代理的完整结果：subagent_results({"run_id":"${r.runId}","task_ids":[...]})`)
  return lines.join('\n')
}
