/**
 * 科研流水线编排（阶段状态机）：
 *   界定问题 →(关口)→ 文献检索 → 综述与空白 →(关口：选想法)→ 方案与分析（多分支并行）→(关口：选分支)→ 写作 → 核查与导出 →(关口：终稿)
 * 每个阶段结束后自动判断 PROCEED / REFINE / PIVOT，写入决策日志；全自动模式跳过关口，共同研究模式在关口暂停。
 * 预算用完时暂停在「预算」关口。产物逐版保存，可撤回；内核重启后从当前阶段继续（阶段级断点）。
 */
import type {
  CitationCheck, Manuscript, Paper, ResearchBranch, ResearchEvent, ResearchGateKind, ResearchPlan, ResearchProject, ResearchSettings, ResearchStageId,
  ScopeResult, SentinelFinding, StageDecision, SubagentRunView, SynthesisResult, VerificationReport, LiteratureSourceId, AnalysisResult,
} from '@proma/shared'
import { RESEARCH_STAGES, RESEARCH_STAGE_LABEL } from '@proma/shared'
import { BudgetExceededError, LocalHive, Watchdog, type ResearchHive } from './hive'
import type { LlmRequest, ResearchLlm } from './llm'
import { ALL_SOURCES, dedupPapers, sourceHealth, type LiteratureClients } from './literature'
import { runAnalysis } from './analysis'
import type { ResearchStore } from './store'
import { verifyCitations, type SupportJudge } from './verify'
import {
  applyVerification, broadenQueries, extractClaims, findUnsupportedNumbers, ingestAttachedPaper, narrateAnalysis, planScore, reviewPlan,
  runLiterature, runPlanForIdea, runScoping, runSynthesis, runWriting, sentinelForNumbers, type StageCtx,
} from './stages'
import { makeCiteKey } from './text'

export interface EngineDeps {
  store: ResearchStore
  llm: ResearchLlm
  clients: LiteratureClients
  settings: () => ResearchSettings
  emit: (e: ResearchEvent) => void
  /** 提取附件文本（PDF / Word 等），由内核注入 */
  extractText?: (absPath: string, name: string) => Promise<string>
  /** 创建子 Agent 系统（二期替换为 android.8 蜂群） */
  hiveFactory?: (llm: ResearchLlm, watchdog: Watchdog, settings: ResearchSettings) => ResearchHive | undefined
}

export interface GateResponse {
  action: 'approve' | 'revise'
  feedback?: string
  ideaIds?: string[]
  branchId?: string
  extraBudget?: number
}

const GATES: Partial<Record<ResearchStageId, ResearchGateKind>> = { scoping: 'scope', synthesis: 'idea', plan: 'plan', verify: 'manuscript' }

export class ResearchEngine {
  private readonly running = new Map<string, AbortController>()

  constructor(private readonly d: EngineDeps) {}

  isRunning(id: string): boolean { return this.running.has(id) }

  // ---------------- 公共操作 ----------------
  start(id: string): void {
    const p = this.mustGet(id)
    if (this.running.has(id)) return
    if (p.status === 'waiting' && p.gate) return
    if (p.status === 'done') { p.status = 'idle' }
    p.error = undefined
    void this.loop(id)
  }

  stop(id: string): void {
    const c = this.running.get(id)
    if (c) c.abort()
  }

  async respondGate(id: string, r: GateResponse): Promise<void> {
    const p = this.mustGet(id)
    const gate = p.gate
    if (!gate || this.running.has(id)) throw new Error('当前没有等待确认的关口')
    const stage = gate.stage
    if (r.feedback?.trim()) this.d.store.appendMessage(id, { role: 'user', text: r.feedback.trim(), stage })
    if (gate.kind === 'budget') {
      if (r.action !== 'approve') { p.gate = null; p.status = 'stopped'; this.save(p); this.say(p, 'system', '已按你的选择停止，可以随时点「继续」。'); return }
      p.budgetTokens = Math.max(p.budgetTokens, p.usage.tokens) + Math.max(r.extraBudget ?? 0, Math.round(this.d.settings().budget.maxTokens * 0.5) || 200_000)
      p.gate = null; p.status = 'idle'; this.save(p)
      this.say(p, 'system', `预算已追加到约 ${p.budgetTokens.toLocaleString()} tokens，继续「${RESEARCH_STAGE_LABEL[p.currentStage]}」。`)
      this.start(id); return
    }
    if (r.action === 'revise') {
      // 按反馈重跑本阶段（REFINE）
      p.gate = null
      p.stages[stage] = { ...p.stages[stage], status: 'pending', decision: 'REFINE', decisionReason: '用户要求修改', refineRounds: p.stages[stage].refineRounds + 1 }
      this.save(p)
      this.decision(p, stage, 'REFINE', `按你的意见修改：${(r.feedback ?? '').slice(0, 80)}`)
      this.start(id); return
    }
    if (gate.kind === 'idea') {
      const syn = this.d.store.getArtifact<SynthesisResult>(id, 'synthesis')?.data
      const valid = (r.ideaIds ?? []).filter((x) => syn?.ideas.some((i) => i.id === x)).slice(0, 3)
      if (!valid.length) throw new Error('请至少选一个研究想法')
      p.selectedIdeaIds = valid
    }
    if (gate.kind === 'plan' && r.branchId) {
      if (!p.branches.some((b) => b.id === r.branchId && b.status === 'done')) throw new Error('这个分支还没有完成')
      p.activeBranchId = r.branchId
    }
    p.gate = null
    p.stages[stage] = { ...p.stages[stage], status: 'done', finishedAt: Date.now() }
    const next = RESEARCH_STAGES[RESEARCH_STAGES.indexOf(stage) + 1]
    if (next) { p.currentStage = next; p.status = 'idle' } else { p.status = 'done' }
    this.save(p)
    if (next) this.start(id)
    else this.say(p, 'assistant', '研究流程已完成。可以在「文稿」页继续修改，或导出 Word、PDF、Markdown、LaTeX。')
  }

  /** 对话框里的普通消息：记录为后续阶段的补充要求；在关口时等同「按意见修改」 */
  async userMessage(id: string, text: string): Promise<void> {
    const p = this.mustGet(id)
    const t = text.trim()
    if (!t) return
    if (p.gate && p.gate.kind !== 'budget') { await this.respondGate(id, { action: 'revise', feedback: t }); return }
    this.d.store.appendMessage(id, { role: 'user', text: t, stage: p.currentStage })
    this.emitProject(p)
    this.say(p, 'system', this.running.has(id) ? '收到，会在接下来的步骤里按这个要求做。' : '收到，已记下。点「继续」后会按这个要求做。')
  }

  /** 内核启动时：上次运行中被打断的项目标记为已停止（可继续） */
  recoverInterrupted(): void {
    for (const s of this.d.store.listProjects()) {
      const p = this.d.store.getProject(s.id)
      if (p && p.status === 'running') {
        p.status = 'stopped'
        if (p.stages[p.currentStage].status === 'running') p.stages[p.currentStage].status = 'pending'
        this.save(p)
        this.d.store.appendMessage(p.id, { role: 'system', text: `上次运行被中断（应用被关闭或内核重启）。点「继续」会从「${RESEARCH_STAGE_LABEL[p.currentStage]}」重新开始，之前的阶段结果都在。`, stage: p.currentStage })
      }
    }
  }

  // ---------------- 内部 ----------------
  private mustGet(id: string): ResearchProject {
    const p = this.d.store.getProject(id)
    if (!p) throw new Error('科研项目不存在')
    return p
  }

  /** 保存项目；用量计数只增不减，与磁盘上的最新值取较大者（避免过时的对象覆盖并发累加的用量） */
  private save(p: ResearchProject): void {
    const fresh = this.d.store.getProject(p.id)
    if (fresh) for (const k of Object.keys(p.usage) as (keyof ResearchProject['usage'])[]) p.usage[k] = Math.max(p.usage[k], fresh.usage[k] ?? 0)
    this.d.store.saveProject(p)
    this.emitProject(p)
  }
  private emitProject(p: ResearchProject): void { this.d.emit({ type: 'project', project: p }) }

  private say(p: ResearchProject, role: 'assistant' | 'system' | 'gate' | 'error', text: string, stage = p.currentStage): void {
    const m = this.d.store.appendMessage(p.id, { role, text, stage })
    this.d.emit({ type: 'message', projectId: p.id, message: m })
  }

  private decision(p: ResearchProject, stage: ResearchStageId, d: StageDecision, reason: string): void {
    const m = this.d.store.appendMessage(p.id, { role: 'decision', text: reason, stage, decision: d })
    this.d.emit({ type: 'message', projectId: p.id, message: m })
    this.d.store.addKb(p.id, { category: 'decisions', title: `${RESEARCH_STAGE_LABEL[stage]}：${d}`, body: reason, stage })
  }

  private guidance(id: string): string[] {
    return this.d.store.getMessages(id).filter((m) => m.role === 'user').map((m) => m.text).slice(-12)
  }

  private async loop(id: string): Promise<void> {
    const ac = new AbortController()
    this.running.set(id, ac)
    let p = this.mustGet(id)
    const settings = this.d.settings()
    const watchdog = new Watchdog(p.budgetTokens, (f) => this.onFinding(id, f))
    watchdog.setBudget(p.budgetTokens)
    // 项目已用掉的 token 计入监督
    watchdog.observeCall(p.currentStage, `__resume__${Date.now()}`, p.usage.tokens)
    const llm = this.countingLlm(id, settings)
    const baseHive = this.d.hiveFactory?.(llm, watchdog, settings) ?? new LocalHive(llm, watchdog)
    // 进度面板：每次派发的进度推给界面，并保存最近的运行记录（重新打开项目时可看）
    const hive: ResearchHive = {
      engine: baseHive.engine,
      watchdog: baseHive.watchdog,
      review: (items, o) => baseHive.review(items, o),
      map: (tasks, o) => baseHive.map(tasks, { ...o, onUpdate: (run) => { o.onUpdate?.(run); this.onRun(id, run) } }),
    }
    p.status = 'running'; this.save(p)
    try {
      while (!ac.signal.aborted) {
        p = this.mustGet(id)
        const stage = p.currentStage
        if (p.stages[stage].status === 'done') {
          const next = RESEARCH_STAGES[RESEARCH_STAGES.indexOf(stage) + 1]
          if (!next) { p.status = 'done'; this.save(p); break }
          p.currentStage = next; this.save(p); continue
        }
        p.stages[stage] = { ...p.stages[stage], status: 'running', startedAt: Date.now(), error: undefined }
        this.save(p)
        this.say(p, 'system', `开始「${RESEARCH_STAGE_LABEL[stage]}」`)
        const ctx: StageCtx = { llm, hive, signal: ac.signal, topic: p.topic, guidance: this.guidance(id), concurrency: Math.max(1, Math.min(settings.budget.maxSubagents || 8, 500)), progress: (text) => this.d.emit({ type: 'progress', projectId: id, stage, text }) }
        const outcome = await this.runStage(id, stage, ctx, hive, watchdog)
        p = this.mustGet(id)
        if (outcome === 'repeat') { p.stages[stage].status = 'pending'; this.save(p); continue }
        if (outcome === 'pivot') continue
        // 关口
        const gateKind = GATES[stage]
        const needGate = !!gateKind && p.runMode === 'copilot'
        if (needGate) {
          p.stages[stage] = { ...p.stages[stage], status: 'gate' }
          p.gate = { stage, kind: gateKind!, title: gateTitle(gateKind!), message: gateMessage(gateKind!), createdAt: Date.now() }
          p.status = 'waiting'
          this.save(p)
          this.say(p, 'gate', p.gate.message, stage)
          break
        }
        p.stages[stage] = { ...p.stages[stage], status: 'done', finishedAt: Date.now() }
        const next = RESEARCH_STAGES[RESEARCH_STAGES.indexOf(stage) + 1]
        if (!next) { p.status = 'done'; this.save(p); this.say(p, 'assistant', '全自动研究已完成。文稿、文献库与核查报告都在项目里，可以导出 Word、PDF、Markdown 或 LaTeX。'); break }
        p.currentStage = next
        this.save(p)
      }
      if (ac.signal.aborted) {
        p = this.mustGet(id)
        if (p.stages[p.currentStage].status === 'running') p.stages[p.currentStage].status = 'pending'
        p.status = 'stopped'; this.save(p)
        this.say(p, 'system', '已停止。点「继续」会从当前阶段重新开始。')
      }
    } catch (e) {
      p = this.mustGet(id)
      if (e instanceof BudgetExceededError || watchdog.overBudget()) {
        watchdog.flagBudget(p.currentStage)
        p.stages[p.currentStage].status = 'pending'
        p.gate = { stage: p.currentStage, kind: 'budget', title: '预算已用完', message: `已用约 ${p.usage.tokens.toLocaleString()} tokens，达到本项目预算。要追加预算继续吗？`, createdAt: Date.now() }
        p.status = 'waiting'
        this.save(p)
        this.say(p, 'gate', p.gate.message)
      } else if (ac.signal.aborted) {
        if (p.stages[p.currentStage].status === 'running') p.stages[p.currentStage].status = 'pending'
        p.status = 'stopped'; this.save(p)
        this.say(p, 'system', '已停止。点「继续」会从当前阶段重新开始。')
      } else {
        const msg = e instanceof Error ? e.message : String(e)
        p.stages[p.currentStage] = { ...p.stages[p.currentStage], status: 'failed', error: msg }
        p.status = 'failed'; p.error = msg
        this.save(p)
        this.say(p, 'error', `「${RESEARCH_STAGE_LABEL[p.currentStage]}」失败：${msg}。检查模型与网络后点「重试」。`)
      }
    } finally {
      this.running.delete(id)
    }
  }

  private readonly runs = new Map<string, Map<string, SubagentRunView>>()
  private onRun(id: string, run: SubagentRunView): void {
    let m = this.runs.get(id)
    if (!m) { m = new Map(); this.runs.set(id, m) }
    m.set(run.runId, run)
    this.d.emit({ type: 'subagents', projectId: id, run })
    if (run.finishedAt) {
      const list = [...m.values()].slice(-30).map((r) => ({ ...r, tasks: r.tasks.slice(0, 600) }))
      try { this.d.store.saveRuns(id, list) } catch { /* 项目已删除 */ }
      if (m.size > 30) m.delete(m.keys().next().value!)
    }
  }

  listRuns(id: string): SubagentRunView[] {
    const live = [...(this.runs.get(id)?.values() ?? [])]
    const saved = this.d.store.getRuns(id)
    const ids = new Set(live.map((r) => r.runId))
    return [...saved.filter((r) => !ids.has(r.runId)), ...live]
  }

  /** 停止单个子 Agent 不单独支持（内置并发池按批派发）；停止整个项目即停止全部子 Agent */

  private onFinding(id: string, f: SentinelFinding): void {
    try {
      const p = this.mustGet(id)
      this.d.store.appendMessage(id, { role: 'system', text: `监督：${f.message}`, stage: f.stage ?? p.currentStage })
      this.d.emit({ type: 'message', projectId: id, message: { id: f.id, role: 'system', text: `监督：${f.message}`, stage: f.stage, createdAt: f.at } })
    } catch { /* 项目已删除 */ }
  }

  /** 计费 + 选模型的 LLM 包装 */
  private countingLlm(id: string, settings: ResearchSettings): ResearchLlm {
    let lastEmit = 0
    return {
      complete: async (req: LlmRequest) => {
        const p = this.d.store.getProject(id)
        const model = req.model ?? (req.role === 'reviewer' ? settings.reviewerModel : undefined) ?? settings.stageModels[req.stage] ?? p?.model ?? settings.defaultModel
        const r = await this.d.llm.complete({ ...req, model })
        const cur = this.d.store.getProject(id)
        if (cur) {
          cur.usage.llmCalls++
          cur.usage.tokens += r.tokens
          this.d.store.saveProject(cur)
          if (Date.now() - lastEmit > 500) { lastEmit = Date.now(); this.emitProject(cur) }
        }
        return r
      },
    }
  }

  private async runStage(id: string, stage: ResearchStageId, ctx: StageCtx, hive: ResearchHive, wd: Watchdog): Promise<'next' | 'repeat' | 'pivot'> {
    const st = this.d.store
    const settings = this.d.settings()
    let p = this.mustGet(id)
    const maxRefine = Math.max(0, settings.maxRefineRounds)
    switch (stage) {
      case 'scoping': {
        const prev = st.getArtifact<ScopeResult>(id, 'scope')?.data
        const scope = await runScoping(ctx, p.stages.scoping.refineRounds > 0 ? prev : undefined)
        st.saveArtifact(id, 'scope', scope, { label: p.stages.scoping.refineRounds ? `修改 ${p.stages.scoping.refineRounds}` : '初版', origin: 'pipeline' })
        p = this.mustGet(id)
        if (p.title === p.topic.slice(0, 40) || !p.title) p.title = scope.title
        for (const q of scope.questions) st.addKb(id, { category: 'questions', title: q.id, body: q.text, stage })
        const ok = scope.questions.length >= 2 && scope.queries.length >= 2
        p.stages.scoping.decision = ok ? 'PROCEED' : 'REFINE'
        this.save(p)
        if (!ok && p.stages.scoping.refineRounds < maxRefine) { p.stages.scoping.refineRounds++; this.save(p); this.decision(p, stage, 'REFINE', '研究问题或检索式太少，再细化一次'); return 'repeat' }
        this.decision(p, stage, 'PROCEED', `界定出 ${scope.questions.length} 个研究问题、${scope.keywords.length} 个关键词、${scope.queries.length} 条检索式`)
        this.say(p, 'assistant', `**${scope.title}**\n\n研究问题：\n${scope.questions.map((q) => `${q.id.slice(1)}. ${q.text}`).join('\n')}\n\n范围：${scope.scope}\n\n关键词：${scope.keywords.join('、')}`)
        return 'next'
      }
      case 'literature': {
        const scope = st.getArtifact<ScopeResult>(id, 'scope')?.data
        if (!scope) throw new Error('缺少界定结果，请先完成「界定问题」')
        let papers = st.getPapers(id)
        // 用户附加的论文
        for (const a of p.attachments.filter((x) => x.kind === 'paper')) {
          if (papers.some((x) => x.localPath === a.path)) continue
          if (!this.d.extractText) continue
          try {
            const text = await this.d.extractText(st.resolveInside(id, a.path), a.name)
            if (!text.trim()) continue
            const raw = await ingestAttachedPaper(ctx, a.name, text)
            const merged = dedupPapers(papers, [raw])
            papers = merged.papers
            const added = papers.find((x) => x.title === raw.title) ?? papers[papers.length - 1]!
            Object.assign(added, { userAdded: true, localPath: a.path, screen: 'included', screenReason: '用户提供', relevance: 1, card: raw.card })
          } catch (e) { this.say(p, 'system', `读取附件「${a.name}」失败：${e instanceof Error ? e.message : String(e)}`) }
        }
        const extra = p.stages.literature.refineRounds > 0 ? await broadenQueries(ctx, scope, papers.filter((x) => x.screen === 'included').length) : []
        const enabled = { ...settings.sources }
        const out = await runLiterature(ctx, { clients: this.d.clients, sources: enabled, maxPapers: settings.budget.maxPapers }, scope, papers, extra)
        st.savePapers(id, out.papers)
        p = this.mustGet(id)
        p.usage.apiCalls = out.runs.length + p.usage.apiCalls
        p.usage.webSearches += out.runs.filter((r) => r.source === 'web').length
        p.usage.subagents += out.runs.length ? Math.ceil(out.runs.length / Math.max(1, ALL_SOURCES.filter((s) => enabled[s]).length)) + out.screened / 8 + out.carded : 0
        p.usage.subagents = Math.round(p.usage.subagents)
        this.save(p)
        this.d.emit({ type: 'papers', projectId: id, count: out.included })
        const health = sourceHealth(this.d.clients, enabled as Record<LiteratureSourceId, boolean>)
        this.d.emit({ type: 'sources', projectId: id, health })
        const failedSources = [...new Set(out.runs.filter((r) => r.error).map((r) => r.source))]
        if (failedSources.length) wd.note({ kind: 'source-down', severity: 'info', stage, message: `${failedSources.join('、')} 部分请求失败，已用其它来源补足` })
        for (const x of out.papers.filter((x) => x.screen === 'included' && x.card)) {
          if (!st.getKb(id).some((k) => k.category === 'literature' && k.refs?.includes(x.id))) st.addKb(id, { category: 'literature', title: x.title, body: `${x.card!.findings}\n局限：${x.card!.limitations}`, refs: [x.id], stage })
        }
        const minPapers = Math.min(6, settings.budget.maxPapers)
        if (out.included < minPapers && p.stages.literature.refineRounds < maxRefine) {
          p.stages.literature.refineRounds++; p.stages.literature.decision = 'REFINE'; this.save(p)
          this.decision(p, stage, 'REFINE', `只纳入 ${out.included} 篇（少于 ${minPapers} 篇），换更宽的检索式再查一轮`)
          return 'repeat'
        }
        if (out.included === 0) {
          if (p.stages.scoping.refineRounds < maxRefine + 1) {
            p.stages.literature = { status: 'pending', refineRounds: 0, decision: 'PIVOT' }
            p.stages.scoping = { status: 'pending', refineRounds: p.stages.scoping.refineRounds + 1 }
            p.currentStage = 'scoping'; this.save(p)
            ctx.guidance.push('上一版界定检索不到相关文献，请调整范围与检索式')
            this.d.store.appendMessage(id, { role: 'user', text: '（自动）检索不到相关文献，请放宽范围、换检索式重新界定。', stage: 'scoping' })
            this.decision(p, stage, 'PIVOT', '一篇相关文献都没有找到，回到「界定问题」调整方向')
            return 'pivot'
          }
          throw new Error('多次调整后仍然找不到相关文献，请换个题目或在设置里检查文献来源')
        }
        p.stages.literature.decision = 'PROCEED'; this.save(p)
        this.decision(p, stage, 'PROCEED', `检索 ${out.runs.length} 次，候选 ${out.papers.length} 篇，筛选 ${out.screened} 篇，纳入 ${out.included} 篇，写了 ${out.carded} 张论文卡片${failedSources.length ? `（${failedSources.join('、')} 有失败，已降级）` : ''}`)
        return 'next'
      }
      case 'synthesis': {
        const scope = st.getArtifact<ScopeResult>(id, 'scope')?.data
        if (!scope) throw new Error('缺少界定结果')
        const papers = st.getPapers(id)
        const prev = p.stages.synthesis.refineRounds > 0 ? st.getArtifact<SynthesisResult>(id, 'synthesis')?.data : undefined
        const syn = await runSynthesis(ctx, scope, papers, prev)
        st.saveArtifact(id, 'synthesis', syn, { label: prev ? '修改' : '初版', origin: 'pipeline' })
        for (const g of syn.gaps) st.addKb(id, { category: 'findings', title: `空白 ${g.id}`, body: g.text, refs: g.paperIds, stage })
        wd.checkDrift(stage, scope.keywords, `${syn.stateOfField} ${syn.themes.map((t) => t.summary).join(' ')}`)
        p = this.mustGet(id)
        const ok = syn.gaps.length >= 1 && syn.ideas.length >= 2
        if (!ok && p.stages.synthesis.refineRounds < maxRefine) { p.stages.synthesis.refineRounds++; this.save(p); this.decision(p, stage, 'REFINE', '没有找出足够的研究空白或想法，再分析一次'); return 'repeat' }
        // 全自动：选新颖性 + 可行性最高的 2 个想法做分支探索
        const ranked = [...syn.ideas].sort((a, b) => b.novelty + b.feasibility - (a.novelty + a.feasibility))
        p.selectedIdeaIds = ranked.slice(0, Math.min(2, ranked.length)).map((i) => i.id)
        p.stages.synthesis.decision = 'PROCEED'
        this.save(p)
        this.decision(p, stage, 'PROCEED', `归纳出 ${syn.themes.length} 个主题、${syn.disagreements.length} 处分歧、${syn.gaps.length} 个空白、${syn.ideas.length} 个研究想法`)
        this.say(p, 'assistant', `领域现状：${syn.stateOfField.replace(/\[@[^\]]+\]/g, '').slice(0, 500)}\n\n研究想法：\n${syn.ideas.map((i) => `- **${i.title}**（新颖 ${i.novelty}/5，可行 ${i.feasibility}/5）：${i.rationale}`).join('\n')}`)
        return 'next'
      }
      case 'plan': {
        const scope = st.getArtifact<ScopeResult>(id, 'scope')?.data
        const syn = st.getArtifact<SynthesisResult>(id, 'synthesis')?.data
        if (!scope || !syn) throw new Error('缺少综述结果')
        const ideas = syn.ideas.filter((i) => p.selectedIdeaIds.includes(i.id))
        if (!ideas.length) ideas.push(...syn.ideas.slice(0, 1))
        if (!ideas.length) throw new Error('没有可用的研究想法')
        // 数据分析（所有分支共用一次）
        const dataFiles = p.attachments.filter((a) => a.kind === 'data').map((a) => ({ name: a.name, path: st.resolveInside(id, a.path) }))
        let analysis: Omit<AnalysisResult, 'narrative'> & { fallbackReason?: string } | null = null
        if (dataFiles.length) {
          ctx.progress(`分析 ${dataFiles.length} 个数据文件`)
          analysis = await runAnalysis({ files: dataFiles, question: scope.questions.map((q) => q.text).join('；'), signal: ctx.signal })
          if (analysis.fallbackReason) this.say(p, 'system', analysis.fallbackReason)
        }
        const dataNote = analysis ? `用户提供的数据：${analysis.datasets.map((d) => `${d.name}（${d.rows} 行；列：${d.columns.map((c) => c.name).join('、')}）`).join('；')}` : '用户没有提供数据。'
        const branches: ResearchBranch[] = ideas.map((i, k) => ({ id: `b${k + 1}`, name: i.title, ideaId: i.id, status: 'pending' }))
        p.branches = branches; this.save(p)
        ctx.progress(`并行探索 ${branches.length} 个方向`)
        const res = await hive.map(branches.map((b) => ({
          id: b.id, title: `方向：${b.name}`, kind: 'light' as const,
          run: async (tctx) => {
            const idea = ideas.find((i) => i.id === b.ideaId)!
            const plan = await runPlanForIdea(tctx.llm, tctx.signal, p.topic, scope, syn, idea, ctx.guidance, dataNote)
            plan.review = await reviewPlan(tctx.llm, tctx.signal, plan)
            if (analysis) plan.analysis = { engine: analysis.engine, datasets: analysis.datasets, tests: analysis.tests, charts: analysis.charts, warnings: analysis.warnings, narrative: await narrateAnalysis(tctx.llm, tctx.signal, plan, analysis) }
            return plan
          },
          preview: (pl: ResearchPlan) => `评分 ${planScore(pl.review).toFixed(1)}：${pl.review?.comment ?? ''}`,
        })), { stage: 'plan', label: '分支探索', concurrency: Math.min(3, ctx.concurrency), signal: ctx.signal })
        p = this.mustGet(id)
        res.forEach((r, k) => {
          const b = p.branches[k]!
          if (r.value) { const meta = st.saveArtifact(id, 'plan', r.value, { label: '方案', origin: 'pipeline', branchId: b.id }); b.status = 'done'; b.planVersion = meta.version; b.review = r.value.review } else { b.status = 'failed'; b.error = r.error }
        })
        const done = p.branches.filter((b) => b.status === 'done').sort((a, b) => planScore(b.review) - planScore(a.review))
        if (!done.length) throw new Error(`所有方向的方案都失败了：${res[0]?.error ?? ''}`)
        const best = done[0]!
        p.activeBranchId = best.id
        // PIVOT：最好的方向可行性也太低，且还有没试过的想法
        const untried = syn.ideas.filter((i) => !p.selectedIdeaIds.includes(i.id))
        if ((best.review?.feasibility ?? 3) < 2 && untried.length && p.stages.plan.refineRounds < maxRefine) {
          p.selectedIdeaIds = [untried[0]!.id]; p.stages.plan.refineRounds++; p.stages.plan.decision = 'PIVOT'; this.save(p)
          this.decision(p, stage, 'PIVOT', `「${best.name}」可行性只有 ${best.review?.feasibility}/5，换成想法「${untried[0]!.title}」`)
          return 'repeat'
        }
        p.stages.plan.decision = 'PROCEED'; this.save(p)
        const plan = st.getArtifact<ResearchPlan>(id, 'plan', best.planVersion, best.id)!.data
        st.addKb(id, { category: 'findings', title: `方案：${plan.title}`, body: plan.hypotheses.join('\n'), stage })
        if (plan.analysis) st.addKb(id, { category: 'findings', title: '数据分析', body: plan.analysis.narrative || plan.analysis.tests.map((t) => `${t.label}：${t.statisticName}=${t.statistic}，p=${t.p}`).join('\n'), stage })
        this.decision(p, stage, 'PROCEED', `${done.length} 个方向完成评审，${p.runMode === 'auto' ? '自动选择' : '推荐'}「${best.name}」（综合分 ${planScore(best.review).toFixed(1)}）`)
        return 'next'
      }
      case 'writing': {
        const scope = st.getArtifact<ScopeResult>(id, 'scope')?.data
        const syn = st.getArtifact<SynthesisResult>(id, 'synthesis')?.data
        if (!scope || !syn) throw new Error('缺少综述结果')
        const b = p.branches.find((x) => x.id === p.activeBranchId)
        const plan = b ? st.getArtifact<ResearchPlan>(id, 'plan', b.planVersion, b.id)?.data : undefined
        const prev = st.getArtifact<Manuscript>(id, 'manuscript')?.data
        const rewrite = (p as ResearchProject & { pendingRewrites?: Record<string, string> }).pendingRewrites
        const papers = st.getPapers(id)
        const out = await runWriting(ctx, { type: p.manuscriptType, style: p.citationStyle, scope, syn, plan, papers, previous: prev, rewriteSections: rewrite ? new Map(Object.entries(rewrite)) : undefined })
        // 写作模型自己提出的库外文献：先放进文献库（待核验），核查阶段四层核验，查不到就删
        if (out.extraRefs.length) {
          const keys = new Set(papers.map((x) => x.citeKey))
          for (const r of out.extraRefs) {
            if (keys.has(r.key)) continue
            const merged = dedupPapers(papers, [{ source: 'web', title: r.title, authors: r.authors, year: r.year, doi: r.doi, arxivId: r.arxivId }])
            const np = merged.papers[merged.papers.length - 1]!
            if (merged.added) {
              const oldKey = np.citeKey
              keys.delete(oldKey); np.citeKey = keys.has(r.key) ? makeCiteKey(r.authors, r.year, r.title, keys) : r.key; keys.add(np.citeKey)
              Object.assign(np, { screen: 'included', suggestedBy: 'writer', screenReason: '写作模型提出，待核验' })
              papers.splice(0, papers.length, ...merged.papers)
            }
          }
          st.savePapers(id, papers)
        }
        st.saveArtifact(id, 'manuscript', out.manuscript, { label: prev ? '重写' : '初稿', origin: 'pipeline' })
        st.addKb(id, { category: 'drafts', title: `${out.manuscript.title}（${prev ? '重写' : '初稿'}）`, body: out.manuscript.abstract, stage })
        p = this.mustGet(id)
        delete (p as ResearchProject & { pendingRewrites?: unknown }).pendingRewrites
        wd.checkDrift(stage, scope.keywords, out.manuscript.sections.map((s) => s.content).join(' '))
        p.stages.writing.decision = 'PROCEED'; this.save(p)
        this.decision(p, stage, 'PROCEED', `写完 ${out.manuscript.sections.length} 节${out.extraRefs.length ? `，模型额外提出 ${out.extraRefs.length} 篇库外文献，待核验` : ''}`)
        return 'next'
      }
      case 'verify': {
        const ms = st.getArtifact<Manuscript>(id, 'manuscript')?.data
        if (!ms) throw new Error('还没有文稿')
        const report = await this.verifyManuscript(id, ms, hive, ctx)
        p = this.mustGet(id)
        const ratio = report.summary.claims ? report.summary.flaggedClaims / report.summary.claims : 0
        if (ratio > 0.3 && p.stages.verify.refineRounds < maxRefine) {
          // REFINE：把问题多的章节退回写作重写
          const bad = new Map<string, string>()
          for (const c of report.claims.filter((x) => x.support === 'unsupported')) bad.set(c.sectionId, `${bad.get(c.sectionId) ?? ''}\n- 「${c.text.slice(0, 80)}」：${c.note ?? '没有文献支撑'}`)
          ;(p as ResearchProject & { pendingRewrites?: Record<string, string> }).pendingRewrites = Object.fromEntries(bad)
          p.stages.verify = { ...p.stages.verify, status: 'pending', refineRounds: p.stages.verify.refineRounds + 1, decision: 'REFINE' }
          p.stages.writing = { ...p.stages.writing, status: 'pending' }
          p.currentStage = 'writing'
          this.save(p)
          this.decision(p, stage, 'REFINE', `${Math.round(ratio * 100)}% 的句子没有可靠支撑，把 ${bad.size} 节退回重写`)
          return 'pivot'
        }
        p.stages.verify.decision = 'PROCEED'; this.save(p)
        const s = report.summary
        this.decision(p, stage, 'PROCEED', `核验 ${s.citations} 条引用：通过 ${s.verified}，可疑 ${s.suspicious}（标红），删除 ${s.removed}；${s.claims} 个句子中 ${s.supported} 个有支撑，${s.flaggedClaims} 个已改写或标红`)
        return 'next'
      }
    }
  }

  /** 核查：四层引用核验 + 质检逐句核对 + 数字哨兵；生成新版文稿与核查报告 */
  async verifyManuscript(id: string, ms: Manuscript, hive: ResearchHive, ctx: StageCtx): Promise<VerificationReport> {
    const st = this.d.store
    const papers = st.getPapers(id)
    const byKey = new Map(papers.map((x) => [x.citeKey, x]))
    const claims = extractClaims(ms)
    const citedKeys = [...new Set(claims.flatMap((c) => c.citeKeys))]
    const unknown = citedKeys.filter((k) => !byKey.has(k))
    const cited = citedKeys.map((k) => byKey.get(k)).filter((x): x is Paper => !!x)
    ctx.progress(`核验 ${cited.length} 条引用（四层）`)
    const judge: SupportJudge = async (items, signal) => {
      const verdicts = await hive.review(items.map(({ claim, papers: ps }) => ({ id: claim.id, text: claim.text, criteria: '引用的文献是否支撑这句话（含其中每个数字）', evidence: ps.map((x) => `[@${x.citeKey}] ${x.title}\n${x.abstract ?? ''}\n${x.card ? `发现：${x.card.findings}` : ''}`).join('\n\n') })), { stage: 'verify', signal: signal ?? ctx.signal })
      return verdicts.map((v) => {
        const item = items.find((i) => i.claim.id === v.id)
        const ev = item?.papers.map((x) => `${x.abstract ?? ''} ${x.card?.findings ?? ''}`).join(' ') ?? ''
        return { claimId: v.id, support: v.pass ? 'supported' : 'unsupported', excerpt: bestExcerpt(item?.claim.text ?? '', ev), note: v.pass ? undefined : v.reason, fixed: v.fixed } as { claimId: string; support: 'supported' | 'unsupported'; excerpt?: string; note?: string }
      })
    }
    const fixes = new Map<string, string>()
    const wrapped: SupportJudge = async (items, signal) => {
      const r = await judge(items, signal)
      for (const v of r as Array<{ claimId: string; fixed?: string }>) if (v.fixed) fixes.set(v.claimId, v.fixed)
      return r
    }
    const v = await verifyCitations(this.d.clients, cited, claims, wrapped, { signal: ctx.signal, onProgress: (d, t) => ctx.progress(`引用核验 ${d}/${t}`) })
    const checks: CitationCheck[] = [
      ...v.checks,
      ...unknown.map((k) => ({ paperId: '', citeKey: k, title: '（文献库里没有这个引用）', layers: { id: 'fail', doi: 'skip', title: 'skip', support: 'skip' }, status: 'hallucinated', action: 'removed', detail: '正文引用了文献库中不存在的条目' } as CitationCheck)),
    ]
    const findings: SentinelFinding[] = []
    const note = (f: Omit<SentinelFinding, 'id' | 'at'>): void => { findings.push(hive.watchdog.note(f)) }
    for (const k of unknown) note({ kind: 'unknown-citation', severity: 'error', stage: 'verify', message: `正文引用了不存在的文献 [@${k}]，已删除`, resolution: 'removed' })
    // 数字哨兵
    const b = this.mustGet(id).branches.find((x) => x.id === this.mustGet(id).activeBranchId)
    const plan = b ? st.getArtifact<ResearchPlan>(id, 'plan', b.planVersion, b.id)?.data : undefined
    const analysisText = plan?.analysis ? JSON.stringify(plan.analysis.tests) + plan.analysis.narrative : ''
    const numberIssues = findUnsupportedNumbers(v.claims, byKey, analysisText)
    for (const f of sentinelForNumbers(numberIssues, 'verify')) note({ ...f, resolution: 'flagged' })
    // 改写：质检给了改写的不被支撑句子
    const rewrites = new Map<string, { from: string; to: string }>()
    const outClaims = v.claims.map((c) => {
      const fixed = fixes.get(c.id)
      if (c.support === 'unsupported' && fixed && fixed !== c.text) { rewrites.set(c.id, { from: c.text, to: fixed }); return { ...c, rewritten: true, note: [c.note, '质检已改写'].filter(Boolean).join('；') } }
      if (numberIssues.some((x) => x.claim.id === c.id) && c.support === 'supported') return { ...c, support: 'partial' as const, note: [c.note, '有数字在来源里找不到'].filter(Boolean).join('；') }
      return c
    })
    for (const c of outClaims.filter((x) => x.support === 'unsupported' && !x.rewritten)) note({ kind: 'unsupported-claim', severity: 'warn', stage: 'verify', sectionId: c.sectionId, message: `没有支撑的句子（已标红）：「${c.text.slice(0, 60)}」`, resolution: 'flagged' })
    const removed = new Set(checks.filter((c) => c.status === 'hallucinated').map((c) => c.citeKey))
    const next = applyVerification(ms, removed, rewrites)
    // 更新文献库中的核验状态；被判编造的「写作模型提出」文献移出
    const status = new Map(checks.map((c) => [c.citeKey, c.status]))
    st.savePapers(id, papers.filter((x) => !(x.suggestedBy === 'writer' && status.get(x.citeKey) === 'hallucinated')).map((x) => (status.has(x.citeKey) ? { ...x, verification: status.get(x.citeKey) } : x)))
    const summary = {
      citations: checks.length,
      verified: checks.filter((c) => c.status === 'verified').length,
      suspicious: checks.filter((c) => c.status === 'suspicious').length,
      removed: removed.size,
      claims: outClaims.length,
      supported: outClaims.filter((c) => c.support === 'supported').length,
      flaggedClaims: outClaims.filter((c) => c.support !== 'supported').length,
    }
    const report: VerificationReport = { checks, claims: outClaims.map((c) => (rewrites.has(c.id) ? { ...c, text: rewrites.get(c.id)!.to } : c)), findings, summary, at: Date.now() }
    st.saveArtifact(id, 'manuscript', next, { label: '核查后', origin: 'pipeline' })
    st.saveArtifact(id, 'verification', report, { label: '核查报告', origin: 'pipeline' })
    this.d.emit({ type: 'artifact', projectId: id, kind: 'verification', version: st.listVersions(id, 'verification').length })
    return report
  }
}

function bestExcerpt(claim: string, evidence: string): string | undefined {
  const sents = evidence.split(/(?<=[.。!?！？])\s*/).map((s) => s.trim()).filter((s) => s.length > 10)
  if (!sents.length) return undefined
  const words = new Set(claim.toLowerCase().replace(/\[@[^\]]+\]/g, '').match(/[a-z0-9.%]+|[\u4e00-\u9fff]/g) ?? [])
  let best = sents[0]!, score = -1
  for (const s of sents) { const w = s.toLowerCase().match(/[a-z0-9.%]+|[\u4e00-\u9fff]/g) ?? []; const sc = w.filter((x) => words.has(x)).length; if (sc > score) { score = sc; best = s } }
  return best.slice(0, 400)
}

function gateTitle(k: ResearchGateKind): string {
  return { scope: '确认研究问题', idea: '选择研究想法', plan: '选择研究方向', manuscript: '确认终稿', budget: '预算已用完' }[k]
}
function gateMessage(k: ResearchGateKind): string {
  return {
    scope: '研究问题、范围和关键词已经整理好。看看是否合适：确认后开始检索文献，也可以直接写下修改意见。',
    idea: '综述和研究空白已经出来了。请选 1–3 个想法（选多个会并行探索、再放在一起比较），或写下修改意见。',
    plan: '各方向的研究方案和评审打分已经出来了，可以并排比较。请选一个方向继续写作，或写下修改意见。',
    manuscript: '文稿已经核查完：编造的引用已删除，可疑的标红。确认后完成，也可以写下修改意见让它重写。',
    budget: '预算已用完。',
  }[k]
}
