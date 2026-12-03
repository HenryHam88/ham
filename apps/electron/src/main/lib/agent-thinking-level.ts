import {
  isThinkingAdjustable,
  migrateAgentDefaultThinkingLevel,
  resolveEffectiveThinking,
  resolveThinkingControl,
  type AgentSessionMeta,
  type AgentThinkingLevel,
  type ModelThinkingConfig,
  type ProviderType,
  type ReasoningCapability,
  type ThinkingControl,
  type ThinkingSelection,
} from '@proma/shared'
import type { AppSettings } from '../../types'

type ThinkingSettings = Pick<AppSettings, 'agentThinking' | 'agentEffort' | 'defaultOpenAIThinkingLevel' | 'defaultThinkingLevel'>
type ThinkingSessionMeta = Pick<AgentSessionMeta, 'reasoningLevel' | 'openAIThinkingLevel' | 'reasoningBudget'>

export interface ResolvedAgentThinking {
  control: ThinkingControl
  /** 实际生效的选择（none / always 为 undefined） */
  selection: ThinkingSelection | undefined
  /** 传给 Pi 的 thinkingLevel */
  piThinkingLevel: AgentThinkingLevel
  /** 是否需要 Proma 扩展自行写入思考参数（Pi 不认识该模型的思考方式，或用户手动声明） */
  promaEncoded: boolean
}

/**
 * Agent 一轮请求的思考设置。
 * 顺序：会话显式选择 > 模型默认（模型编辑页）> 全局默认（defaultThinkingLevel，旧字段迁移）> 模型内置默认。
 */
export function resolveAgentThinking(input: {
  settings: ThinkingSettings
  sessionMeta: ThinkingSessionMeta | undefined
  provider: ProviderType | undefined
  modelId: string | undefined
  piCapability?: ReasoningCapability
  modelConfig?: ModelThinkingConfig
}): ResolvedAgentThinking {
  const control = resolveThinkingControl({
    provider: input.provider,
    modelId: input.modelId,
    config: input.modelConfig,
    piCapability: input.piCapability,
  })
  const explicitLevel = input.sessionMeta?.reasoningLevel ?? input.sessionMeta?.openAIThinkingLevel
  const globalDefault = migrateAgentDefaultThinkingLevel(input.settings)
  const selection = resolveEffectiveThinking(control, {
    explicit: explicitLevel ? { level: explicitLevel, budgetTokens: input.sessionMeta?.reasoningBudget } : undefined,
    modelDefault: input.modelConfig?.defaultLevel,
    globalDefault,
  })
  // profile 模型由 Pi（compilePiReasoningCapabilities + DeepSeek/OpenAI 扩展）编码；
  // 只有自定义声明与 Pi 不认识的内置规则模型由 Proma 扩展编码。
  const promaEncoded = isThinkingAdjustable(control)
    && control.encoding !== 'pi'
    && control.encoding !== 'none'
    && (control.source === 'custom' || control.source === 'builtin')
  let piThinkingLevel: AgentThinkingLevel
  if (control.kind === 'none') {
    // 识别不到思考能力：仍把全局默认交给 Pi（Pi 对不思考的模型会忽略），保持旧行为
    piThinkingLevel = explicitLevel === 'off' ? 'off' : globalDefault === 'max' ? 'xhigh' : globalDefault ?? 'high'
  }
  else if (control.kind === 'always') piThinkingLevel = input.piCapability?.defaultLevel ?? 'high'
  else if (promaEncoded) piThinkingLevel = selection?.level === 'off' ? 'off' : 'high'
  else piThinkingLevel = selection?.level ?? control.defaultLevel
  return { control, selection, piThinkingLevel, promaEncoded }
}

/** 兼容旧调用（新会话默认值等）：只返回 Pi thinkingLevel。 */
export function resolvePiThinkingLevel(
  settings: ThinkingSettings,
  sessionMeta: ThinkingSessionMeta | undefined,
  provider: ProviderType | undefined,
  modelId?: string,
  capability?: ReasoningCapability,
  modelConfig?: ModelThinkingConfig,
): AgentThinkingLevel {
  return resolveAgentThinking({ settings, sessionMeta, provider, modelId, piCapability: capability, modelConfig }).piThinkingLevel
}
