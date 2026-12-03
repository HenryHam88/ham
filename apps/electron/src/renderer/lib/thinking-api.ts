/**
 * 思考深度：渲染进程侧的统一读写入口（Agent / Chat 共用）。
 * 后端接口见 COORDINATION-thinking.md（getThinkingControl / updateSessionReasoningLevel /
 * updateConversationThinking / probeThinking）。
 */
import {
  resolveThinkingControl,
  type AgentSessionMeta,
  type Channel,
  type ChannelModel,
  type ConversationMeta,
  type ModelThinkingConfig,
  type ThinkingControl,
  type ThinkingProbeInput,
  type ThinkingProbeResult,
  type ThinkingSelection,
} from '@proma/shared'

/** ChannelModel 上的思考声明。 */
export function getModelThinkingConfig(model: ChannelModel | undefined): ModelThinkingConfig | undefined {
  return model?.thinking
}

export function findChannelModel(channels: readonly Channel[], channelId: string | null | undefined, modelId: string | null | undefined): { channel?: Channel; model?: ChannelModel } {
  const channel = channelId ? channels.find((c) => c.id === channelId) : undefined
  const model = channel && modelId ? channel.models.find((m) => m.id === modelId) : undefined
  return { channel, model }
}

/** Chat：直接在渲染进程解析（内置规则 + 自定义声明；不走 Pi catalog）。 */
export function resolveChatThinkingControl(channels: readonly Channel[], channelId: string | null | undefined, modelId: string | null | undefined): ThinkingControl | undefined {
  const { channel, model } = findChannelModel(channels, channelId, modelId)
  if (!channel || !modelId) return undefined
  return resolveThinkingControl({ provider: channel.provider, modelId, config: getModelThinkingConfig(model) })
}

/** Agent：主进程合并 Pi catalog + 自定义声明 + 内置规则。 */
export function fetchAgentThinkingControl(channelId: string, modelId: string): Promise<ThinkingControl> {
  return window.electronAPI.getThinkingControl(channelId, modelId)
}

/** selection=null 表示清除会话显式选择（跟随默认）。 */
export function saveSessionThinking(sessionId: string, selection: ThinkingSelection | null): Promise<AgentSessionMeta> {
  return window.electronAPI.updateSessionReasoningLevel(sessionId, selection?.level ?? null, selection?.budgetTokens)
}

/** selection=null 表示清除对话显式选择（跟随默认）。 */
export function saveConversationThinking(conversationId: string, selection: ThinkingSelection | null): Promise<ConversationMeta> {
  return window.electronAPI.updateConversationThinking(conversationId, {
    level: selection?.level ?? null,
    ...(selection?.budgetTokens !== undefined && { budgetTokens: selection.budgetTokens }),
  })
}

export function probeThinking(input: ThinkingProbeInput): Promise<ThinkingProbeResult> {
  return window.electronAPI.probeThinking(input)
}
