/**
 * 子代理运行的界面状态（安卓本地版：经 window.__promaTransport 订阅 subagents:update 广播）。
 *
 * - 每个运行一份状态：概要 + 按 id 的子代理精简视图（广播是增量，首次 / 重新同步时为完整快照）；
 * - 面板按 tool_use id 找运行（运行刚创建时可能还查不到，短轮询几次），找不到再用结果里的运行 id 兜底；
 * - 桌面版没有该传输层：面板只显示静态提示，不影响其它功能。
 */
import * as React from 'react'
import { SUBAGENT_IPC, type SubagentRunDetail, type SubagentRunSummary, type SubagentRunUpdate, type SubagentTaskView } from '@proma/shared'

interface Transport {
  invoke(c: string, a: unknown[]): Promise<unknown>
  on(c: string, l: (...args: unknown[]) => void): void
  off(c: string, l: (...args: unknown[]) => void): void
}

export interface RunState {
  summary: SubagentRunSummary
  tasks: Map<string, SubagentTaskView>
  order: string[]
  version: number
}

function transport(): Transport | null {
  return (window as unknown as { __promaTransport?: Transport }).__promaTransport ?? null
}

export function subagentsAvailable(): boolean { return !!transport() }

const runs = new Map<string, RunState>()
const toolToRun = new Map<string, string>()
const listeners = new Set<() => void>()
let subscribed = false

function emit(): void { for (const l of [...listeners]) l() }

function applyDetail(d: SubagentRunDetail): void {
  const { tasks, ...summary } = d
  const prev = runs.get(d.runId)
  const map = new Map<string, SubagentTaskView>()
  for (const t of tasks) map.set(t.id, mergeTask(prev?.tasks.get(t.id), t))
  runs.set(d.runId, { summary, tasks: map, order: tasks.map((t) => t.id), version: (prev?.version ?? 0) + 1 })
  for (const id of summary.toolUseIds) toolToRun.set(id, d.runId)
}

/** 精简视图覆盖时保留已取到的完整字段（brief / result），除非任务被重置 */
function mergeTask(prev: SubagentTaskView | undefined, next: SubagentTaskView): SubagentTaskView {
  if (!next.light || !prev) return next
  const reset = next.status === 'queued' || next.attempts < prev.attempts
  return { ...next, brief: next.brief || prev.brief, ...(reset ? {} : { result: prev.result, rawText: prev.rawText, qa: next.qa ?? prev.qa }), light: reset ? true : prev.light === true }
}

export function applySubagentUpdate(u: SubagentRunUpdate): void {
  const id = u.summary.runId
  const cur = runs.get(id)
  if (u.full || !cur) {
    applyDetail({ ...u.summary, tasks: u.changed })
    if (!u.full && !cur) void refreshRun(id)
  } else {
    for (const t of u.changed) {
      if (!cur.tasks.has(t.id)) cur.order.push(t.id)
      cur.tasks.set(t.id, mergeTask(cur.tasks.get(t.id), t))
    }
    runs.set(id, { ...cur, summary: u.summary, version: cur.version + 1 })
    for (const tid of u.summary.toolUseIds) toolToRun.set(tid, id)
  }
  emit()
}

function ensureSubscribed(): void {
  if (subscribed) return
  const t = transport()
  if (!t) return
  subscribed = true
  t.on(SUBAGENT_IPC.UPDATE, (_e: unknown, u: unknown) => {
    if (u && typeof u === 'object' && 'summary' in u) applySubagentUpdate(u as SubagentRunUpdate)
  })
}

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const t = transport()
  if (!t) throw new Error('未连接 Proma 内核')
  return t.invoke(channel, args) as Promise<T>
}

export async function refreshRun(runId: string): Promise<void> {
  const d = await invoke<SubagentRunDetail | null>(SUBAGENT_IPC.GET_RUN, runId).catch(() => null)
  if (d) { applyDetail(d); emit() }
}

async function lookupByTool(toolUseId: string, runIdHint?: string): Promise<string | null> {
  const d = await invoke<SubagentRunDetail | null>(SUBAGENT_IPC.GET_RUN_BY_TOOL, toolUseId).catch(() => null)
  if (d) { applyDetail(d); toolToRun.set(toolUseId, d.runId); emit(); return d.runId }
  if (runIdHint) {
    await refreshRun(runIdHint)
    if (runs.has(runIdHint)) { toolToRun.set(toolUseId, runIdHint); emit(); return runIdHint }
  }
  return null
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

/** 按 dispatch_subagents 的 tool_use id 订阅运行状态；运行创建前每 1.5 秒查一次（最多约 2 分钟） */
export function useSubagentRun(toolUseId: string, runIdHint?: string): RunState | null {
  ensureSubscribed()
  const get = React.useCallback(() => {
    const id = toolToRun.get(toolUseId) ?? (runIdHint && runs.has(runIdHint) ? runIdHint : undefined)
    return id ? runs.get(id) ?? null : null
  }, [toolUseId, runIdHint])
  const state = React.useSyncExternalStore(subscribe, get, get)
  const found = !!state
  React.useEffect(() => {
    if (found || !transport()) return
    let stopped = false
    let tries = 0
    const tick = async (): Promise<void> => {
      if (stopped) return
      const id = await lookupByTool(toolUseId, runIdHint)
      if (id || stopped || ++tries > 80) return
      setTimeout(() => { void tick() }, 1500)
    }
    void tick()
    return () => { stopped = true }
  }, [toolUseId, runIdHint, found])
  return state
}

/** 按运行 id 订阅（会话里正在运行、但当前消息里还没有 tool_use 的运行，例如运行中途重开应用） */
export function useSubagentRunById(runId: string): RunState | null {
  ensureSubscribed()
  const get = React.useCallback(() => runs.get(runId) ?? null, [runId])
  const state = React.useSyncExternalStore(subscribe, get, get)
  React.useEffect(() => { if (!runs.has(runId)) void refreshRun(runId) }, [runId])
  return state
}

const ACTIVE_RUN = new Set(['awaiting_confirmation', 'running', 'aggregating'])

/** 会话里进行中的运行 id（每 3 秒查一次，只在 Agent 运行时挂载） */
export function useActiveSessionRuns(sessionId: string): string[] {
  const [ids, setIds] = React.useState<string[]>([])
  React.useEffect(() => {
    if (!transport()) return
    let stopped = false
    const tick = async (): Promise<void> => {
      const list = await invoke<SubagentRunSummary[]>(SUBAGENT_IPC.LIST_RUNS, sessionId).catch(() => [])
      if (stopped) return
      const next = list.filter((r) => ACTIVE_RUN.has(r.status)).map((r) => r.runId)
      setIds((prev) => (prev.join() === next.join() ? prev : next))
      setTimeout(() => { void tick() }, 3000)
    }
    void tick()
    return () => { stopped = true }
  }, [sessionId])
  return ids
}

/** 展开某个子代理时取完整视图（任务说明、结果原文、质检理由） */
export async function loadTask(runId: string, taskId: string): Promise<SubagentTaskView | null> {
  const t = await invoke<SubagentTaskView | null>(SUBAGENT_IPC.GET_TASK, { runId, taskId }).catch(() => null)
  const cur = runs.get(runId)
  if (t && cur) {
    cur.tasks.set(taskId, { ...t, light: false })
    runs.set(runId, { ...cur, version: cur.version + 1 })
    emit()
  }
  return t
}

export const subagentActions = {
  confirm: (runId: string, accept: boolean) => invoke<boolean>(SUBAGENT_IPC.CONFIRM, { runId, accept }),
  stopRun: (runId: string) => invoke<boolean>(SUBAGENT_IPC.STOP_RUN, runId),
  stopTask: (runId: string, taskId: string) => invoke<boolean>(SUBAGENT_IPC.STOP_TASK, { runId, taskId }),
  rerunTask: (runId: string, taskId: string) => invoke<boolean>(SUBAGENT_IPC.RERUN_TASK, { runId, taskId }),
  rerunFailed: (runId: string) => invoke<number>(SUBAGENT_IPC.RERUN_FAILED, runId),
  resume: (runId: string) => invoke<boolean>(SUBAGENT_IPC.RESUME_RUN, runId),
}

/** 测试用 */
export function __resetSubagentStore(): void { runs.clear(); toolToRun.clear(); listeners.clear(); subscribed = false }
export function __getRun(runId: string): RunState | undefined { return runs.get(runId) }
