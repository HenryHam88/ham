/**
 * 子 Agent 适配层：科研流水线通过这个接口派发并行任务、请质检代理审核、接受调度监督。
 *
 * 一期：LocalHive —— 本模块内置的并发池（直接调用模型），QA 用评审提示词实现，监督用预算 / 打转 / 跑偏规则实现。
 * 二期：android.8 的子代理运行内核（渠道 AIMD 闸门、退避重试、看门狗、质检代理、常驻进度通知），见 hive-android8.ts。
 */
import { createHash } from 'node:crypto'
import type { ResearchStageId, SentinelFinding, SubagentRunView, ResearchSubagentTaskView } from '@proma/shared'
import type { ResearchLlm } from './llm'
import { keywordScore } from './text'

export interface HiveTask<T> {
  id: string
  title: string
  /** 轻量（只调用模型 / 搜索 / 读网页）或完整（读写文件、跑命令） */
  kind: 'light' | 'full'
  /** 任务需要联网搜索时为 true（子 Agent 用联网栈） */
  web?: boolean
  /** 执行体：拿到上下文后做事并返回结构化结果 */
  run: (ctx: HiveTaskContext) => Promise<T>
  /** 结果预览（面板上显示） */
  preview?: (r: T) => string
  /** 交给质检代理抽查（子代理蜂群引擎）：任务说明与结果摘要 */
  qa?: { brief: string; summarize: (r: T) => { conclusion: string; evidence?: string[]; sources?: string[] } | null }  // null = 沿用旧结果，不用再审
}

export interface HiveTaskContext {
  llm: ResearchLlm
  signal: AbortSignal
  /** 共享笔记板：子 Agent 写入已查到的东西，其它子 Agent 先读再做 */
  blackboard: Blackboard
  attempt: number
  /** 质检打回时的修改意见（任务可以把它拼进提示词） */
  feedback?: string
}

export interface HiveResult<T> { id: string; ok: boolean; value?: T; error?: string }

export interface HiveRunOptions {
  stage: ResearchStageId
  label: string
  concurrency: number
  signal: AbortSignal
  /** 失败任务的自动重试次数 */
  retries?: number
  onUpdate?: (run: SubagentRunView) => void
}

export interface QaItem { id: string; text: string; evidence: string; criteria: string }
export interface QaVerdict { id: string; pass: boolean; reason: string; fixed?: string }

export interface ResearchHive {
  readonly engine: string
  map<T>(tasks: HiveTask<T>[], opts: HiveRunOptions): Promise<HiveResult<T>[]>
  /** 质检代理：逐条核对，不合格的给出原因（可附改写） */
  review(items: QaItem[], opts: { stage: ResearchStageId; signal: AbortSignal }): Promise<QaVerdict[]>
  readonly watchdog: Watchdog
}

export class Blackboard {
  private readonly notes = new Map<string, string>()
  write(key: string, value: string): void { this.notes.set(key, value) }
  has(key: string): boolean { return this.notes.has(key) }
  read(key: string): string | undefined { return this.notes.get(key) }
  keys(): string[] { return [...this.notes.keys()] }
}

/** 调度监督：预算、打转（同样的请求反复出现）、跑偏（产出与课题关键词无关）、卡住 */
export class Watchdog {
  private readonly seen = new Map<string, number>()
  private readonly findings: SentinelFinding[] = []
  private tokens = 0
  private seq = 0
  constructor(private budget: number, private readonly onFinding?: (f: SentinelFinding) => void) {}

  setBudget(b: number): void { this.budget = b }
  get used(): number { return this.tokens }
  list(): SentinelFinding[] { return [...this.findings] }

  private add(f: Omit<SentinelFinding, 'id' | 'at'>): SentinelFinding {
    const x: SentinelFinding = { ...f, id: `w${++this.seq}`, at: Date.now() }
    this.findings.push(x)
    this.onFinding?.(x)
    return x
  }

  /** 记一次调用；返回 'loop' 时调用方应停止该任务 */
  observeCall(stage: ResearchStageId, prompt: string, tokens: number): 'ok' | 'loop' {
    this.tokens += tokens
    const h = createHash('sha1').update(prompt).digest('hex')
    const n = (this.seen.get(h) ?? 0) + 1
    this.seen.set(h, n)
    if (n === 3) { this.add({ kind: 'loop', severity: 'warn', stage, message: '同一个请求已经重复 3 次，判定为原地打转，已停止该任务' }); return 'loop' }
    return n > 3 ? 'loop' : 'ok'
  }

  overBudget(): boolean { return this.budget > 0 && this.tokens >= this.budget }

  flagBudget(stage: ResearchStageId): void { this.add({ kind: 'budget', severity: 'error', stage, message: `token 用量约 ${this.tokens}，已达到预算上限 ${this.budget}` }) }

  /** 跑偏检查：产出与课题关键词的相关度过低 */
  checkDrift(stage: ResearchStageId, keywords: string[], output: string, threshold = 0.08): boolean {
    if (!keywords.length || output.length < 200) return false
    const s = keywordScore(keywords, '', output)
    if (s < threshold) { this.add({ kind: 'drift', severity: 'warn', stage, message: `本阶段产出与课题关键词的相关度很低（${s.toFixed(2)}），可能跑偏` }); return true }
    return false
  }

  note(f: Omit<SentinelFinding, 'id' | 'at'>): SentinelFinding { return this.add(f) }
}

export class BudgetExceededError extends Error { constructor() { super('已达到 token 预算上限'); this.name = 'BudgetExceededError' } }

/** 一期内置实现：并发池 + 失败重试 + 进度面板；QA 由评审模型执行 */
export class LocalHive implements ResearchHive {
  readonly engine = '内置并发池'
  private runSeq = 0
  readonly blackboard = new Blackboard()

  constructor(private readonly llm: ResearchLlm, readonly watchdog: Watchdog, private readonly maxConcurrency = 500) {}

  async map<T>(tasks: HiveTask<T>[], opts: HiveRunOptions): Promise<HiveResult<T>[]> {
    const runId = `run${++this.runSeq}-${Date.now().toString(36)}`
    const views: ResearchSubagentTaskView[] = tasks.map((t) => ({ id: t.id, title: t.title, status: 'queued' }))
    const run: SubagentRunView = { runId, stage: opts.stage, label: opts.label, engine: this.engine, total: tasks.length, queued: tasks.length, running: 0, done: 0, failed: 0, tokens: 0, startedAt: Date.now(), tasks: views }
    let lastEmit = 0
    const emit = (force = false): void => {
      run.queued = views.filter((v) => v.status === 'queued').length
      run.running = views.filter((v) => v.status === 'running').length
      run.done = views.filter((v) => v.status === 'done').length
      run.failed = views.filter((v) => v.status === 'failed' || v.status === 'cancelled').length
      const now = Date.now()
      if (force || now - lastEmit > 250) { lastEmit = now; opts.onUpdate?.({ ...run, tasks: views.map((v) => ({ ...v })) }) }
    }
    emit(true)
    const results: HiveResult<T>[] = new Array(tasks.length)
    // 限流时自动降并发（AIMD）：出现 429 减半，连续成功慢慢加回
    let limit = Math.max(1, Math.min(opts.concurrency, this.maxConcurrency, tasks.length || 1))
    const ceiling = limit
    let active = 0, next = 0, okStreak = 0
    const countingLlm = (view: ResearchSubagentTaskView): ResearchLlm => ({
      complete: async (req) => {
        if (this.watchdog.overBudget()) throw new BudgetExceededError()
        const r = await this.llm.complete({ ...req, signal: req.signal ?? opts.signal })
        view.tokens = (view.tokens ?? 0) + r.tokens
        run.tokens += r.tokens
        if (this.watchdog.observeCall(opts.stage, req.prompt, r.tokens) === 'loop') throw new Error('原地打转，已停止')
        return r
      },
    })
    await new Promise<void>((resolveAll) => {
      const pump = (): void => {
        if (next >= tasks.length && active === 0) { resolveAll(); return }
        while (active < limit && next < tasks.length) {
          const i = next++
          const t = tasks[i]!, v = views[i]!
          if (opts.signal.aborted || this.watchdog.overBudget()) {
            v.status = 'cancelled'; v.error = opts.signal.aborted ? '已停止' : '预算用完'
            results[i] = { id: t.id, ok: false, error: v.error }
            continue
          }
          active++
          v.status = 'running'
          emit()
          void (async () => {
            const retries = opts.retries ?? 1
            for (let attempt = 0; ; attempt++) {
              try {
                const value = await t.run({ llm: countingLlm(v), signal: opts.signal, blackboard: this.blackboard, attempt })
                v.status = 'done'; v.preview = t.preview?.(value)?.slice(0, 160)
                results[i] = { id: t.id, ok: true, value }
                if (++okStreak >= 4 && limit < ceiling) { limit++; okStreak = 0 }
                break
              } catch (e) {
                const msg = e instanceof Error ? e.message : String(e)
                if (/429|rate.?limit|限流/i.test(msg)) { limit = Math.max(1, Math.floor(limit / 2)); okStreak = 0 }
                const fatal = opts.signal.aborted || e instanceof BudgetExceededError || /原地打转/.test(msg)
                if (!fatal && attempt < retries) { v.retries = attempt + 1; await new Promise((r) => setTimeout(r, 400 * 2 ** attempt)); continue }
                v.status = opts.signal.aborted ? 'cancelled' : 'failed'; v.error = msg.slice(0, 200)
                results[i] = { id: t.id, ok: false, error: msg }
                break
              }
            }
            active--
            emit()
            pump()
          })()
        }
        emit()
        if (next >= tasks.length && active === 0) resolveAll()
      }
      pump()
    })
    run.finishedAt = Date.now()
    emit(true)
    return results
  }

  async review(items: QaItem[], opts: { stage: ResearchStageId; signal: AbortSignal }): Promise<QaVerdict[]> {
    const out: QaVerdict[] = []
    const { reviewBatch } = await import('./qa')
    for (let i = 0; i < items.length; i += 8) {
      if (opts.signal.aborted) break
      if (this.watchdog.overBudget()) throw new BudgetExceededError()
      const batch = items.slice(i, i + 8)
      const r = await reviewBatch(this.llm, batch, opts.stage, opts.signal)
      this.watchdog.observeCall(opts.stage, `qa:${batch.map((b) => b.id).join(',')}:${i}`, r.tokens)
      out.push(...r.verdicts)
    }
    return out
  }
}
