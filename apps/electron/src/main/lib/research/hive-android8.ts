/**
 * 二期子 Agent 引擎：科研流水线的并行任务跑在 android.8 的子代理运行内核上。
 *
 * 复用内核的：
 *  - 渠道级 AIMD 闸门（SubagentManager.gate）：和 dispatch_subagents 共享同一渠道的限流冷却与降并发；
 *  - 并发上限、全力模式、自适应（设置 → 子代理）；
 *  - 退避重试（classifyError / backoffDelay，尊重 Retry-After）；
 *  - 看门狗（卡住 → 重新分配、超时 / 单任务超预算 → 停止、消耗过快 → 降并发）；
 *  - 质检代理（createQaReviewer + shouldReview 抽查 + 打回重做上限）；
 *  - 常驻进度通知与「全部停止」（registerExternal）。
 * 科研专用的部分保持不变：项目级 token 预算与「同一请求重复」检测（research Watchdog）、逐句引用核查（review()）。
 */
import { createHash } from 'node:crypto'
import type { ResearchModelRef, ResearchStageId, ResearchSubagentTaskView, SentinelKind, SubagentResult, SubagentRunView, SubagentSettings } from '@proma/shared'
import { AimdController } from '../subagents/concurrency'
import { createQaReviewer, shouldReview, type QaRubricItem } from '../subagents/qa'
import { Watchdog as RunWatchdog, type WatchedTask, type WatchdogAction } from '../subagents/watchdog'
import { backoffDelay, classifyError, isRetriable, sleep } from '../subagents/retry'
import type { ExternalWork } from '../subagents/manager'
import type { LlmCaller, LlmGate, LlmTarget } from '../subagents/llm'
import { Blackboard, BudgetExceededError, LocalHive, type HiveResult, type HiveRunOptions, type HiveTask, type QaItem, type QaVerdict, type ResearchHive, type Watchdog } from './hive'
import type { LlmRequest, ResearchLlm } from './llm'

/** 科研任务的质检标准（替换内核默认的「有 URL 出处」一条：科研结果的出处是文献库里的 citeKey） */
export const RESEARCH_QA_RUBRIC: QaRubricItem[] = [
  { id: 'on_task', label: '切题', instruction: 'The result does what the brief asks (the right paper, section or question), not something else.' },
  { id: 'no_fabrication', label: '无编造', instruction: 'No invented facts, numbers, papers or citations. Every number or claim must be supported by the listed evidence; absolute claims ("always", "decides more than half") without evidence fail.' },
  { id: 'format', label: '格式正确', instruction: 'The result is complete and in the format the brief requires.' },
]

export interface SubagentHiveDeps {
  settings: () => SubagentSettings
  /** 渠道闸门（SubagentManager.gate）；不给时不做渠道级冷却 */
  gate?: LlmGate
  /** 登记到常驻进度通知（SubagentManager.registerExternal） */
  register?: (key: string, work: ExternalWork) => () => void
  notify?: () => void
  /** 这次请求会用哪个渠道（闸门按渠道记限流） */
  channelOf: (req: LlmRequest) => string | undefined
  /** 质检模型（设置 → 子代理 → 质检模型）；空 = 用科研设置里的审稿模型 */
  qaModel?: () => ResearchModelRef | undefined
  timings?: { watchdogMs?: number; retryBaseMs?: number; retryMaxMs?: number }
}

const KIND: Record<WatchdogAction['kind'], SentinelKind> = { stuck: 'stall', timeout: 'stall', loop: 'loop', drift: 'drift', burn_rate: 'budget', duplicate: 'loop', budget: 'budget' }

interface Rt { abort: AbortController; reason?: 'reassign' | 'watchdog' | 'user'; message?: string }

export class SubagentHive implements ResearchHive {
  readonly engine = '子代理内核（android.8）'
  readonly blackboard = new Blackboard()
  private runSeq = 0
  /** 逐句引用核查沿用科研自己的实现（带改写建议） */
  private readonly claimQa: LocalHive

  constructor(private readonly llm: ResearchLlm, readonly watchdog: Watchdog, private readonly d: SubagentHiveDeps) {
    this.claimQa = new LocalHive(llm, watchdog)
  }

  review(items: QaItem[], opts: { stage: ResearchStageId; signal: AbortSignal }): Promise<QaVerdict[]> {
    const m = this.d.qaModel?.()
    if (!m) return this.claimQa.review(items, opts)
    return new LocalHive({ complete: (req) => this.llm.complete({ ...req, model: req.model ?? m }) }, this.watchdog).review(items, opts)
  }

  /** 内核质检代理的模型调用接到科研的模型层（模型选择、token 记账、mock 都一致） */
  private qaCaller(stage: ResearchStageId, onTokens: (n: number) => void): LlmCaller {
    return async (target, input) => {
      const model = target.channelId ? { channelId: target.channelId, modelId: target.modelId } : undefined
      const r = await this.llm.complete({ system: input.system, prompt: input.userMessage, stage, role: 'reviewer', model, signal: input.signal })
      onTokens(r.tokens)
      return { content: r.text, reasoning: '', thinkingBlocks: [], toolCalls: [], serverBlocks: [], usage: { input: 0, output: r.tokens, cached: 0, estimated: true } } as unknown as Awaited<ReturnType<LlmCaller>>
    }
  }

  async map<T>(tasks: HiveTask<T>[], opts: HiveRunOptions): Promise<HiveResult<T>[]> {
    const s = this.d.settings()
    const runId = `sa${++this.runSeq}-${Date.now().toString(36)}`
    const views: ResearchSubagentTaskView[] = tasks.map((t) => ({ id: t.id, title: t.title, status: 'queued' }))
    const run: SubagentRunView = { runId, stage: opts.stage, label: opts.label, engine: this.engine, total: tasks.length, queued: tasks.length, running: 0, done: 0, failed: 0, tokens: 0, startedAt: Date.now(), tasks: views }
    const results: HiveResult<T>[] = new Array(tasks.length)
    if (tasks.length === 0) { run.finishedAt = Date.now(); opts.onUpdate?.(run); return results }

    const kindCap = tasks.some((t) => t.kind === 'full') ? s.fullConcurrency : s.lightConcurrency
    const cap = Math.max(1, Math.min(opts.concurrency, kindCap, tasks.length))
    const aimd = new AimdController({ max: cap, fullPower: s.fullPower, adaptive: s.adaptive, initial: Math.min(cap, 8) })
    const wd = s.watchdog.enabled ? new RunWatchdog({ stuckMs: s.watchdog.stuckSeconds * 1000, timeoutMs: s.watchdog.timeoutMinutes * 60_000, perTaskTokenBudget: s.watchdog.perTaskTokenBudget, burnRatePerMinute: s.watchdog.burnRatePerMinute, runTokenBudget: s.watchdog.runTokenBudget, fullPower: s.fullPower }) : null
    const watched: WatchedTask[] = tasks.map((t) => ({ id: t.id, status: 'queued', brief: t.qa?.brief ?? t.title, attemptsStuck: 0, tokens: 0, tools: [] }))
    const rts = new Map<number, Rt>()
    const batchAbort = new AbortController()
    const onOuterAbort = (): void => batchAbort.abort()
    opts.signal.addEventListener('abort', onOuterAbort, { once: true })
    const stopped = (): boolean => batchAbort.signal.aborted

    let lastEmit = 0
    const emit = (force = false): void => {
      run.queued = views.filter((v) => v.status === 'queued').length
      run.running = views.filter((v) => v.status === 'running').length
      run.done = views.filter((v) => v.status === 'done').length
      run.failed = views.filter((v) => v.status === 'failed' || v.status === 'cancelled').length
      const now = Date.now()
      if (force || now - lastEmit > 250) { lastEmit = now; opts.onUpdate?.({ ...run, tasks: views.map((v) => ({ ...v })) }); this.d.notify?.() }
    }
    const unregister = this.d.register?.(`research:${runId}`, {
      progress: () => ({ running: run.running, done: run.done + run.failed, total: run.total, queued: run.queued }),
      stop: (why) => { this.watchdog.note({ kind: 'budget', severity: 'warn', stage: opts.stage, message: `「${opts.label}」${why}` }); batchAbort.abort() },
    })

    // 看门狗：每 2 秒检查一次运行中的任务
    const onAction = (a: WatchdogAction): void => {
      const i = a.taskId ? tasks.findIndex((t) => t.id === a.taskId) : -1
      const rt = i >= 0 ? rts.get(i) : undefined
      if (a.action === 'throttle') aimd.onRateLimit()
      if (a.action === 'stop' && !a.taskId) { batchAbort.abort(); this.watchdog.note({ kind: KIND[a.kind], severity: 'warn', stage: opts.stage, message: a.message }); return }
      if (rt && (a.action === 'stop' || a.action === 'reassign')) {
        rt.reason = a.action === 'stop' ? 'watchdog' : 'reassign'; rt.message = a.message
        if (a.action === 'reassign') watched[i]!.attemptsStuck++
        rt.abort.abort()
      }
      this.watchdog.note({ kind: KIND[a.kind], severity: a.action === 'stop' ? 'warn' : 'info', stage: opts.stage, message: a.message })
    }
    const timer = wd ? setInterval(() => {
      for (const a of wd.check(watched, run.tokens)) onAction(a)
    }, this.d.timings?.watchdogMs ?? 2000) : undefined
    timer?.unref?.()

    const qaTokens = (n: number): void => { run.tokens += n }
    const qaRef = this.d.qaModel?.()
    const qaTarget = { channelId: qaRef?.channelId ?? '', modelId: qaRef?.modelId ?? '', channelName: '', provider: 'openai', baseUrl: '', apiKey: '' } as unknown as LlmTarget
    const qa = s.qa.enabled ? createQaReviewer(this.qaCaller(opts.stage, qaTokens), qaTarget, RESEARCH_QA_RUBRIC) : null
    const backoff = { baseMs: this.d.timings?.retryBaseMs ?? 1000, maxMs: this.d.timings?.retryMaxMs ?? 30_000 }

    const llmFor = (i: number, signal: AbortSignal): ResearchLlm => ({
      complete: async (req) => {
        if (this.watchdog.overBudget()) throw new BudgetExceededError()
        const ch = this.d.channelOf(req)
        if (ch && this.d.gate) await this.d.gate.waitCooldown(ch, signal)
        const w = watched[i]!
        w.lastProgressAt = Date.now()
        let r
        try {
          r = await this.llm.complete({ ...req, signal })
        } catch (e) {
          if (classifyError(e) === 'rate_limit') {
            const ra = (e as { retryAfterMs?: number }).retryAfterMs
            aimd.onRateLimit(ra)
            if (ch) this.d.gate?.onRateLimit(ch, ra)
          }
          throw e
        }
        if (ch) this.d.gate?.onSuccess(ch)
        aimd.onSuccess()
        w.lastProgressAt = Date.now()
        w.tokens += r.tokens
        w.tools.push({ name: 'model', key: createHash('sha1').update(req.prompt).digest('hex').slice(0, 12), at: Date.now() })
        if (w.tools.length > 16) w.tools.splice(0, w.tools.length - 16)
        views[i]!.tokens = (views[i]!.tokens ?? 0) + r.tokens
        run.tokens += r.tokens
        if (this.watchdog.observeCall(opts.stage, req.prompt, r.tokens) === 'loop') throw new Error('原地打转，已停止')
        return r
      },
    })

    const runOne = async (i: number): Promise<void> => {
      const t = tasks[i]!, v = views[i]!, w = watched[i]!
      let feedback: string | undefined
      let qaRedos = 0, errRetries = 0, attempt = 0
      const maxErr = Math.max(opts.retries ?? 1, 0)
      for (;;) {
        if (stopped()) { v.status = 'cancelled'; v.error = '已停止'; results[i] = { id: t.id, ok: false, error: v.error }; break }
        const rt: Rt = { abort: new AbortController() }
        const onStop = (): void => { rt.reason ??= 'user'; rt.abort.abort() }
        batchAbort.signal.addEventListener('abort', onStop, { once: true })
        rts.set(i, rt)
        v.status = 'running'; w.status = 'running'; w.startedAt ??= Date.now(); w.lastProgressAt = Date.now()
        emit()
        try {
          const value = await t.run({ llm: llmFor(i, rt.abort.signal), signal: rt.abort.signal, blackboard: this.blackboard, attempt: attempt++, feedback })
          if (qa && t.qa && !stopped()) {
            const sum = t.qa.summarize(value)
            const result: SubagentResult | null = sum && { conclusion: sum.conclusion, evidence: sum.evidence ?? [], sources: sum.sources ?? [], confidence: 0.8 }
            if (result && shouldReview({ taskId: `${runId}:${t.id}`, formatOk: true, usedWeb: !!t.web, sourcesCount: result.sources.length }, { total: tasks.length, sampleRate: s.qa.sampleRate })) {
              const { review } = await qa.review({ brief: t.qa.brief, result, signal: rt.abort.signal })
              if (review.verdict === 'fail') {
                if (qaRedos < s.qa.maxRedo) {
                  qaRedos++; v.retries = qaRedos
                  feedback = review.reasons.join('；')
                  v.preview = `质检打回（第 ${qaRedos} 次）：${feedback}`.slice(0, 160)
                  continue
                }
                this.watchdog.note({ kind: 'unsupported-claim', severity: 'warn', stage: opts.stage, message: `「${t.title}」重做 ${qaRedos} 次后质检仍未通过：${review.reasons.join('；').slice(0, 160)}（留给核查阶段处理）` })
              }
            }
          }
          v.status = 'done'; w.status = 'done'; v.preview = t.preview?.(value)?.slice(0, 160)
          results[i] = { id: t.id, ok: true, value }
          break
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          if (rt.reason === 'reassign' && !stopped()) { w.startedAt = Date.now(); continue }
          if (rt.reason === 'watchdog') { v.status = 'failed'; w.status = 'failed'; v.error = (rt.message ?? msg).slice(0, 200); results[i] = { id: t.id, ok: false, error: v.error }; break }
          const cls = classifyError(e)
          const fatal = stopped() || e instanceof BudgetExceededError || /原地打转/.test(msg)
          const limit = isRetriable(cls) ? Math.max(maxErr, 4) : maxErr
          if (!fatal && errRetries < limit) {
            errRetries++; v.retries = (v.retries ?? 0) + 1
            try { await sleep(backoffDelay(errRetries, backoff, (e as { retryAfterMs?: number }).retryAfterMs), batchAbort.signal) } catch { /* 停止 */ }
            continue
          }
          v.status = stopped() ? 'cancelled' : 'failed'; w.status = v.status; v.error = (stopped() ? '已停止' : msg).slice(0, 200)
          results[i] = { id: t.id, ok: false, error: msg }
          break
        } finally {
          batchAbort.signal.removeEventListener('abort', onStop)
          rts.delete(i)
        }
      }
      emit()
    }

    emit(true)
    try {
      await new Promise<void>((resolveAll) => {
        let next = 0, active = 0
        const pump = (): void => {
          while (active < aimd.limit && next < tasks.length) {
            const i = next++
            if (stopped() || this.watchdog.overBudget()) {
              views[i]!.status = 'cancelled'; views[i]!.error = stopped() ? '已停止' : '预算用完'
              results[i] = { id: tasks[i]!.id, ok: false, error: views[i]!.error }
              continue
            }
            active++
            void runOne(i).finally(() => { active--; pump() })
          }
          if (next >= tasks.length && active === 0) resolveAll()
          else if (active === 0 && next < tasks.length) setTimeout(pump, 50)
        }
        pump()
      })
    } finally {
      if (timer) clearInterval(timer)
      opts.signal.removeEventListener('abort', onOuterAbort)
      run.finishedAt = Date.now()
      emit(true)
      unregister?.()
    }
    return results
  }
}
