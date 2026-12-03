/**
 * 科研项目存储（本地优先，JSON / JSONL，原子写）：
 *   <root>/index.json                          项目列表摘要
 *   <root>/<id>/project.json                   项目状态
 *   <root>/<id>/papers.json                    文献库（论文卡片）
 *   <root>/<id>/messages.jsonl                 研究对话 / 进度日志
 *   <root>/<id>/kb.json                        知识库（6 类）
 *   <root>/<id>/artifacts/<kind>[/<branch>]/v<N>.json   版本化产物（界定、综述、方案、文稿、核查报告）
 *   <root>/<id>/attachments/                   用户附加的论文与数据
 *   <root>/<id>/exports/                       导出文件
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  ArtifactKind, ArtifactVersionMeta, KbCategory, KbEntry, Paper, ResearchAttachment, ResearchMessage, ResearchProject, ResearchProjectSummary, ResearchStageId, StageState, SubagentRunView,
} from '@proma/shared'
import { RESEARCH_STAGES } from '@proma/shared'
import { writeJsonFileAtomic } from '../safe-file'

export interface ArtifactRecord<T> { meta: ArtifactVersionMeta; data: T }

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

export class ResearchStore {
  constructor(readonly root: string) { mkdirSync(root, { recursive: true }) }

  dir(id: string): string {
    if (!SAFE_ID.test(id)) throw new Error('无效的项目 ID')
    return join(this.root, id)
  }

  private readJson<T>(p: string, fallback: T): T {
    try { return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : fallback } catch (e) { console.error('[科研] 读取失败', p, e); return fallback }
  }

  // ---------- 项目 ----------
  createProject(input: Omit<ResearchProject, 'id' | 'stages' | 'status' | 'currentStage' | 'gate' | 'usage' | 'branches' | 'selectedIdeaIds' | 'createdAt' | 'updatedAt' | 'attachments'>, now = Date.now()): ResearchProject {
    const id = `r${now.toString(36)}${randomUUID().slice(0, 6)}`
    const stages = Object.fromEntries(RESEARCH_STAGES.map((s) => [s, { status: 'pending', refineRounds: 0 } satisfies StageState])) as Record<ResearchStageId, StageState>
    const p: ResearchProject = {
      ...input, id, stages, status: 'idle', currentStage: 'scoping', gate: null, attachments: [],
      usage: { tokens: 0, llmCalls: 0, apiCalls: 0, webSearches: 0, subagents: 0 }, branches: [], selectedIdeaIds: [], createdAt: now, updatedAt: now,
    }
    mkdirSync(join(this.dir(id), 'attachments'), { recursive: true })
    this.saveProject(p)
    return p
  }

  getProject(id: string): ResearchProject | null {
    const p = this.readJson<ResearchProject | null>(join(this.dir(id), 'project.json'), null)
    return p
  }

  saveProject(p: ResearchProject): void {
    p.updatedAt = Math.max(Date.now(), p.updatedAt)
    writeJsonFileAtomic(join(this.dir(p.id), 'project.json'), p, true)
    this.updateIndex(p)
  }

  private updateIndex(p: ResearchProject): void {
    const list = this.listProjects().filter((x) => x.id !== p.id)
    list.unshift({ id: p.id, title: p.title, topic: p.topic, status: p.status, currentStage: p.currentStage, runMode: p.runMode, papers: this.countIncluded(p.id), updatedAt: p.updatedAt, createdAt: p.createdAt })
    list.sort((a, b) => b.updatedAt - a.updatedAt)
    writeJsonFileAtomic(join(this.root, 'index.json'), list as unknown as object, true)
  }

  listProjects(): ResearchProjectSummary[] {
    const list = this.readJson<ResearchProjectSummary[]>(join(this.root, 'index.json'), [])
    return Array.isArray(list) ? list.filter((x) => existsSync(join(this.root, x.id, 'project.json'))) : []
  }

  deleteProject(id: string): void {
    rmSync(this.dir(id), { recursive: true, force: true })
    writeJsonFileAtomic(join(this.root, 'index.json'), this.listProjects().filter((x) => x.id !== id) as unknown as object, true)
  }

  // ---------- 文献 ----------
  getPapers(id: string): Paper[] { return this.readJson<Paper[]>(join(this.dir(id), 'papers.json'), []) }
  savePapers(id: string, papers: Paper[]): void { writeJsonFileAtomic(join(this.dir(id), 'papers.json'), papers as unknown as object, true) }
  private countIncluded(id: string): number { return this.getPapers(id).filter((p) => p.screen === 'included').length }

  // ---------- 对话日志 ----------
  appendMessage(id: string, m: Omit<ResearchMessage, 'id' | 'createdAt'> & { id?: string; createdAt?: number }): ResearchMessage {
    const msg: ResearchMessage = { id: m.id ?? randomUUID(), createdAt: m.createdAt ?? Date.now(), ...m } as ResearchMessage
    appendFileSync(join(this.dir(id), 'messages.jsonl'), JSON.stringify(msg) + '\n')
    return msg
  }

  getMessages(id: string): ResearchMessage[] {
    const p = join(this.dir(id), 'messages.jsonl')
    if (!existsSync(p)) return []
    const out: ResearchMessage[] = []
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try { out.push(JSON.parse(line) as ResearchMessage) } catch { /* 进程中断时的半行 */ }
    }
    return out
  }

  // ---------- 子 Agent 运行记录 ----------
  getRuns(id: string): SubagentRunView[] { return this.readJson<SubagentRunView[]>(join(this.dir(id), 'subagents.json'), []) }
  saveRuns(id: string, runs: SubagentRunView[]): void { writeJsonFileAtomic(join(this.dir(id), 'subagents.json'), runs as unknown as object, true) }

  // ---------- 知识库 ----------
  getKb(id: string): KbEntry[] { return this.readJson<KbEntry[]>(join(this.dir(id), 'kb.json'), []) }
  private saveKb(id: string, kb: KbEntry[]): void { writeJsonFileAtomic(join(this.dir(id), 'kb.json'), kb as unknown as object, true) }

  addKb(id: string, e: { category: KbCategory; title: string; body: string; refs?: string[]; stage?: ResearchStageId }): KbEntry {
    const now = Date.now()
    const entry: KbEntry = { id: randomUUID(), createdAt: now, updatedAt: now, ...e }
    const kb = this.getKb(id); kb.push(entry); this.saveKb(id, kb)
    return entry
  }

  updateKb(id: string, entryId: string, patch: Partial<Pick<KbEntry, 'title' | 'body' | 'category'>>): KbEntry | null {
    const kb = this.getKb(id)
    const e = kb.find((x) => x.id === entryId)
    if (!e) return null
    Object.assign(e, patch, { updatedAt: Date.now() })
    this.saveKb(id, kb)
    return e
  }

  deleteKb(id: string, entryId: string): void { this.saveKb(id, this.getKb(id).filter((x) => x.id !== entryId)) }

  // ---------- 版本化产物 ----------
  private artifactDir(id: string, kind: ArtifactKind, branchId?: string): string {
    if (branchId && !SAFE_ID.test(branchId)) throw new Error('无效的分支 ID')
    return join(this.dir(id), 'artifacts', kind, ...(branchId ? [branchId] : []))
  }

  listVersions(id: string, kind: ArtifactKind, branchId?: string): ArtifactVersionMeta[] {
    const d = this.artifactDir(id, kind, branchId)
    if (!existsSync(d)) return []
    return readdirSync(d).filter((f) => /^v\d+\.json$/.test(f)).map((f) => this.readJson<ArtifactRecord<unknown> | null>(join(d, f), null)?.meta).filter((m): m is ArtifactVersionMeta => !!m).sort((a, b) => a.version - b.version)
  }

  saveArtifact<T>(id: string, kind: ArtifactKind, data: T, opts: { label: string; origin: ArtifactVersionMeta['origin']; branchId?: string }): ArtifactVersionMeta {
    const d = this.artifactDir(id, kind, opts.branchId)
    mkdirSync(d, { recursive: true })
    const last = this.listVersions(id, kind, opts.branchId).pop()
    const meta: ArtifactVersionMeta = { kind, version: (last?.version ?? 0) + 1, branchId: opts.branchId, label: opts.label, createdAt: Date.now(), origin: opts.origin }
    writeJsonFileAtomic(join(d, `v${meta.version}.json`), { meta, data } as unknown as object, true)
    return meta
  }

  getArtifact<T>(id: string, kind: ArtifactKind, version?: number, branchId?: string): ArtifactRecord<T> | null {
    const v = version ?? this.listVersions(id, kind, branchId).pop()?.version
    if (!v) return null
    return this.readJson<ArtifactRecord<T> | null>(join(this.artifactDir(id, kind, branchId), `v${v}.json`), null)
  }

  /** 撤回到旧版本：把旧版本复制为最新版本（历史不丢） */
  restoreArtifact<T>(id: string, kind: ArtifactKind, version: number, branchId?: string): ArtifactVersionMeta {
    const old = this.getArtifact<T>(id, kind, version, branchId)
    if (!old) throw new Error(`找不到第 ${version} 版`)
    return this.saveArtifact(id, kind, old.data, { label: `撤回到第 ${version} 版`, origin: 'restore', branchId })
  }

  // ---------- 附件 / 导出 ----------
  addAttachment(id: string, file: { filename: string; mediaType: string; data: Buffer }): ResearchAttachment {
    const safe = file.filename.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\.{2,}/g, '.').replace(/^[._]+/, '').slice(0, 120) || 'file'
    const rel = join('attachments', `${Date.now().toString(36)}-${safe}`)
    writeFileSync(join(this.dir(id), rel), file.data)
    const lower = safe.toLowerCase()
    const kind: ResearchAttachment['kind'] = /\.(csv|tsv|xlsx|xls|json)$/.test(lower) ? 'data' : /\.(pdf|docx|doc|txt|md|tex|bib)$/.test(lower) ? 'paper' : 'other'
    return { id: randomUUID(), name: safe, path: rel, kind, size: file.data.length, mediaType: file.mediaType }
  }

  /** 项目目录内的绝对路径（拒绝越界） */
  resolveInside(id: string, rel: string): string {
    const base = resolve(this.dir(id))
    const abs = resolve(base, rel)
    if (abs !== base && !abs.startsWith(base + sep)) throw new Error('路径越界')
    return abs
  }

  exportsDir(id: string): string { const d = join(this.dir(id), 'exports'); mkdirSync(d, { recursive: true }); return d }
  papersDir(id: string): string { const d = join(this.dir(id), 'papers'); mkdirSync(d, { recursive: true }); return d }
  fileSize(p: string): number { try { return statSync(p).size } catch { return 0 } }
}
