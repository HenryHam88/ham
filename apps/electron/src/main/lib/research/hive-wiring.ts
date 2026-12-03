/**
 * 把科研流水线的子 Agent 派发接到 android.8 的子代理运行内核（主进程 / 安卓内核都在注册 IPC 时调用）。
 * 设置 → 子代理 里关掉子代理时退回内置并发池（科研流程本身仍要能跑）。
 */
import type { ResearchSettings } from '@proma/shared'
import { getSubagentManager } from '../subagents/service'
import { readSubagentSettings } from '../subagents/settings'
import { fallbackModel } from './llm-provider'
import { SubagentHive } from './hive-android8'
import type { ResearchHive, Watchdog } from './hive'
import type { LlmRequest, ResearchLlm } from './llm'

export function channelOfRequest(s: ResearchSettings, req: LlmRequest): string | undefined {
  return (req.model ?? (req.role === 'reviewer' ? s.reviewerModel : undefined) ?? s.stageModels?.[req.stage] ?? s.defaultModel ?? fallbackModel())?.channelId
}

export function subagentHiveFactory(llm: ResearchLlm, wd: Watchdog, s: ResearchSettings): ResearchHive | undefined {
  const sub = readSubagentSettings()
  if (!sub.enabled) return undefined
  const m = getSubagentManager()
  return new SubagentHive(llm, wd, {
    settings: readSubagentSettings,
    gate: m.gate,
    register: (k, w) => m.registerExternal(k, w),
    notify: () => m.notifyExternalProgress(),
    channelOf: (req) => channelOfRequest(s, req),
    // 科研设置里指定了审稿模型时以它为准；否则用子代理设置里的质检模型
    qaModel: () => (s.reviewerModel ? undefined : (readSubagentSettings().qa.model ?? undefined)),
  })
}
