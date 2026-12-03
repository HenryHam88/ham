import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { applyThinkingToBody, type ThinkingControl, type ThinkingSelection } from '@proma/shared'

type ProviderPayload = Record<string, unknown>

export interface PromaThinkingRequestSettings {
  control: ThinkingControl
  selection: ThinkingSelection | undefined
}

/** Pi 可能已经按自己的理解写入的思考字段；由 Proma 编码时先清掉，避免两套参数并存。 */
const THINKING_KEYS = ['thinking', 'output_config', 'reasoning_effort', 'reasoning', 'enable_thinking', 'thinking_budget'] as const

function isPayload(payload: unknown): payload is ProviderPayload {
  return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
}

function stripThinkingFields(payload: ProviderPayload): ProviderPayload {
  const next: ProviderPayload = { ...payload }
  for (const key of THINKING_KEYS) delete next[key]
  for (const key of ['config', 'generationConfig'] as const) {
    const container = next[key]
    if (isPayload(container) && 'thinkingConfig' in container) {
      const { thinkingConfig: _drop, ...rest } = container
      next[key] = rest
    }
  }
  return next
}

/**
 * 模型没有 Pi reasoning 能力（或用户在模型编辑页手动声明了思考方式）时，
 * 由 Proma 用与 Chat 相同的编码器写入思考参数。
 */
export function injectPromaThinking(payload: unknown, settings: PromaThinkingRequestSettings): unknown {
  if (!isPayload(payload)) return payload
  const { control, selection } = settings
  if (control.encoding === 'none' || control.encoding === 'pi') return payload
  return applyThinkingToBody(stripThinkingFields(payload), control, selection)
}

export function createPromaThinkingRequestExtension(settings: PromaThinkingRequestSettings): (pi: ExtensionAPI) => void {
  return (pi) => {
    pi.on('before_provider_request', (event) => {
      const updated = injectPromaThinking(event.payload, settings)
      return updated === event.payload ? undefined : updated
    })
  }
}
