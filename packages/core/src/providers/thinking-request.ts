/**
 * Chat 请求的思考参数：把 StreamRequestInput 里的选择解析为最终档位，
 * 交给 @proma/shared 的 applyThinkingToBody 写入请求体（Agent 的 Pi 扩展用同一个编码器）。
 */
import {
  applyThinkingToBody,
  detectBuiltinThinkingControl,
  isThinkingActive,
  resolveEffectiveThinking,
  type ApplyThinkingOptions,
  type ProviderType,
  type ThinkingControl,
  type ThinkingSelection,
} from '@proma/shared'
import type { StreamRequestInput } from './types.ts'

export interface ResolvedChatThinking {
  control: ThinkingControl
  selection: ThinkingSelection | undefined
  /** 这次请求模型是否会思考（决定是否回传 thinking 块等） */
  active: boolean
}

/**
 * 兼容旧调用：
 * - 传了 thinkingLevel：按它（thinkingEnabled === false 时视为关闭）
 * - 只传 thinkingEnabled：true → 模型默认档；false/缺省 → 关闭
 */
export function resolveChatThinking(input: StreamRequestInput, providerType: ProviderType): ResolvedChatThinking {
  const control = input.thinkingControl ?? detectBuiltinThinkingControl(providerType, input.modelId)
  const requested: ThinkingSelection | undefined = input.thinkingEnabled === false && input.thinkingLevel !== undefined && input.thinkingLevel !== 'off'
    ? { level: 'off' }
    : input.thinkingLevel
      ? { level: input.thinkingLevel, budgetTokens: input.thinkingBudget }
      : { level: input.thinkingEnabled ? control.defaultLevel : 'off', budgetTokens: input.thinkingBudget }
  const selection = resolveEffectiveThinking(control, { explicit: requested })
  return { control, selection, active: isThinkingActive(control, selection?.level) }
}

export function applyChatThinking(
  body: Record<string, unknown>,
  resolved: ResolvedChatThinking,
  options?: ApplyThinkingOptions,
): Record<string, unknown> {
  return applyThinkingToBody(body, resolved.control, resolved.selection, options)
}
