/**
 * Agent 运行看门狗（后台韧性）：
 *  1. 观察每个运行中会话的流式事件，记录最后活动时间与阶段（等模型 / 执行工具）。
 *  2. 用户在“等模型”阶段已静默超过 forceInterruptMs 时发来新消息 → 强制以 interrupt 提交，
 *     打断挂死的模型请求（网络切换后的死连接），避免消息注入后石沉大海。
 *  3. 无人干预时：等模型阶段静默超过 llmStallMs、工具阶段超过 toolStallMs → 自动停止本轮，
 *     在会话末尾写入中文说明，并唤醒 deferred queue 中等待的消息。
 *  4. 运行日志（~/.proma-server/active-runs.json）：内核被系统杀死后重启时，把上次仍在运行的会话
 *     标记为“任务在后台被中断”（写入一条错误消息，界面显示并可直接发“继续”）。
 */
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  listActiveAgentSessionSnapshots,
  stopAgent,
  listQueuedAgentMessages,
  enqueueAgentQueuedMessage,
} from '../../electron/src/main/lib/agent-service'
import { appendSDKMessages, getAgentSessionMeta } from '../../electron/src/main/lib/agent-session-manager'
import { BrowserWindow, getServerDataDir } from './shim/electron-main'
import { getShimHub, setShimHub } from './shim/hub'
import { log } from './log'

export type RunPhase = 'llm' | 'tool'

interface Activity { lastEventAt: number; phase: RunPhase; startedAt: number; recovering?: boolean }

const envMs = (k: string, d: number): number => {
  const v = Number(process.env[k])
  return Number.isFinite(v) && v > 0 ? v : d
}

export const watchdogConfig = {
  forceInterruptMs: envMs('PROMA_STALL_FORCE_INTERRUPT_MS', 45_000),
  llmStallMs: envMs('PROMA_STALL_LLM_MS', 240_000),
  toolStallMs: envMs('PROMA_STALL_TOOL_MS', 30 * 60_000),
  tickMs: envMs('PROMA_STALL_TICK_MS', 5_000),
}

const activity = new Map<string, Activity>()
let journalPath = ''
let lastJournal = ''

export const INTERRUPTED_ON_RESTART_TEXT =
  '任务在后台被中断：运行过程中 Proma 内核被系统结束（多为省电策略清理后台）。已完成的步骤都已保存，发送“继续”即可接着做。\n' +
  '为避免再次中断：请在「设置 → 本机（安卓）」中关闭电池优化、允许后台运行并开启自启动。'
export const STALLED_TEXT = (sec: number): string =>
  `模型已 ${sec} 秒没有返回任何数据（多为网络切换、VPN 重连或后台网络被限制导致连接失效），已自动停止本轮。已完成的步骤都已保存，发送“继续”即可接着做。`

/** 从流式事件推断阶段：assistant 消息含 tool_use → 执行工具；收到 tool_result → 等模型 */
export function phaseFromEvent(payload: unknown, prev: RunPhase): RunPhase {
  const p = payload as { kind?: string; message?: { type?: string; _partial?: boolean; message?: { content?: unknown } } } | undefined
  if (p?.kind !== 'sdk_message' || !p.message || p.message._partial) return prev
  const content = p.message.message?.content
  const blocks = Array.isArray(content) ? content as Array<{ type?: string }> : []
  if (p.message.type === 'assistant' && blocks.some((b) => b?.type === 'tool_use')) return 'tool'
  if (p.message.type === 'user' && blocks.some((b) => b?.type === 'tool_result')) return 'llm'
  if (p.message.type === 'assistant') return 'llm'
  return prev
}

export function noteEvent(sessionId: string, payload: unknown, now = Date.now()): void {
  const a = activity.get(sessionId) ?? { lastEventAt: now, phase: 'llm' as RunPhase, startedAt: now }
  a.lastEventAt = now
  a.phase = phaseFromEvent(payload, a.phase)
  activity.set(sessionId, a)
}

export function silenceOf(sessionId: string, now = Date.now()): { silentMs: number; phase: RunPhase } | null {
  const a = activity.get(sessionId)
  if (!a) return null
  return { silentMs: now - a.lastEventAt, phase: a.phase }
}

function isActive(sessionId: string): boolean {
  try { return listActiveAgentSessionSnapshots().some((s) => s.sessionId === sessionId) } catch { return false }
}

/**
 * 网关调用前的参数修正：运行中会话“等模型”阶段已静默过久时，新消息强制 interrupt。
 */
export function transformInvokeArgs(channel: string, args: unknown[]): unknown[] {
  if (channel !== 'agent:submit-or-enqueue-message') return args
  const input = args[0] as { sessionId?: string; interrupt?: boolean; dispatch?: string } | undefined
  if (!input?.sessionId || input.interrupt || input.dispatch !== 'now' || !isActive(input.sessionId)) return args
  const s = silenceOf(input.sessionId)
  // 没有任何事件记录（例如刚重启后才看到的运行）也视为可疑
  const silent = s ? s.silentMs : Number.POSITIVE_INFINITY
  if ((s?.phase ?? 'llm') === 'llm' && silent >= watchdogConfig.forceInterruptMs) {
    log.warn(`[看门狗] 会话 ${input.sessionId} 已静默 ${Math.round(silent / 1000)}s（等模型），新消息强制打断当前请求`)
    return [{ ...input, interrupt: true }, ...args.slice(1)]
  }
  return args
}

export function errorNotice(text: string, code: string): Record<string, unknown> {
  return {
    type: 'assistant',
    uuid: randomUUID(),
    parent_tool_use_id: null,
    message: { content: [{ type: 'text', text }] },
    error: { message: text, errorType: code },
    _createdAt: Date.now(),
    _errorCode: code,
    _errorTitle: code === 'run_interrupted' ? '任务在后台被中断' : '模型长时间无响应',
  }
}

function appendNotice(sessionId: string, text: string, code: string): void {
  try {
    if (!getAgentSessionMeta(sessionId)) return
    appendSDKMessages(sessionId, [errorNotice(text, code) as never])
  } catch (e) { log.warn(`[看门狗] 写入中断提示失败 ${sessionId}:`, e) }
}

/** 停止后唤醒该会话 deferred queue 中等待的消息（stoppedByUser 的收尾不会自动派发） */
function kickQueue(sessionId: string): void {
  const queued = listQueuedAgentMessages(sessionId)
  const wc = BrowserWindow.getAllWindows()[0]?.webContents
  if (!queued.length || !wc) return
  try { enqueueAgentQueuedMessage(queued[0]!.input, wc as never) } catch (e) { log.warn('[看门狗] 唤醒队列失败:', e) }
}

function recoverStalled(sessionId: string, a: Activity, silentMs: number): void {
  a.recovering = true
  log.warn(`[看门狗] 会话 ${sessionId} 在${a.phase === 'llm' ? '等模型' : '执行工具'}阶段静默 ${Math.round(silentMs / 1000)}s，自动停止本轮`)
  appendNotice(sessionId, STALLED_TEXT(Math.round(silentMs / 1000)), 'run_stalled')
  try { stopAgent(sessionId) } catch (e) { log.warn('[看门狗] 停止失败:', e) }
  const started = Date.now()
  const wait = setInterval(() => {
    if (!isActive(sessionId) || Date.now() - started > 30_000) {
      clearInterval(wait)
      kickQueue(sessionId)
    }
  }, 500)
  wait.unref()
}

function writeJournal(ids: string[]): void {
  const text = JSON.stringify({ pid: process.pid, sessions: ids })
  if (text === lastJournal || !journalPath) return
  lastJournal = text
  try {
    const tmp = `${journalPath}.tmp`
    writeFileSync(tmp, text)
    renameSync(tmp, journalPath)
  } catch (e) { log.warn('[看门狗] 写运行日志失败:', e) }
}

/** 内核启动：上次退出时仍在运行的会话 → 写入“任务在后台被中断” */
export function recoverInterruptedRuns(dataDir = getServerDataDir()): string[] {
  journalPath = join(dataDir, 'active-runs.json')
  mkdirSync(dataDir, { recursive: true })
  let ids: string[] = []
  if (existsSync(journalPath)) {
    try { ids = (JSON.parse(readFileSync(journalPath, 'utf8')) as { sessions?: string[] }).sessions ?? [] } catch { ids = [] }
  }
  for (const id of ids) {
    if (isActive(id)) continue
    log.warn(`[看门狗] 会话 ${id} 在上次内核退出时仍在运行，标记为中断`)
    appendNotice(id, INTERRUPTED_ON_RESTART_TEXT, 'run_interrupted')
  }
  lastJournal = ''
  writeJournal([])
  return ids
}

export function tick(now = Date.now()): void {
  let snaps: Array<{ sessionId: string; startedAt: number }> = []
  try { snaps = listActiveAgentSessionSnapshots() } catch { return }
  const ids = new Set(snaps.map((s) => s.sessionId))
  for (const id of [...activity.keys()]) if (!ids.has(id)) activity.delete(id)
  for (const s of snaps) {
    let a = activity.get(s.sessionId)
    if (!a || a.startedAt !== s.startedAt && a.lastEventAt < s.startedAt) {
      a = { lastEventAt: Math.max(s.startedAt || now, a?.lastEventAt ?? 0), phase: 'llm', startedAt: s.startedAt }
      activity.set(s.sessionId, a)
    }
    if (a.recovering) continue
    const silent = now - a.lastEventAt
    const limit = a.phase === 'llm' ? watchdogConfig.llmStallMs : watchdogConfig.toolStallMs
    if (silent >= limit) recoverStalled(s.sessionId, a, silent)
  }
  writeJournal([...ids])
}

let started = false
export function startRunWatchdog(): void {
  if (started) return
  started = true
  recoverInterruptedRuns()
  const base = getShimHub()
  setShimHub({
    ...base,
    broadcast(channel, args) {
      base.broadcast(channel, args)
      if (channel === 'agent:stream:event') {
        const ev = args[0] as { sessionId?: string; payload?: unknown } | undefined
        if (ev?.sessionId) noteEvent(ev.sessionId, ev.payload)
      }
    },
  })
  const timer = setInterval(() => tick(), watchdogConfig.tickMs)
  timer.unref()
  log.info(`[看门狗] 已启动：等模型静默 ${watchdogConfig.llmStallMs / 1000}s / 工具静默 ${watchdogConfig.toolStallMs / 1000}s 自动停止；${watchdogConfig.forceInterruptMs / 1000}s 后新消息强制打断`)
}
