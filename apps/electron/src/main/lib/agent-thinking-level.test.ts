import { describe, expect, test } from 'bun:test'
import { resolvePiThinkingLevel } from './agent-thinking-level'

describe('Pi thinking level resolver', () => {
  test('Given OpenAI session override When resolving Then uses the per-session level', () => {
    expect(resolvePiThinkingLevel(
      { agentThinking: { type: 'adaptive' }, agentEffort: 'medium' },
      { openAIThinkingLevel: 'off' },
      'openai-codex',
      'gpt-5.5',
    )).toBe('off')
  })

  test.each(['openai', 'openai-responses', 'custom'] as const)(
    'Given third-party %s GPT-5.6 When session has max override Then uses it',
    (provider) => {
      expect(resolvePiThinkingLevel(
        { agentThinking: { type: 'adaptive' }, agentEffort: 'medium' },
        { openAIThinkingLevel: 'max' },
        provider,
        'gpt-5.6-terra',
      )).toBe('max')
    },
  )

  test('Given a persisted max override When switching to GPT-5.5 Then clamps it to xhigh', () => {
    expect(resolvePiThinkingLevel(
      { agentThinking: { type: 'adaptive' }, agentEffort: 'medium' },
      { openAIThinkingLevel: 'max' },
      'custom',
      'gpt-5.5',
    )).toBe('xhigh')
  })

  test('Given non-OpenAI provider When session has OpenAI override Then keeps global Pi thinking level', () => {
    expect(resolvePiThinkingLevel(
      { agentThinking: { type: 'adaptive' }, agentEffort: 'medium' },
      { openAIThinkingLevel: 'xhigh' },
      'anthropic',
    )).toBe('medium')
  })

  test('Given no session override When global max effort is selected Then maps it to xhigh', () => {
    expect(resolvePiThinkingLevel(
      { agentThinking: { type: 'adaptive' }, agentEffort: 'max' },
      undefined,
      'openai-responses',
    )).toBe('xhigh')
  })

  test('Given GLM-5.3 and a disabled legacy setting When resolving Then keeps lightweight reasoning enabled', () => {
    expect(resolvePiThinkingLevel(
      { agentThinking: { type: 'disabled' }, agentEffort: 'high' },
      { reasoningLevel: 'off' },
      'zhipu',
      'glm-5.3',
    )).toBe('low')
  })

  test('Given GLM-5.3 and no override When resolving Then defaults to max reasoning', () => {
    expect(resolvePiThinkingLevel(
      { agentThinking: { type: 'adaptive' } },
      undefined,
      'zhipu-coding',
      'glm-5.3',
    )).toBe('max')
  })
})

import { resolveAgentThinking } from './agent-thinking-level'
import { injectPromaThinking } from './adapters/pi-proma-thinking-request-settings'

describe('resolveAgentThinking（会话显式 > 模型默认 > 全局默认 > 模型内置默认）', () => {
  const pi = { source: 'pi-catalog' as const, levels: ['off', 'minimal', 'low', 'medium', 'high'] as const, defaultLevel: 'high' as const }

  test('显式选择不会被默认值弹回', () => {
    const r = resolveAgentThinking({
      settings: { defaultThinkingLevel: 'high' },
      sessionMeta: { reasoningLevel: 'low' },
      provider: 'anthropic', modelId: 'claude-sonnet-4-5', piCapability: pi,
      modelConfig: { mode: 'auto', defaultLevel: 'medium' },
    })
    expect(r.selection?.level).toBe('low')
    expect(r.piThinkingLevel).toBe('low')
    expect(r.promaEncoded).toBe(false)
  })
  test('没有显式选择时用模型默认，其次全局默认', () => {
    const base = { provider: 'anthropic' as const, modelId: 'claude-sonnet-4-5', piCapability: pi, sessionMeta: {} }
    expect(resolveAgentThinking({ ...base, settings: { defaultThinkingLevel: 'high' }, modelConfig: { mode: 'auto', defaultLevel: 'minimal' } }).piThinkingLevel).toBe('minimal')
    expect(resolveAgentThinking({ ...base, settings: { defaultThinkingLevel: 'medium' } }).piThinkingLevel).toBe('medium')
    expect(resolveAgentThinking({ ...base, settings: { agentThinking: { type: 'disabled' } } }).piThinkingLevel).toBe('off')
  })
  test('迁移：旧 defaultOpenAIThinkingLevel / agentEffort 作为全局默认', () => {
    expect(resolveAgentThinking({ settings: { defaultOpenAIThinkingLevel: 'xhigh' }, sessionMeta: undefined, provider: 'openai', modelId: 'gpt-5.5' }).piThinkingLevel).toBe('xhigh')
    expect(resolveAgentThinking({ settings: { agentThinking: { type: 'adaptive' }, agentEffort: 'low' }, sessionMeta: undefined, provider: 'deepseek', modelId: 'deepseek-v4-pro' }).piThinkingLevel).toBe('low')
  })
  test('总是思考的模型：不提供开关，交给 Pi 默认', () => {
    const r = resolveAgentThinking({ settings: {}, sessionMeta: { reasoningLevel: 'off' }, provider: 'deepseek', modelId: 'deepseek-reasoner' })
    expect(r.control.kind).toBe('always')
    expect(r.selection).toBeUndefined()
    expect(r.promaEncoded).toBe(false)
  })
  test('自定义声明：由 Proma 扩展编码，并清掉 Pi 自己写的思考字段', () => {
    const r = resolveAgentThinking({
      settings: {}, sessionMeta: { reasoningLevel: 'high', reasoningBudget: 6000 },
      provider: 'custom', modelId: 'my-local-qwen', modelConfig: { mode: 'budget', budgetMax: 16384 },
    })
    expect(r.promaEncoded).toBe(true)
    expect(r.piThinkingLevel).toBe('high')
    const payload = injectPromaThinking({ model: 'my-local-qwen', reasoning_effort: 'high', messages: [] }, r)
    expect(payload).toEqual({ model: 'my-local-qwen', messages: [], enable_thinking: true, thinking_budget: 6144 })
  })
  test('Pi 不认识的内置规则模型（通义 qwen-plus）：Proma 编码 enable_thinking', () => {
    const r = resolveAgentThinking({ settings: {}, sessionMeta: { reasoningLevel: 'medium' }, provider: 'qwen', modelId: 'qwen-plus' })
    expect(r.promaEncoded).toBe(true)
    expect(injectPromaThinking({ model: 'qwen-plus' }, r)).toEqual({ model: 'qwen-plus', enable_thinking: true, thinking_budget: 8192 })
    const off = resolveAgentThinking({ settings: {}, sessionMeta: { reasoningLevel: 'off' }, provider: 'qwen', modelId: 'qwen-plus' })
    expect(off.piThinkingLevel).toBe('off')
    expect(injectPromaThinking({ model: 'qwen-plus' }, off)).toEqual({ model: 'qwen-plus', enable_thinking: false })
  })
  test('Pi 编码的模型：扩展不改请求体', () => {
    const r = resolveAgentThinking({ settings: {}, sessionMeta: { reasoningLevel: 'high' }, provider: 'anthropic', modelId: 'claude-sonnet-4-5', piCapability: pi })
    const payload = { model: 'claude-sonnet-4-5', thinking: { type: 'enabled', budget_tokens: 16384 } }
    expect(injectPromaThinking(payload, r)).toBe(payload)
  })
})
