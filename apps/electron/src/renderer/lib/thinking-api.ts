/**
 * 思考深度：渲染进程侧的统一读写入口（Agent / Chat 共用）。
 *
 * 主进程接口（getThinkingControl / updateConversationThinking / probeThinkingSupport）由后端提供；
 * 这里对它们做可选调用：接口尚未就绪时回退到已有的 getPiReasoningCapability + 渲染进程内置规则，
 * 保证界面行为一致。
 */
import {
  resolveThinkingControl,
  type AgentSessionMeta,
  type AgentThinkingLevel,
  type Channel,
  type ChannelModel,
  type ConversationMeta,
  type ModelThinkingConfig,
  type ThinkingControl,
  type ThinkingSelection,
} from '@proma/shared'

/** 「检测」结果（与后端约定的签名，见 COORDINATION-thinking.md）。 */
export interface ThinkingProbeResult {
  status: 'supported' | 'unsupported' | 'error'
  httpStatus?: number
  message: string
  sawReasoning?: boolean
}

/** 新建渠道（尚未保存）时检测所需的连接信息。 */
export interface ThinkingProbeDraft {
  provider: Channel['provider']
  baseUrl: string
  apiKey: string
}

interface ThinkingElectronAPI {
  getThinkingControl?: (channelId: string, modelId: string) => Promise<ThinkingControl>
  updateSessionReasoningLevel: (sessionId: string, level: AgentThinkingLevel, budgetTokens?: number) => Promise<AgentSessionMeta>
  updateConversationThinking?: (conversationId: string, selection: { level: AgentThinkingLevel; budgetTokens?: number }) => Promise<ConversationMeta>
  probeThinkingSupport?: (channelId: string, modelId: string, control: ModelThinkingConfig, draft?: ThinkingProbeDraft) => Promise<ThinkingProbeResult>
  getPiReasoningCapability: (channelId: string, modelId: string) => Promise<import('@proma/shared').ReasoningCapability | undefined>
}

function api(): ThinkingElectronAPI {
  return window.electronAPI as unknown as ThinkingElectronAPI
}

/** ChannelModel 上的思考声明（后端字段 `thinking`）。 */
export function getModelThinkingConfig(model: ChannelModel | undefined): ModelThinkingConfig | undefined {
  return (model as (ChannelModel & { thinking?: ModelThinkingConfig }) | undefined)?.thinking
}

export function findChannelModel(channels: readonly Channel[], channelId: string | null | undefined, modelId: string | null | undefined): { channel?: Channel; model?: ChannelModel } {
  const channel = channelId ? channels.find((c) => c.id === channelId) : undefined
  const model = channel && modelId ? channel.models.find((m) => m.id === modelId) : undefined
  return { channel, model }
}

/** Chat：直接在渲染进程解析（内置规则 + 自定义声明）。 */
export function resolveChatThinkingControl(channels: readonly Channel[], channelId: string | null | undefined, modelId: string | null | undefined): ThinkingControl | undefined {
  const { channel, model } = findChannelModel(channels, channelId, modelId)
  if (!channel || !modelId) return undefined
  return resolveThinkingControl({ provider: channel.provider, modelId, config: getModelThinkingConfig(model) })
}

/** Agent：优先用主进程合并 Pi catalog 的结果。 */
export async function fetchAgentThinkingControl(channels: readonly Channel[], channelId: string, modelId: string): Promise<ThinkingControl> {
  const electron = api()
  if (typeof electron.getThinkingControl === 'function') {
    return electron.getThinkingControl(channelId, modelId)
  }
  const { channel, model } = findChannelModel(channels, channelId, modelId)
  const piCapability = await electron.getPiReasoningCapability(channelId, modelId).catch(() => undefined)
  return resolveThinkingControl({
    provider: channel?.provider,
    modelId,
    config: getModelThinkingConfig(model),
    ...(piCapability ? { piCapability } : {}),
  })
}

export function saveSessionThinking(sessionId: string, selection: ThinkingSelection): Promise<AgentSessionMeta> {
  return api().updateSessionReasoningLevel(sessionId, selection.level, selection.budgetTokens)
}

/** 返回 undefined 表示后端接口尚未就绪（仅保存在当前窗口）。 */
export async function saveConversationThinking(conversationId: string, selection: ThinkingSelection): Promise<ConversationMeta | undefined> {
  const fn = api().updateConversationThinking
  if (typeof fn !== 'function') return undefined
  return fn(conversationId, { level: selection.level, ...(selection.budgetTokens !== undefined && { budgetTokens: selection.budgetTokens }) })
}

export function isThinkingProbeAvailable(): boolean {
  return typeof api().probeThinkingSupport === 'function'
}

export async function probeThinkingSupport(channelId: string, modelId: string, config: ModelThinkingConfig, draft?: ThinkingProbeDraft): Promise<ThinkingProbeResult> {
  const fn = api().probeThinkingSupport
  if (typeof fn !== 'function') {
    return { status: 'error', message: '检测功能需要更新后的核心服务' }
  }
  return fn(channelId, modelId, config, draft)
}
