import { describe, expect, test } from 'bun:test'
import { resolveThinkingControl, type AgentThinkingLevel, type ProviderType } from '@proma/shared'
import { getAdapter } from './index.ts'
import type { StreamRequestInput } from './types.ts'

function body(provider: ProviderType, modelId: string, extra: Partial<StreamRequestInput> = {}): Record<string, unknown> {
  const input: StreamRequestInput = {
    baseUrl: 'https://example.test/v1',
    apiKey: 'k',
    modelId,
    history: [],
    userMessage: 'hi',
    readImageAttachments: () => [],
    thinkingControl: resolveThinkingControl({ provider, modelId }),
    ...extra,
  }
  return JSON.parse(getAdapter(provider).buildStreamRequest(input).body) as Record<string, unknown>
}
const at = (provider: ProviderType, modelId: string, level: AgentThinkingLevel) => body(provider, modelId, { thinkingLevel: level, thinkingEnabled: level !== 'off' })

describe('Chat 适配器：每个档位的实际请求参数', () => {
  test('DeepSeek V4（Anthropic 兼容）', () => {
    expect(at('deepseek', 'deepseek-v4-pro', 'off')).toMatchObject({ thinking: { type: 'disabled' }, max_tokens: 8192 })
    expect(at('deepseek', 'deepseek-v4-pro', 'low')).toMatchObject({ thinking: { type: 'enabled' }, output_config: { effort: 'high' }, max_tokens: 32000 })
    expect(at('deepseek', 'deepseek-v4-pro', 'xhigh')).toMatchObject({ output_config: { effort: 'max' } })
    expect(at('deepseek', 'deepseek-v4-flash', 'low')).toMatchObject({ output_config: { effort: 'low' } })
    expect(at('deepseek', 'deepseek-v4-flash', 'max')).toMatchObject({ output_config: { effort: 'max' } })
  })
  test('Claude', () => {
    expect(at('anthropic', 'claude-opus-4-7', 'medium')).toMatchObject({ thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'medium' } })
    expect(at('anthropic', 'claude-opus-4-7', 'off')).toMatchObject({ thinking: { type: 'disabled' } })
    expect(at('anthropic', 'claude-sonnet-4-5', 'low')).toMatchObject({ thinking: { type: 'enabled', budget_tokens: 4096 }, max_tokens: 4096 + 16384 })
    expect(at('anthropic', 'claude-sonnet-4-5', 'off')).not.toHaveProperty('thinking')
  })
  test('Kimi Coding / MiniMax 等不接受 thinking 字段', () => {
    expect(at('kimi-coding', 'kimi-for-coding', 'high')).not.toHaveProperty('thinking')
    expect(at('minimax', 'MiniMax-M2', 'high')).not.toHaveProperty('thinking')
  })
  test('OpenAI Chat Completions / Responses', () => {
    expect(at('openai', 'gpt-5.5', 'off').reasoning_effort).toBe('none')
    expect(at('openai', 'gpt-5.5', 'medium').reasoning_effort).toBe('medium')
    expect(at('openai', 'gpt-5.6', 'max').reasoning_effort).toBe('max')
    expect(at('openai', 'gpt-4o', 'high')).not.toHaveProperty('reasoning_effort')
    expect(at('openai-responses', 'gpt-5.5', 'xhigh').reasoning).toEqual({ effort: 'xhigh', summary: 'auto' })
  })
  test('Gemini', () => {
    expect(at('google', 'gemini-3-flash-preview', 'minimal')).toMatchObject({ generationConfig: { thinkingConfig: { includeThoughts: true, thinkingLevel: 'MINIMAL' } } })
    expect(at('google', 'gemini-2.5-flash', 'off')).toMatchObject({ generationConfig: { thinkingConfig: { thinkingBudget: 0 } } })
    expect(at('google', 'gemini-2.5-pro', 'medium')).toMatchObject({ generationConfig: { thinkingConfig: { thinkingBudget: 8192 } } })
  })
  test('Qwen / 豆包 / 智谱（OpenAIAdapter 由调用方传入真实渠道的控件）', () => {
    expect(at('qwen', 'qwen-plus', 'low')).toMatchObject({ enable_thinking: true, thinking_budget: 4096 })
    expect(at('qwen', 'qwen-plus', 'off')).toMatchObject({ enable_thinking: false })
    expect(at('doubao-api', 'doubao-seed-1-6-250615', 'high')).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
    expect(at('zhipu', 'glm-4.6', 'off')).toMatchObject({ thinking: { type: 'disabled' } })
  })
  test('旧调用方只传 thinkingEnabled：开 → 模型默认档，关 → 关闭', () => {
    expect(body('deepseek', 'deepseek-v4-pro', { thinkingEnabled: true })).toMatchObject({ output_config: { effort: 'high' } })
    expect(body('deepseek', 'deepseek-v4-pro', { thinkingEnabled: false })).toMatchObject({ thinking: { type: 'disabled' } })
    expect(body('google', 'gemini-3-flash-preview', { thinkingEnabled: true, thinkingLevel: 'low' })).toMatchObject({ generationConfig: { thinkingConfig: { thinkingLevel: 'LOW' } } })
  })
  test('自定义预算模型', () => {
    const thinkingControl = resolveThinkingControl({ provider: 'custom', modelId: 'm', config: { mode: 'budget', budgetMax: 8192 } })
    expect(body('custom', 'm', { thinkingControl, thinkingLevel: 'high', thinkingEnabled: true, thinkingBudget: 3000 })).toMatchObject({ enable_thinking: true, thinking_budget: 3072 })
  })
})
