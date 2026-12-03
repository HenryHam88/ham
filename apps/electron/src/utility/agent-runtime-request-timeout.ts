import { AGENT_RUNTIME_METHODS } from '@proma/shared'

const DEFAULT_PARENT_REQUEST_TIMEOUT_MS = 120_000
// AskUserQuestion 属于用户主导的自由文本交互；两分钟不足以完成输入。
export const ASK_USER_QUESTION_TIMEOUT_MS = 15 * 60_000
// dispatch_subagents 要等全部子代理结束（几百个子代理可能跑很久）；用户停止 Agent 时仍会经取消信号立即结束。
export const SUBAGENT_DISPATCH_TIMEOUT_MS = 12 * 60 * 60_000
const LONG_CUSTOM_TOOLS = new Set(['dispatch_subagents'])

/**
 * Utility Process 请求主进程的等待时间。
 * 仅 AskUserQuestion 与 dispatch_subagents 延长，避免放宽其他跨进程能力调用的故障检测。
 */
export function getParentRequestTimeoutMs(method: string, payload: unknown): number {
  if (
    method === AGENT_RUNTIME_METHODS.CAPABILITY_CAN_USE_TOOL
    && (payload as { toolName?: unknown } | null)?.toolName === 'AskUserQuestion'
  ) {
    return ASK_USER_QUESTION_TIMEOUT_MS
  }
  if (method === AGENT_RUNTIME_METHODS.CAPABILITY_CUSTOM_TOOL) {
    const name = (payload as { toolName?: unknown } | null)?.toolName
    if (typeof name === 'string' && LONG_CUSTOM_TOOLS.has(name.replace(/^.*(?:__|[:.])/, ''))) return SUBAGENT_DISPATCH_TIMEOUT_MS
  }
  return DEFAULT_PARENT_REQUEST_TIMEOUT_MS
}
