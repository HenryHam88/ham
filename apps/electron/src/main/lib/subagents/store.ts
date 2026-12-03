/**
 * 运行检查点：每次运行一个 JSON 文件（~/.proma/subagent-runs/<runId>.json，原子写，节流）。
 * 应用被杀或手机重启后，未跑完的运行标记为「已中断」，可以从断点继续：已完成的子代理结果直接复用。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { SubagentKind, SubagentModelRef, SubagentRunStatus, SubagentTaskView, WatchdogWarning, SubagentVoteOutcome } from '@proma/shared'
import { getConfigDir } from '../config-paths'
import { writeJsonFileAtomic } from '../safe-file'
import type { BlackboardEntry } from './blackboard'

export interface TaskRecord extends SubagentTaskView {
  files?: string[]
  qaFeedback?: string[]
  debate?: string
  formatOk?: boolean
  usedWeb?: boolean
}

export interface RunRecord {
  version: 1
  runId: string
  sessionId: string
  toolUseIds: string[]
  specHash: string
  goal: string
  context?: string
  date: string
  status: SubagentRunStatus
  createdAt: number
  startedAt?: number
  finishedAt?: number
  agentCwd?: string
  allowedRoots: string[]
  permissionMode?: string
  /** 子代理模型（解析后） */
  model: SubagentModelRef & { label: string }
  qaModel?: SubagentModelRef & { label: string }
  aggregateModel?: SubagentModelRef & { label: string }
  nativeWebDisabled?: boolean
  tasks: TaskRecord[]
  blackboard: BlackboardEntry[]
  warnings: WatchdogWarning[]
  votes?: SubagentVoteOutcome[]
  tokens: { input: number; output: number; cached: number; qa: number; aggregate: number }
  qaStats: { reviewed: number; passed: number; failed: number; redos: number }
  aggregateProgress?: string
  finalSummary?: string
  finalReport?: string
  /** 已进行过辩论的投票组 */
  debated?: string[]
  error?: string
  kinds: Record<SubagentKind, number>
}

const KEEP_RUNS = 60
const KEEP_MS = 30 * 24 * 3600 * 1000

export function runsDir(): string {
  const d = join(getConfigDir(), 'subagent-runs')
  if (!existsSync(d)) mkdirSync(d, { recursive: true })
  return d
}

function safeId(runId: string): string { return runId.replace(/[^A-Za-z0-9_.-]/g, '_') }

export function runFile(runId: string): string { return join(runsDir(), `${safeId(runId)}.json`) }

export function saveRun(run: RunRecord): void {
  writeJsonFileAtomic(runFile(run.runId), run, true)
}

export function loadRun(runId: string): RunRecord | null {
  const p = runFile(runId)
  if (!existsSync(p)) return null
  try {
    const r = JSON.parse(readFileSync(p, 'utf-8')) as RunRecord
    return r?.version === 1 && Array.isArray(r.tasks) ? r : null
  } catch (error) {
    console.error('[子代理] 读取运行检查点失败:', p, error)
    return null
  }
}

export function listRunFiles(): Array<{ runId: string; mtime: number }> {
  try {
    return readdirSync(runsDir())
      .filter((f) => f.endsWith('.json'))
      .map((f) => ({ runId: f.slice(0, -5), mtime: statSync(join(runsDir(), f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
  } catch {
    return []
  }
}

/** 清理旧检查点（保留最近 60 个、30 天内的） */
export function pruneRuns(now = Date.now()): void {
  const files = listRunFiles()
  files.forEach((f, i) => {
    if (i >= KEEP_RUNS || now - f.mtime > KEEP_MS) {
      try { unlinkSync(join(runsDir(), `${f.runId}.json`)) } catch { /* 忽略 */ }
    }
  })
}
