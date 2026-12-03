/**
 * 思考档位 → 请求体序列化器（Chat 主进程与 Agent before_provider_request 共用）。
 *
 * 输入是已构造好的 JSON 请求体，输出是新对象（不修改入参）：先清除上游可能写入的思考字段，
 * 再按 dialect 写入目标字段。这样无论 adapter / Pi 默认怎么编码，最终发出去的只有一份。
 */
import type { AgentThinkingLevel } from './agent'
import {
  normalizeThinkingLevelForControls,
  thinkingBudgetForLevel,
  type ReasoningControls,
  type ReasoningDialect,
} from './reasoning-controls'

type Payload = Record<string, unknown>

function isRecord(value: unknown): value is Payload {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 每种方言可能写入的顶层字段；改写前统一清除，避免两套参数同时存在。 */
const OPENAI_COMPAT_FIELDS = ['reasoning_effort', 'reasoning', 'thinking', 'enable_thinking', 'thinking_budget', 'chat_template_kwargs'] as const
const ANTHROPIC_FIELDS = ['thinking'] as const

function omit(payload: Payload, keys: readonly string[]): Payload {
  const next: Payload = { ...payload }
  for (const key of keys) delete next[key]
  return next
}

function stripOutputEffort(payload: Payload): Payload {
  if (!isRecord(payload.output_config)) return payload
  const { effort: _effort, ...rest } = payload.output_config
  const next = { ...payload }
  if (Object.keys(rest).length > 0) next.output_config = rest
  else delete next.output_config
  return next
}

function stripChatTemplateThinking(payload: Payload, original: Payload): Payload {
  // chat_template_kwargs 可能还带有与思考无关的键；只去掉 enable_thinking / thinking。
  if (!isRecord(original.chat_template_kwargs)) return payload
  const { enable_thinking: _a, thinking: _b, preserve_thinking: _c, ...rest } = original.chat_template_kwargs
  return Object.keys(rest).length > 0 ? { ...payload, chat_template_kwargs: rest } : payload
}

function wireEffort(controls: ReasoningControls, level: AgentThinkingLevel): string | null {
  const mapped = controls.effortMap?.[level]
  if (mapped === null) return null
  return mapped ?? level
}

export interface ReasoningSelection {
  /** 已按控件归一化的档位；undefined 表示总是思考且无可调深度。 */
  level: AgentThinkingLevel | undefined
  /** 是否思考。 */
  enabled: boolean
}

/** 计算最终生效的档位与开关。 */
export function resolveReasoningSelection(
  controls: ReasoningControls,
  requested: AgentThinkingLevel | undefined,
): ReasoningSelection {
  const level = normalizeThinkingLevelForControls(controls, requested)
  const enabled = controls.alwaysOn || (controls.kind !== 'none' && level !== undefined && level !== 'off')
  return { level, enabled }
}

/**
 * 把思考档位写入请求体。
 * @param payload 已构造的请求体（OpenAI / Anthropic / Gemini 任一格式）
 */
export function applyReasoningToPayload(
  payload: unknown,
  controls: ReasoningControls,
  requested: AgentThinkingLevel | undefined,
): unknown {
  if (!isRecord(payload)) return payload
  const selection = resolveReasoningSelection(controls, requested)
  return serializeByDialect(controls.dialect, payload, controls, selection)
}

function serializeByDialect(
  dialect: ReasoningDialect,
  original: Payload,
  controls: ReasoningControls,
  { level, enabled }: ReasoningSelection,
): Payload {
  const depth = enabled && level && level !== 'off' ? level : undefined
  switch (dialect) {
    case 'none': {
      if (controls.alwaysOn) return original
      return stripChatTemplateThinking(omit(original, OPENAI_COMPAT_FIELDS), original)
    }
    case 'openai-chat': {
      const body = omit(original, ['reasoning_effort', 'reasoning'])
      if (!enabled) {
        const off = controls.effortMap?.off
        if (typeof off === 'string') body.reasoning_effort = off
        return body
      }
      if (depth && controls.kind !== 'toggle') {
        const effort = wireEffort(controls, depth)
        if (effort) body.reasoning_effort = effort
      } else if (controls.kind === 'toggle') {
        body.reasoning_effort = 'high'
      }
      return body
    }
    case 'openai-responses': {
      const existing = isRecord(original.reasoning) ? original.reasoning : {}
      const { effort: _effort, mode: _mode, ...rest } = existing
      const body = omit(original, ['reasoning', 'reasoning_effort'])
      let effort: string | null | undefined
      if (!enabled) effort = typeof controls.effortMap?.off === 'string' ? controls.effortMap.off : 'none'
      else if (depth) effort = controls.kind === 'toggle' ? 'high' : wireEffort(controls, depth)
      const reasoning: Payload = { ...rest, ...(effort ? { effort } : {}) }
      if (Object.keys(reasoning).length > 0) body.reasoning = reasoning
      return body
    }
    case 'openrouter': {
      const body = omit(original, ['reasoning', 'reasoning_effort'])
      if (!enabled) body.reasoning = { enabled: false }
      else if (depth && controls.kind !== 'toggle') {
        const effort = wireEffort(controls, depth)
        body.reasoning = effort ? { effort } : { enabled: true }
      } else body.reasoning = { enabled: true }
      return body
    }
    case 'deepseek': {
      const body = omit(original, ['reasoning_effort', 'reasoning', 'thinking'])
      if (!enabled) {
        body.thinking = { type: 'disabled' }
        return body
      }
      body.thinking = { type: 'enabled' }
      if (depth && controls.kind === 'effort') {
        const effort = wireEffort(controls, depth)
        if (effort) body.reasoning_effort = effort
      }
      return body
    }
    case 'qwen': {
      const body = stripChatTemplateThinking(omit(original, ['reasoning_effort', 'reasoning', 'enable_thinking', 'thinking_budget', 'chat_template_kwargs']), original)
      body.enable_thinking = enabled
      if (enabled && depth && controls.kind === 'budget') {
        const budget = thinkingBudgetForLevel(controls, depth)
        if (budget) body.thinking_budget = budget
      }
      return body
    }
    case 'zai': {
      const body = omit(original, ['reasoning_effort', 'reasoning', 'thinking'])
      body.thinking = { type: enabled ? 'enabled' : 'disabled' }
      if (enabled && depth && controls.kind === 'effort') {
        const effort = wireEffort(controls, depth)
        if (effort) body.reasoning_effort = effort
      }
      return body
    }
    case 'anthropic-budget': {
      const body = stripOutputEffort(omit(original, ANTHROPIC_FIELDS))
      if (!enabled) {
        body.thinking = { type: 'disabled' }
        return body
      }
      const budget = thinkingBudgetForLevel(controls, depth ?? 'high') ?? 16384
      const effectiveBudget = Math.max(1024, budget)
      body.thinking = { type: 'enabled', budget_tokens: effectiveBudget }
      // budget_tokens 必须小于 max_tokens；思考开启时 Anthropic 不接受自定义 temperature / top_k。
      const maxTokens = typeof body.max_tokens === 'number' ? body.max_tokens : 0
      if (maxTokens <= effectiveBudget) body.max_tokens = effectiveBudget + 8192
      delete body.temperature
      delete body.top_k
      return body
    }
    case 'anthropic-adaptive': {
      const previousThinking = isRecord(original.thinking) ? original.thinking : {}
      const body = stripOutputEffort(omit(original, ANTHROPIC_FIELDS))
      if (!enabled) {
        body.thinking = { type: 'disabled' }
        return body
      }
      body.thinking = {
        type: 'adaptive',
        display: typeof previousThinking.display === 'string' ? previousThinking.display : 'summarized',
      }
      if (depth && controls.kind !== 'toggle') {
        const effort = wireEffort(controls, depth)
        if (effort) body.output_config = { ...(isRecord(body.output_config) ? body.output_config : {}), effort }
      }
      delete body.temperature
      return body
    }
    case 'anthropic-deepseek': {
      const body = stripOutputEffort(omit(original, ANTHROPIC_FIELDS))
      if (!enabled) {
        body.thinking = { type: 'disabled' }
        return body
      }
      body.thinking = { type: 'enabled' }
      const effort = depth ? wireEffort(controls, depth) : 'max'
      if (effort) body.output_config = { ...(isRecord(body.output_config) ? body.output_config : {}), effort }
      return body
    }
    case 'gemini-budget':
    case 'gemini-level': {
      const generationConfig = isRecord(original.generationConfig) ? { ...original.generationConfig } : {}
      delete generationConfig.thinkingConfig
      const body: Payload = { ...original }
      if (!enabled) {
        if (dialect === 'gemini-budget') generationConfig.thinkingConfig = { thinkingBudget: 0 }
      } else if (dialect === 'gemini-level') {
        const effort = depth ? wireEffort(controls, depth) : null
        generationConfig.thinkingConfig = {
          includeThoughts: true,
          ...(effort ? { thinkingLevel: effort.toUpperCase() } : {}),
        }
      } else {
        const budget = depth ? thinkingBudgetForLevel(controls, depth) : undefined
        generationConfig.thinkingConfig = { includeThoughts: true, thinkingBudget: budget ?? -1 }
      }
      if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig
      else delete body.generationConfig
      return body
    }
  }
}
