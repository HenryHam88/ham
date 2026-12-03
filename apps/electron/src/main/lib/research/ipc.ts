/**
 * 科研模式 IPC（research:* 通道；界面经 window.__promaTransport 调用，事件经 research:event 推送）。
 */
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import type {
  ArtifactKind, CreateResearchProjectInput, KbCategory, Manuscript, Paper, ResearchEvent, ResearchPlan, ResearchSettings, ScopeResult, SynthesisResult, VerificationReport,
} from '@proma/shared'
import { getConfigDir } from '../config-paths'
import { getMainWindow } from '../main-window-store'
import { registerPromaFilePath } from '../local-file-protocol'
import { runDocAction, type DocAction } from '../doc-actions'
import { extractTextFromFile } from '../document-parser'
import { encryptSecret, decryptSecret } from '../web-tools/config'
import { getWebFetchFn } from '../web-tools/service'
import { resolveSearchChain } from '../web-tools/config'
import { searchChain } from '../web-tools/search-services'
import { ResearchHttp } from './http'
import { createLiteratureClients, sourceHealth, type LiteratureClients } from './literature'
import { ResearchStore } from './store'
import { ResearchEngine, type GateResponse } from './engine'
import { ResearchSettingsStore } from './settings'
import { ChannelLlm, fallbackModel } from './llm-provider'
import { exportManuscript, type ExportFormat, type ExportOptions } from './export'
import { installDefaultPdfRenderer } from './pdf-renderers'
import { initPythonService, pythonInstaller, pythonStatus } from './python/service'
import type { ResearchHive, Watchdog } from './hive'
import type { ResearchLlm } from './llm'
import { runWriting, type StageCtx } from './stages'
import { LocalHive } from './hive'
import { subagentHiveFactory } from './hive-wiring'

const ARTIFACT_KINDS: ArtifactKind[] = ['scope', 'synthesis', 'plan', 'manuscript', 'verification']
const KB_CATS: KbCategory[] = ['literature', 'findings', 'questions', 'decisions', 'notes', 'drafts']

let service: ResearchService | null = null
export function getResearchService(): ResearchService {
  if (!service) service = new ResearchService(join(getConfigDir(), 'research'))
  return service
}

/** 二期：android.8 子代理运行内核通过它接管派发（见 hive-wiring.ts / hive-android8.ts）；返回 undefined 时用内置并发池 */
let hiveFactory: ((llm: ResearchLlm, wd: Watchdog, s: ResearchSettings) => ResearchHive | undefined) | undefined
export function setResearchHiveFactory(f: typeof hiveFactory): void { hiveFactory = f }

export class ResearchService {
  readonly store: ResearchStore
  readonly settings: ResearchSettingsStore
  readonly engine: ResearchEngine
  private clientsCache: { key: string; clients: LiteratureClients } | null = null
  readonly llm = new ChannelLlm()

  constructor(root: string) {
    this.store = new ResearchStore(root)
    this.settings = new ResearchSettingsStore(root, { enc: encryptSecret, dec: decryptSecret })
    this.engine = new ResearchEngine({
      store: this.store, llm: this.llm, clients: this.clients(), settings: () => this.settings.get(), emit: (e) => this.emit(e),
      extractText: async (abs) => extractTextFromFile(abs),
      hiveFactory: (llm, wd, s) => hiveFactory?.(llm, wd, s) ?? new LocalHive(llm, wd),
    })
    this.engine.recoverInterrupted()
  }

  /** 文献客户端（共享 HTTP 层，限速与熔断跨项目生效） */
  clients(): LiteratureClients {
    const s = this.settings.get()
    const key = s.contactEmail ?? ''
    if (this.clientsCache?.key === key) return this.clientsCache.clients
    const http = new ResearchHttp({ contactEmail: s.contactEmail, intervals: this.settings.s2Key() ? { semanticscholar: 1000 } : undefined })
    const clients = createLiteratureClients(http, {
      s2Key: () => this.settings.s2Key(),
      web: async (q, count, signal) => {
        const chain = resolveSearchChain()
        if (!chain.length) return []
        return (await searchChain(chain, q, count, await getWebFetchFn(), signal)).results.filter((x) => x.url).map((x) => ({ title: x.title, url: x.url, snippet: x.snippet }))
      },
    })
    this.clientsCache = { key, clients }
    return clients
  }

  emit(e: ResearchEvent): void {
    try { getMainWindow()?.webContents.send('research:event', e) } catch { /* 窗口不在 */ }
  }

  detail(id: string): Record<string, unknown> {
    const project = this.store.getProject(id)
    if (!project) throw new Error('科研项目不存在')
    const plans: Record<string, { meta: unknown; data: ResearchPlan } | null> = {}
    for (const b of project.branches) plans[b.id] = this.store.getArtifact<ResearchPlan>(id, 'plan', b.planVersion, b.id)
    const versions = Object.fromEntries(ARTIFACT_KINDS.filter((k) => k !== 'plan').map((k) => [k, this.store.listVersions(id, k)]))
    return {
      project,
      papers: this.store.getPapers(id),
      messages: this.store.getMessages(id).slice(-400),
      kb: this.store.getKb(id),
      runs: this.engine.listRuns(id),
      health: sourceHealth(this.clients(), this.settings.get().sources),
      versions,
      scope: this.store.getArtifact<ScopeResult>(id, 'scope'),
      synthesis: this.store.getArtifact<SynthesisResult>(id, 'synthesis'),
      plans,
      manuscript: this.store.getArtifact<Manuscript>(id, 'manuscript'),
      verification: this.store.getArtifact<VerificationReport>(id, 'verification'),
      running: this.engine.isRunning(id),
      hasModel: !!(project.model ?? this.settings.get().defaultModel ?? fallbackModel()),
    }
  }

  create(input: CreateResearchProjectInput): ReturnType<ResearchStore['createProject']> {
    const topic = (input.topic ?? '').trim()
    if (topic.length < 2) throw new Error('请先写下研究题目或想法')
    if (topic.length > 4000) throw new Error('题目太长了，请精简到 4000 字以内')
    const s = this.settings.get()
    const p = this.store.createProject({
      title: (input.title?.trim() || topic.split(/\n/)[0]!.slice(0, 40)), topic,
      runMode: input.runMode ?? s.defaultRunMode, manuscriptType: input.manuscriptType ?? s.defaultManuscriptType, citationStyle: input.citationStyle ?? s.citationStyle,
      budgetTokens: s.budget.maxTokens, model: input.model,
    })
    if (input.attachments?.length) {
      for (const f of input.attachments) {
        const buf = Buffer.from(f.data, 'base64')
        if (buf.length > 50 * 1024 * 1024) throw new Error(`附件「${f.filename}」超过 50 MB`)
        p.attachments.push(this.store.addAttachment(p.id, { filename: f.filename, mediaType: f.mediaType, data: buf }))
      }
      this.store.saveProject(p)
    }
    this.store.appendMessage(p.id, { role: 'user', text: topic, stage: 'scoping' })
    if (input.start !== false) this.engine.start(p.id)
    return this.store.getProject(p.id)!
  }

  async rewriteSection(id: string, sectionId: string, instruction: string): Promise<Manuscript> {
    const p = this.store.getProject(id)
    if (!p) throw new Error('科研项目不存在')
    if (this.engine.isRunning(id)) throw new Error('流程正在运行，请等它停下来再重写')
    const ms = this.store.getArtifact<Manuscript>(id, 'manuscript')?.data
    const scope = this.store.getArtifact<ScopeResult>(id, 'scope')?.data
    const syn = this.store.getArtifact<SynthesisResult>(id, 'synthesis')?.data
    if (!ms || !scope || !syn) throw new Error('还没有文稿')
    const sec = ms.sections.find((s) => s.id === sectionId)
    if (!sec) throw new Error('找不到这一节')
    const b = p.branches.find((x) => x.id === p.activeBranchId)
    const plan = b ? this.store.getArtifact<ResearchPlan>(id, 'plan', b.planVersion, b.id)?.data : undefined
    const s = this.settings.get()
    const llm: ResearchLlm = { complete: (r) => this.llm.complete({ ...r, model: r.model ?? s.stageModels.writing ?? p.model ?? s.defaultModel }) }
    const ac = new AbortController()
    const { Watchdog: WD } = await import('./hive')
    const ctx: StageCtx = { llm, hive: new LocalHive(llm, new WD(0)), signal: ac.signal, topic: p.topic, guidance: instruction.trim() ? [instruction.trim()] : [], concurrency: 4, progress: () => {} }
    const keep = ms.sections.map((x) => x.id).filter((x) => x !== sectionId)
    const out = await runWriting(ctx, { type: ms.type, style: ms.style, scope, syn, plan, papers: this.store.getPapers(id), previous: { ...ms, editedSections: keep }, rewriteSections: new Map([[sectionId, instruction.trim() || '按要求重写这一节']]) })
    const next: Manuscript = { ...ms, sections: ms.sections.map((x) => (x.id === sectionId ? out.manuscript.sections.find((y) => y.id === sectionId) ?? x : x)) }
    this.store.saveArtifact(id, 'manuscript', next, { label: `重写「${sec.heading}」`, origin: 'user' })
    this.store.appendMessage(id, { role: 'system', text: `已重写「${sec.heading}」。新内容还没有核查，可以在核查页重新核查。`, stage: 'writing' })
    return next
  }

  async reverify(id: string): Promise<VerificationReport> {
    const p = this.store.getProject(id)
    if (!p) throw new Error('科研项目不存在')
    if (this.engine.isRunning(id)) throw new Error('流程正在运行')
    const ms = this.store.getArtifact<Manuscript>(id, 'manuscript')?.data
    if (!ms) throw new Error('还没有文稿')
    const s = this.settings.get()
    const llm: ResearchLlm = { complete: (r) => this.llm.complete({ ...r, model: r.model ?? (r.role === 'reviewer' ? s.reviewerModel : undefined) ?? s.stageModels.verify ?? p.model ?? s.defaultModel }) }
    const { Watchdog: WD } = await import('./hive')
    const hive = new LocalHive(llm, new WD(0))
    return this.engine.verifyManuscript(id, ms, hive, { llm, hive, signal: new AbortController().signal, topic: p.topic, guidance: [], concurrency: 4, progress: () => {} })
  }

  /** 下载开放获取 PDF 到项目目录，返回内置查看器可用的地址 */
  async paperPdf(id: string, paperId: string): Promise<{ url: string; path: string }> {
    const papers = this.store.getPapers(id)
    const p = papers.find((x) => x.id === paperId)
    if (!p) throw new Error('找不到这篇文献')
    if (p.localPath && /\.pdf$/i.test(p.localPath)) { const abs = this.store.resolveInside(id, p.localPath); return { url: registerPromaFilePath(abs), path: abs } }
    const src = p.pdfUrl ?? (p.arxivId ? `https://arxiv.org/pdf/${p.arxivId}` : undefined)
    if (!src) throw new Error('这篇文献没有开放获取的 PDF，可以点「打开原文」在浏览器查看')
    const file = join(this.store.papersDir(id), `${p.id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)}.pdf`)
    if (!existsSync(file)) {
      const fetchFn = await getWebFetchFn()
      const res = await fetchFn(src, { headers: { 'User-Agent': 'Proma-Research/0.19.58', Accept: 'application/pdf' }, signal: AbortSignal.timeout(60_000) })
      if (!res.ok) throw new Error(`下载 PDF 失败（HTTP ${res.status}），可以点「打开原文」在浏览器查看`)
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > 60 * 1024 * 1024) throw new Error('PDF 超过 60 MB，请在浏览器查看')
      if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('出版社返回的不是 PDF（可能需要登录或验证），请点「打开原文」在浏览器查看')
      writeFileSync(file, buf)
    }
    return { url: registerPromaFilePath(file), path: file }
  }
}

function h<T extends unknown[]>(channel: string, fn: (...args: T) => unknown): void {
  ipcMain.handle(channel, (_e, ...args: unknown[]) => fn(...(args as T)))
}

export function registerResearchIpc(): void {
  if (!hiveFactory) setResearchHiveFactory(subagentHiveFactory)
  const svc = (): ResearchService => getResearchService()
  void installDefaultPdfRenderer()
  initPythonService(join(getConfigDir(), 'research', 'cache'), (s) => getMainWindow()?.webContents.send('research:python', s))
  const py = (): NonNullable<ReturnType<typeof pythonInstaller>> => { const i = pythonInstaller(); if (!i) throw new Error('当前设备不支持应用内安装 Python（仅安卓 arm64 / x86_64）'); return i }
  h('research:python-status', () => pythonStatus())
  h('research:python-install', () => { void py().install().catch(() => { /* 状态里已有错误 */ }); return pythonStatus() })
  h('research:python-cancel', () => { py().cancel(); return pythonStatus() })
  h('research:python-uninstall', async () => { await py().uninstall(); return pythonStatus() })
  h('research:python-clear-cache', () => { py().clearCache(); return pythonStatus() })
  h('research:list', () => svc().store.listProjects())
  h('research:get', (id: string) => svc().detail(id))
  h('research:create', (input: CreateResearchProjectInput) => svc().create(input))
  h('research:delete', (id: string) => { svc().engine.stop(id); svc().store.deleteProject(id); return true })
  h('research:rename', (id: string, title: string) => { const p = svc().store.getProject(id); if (!p) throw new Error('科研项目不存在'); p.title = title.trim().slice(0, 80) || p.title; svc().store.saveProject(p); return p })
  h('research:set-options', (id: string, o: { runMode?: 'auto' | 'copilot'; citationStyle?: 'gbt7714' | 'apa' | 'ieee'; manuscriptType?: 'review' | 'proposal' | 'paper' }) => {
    const p = svc().store.getProject(id); if (!p) throw new Error('科研项目不存在')
    if (o.runMode) p.runMode = o.runMode
    if (o.citationStyle) p.citationStyle = o.citationStyle
    if (o.manuscriptType && p.stages.writing.status === 'pending') p.manuscriptType = o.manuscriptType
    svc().store.saveProject(p); svc().emit({ type: 'project', project: p }); return p
  })
  h('research:start', (id: string) => { svc().engine.start(id); return true })
  h('research:stop', (id: string) => { svc().engine.stop(id); return true })
  h('research:gate', (id: string, r: GateResponse) => svc().engine.respondGate(id, r))
  h('research:message', (id: string, text: string) => svc().engine.userMessage(id, text))
  h('research:get-settings', () => svc().settings.get())
  h('research:set-settings', (patch: Partial<ResearchSettings> & { semanticScholarKey?: string }) => svc().settings.update(patch))
  h('research:sources-health', () => sourceHealth(svc().clients(), svc().settings.get().sources))
  h('research:artifact', (id: string, kind: ArtifactKind, version?: number, branchId?: string) => { if (!ARTIFACT_KINDS.includes(kind)) throw new Error('未知产物'); return svc().store.getArtifact(id, kind, version, branchId) })
  h('research:versions', (id: string, kind: ArtifactKind, branchId?: string) => svc().store.listVersions(id, kind, branchId))
  h('research:restore', (id: string, kind: ArtifactKind, version: number, branchId?: string) => { if (svc().engine.isRunning(id)) throw new Error('流程正在运行，请先停止'); return svc().store.restoreArtifact(id, kind, version, branchId) })
  h('research:save-manuscript', (id: string, ms: Manuscript, editedSectionId?: string) => {
    if (svc().engine.isRunning(id)) throw new Error('流程正在运行，请先停止再编辑')
    const cur = svc().store.getArtifact<Manuscript>(id, 'manuscript')?.data
    const edited = new Set([...(cur?.editedSections ?? []), ...(editedSectionId ? [editedSectionId] : [])])
    return svc().store.saveArtifact(id, 'manuscript', { ...ms, editedSections: [...edited] }, { label: editedSectionId ? `编辑「${ms.sections.find((s) => s.id === editedSectionId)?.heading ?? ''}」` : '手动编辑', origin: 'user' })
  })
  h('research:rewrite-section', (id: string, sectionId: string, instruction: string) => svc().rewriteSection(id, sectionId, instruction ?? ''))
  h('research:reverify', (id: string) => svc().reverify(id))
  h('research:kb-add', (id: string, e: { category: KbCategory; title: string; body: string }) => { if (!KB_CATS.includes(e.category)) throw new Error('未知分类'); return svc().store.addKb(id, { category: e.category, title: e.title.trim().slice(0, 200) || '笔记', body: e.body.slice(0, 20000) }) })
  h('research:kb-update', (id: string, entryId: string, patch: { title?: string; body?: string; category?: KbCategory }) => svc().store.updateKb(id, entryId, patch))
  h('research:kb-delete', (id: string, entryId: string) => { svc().store.deleteKb(id, entryId); return true })
  h('research:paper-update', (id: string, paperId: string, patch: Pick<Partial<Paper>, 'screen'>) => {
    const papers = svc().store.getPapers(id)
    const p = papers.find((x) => x.id === paperId)
    if (!p) throw new Error('找不到这篇文献')
    if (patch.screen) { p.screen = patch.screen; p.screenReason = patch.screen === 'included' ? '用户手动纳入' : '用户手动排除' }
    svc().store.savePapers(id, papers)
    return p
  })
  h('research:add-attachments', (id: string, files: { filename: string; mediaType: string; data: string }[]) => {
    const p = svc().store.getProject(id); if (!p) throw new Error('科研项目不存在')
    for (const f of files) p.attachments.push(svc().store.addAttachment(id, { filename: f.filename, mediaType: f.mediaType, data: Buffer.from(f.data, 'base64') }))
    svc().store.saveProject(p); svc().emit({ type: 'project', project: p })
    return p.attachments
  })
  h('research:paper-pdf', (id: string, paperId: string) => svc().paperPdf(id, paperId))
  h('research:file-url', (id: string, rel: string) => registerPromaFilePath(svc().store.resolveInside(id, rel)))
  h('research:export', (id: string, format: ExportFormat, opts?: ExportOptions) => exportManuscript(svc().store, id, format, opts ?? {}))
  h('research:doc-action', (id: string, absPath: string, action: DocAction) => {
    // 只允许操作项目目录内的文件
    const inside = svc().store.resolveInside(id, absPath.startsWith(svc().store.dir(id)) ? absPath.slice(svc().store.dir(id).length + 1) : absPath)
    return runDocAction(action, inside)
  })
}
