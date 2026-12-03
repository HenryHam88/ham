/**
 * 运行规格：dispatch_subagents 的参数解析与校验（纯逻辑），以及可复用的 RunSpec 接口。
 *
 * RunSpec 是运行内核的公共入口：dispatch_subagents 工具、以及之后的「科研模式」都通过它发起运行，
 * 可以自定义质检评分标准、追加运行级提示词、给子代理加专用工具、要求结果必须带来源。
 */
import { createHash } from 'node:crypto'
import { SUBAGENT_HARD_MAX, type SubagentKind, type SubagentModelRef } from '@proma/shared'
import type { QaRubricItem } from './qa'
import type { SubagentTool } from './tools'

export interface TaskSpec {
  id: string
  title: string
  brief: string
  kind: SubagentKind
  important?: boolean
  /** 投票数（3–5），展开为同组多个独立子代理 */
  votes?: number
  files?: string[]
}

export interface RunSpec {
  sessionId: string
  goal: string
  context?: string
  tasks: TaskSpec[]
  /** 当前对话模型（子代理默认用它；设置里指定了子代理模型时用设置） */
  conversationModel: SubagentModelRef
  agentCwd?: string
  allowedRoots?: string[]
  permissionMode?: string
  /** 扩展点（科研模式等） */
  rubric?: QaRubricItem[]
  requireSources?: boolean
  systemPromptAddendum?: string
  extraTools?: (task: TaskSpec) => SubagentTool[]
}

export interface ParsedDispatch {
  goal: string
  context?: string
  tasks: TaskSpec[]
  resumeRunId?: string
  rerunFailed: boolean
  /** 展开投票后的子代理总数 */
  expandedCount: number
}

function s(v: unknown): string { return typeof v === 'string' ? v.trim() : '' }

/** 解析并校验工具参数；返回错误信息时由工具直接回给主 Agent */
export function parseDispatchInput(raw: unknown): ParsedDispatch | { error: string } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const resumeRunId = s(o.resume_run_id) || undefined
  const rerunFailed = o.rerun_failed === true
  const tasksRaw = Array.isArray(o.tasks) ? o.tasks : []
  if (!resumeRunId && tasksRaw.length === 0) return { error: 'tasks 不能为空：至少提供一个子代理任务（或用 resume_run_id 继续之前的运行）。' }
  const goal = s(o.goal) || (resumeRunId ? '' : '')
  if (!resumeRunId && !goal) return { error: '缺少 goal：用一两句话说明这次派子代理要达成的总体目标。' }
  const seen = new Set<string>()
  const tasks: TaskSpec[] = []
  let expanded = 0
  for (let i = 0; i < tasksRaw.length; i++) {
    const t = (tasksRaw[i] && typeof tasksRaw[i] === 'object' ? tasksRaw[i] : {}) as Record<string, unknown>
    const brief = s(t.brief) || s(t.prompt) || s(t.description)
    if (!brief) return { error: `第 ${i + 1} 个任务缺少 brief。` }
    let id = (s(t.id) || `T${i + 1}`).replace(/[^\w.-]/g, '_').slice(0, 40)
    if (seen.has(id)) id = `${id}_${i + 1}`
    seen.add(id)
    const kind: SubagentKind = t.kind === 'full' ? 'full' : 'light'
    let votes = typeof t.votes === 'number' ? Math.round(t.votes) : undefined
    if (votes != null && votes <= 1) votes = undefined
    if (votes != null) votes = Math.min(5, Math.max(3, votes))
    const files = Array.isArray(t.files) ? t.files.map(s).filter(Boolean).slice(0, 50) : undefined
    tasks.push({ id, title: (s(t.title) || brief.split('\n')[0] || brief).slice(0, 80), brief: brief.slice(0, 20_000), kind, ...(t.important === true ? { important: true } : {}), ...(votes ? { votes } : {}), ...(files?.length ? { files } : {}) })
    expanded += votes ?? 1
  }
  if (expanded > SUBAGENT_HARD_MAX) return { error: `子代理总数（含投票展开）为 ${expanded}，超过上限 ${SUBAGENT_HARD_MAX}。请合并任务或分批派出。` }
  return { goal, context: s(o.context) || undefined, tasks, resumeRunId, rerunFailed, expandedCount: expanded }
}

/** 相同会话 + 相同任务集 → 相同哈希（用于中断后再次调用时自动续跑） */
export function specHash(sessionId: string, goal: string, tasks: TaskSpec[]): string {
  const h = createHash('sha256')
  h.update(sessionId)
  h.update('\0')
  h.update(goal)
  for (const t of tasks) h.update(`\0${t.id}\0${t.kind}\0${t.votes ?? 1}\0${t.brief}`)
  return h.digest('hex').slice(0, 24)
}

/** 投票展开：T3 ×3 → T3.v1 T3.v2 T3.v3（同组） */
export function expandTasks(tasks: TaskSpec[]): Array<TaskSpec & { voteGroup?: string }> {
  const out: Array<TaskSpec & { voteGroup?: string }> = []
  for (const t of tasks) {
    if (!t.votes) { out.push(t); continue }
    for (let v = 1; v <= t.votes; v++) out.push({ ...t, id: `${t.id}.v${v}`, voteGroup: t.id, votes: undefined })
  }
  return out
}
