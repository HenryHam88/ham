import { describe, expect, test } from 'bun:test'
import type { AgentThinkingLevel } from '../types/agent'
import {
  applyThinkingToBody,
  detectBuiltinThinkingControl,
  formatThinkingShortLabel,
  migrateAgentDefaultThinkingLevel,
  migrateChatDefaultThinkingLevel,
  normalizeThinkingLevel,
  resolveEffectiveThinking,
  resolveThinkingControl,
  stepDownOnModelSwitch,
  stepDownThinkingLevel,
} from './thinking-control'

const apply = (provider: Parameters<typeof detectBuiltinThinkingControl>[0], model: string, level: AgentThinkingLevel, body: Record<string, unknown> = { model, max_tokens: 8192 }) =>
  applyThinkingToBody(body, detectBuiltinThinkingControl(provider, model), { level })

describe('能力识别', () => {
  test('DeepSeek V4：档位来自 profile', () => {
    const c = detectBuiltinThinkingControl('deepseek', 'deepseek-v4-pro')
    expect(c.kind).toBe('levels')
    expect(c.levels).toEqual(['off', 'low', 'high', 'xhigh', 'max'])
    expect(c.encoding).toBe('deepseek-effort')
    expect(c.canDisable).toBe(true)
  })
  test('OpenAI gpt-5：Chat Completions 与 Responses 编码不同', () => {
    expect(detectBuiltinThinkingControl('openai', 'gpt-5.5').encoding).toBe('openai-reasoning-effort')
    expect(detectBuiltinThinkingControl('openai-responses', 'gpt-5.5').encoding).toBe('openai-responses-effort')
    expect(detectBuiltinThinkingControl('openai', 'gpt-5.6').levels).toContain('max')
    expect(detectBuiltinThinkingControl('openai', 'gpt-5.5').levels).not.toContain('max')
    expect(detectBuiltinThinkingControl('openai', 'gpt-4o').kind).toBe('none')
  })
  test('Claude：adaptive / 旧版预算 / 不支持', () => {
    expect(detectBuiltinThinkingControl('anthropic', 'claude-opus-4-7').encoding).toBe('anthropic-adaptive')
    expect(detectBuiltinThinkingControl('anthropic', 'claude-sonnet-4-5-20250929').encoding).toBe('anthropic-budget')
    expect(detectBuiltinThinkingControl('anthropic', 'claude-opus-4-1-20250805').levels).not.toContain('max')
    expect(detectBuiltinThinkingControl('anthropic', 'claude-3-5-sonnet-latest').kind).toBe('none')
    const mythos = detectBuiltinThinkingControl('anthropic', 'claude-mythos-preview')
    expect(mythos.canDisable).toBe(false)
  })
  test('Gemini：3 用 thinkingLevel 且不能关闭；2.5 用预算', () => {
    const g3 = detectBuiltinThinkingControl('google', 'gemini-3-flash-preview')
    expect(g3.encoding).toBe('gemini-level')
    expect(g3.canDisable).toBe(false)
    expect(g3.levels).toEqual(['minimal', 'low', 'medium', 'high'])
    expect(detectBuiltinThinkingControl('google', 'gemini-2.5-flash').canDisable).toBe(true)
    expect(detectBuiltinThinkingControl('google', 'gemini-2.5-pro').canDisable).toBe(false)
    expect(detectBuiltinThinkingControl('google', 'gemini-2.0-flash').kind).toBe('none')
  })
  test('Qwen / 豆包 / 智谱', () => {
    expect(detectBuiltinThinkingControl('qwen', 'qwen3-235b-a22b').encoding).toBe('qwen-thinking')
    expect(detectBuiltinThinkingControl('qwen', 'qwen-plus').encoding).toBe('qwen-thinking')
    expect(detectBuiltinThinkingControl('qwen', 'qwq-plus').kind).toBe('always')
    expect(detectBuiltinThinkingControl('qwen', 'qwen3-235b-a22b-instruct-2507').kind).toBe('none')
    expect(detectBuiltinThinkingControl('doubao-api', 'doubao-seed-1-6-250615').encoding).toBe('doubao-thinking')
    expect(detectBuiltinThinkingControl('doubao-api', 'doubao-seed-1-6-thinking-250715').kind).toBe('always')
    expect(detectBuiltinThinkingControl('doubao-api', 'doubao-1-5-pro-32k').kind).toBe('none')
    expect(detectBuiltinThinkingControl('zhipu', 'glm-4.6').kind).toBe('toggle')
    expect(detectBuiltinThinkingControl('zhipu', 'glm-5.3').canDisable).toBe(false)
  })
  test('总是思考的模型', () => {
    expect(detectBuiltinThinkingControl('deepseek', 'deepseek-reasoner').kind).toBe('always')
    expect(detectBuiltinThinkingControl('custom', 'deepseek-ai/DeepSeek-R1').kind).toBe('always')
    expect(detectBuiltinThinkingControl('openai', 'kimi-k2-thinking').kind).toBe('always')
    expect(formatThinkingShortLabel(detectBuiltinThinkingControl('deepseek', 'deepseek-reasoner'), undefined)).toBe('总是思考')
  })
  test('自定义声明优先于内置识别', () => {
    const c = resolveThinkingControl({ provider: 'openai', modelId: 'gpt-4o', config: { mode: 'levels', levels: ['low', 'high', 'off'] } })
    expect(c.source).toBe('custom')
    expect(c.levels).toEqual(['off', 'low', 'high'])
    const none = resolveThinkingControl({ provider: 'deepseek', modelId: 'deepseek-v4-pro', config: { mode: 'none' } })
    expect(none.kind).toBe('none')
    const budget = resolveThinkingControl({ provider: 'anthropic-compatible', modelId: 'x', config: { mode: 'budget', budgetMax: 20000, defaultBudget: 6000 } })
    expect(budget.kind).toBe('budget')
    expect(budget.budget).toEqual({ min: 1024, max: 20000, step: 1024, defaultTokens: 6000 })
  })
  test('Pi capability：由 Pi 编码；模型默认档位生效', () => {
    const c = resolveThinkingControl({ provider: 'anthropic', modelId: 'claude-sonnet-4-5', piCapability: { source: 'pi-catalog', levels: ['off', 'minimal', 'low', 'medium', 'high'], defaultLevel: 'high' }, config: { mode: 'auto', defaultLevel: 'low' } })
    expect(c.encoding).toBe('pi')
    expect(c.defaultLevel).toBe('low')
  })
})

describe('档位归一化', () => {
  test('显式档位不支持时向下取最近档', () => {
    expect(stepDownThinkingLevel(['off', 'low', 'high', 'max'], 'xhigh')).toBe('high')
    expect(stepDownThinkingLevel(['off', 'low', 'high'], 'medium')).toBe('low')
    expect(stepDownThinkingLevel(['low', 'high', 'max'], 'off')).toBe('low')
  })
  test('继承的「关闭」在不能关闭的模型上回到默认档', () => {
    const glm = detectBuiltinThinkingControl('zhipu', 'glm-5.3')
    expect(normalizeThinkingLevel(glm, 'off')).toBe('max')
    expect(normalizeThinkingLevel(glm, 'off', { explicit: true })).toBe('low')
  })
  test('切换模型时提示', () => {
    const gpt = detectBuiltinThinkingControl('openai', 'gpt-5.5')
    expect(stepDownOnModelSwitch(gpt, 'max', 'GPT-5.5')).toEqual({ level: 'xhigh', notice: 'GPT-5.5 不支持「最大」，已切换为「极高」' })
    expect(stepDownOnModelSwitch(gpt, 'high', 'GPT-5.5')).toBeUndefined()
    const g3 = detectBuiltinThinkingControl('google', 'gemini-3-flash-preview')
    expect(stepDownOnModelSwitch(g3, 'off', 'Gemini 3 Flash')?.notice).toBe('Gemini 3 Flash 不能关闭思考，已切换为「最小」')
    expect(stepDownOnModelSwitch(detectBuiltinThinkingControl('openai', 'gpt-4o'), 'max', 'GPT-4o')).toBeUndefined()
  })
  test('显式 > 模型默认 > 全局默认 > 模型内置默认', () => {
    const c = detectBuiltinThinkingControl('deepseek', 'deepseek-v4-flash')
    expect(resolveEffectiveThinking(c, { explicit: { level: 'low' }, modelDefault: 'max', globalDefault: 'off' })?.level).toBe('low')
    expect(resolveEffectiveThinking(c, { modelDefault: 'max', globalDefault: 'off' })?.level).toBe('max')
    expect(resolveEffectiveThinking(c, { globalDefault: 'off' })?.level).toBe('off')
    expect(resolveEffectiveThinking(c, {})?.level).toBe('high')
  })
})

describe('迁移', () => {
  test('Agent 旧设置', () => {
    expect(migrateAgentDefaultThinkingLevel({})).toBeUndefined()
    expect(migrateAgentDefaultThinkingLevel({ agentThinking: { type: 'adaptive' } })).toBeUndefined()
    expect(migrateAgentDefaultThinkingLevel({ agentThinking: { type: 'disabled' }, agentEffort: 'max' })).toBe('off')
    expect(migrateAgentDefaultThinkingLevel({ agentThinking: { type: 'adaptive' }, agentEffort: 'medium' })).toBe('medium')
    expect(migrateAgentDefaultThinkingLevel({ defaultOpenAIThinkingLevel: 'xhigh', agentEffort: 'low' })).toBe('xhigh')
    expect(migrateAgentDefaultThinkingLevel({ defaultThinkingLevel: 'low', defaultOpenAIThinkingLevel: 'xhigh' })).toBe('low')
    expect(migrateAgentDefaultThinkingLevel({ defaultThinkingLevel: null, defaultOpenAIThinkingLevel: 'xhigh', agentEffort: 'low' })).toBeUndefined()
  })
  test('Chat 旧 localStorage（开关 + Gemini 深度）', () => {
    expect(migrateChatDefaultThinkingLevel({})).toBe('off')
    expect(migrateChatDefaultThinkingLevel({ legacyEnabled: true })).toBe('medium')
    expect(migrateChatDefaultThinkingLevel({ legacyEnabled: true, legacyGeminiLevel: 'minimal' })).toBe('minimal')
    expect(migrateChatDefaultThinkingLevel({ legacyEnabled: false, legacyGeminiLevel: 'high' })).toBe('off')
    expect(migrateChatDefaultThinkingLevel({ defaultChatThinkingLevel: 'xhigh', legacyEnabled: false })).toBe('xhigh')
  })
})

describe('请求编码（每个供应商 × 每个档位）', () => {
  test('DeepSeek V4 Pro / Flash', () => {
    expect(apply('deepseek', 'deepseek-v4-pro', 'off')).toMatchObject({ thinking: { type: 'disabled' } })
    expect(apply('deepseek', 'deepseek-v4-pro', 'off')).not.toHaveProperty('output_config')
    const expected: Record<string, [string, string]> = { low: ['high', 'low'], high: ['high', 'high'], xhigh: ['max', 'high'], max: ['max', 'max'] }
    for (const [level, [pro, flash]] of Object.entries(expected)) {
      expect(apply('deepseek', 'deepseek-v4-pro', level as AgentThinkingLevel)).toMatchObject({ thinking: { type: 'enabled' }, output_config: { effort: pro } })
      expect(apply('deepseek', 'deepseek-v4-flash', level as AgentThinkingLevel)).toMatchObject({ thinking: { type: 'enabled' }, output_config: { effort: flash } })
    }
  })
  test('OpenAI Chat Completions reasoning_effort', () => {
    const map: Record<string, string> = { off: 'none', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }
    for (const [level, effort] of Object.entries(map)) {
      expect(apply('openai', 'gpt-5.5', level as AgentThinkingLevel).reasoning_effort).toBe(effort)
    }
    // 不支持的 max 向下取 xhigh
    expect(apply('openai', 'gpt-5.5', 'max').reasoning_effort).toBe('xhigh')
    expect(apply('openai', 'gpt-5.6', 'max').reasoning_effort).toBe('max')
  })
  test('OpenAI Responses reasoning.effort', () => {
    expect(apply('openai-responses', 'gpt-5.5', 'off').reasoning).toEqual({ effort: 'none' })
    expect(apply('openai-responses', 'gpt-5.5', 'high').reasoning).toEqual({ effort: 'high', summary: 'auto' })
    expect(apply('openai-responses', 'gpt-5.5', 'low').reasoning).toEqual({ effort: 'low', summary: 'auto' })
  })
  test('Claude adaptive effort', () => {
    expect(apply('anthropic', 'claude-opus-4-7', 'off')).toMatchObject({ thinking: { type: 'disabled' } })
    for (const level of ['low', 'medium', 'high', 'max'] as const) {
      const body = apply('anthropic', 'claude-opus-4-7', level)
      expect(body).toMatchObject({ thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: level } })
      expect(body.max_tokens).toBe(32000)
    }
  })
  test('Claude 旧版 budget_tokens', () => {
    expect(apply('anthropic', 'claude-sonnet-4-5', 'off')).not.toHaveProperty('thinking')
    const budgets: Record<string, number> = { low: 4096, medium: 8192, high: 16384, max: 32000 }
    for (const [level, budget] of Object.entries(budgets)) {
      const body = apply('anthropic', 'claude-sonnet-4-5', level as AgentThinkingLevel)
      expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: budget })
      expect(body.max_tokens as number).toBeGreaterThan(budget)
    }
  })
  test('Gemini 3 thinkingLevel / Gemini 2.5 thinkingBudget', () => {
    for (const level of ['minimal', 'low', 'medium', 'high'] as const) {
      expect(apply('google', 'gemini-3-flash-preview', level, {})).toEqual({ generationConfig: { thinkingConfig: { includeThoughts: true, thinkingLevel: level.toUpperCase() } } })
    }
    expect(apply('google', 'gemini-2.5-flash', 'off', {})).toEqual({ generationConfig: { thinkingConfig: { thinkingBudget: 0 } } })
    expect(apply('google', 'gemini-2.5-flash', 'max', {})).toEqual({ generationConfig: { thinkingConfig: { includeThoughts: true, thinkingBudget: 24576 } } })
    expect(apply('google', 'gemini-2.5-pro', 'low', {})).toEqual({ generationConfig: { thinkingConfig: { includeThoughts: true, thinkingBudget: 4096 } } })
  })
  test('Qwen enable_thinking + thinking_budget', () => {
    expect(apply('qwen', 'qwen-plus', 'off')).toMatchObject({ enable_thinking: false })
    expect(apply('qwen', 'qwen-plus', 'off')).not.toHaveProperty('thinking_budget')
    expect(apply('qwen', 'qwen-plus', 'medium')).toMatchObject({ enable_thinking: true, thinking_budget: 8192 })
    expect(apply('qwen', 'qwen-plus', 'max')).toMatchObject({ enable_thinking: true, thinking_budget: 38912 })
  })
  test('豆包 thinking.type + reasoning_effort', () => {
    expect(apply('doubao-api', 'doubao-seed-1-6-250615', 'off')).toMatchObject({ thinking: { type: 'disabled' } })
    for (const level of ['minimal', 'low', 'medium', 'high'] as const) {
      expect(apply('doubao-api', 'doubao-seed-1-6-250615', level)).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: level })
    }
  })
  test('智谱 thinking.type；GLM 5.3 reasoning_effort', () => {
    expect(apply('zhipu', 'glm-4.6', 'off')).toMatchObject({ thinking: { type: 'disabled' } })
    expect(apply('zhipu', 'glm-4.6', 'high')).toEqual({ model: 'glm-4.6', max_tokens: 8192, thinking: { type: 'enabled' } })
    expect(apply('zhipu', 'glm-5.3', 'low')).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'low' })
  })
  test('不支持思考 / 总是思考：请求体不变', () => {
    const body = { model: 'gpt-4o' }
    expect(apply('openai', 'gpt-4o', 'max', body)).toBe(body)
    const r1 = { model: 'deepseek-reasoner' }
    expect(apply('deepseek', 'deepseek-reasoner', 'off', r1)).toBe(r1)
  })
  test('自定义：OpenAI 兼容开关 / 预算', () => {
    const toggle = resolveThinkingControl({ provider: 'custom', modelId: 'my-model', config: { mode: 'toggle' } })
    expect(applyThinkingToBody({}, toggle, { level: 'off' })).toEqual({ enable_thinking: false })
    expect(applyThinkingToBody({}, toggle, { level: 'high' })).toEqual({ enable_thinking: true })
    const budget = resolveThinkingControl({ provider: 'custom', modelId: 'my-model', config: { mode: 'budget', budgetMax: 16384 } })
    expect(applyThinkingToBody({}, budget, { level: 'high', budgetTokens: 5000 })).toEqual({ enable_thinking: true, thinking_budget: 5120 })
    expect(applyThinkingToBody({}, budget, { level: 'high', budgetTokens: 99999 })).toEqual({ enable_thinking: true, thinking_budget: 16384 })
    const levels = resolveThinkingControl({ provider: 'custom', modelId: 'my-model', config: { mode: 'levels', levels: ['off', 'low', 'high'] } })
    expect(applyThinkingToBody({}, levels, { level: 'off' })).toEqual({ reasoning_effort: 'none' })
    expect(applyThinkingToBody({}, levels, { level: 'medium' })).toEqual({ reasoning_effort: 'low' })
    const anthropicBudget = resolveThinkingControl({ provider: 'anthropic-compatible', modelId: 'x', config: { mode: 'budget', budgetMax: 20000 } })
    expect(applyThinkingToBody({ max_tokens: 8192 }, anthropicBudget, { level: 'high', budgetTokens: 10240 })).toEqual({ max_tokens: 26624, thinking: { type: 'enabled', budget_tokens: 10240 } })
  })
})
