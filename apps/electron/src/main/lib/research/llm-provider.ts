/** 用已配置的模型渠道实现 ResearchLlm（复用 @proma/core 的供应商适配器与流式读取） */
import { getAdapter, streamSSE } from '@proma/core'
import type { ResearchModelRef } from '@proma/shared'
import { listChannels, resolveChannelRuntimeApiKey } from '../channel-manager'
import { getFetchFn } from '../proxy-fetch'
import { getEffectiveProxyUrl } from '../proxy-settings-service'
import type { LlmRequest, LlmResponse, ResearchLlm } from './llm'
import { estimateTokens } from './text'

const UNSUPPORTED = new Set(['openai-codex', 'github-copilot'])

/** 没有指定模型时：第一个启用渠道的第一个启用模型 */
export function fallbackModel(): ResearchModelRef | undefined {
  for (const ch of listChannels()) {
    if (!ch.enabled || UNSUPPORTED.has(ch.provider)) continue
    const m = ch.models.find((x) => x.enabled) ?? ch.models[0]
    if (m) return { channelId: ch.id, modelId: m.id }
  }
  return undefined
}

export class ChannelLlm implements ResearchLlm {
  async complete(req: LlmRequest): Promise<LlmResponse> {
    const ref = req.model ?? fallbackModel()
    if (!ref) throw new Error('还没有可用的模型：请先在「设置 → 模型配置」添加渠道，或在「设置 → 科研」选择模型')
    const channel = listChannels().find((c) => c.id === ref.channelId)
    if (!channel) throw new Error('科研设置里选的模型渠道已被删除，请重新选择')
    if (!channel.enabled) throw new Error(`渠道「${channel.name}」已停用`)
    const apiKey = await resolveChannelRuntimeApiKey(channel.id)
    const adapter = getAdapter(channel.provider)
    const request = adapter.buildStreamRequest({ baseUrl: channel.baseUrl, apiKey, modelId: ref.modelId, history: [], userMessage: req.prompt, systemMessage: req.system, readImageAttachments: () => [] })
    const fetchFn = getFetchFn(await getEffectiveProxyUrl())
    const r = await streamSSE({ request, adapter, onEvent: () => {}, signal: req.signal, fetchFn, timeoutMs: 90_000 })
    const text = r.content || ''
    if (!text.trim()) throw new Error('模型返回了空内容')
    return { text, tokens: estimateTokens((req.system ?? '') + req.prompt) + estimateTokens(text + r.reasoning) }
  }
}
