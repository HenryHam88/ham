/**
 * 科研模式前端：IPC 调用与事件订阅（research:* 通道）
 */
import * as React from 'react'
import type {
  ArtifactVersionMeta, KbEntry, Manuscript, Paper, ResearchEvent, ResearchMessage, ResearchPlan, ResearchProject,
  ResearchProjectSummary, ScopeResult, SourceHealth, SubagentRunView, SynthesisResult, VerificationReport,
} from '@proma/shared'
import { cleanIpcError } from '@/lib/android-invoke'

type Transport = { invoke(c: string, a: unknown[]): Promise<unknown>; on?(c: string, l: (...a: unknown[]) => void): void; off?(c: string, l: (...a: unknown[]) => void): void }
function transport(): Transport | null {
  const w = window as unknown as { __promaTransport?: Transport; electron?: { ipcRenderer?: { invoke(c: string, ...a: unknown[]): Promise<unknown>; on(c: string, l: (...a: unknown[]) => void): void; removeListener(c: string, l: (...a: unknown[]) => void): void } } }
  if (w.__promaTransport) return w.__promaTransport
  const ipc = w.electron?.ipcRenderer
  if (ipc) return { invoke: (c, a) => ipc.invoke(c, ...a), on: (c, l) => ipc.on(c, l), off: (c, l) => ipc.removeListener(c, l) }
  return null
}

export function rx<T>(channel: string, ...args: unknown[]): Promise<T> {
  const t = transport()
  if (!t) return Promise.reject(new Error('未连接 Proma 内核'))
  return t.invoke(`research:${channel}`, args) as Promise<T>
}
export const errText = cleanIpcError

export interface Versioned<T> { meta: ArtifactVersionMeta; data: T }
export interface ResearchDetail {
  project: ResearchProject
  papers: Paper[]
  messages: ResearchMessage[]
  kb: KbEntry[]
  runs: SubagentRunView[]
  health: SourceHealth[]
  versions: Record<string, ArtifactVersionMeta[]>
  scope: Versioned<ScopeResult> | null
  synthesis: Versioned<SynthesisResult> | null
  plans: Record<string, Versioned<ResearchPlan> | null>
  manuscript: Versioned<Manuscript> | null
  verification: Versioned<VerificationReport> | null
  running: boolean
  hasModel: boolean
}

/** 订阅 research:event */
export function useResearchEvents(handler: (e: ResearchEvent) => void): void {
  const ref = React.useRef(handler)
  ref.current = handler
  React.useEffect(() => {
    const t = transport()
    if (!t?.on) return
    const l = (...a: unknown[]): void => { const e = (a.length > 1 ? a[1] : a[0]) as ResearchEvent; if (e && typeof e === 'object' && 'type' in e) ref.current(e) }
    t.on('research:event', l)
    return () => t.off?.('research:event', l)
  }, [])
}

export function useProjectList(): { list: ResearchProjectSummary[] | null; error: string | null; reload: () => void } {
  const [list, setList] = React.useState<ResearchProjectSummary[] | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const reload = React.useCallback(() => { rx<ResearchProjectSummary[]>('list').then((l) => { setList(l); setError(null) }).catch((e) => setError(errText(e))) }, [])
  React.useEffect(reload, [reload])
  const timer = React.useRef<ReturnType<typeof setTimeout>>()
  useResearchEvents((e) => { if (e.type === 'project' || e.type === 'papers') { clearTimeout(timer.current); timer.current = setTimeout(reload, 300) } })
  return { list, error, reload }
}

/** 项目详情：首次全量读取，之后按事件增量更新；产物变化时去抖重读 */
export function useProjectDetail(id: string): { d: ResearchDetail | null; error: string | null; reload: () => Promise<void>; progress: string | null } {
  const [d, setD] = React.useState<ResearchDetail | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [progress, setProgress] = React.useState<string | null>(null)
  const reload = React.useCallback(async () => {
    try { setD(await rx<ResearchDetail>('get', id)); setError(null) } catch (e) { setError(errText(e)) }
  }, [id])
  React.useEffect(() => { setD(null); void reload() }, [reload])
  const timer = React.useRef<ReturnType<typeof setTimeout>>()
  const soon = (): void => { clearTimeout(timer.current); timer.current = setTimeout(() => void reload(), 400) }
  useResearchEvents((e) => {
    if (!('projectId' in e ? e.projectId === id : e.project.id === id)) return
    setD((cur) => {
      if (!cur) return cur
      switch (e.type) {
        case 'project': {
          if (e.project.status !== 'running') setProgress(null)
          return { ...cur, project: e.project, running: e.project.status === 'running' }
        }
        case 'message': return cur.messages.some((m) => m.id === e.message.id) ? cur : { ...cur, messages: [...cur.messages, e.message].slice(-400) }
        case 'subagents': { const runs = cur.runs.filter((r) => r.runId !== e.run.runId); return { ...cur, runs: [...runs, e.run].slice(-30) } }
        case 'sources': return { ...cur, health: e.health }
        case 'progress': setProgress(e.text); return cur
        default: soon(); return cur
      }
    })
  })
  return { d, error, reload, progress }
}

export function fileToBase64(f: File): Promise<string> {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = () => rej(r.error); r.readAsDataURL(f) })
}

export function relTime(ts: number): string {
  const s = (Date.now() - ts) / 1000
  if (s < 60) return '刚刚'
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`
  const d = new Date(ts)
  return `${d.getMonth() + 1}月${d.getDate()}日`
}
export function fmtTokens(n: number): string { return n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n) }
export function fmtSize(n: number): string { return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B` }

/** 订阅任意 research 相关事件通道（如 research:python） */
export function useResearchEventsChannel(channel: string, handler: (v: unknown) => void): void {
  const ref = React.useRef(handler)
  ref.current = handler
  React.useEffect(() => {
    const t = transport()
    if (!t?.on) return
    const l = (...a: unknown[]): void => { ref.current(a.length > 1 ? a[1] : a[0]) }
    t.on(channel, l)
    return () => t.off?.(channel, l)
  }, [channel])
}
