import { describe, expect, test } from 'bun:test'
import {
  applyReasoningToPayload,
  detectReasoningControlsFromModelId,
  formatThinkingLevelLabel,
  normalizeThinkingLevelForControls,
  resolveReasoningControls,
  thinkingBudgetForLevel,
  type ReasoningControls,
} from './index'

const base = { model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true }

function controls(input: Parameters<typeof resolveReasoningControls>[0]): ReasoningControls {
  const resolved = resolveReasoningControls(input)
  if (!resolved) throw new Error(`no controls for ${input.modelId}`)
  return resolved
}

describe('思考控件解析', () => {
  test('已验证 profile 优先：DeepSeek V4 Pro（Anthropic 协议）', () => {
    const c = controls({ provider: 'deepseek', modelId: 'deepseek-v4-pro' })
    expect(c.source).toBe('profile')
    expect(c.dialect).toBe('anthropic-deepseek')
    expect(c.levels).toEqual(['off', 'low', 'high', 'xhigh', 'max'])
  })

  test('OpenAI gpt-5 走 reasoning_effort profile', () => {
    const c = controls({ provider: 'openai', modelId: 'gpt-5.2' })
    expect(c).toMatchObject({ source: 'profile', dialect: 'openai-chat', kind: 'effort' })
    expect(c.levels).toEqual(['off', 'low', 'medium', 'high', 'xhigh'])
  })

  test('OpenAI Responses 渠道用 reasoning.effort', () => {
    expect(controls({ provider: 'openai-responses', modelId: 'gpt-5.6' }).dialect).toBe('openai-responses')
  })

  test('Gemini 3 官方渠道：只显示官方档位，总是思考', () => {
    const c = controls({ provider: 'google', modelId: 'gemini-3.1-pro' })
    expect(c).toMatchObject({ dialect: 'gemini-level', alwaysOn: true })
    expect(c.levels).toEqual(['low', 'medium', 'high'])
  })

  test('Gemini 2.5 Flash 官方渠道：预算，可关闭', () => {
    const c = controls({ provider: 'google', modelId: 'gemini-2.5-flash' })
    expect(c).toMatchObject({ kind: 'budget', dialect: 'gemini-budget', alwaysOn: false })
  })

  test.each([
    ['custom', 'deepseek-v4-flash', 'deepseek', 'effort'],
    ['custom', 'deepseek-chat', 'deepseek', 'toggle'],
    ['custom', 'qwen3-235b-a22b', 'qwen', 'budget'],
    ['custom', 'Qwen/Qwen3-32B', 'qwen', 'budget'],
    ['custom', 'qwen-plus-latest', 'qwen', 'budget'],
    ['custom', 'glm-4.6', 'zai', 'toggle'],
    ['custom', 'kimi-k2.5', 'zai', 'toggle'],
    ['custom', 'doubao-seed-1-6-250615', 'zai', 'toggle'],
    ['custom', 'claude-sonnet-4-5', 'openai-chat', 'effort'],
    ['custom', 'anthropic/claude-opus-4-6', 'openai-chat', 'effort'],
    ['custom', 'gemini-2.5-flash', 'openai-chat', 'effort'],
    ['custom', 'grok-3-mini', 'openai-chat', 'effort'],
    ['openai', 'qwen3-8b', 'qwen', 'budget'],
    ['anthropic-compatible', 'claude-sonnet-4-5-20250929', 'anthropic-budget', 'budget'],
    ['anthropic-compatible', 'claude-opus-4-6', 'anthropic-adaptive', 'effort'],
  ] as const)('自定义渠道 %s / %s → %s %s', (provider, modelId, dialect, kind) => {
    const c = controls({ provider, modelId })
    expect(c.dialect).toBe(dialect)
    expect(c.kind).toBe(kind)
    expect(c.source).toBe('model-id')
  })

  test.each(['deepseek-reasoner', 'qwq-32b', 'kimi-k2-thinking', 'DeepSeek-R1', 'grok-4', 'qwen3-235b-a22b-thinking-2507', 'minimax-m2'])(
    '纯思考模型 %s：总是思考、无开关',
    (modelId) => {
      const c = controls({ provider: 'custom', modelId })
      expect(c.alwaysOn).toBe(true)
      expect(c.levels).not.toContain('off')
    },
  )

  test.each(['gpt-4o', 'qwen3-coder-plus', 'qwen2.5-72b-instruct', 'llama-3.1-70b', 'glm-4-plus', 'kimi-k2-0905-preview'])(
    '无思考能力 %s：不显示深度',
    (modelId) => {
      expect(resolveReasoningControls({ provider: 'custom', modelId })).toBeUndefined()
    },
  )

  test('手动声明覆盖自动识别', () => {
    const c = controls({
      provider: 'custom',
      modelId: 'gpt-4o',
      declaration: { mode: 'effort', levels: ['off', 'low', 'high'], dialect: 'openrouter' },
    })
    expect(c).toMatchObject({ source: 'manual', dialect: 'openrouter', kind: 'effort' })
    expect(c.levels).toEqual(['off', 'low', 'high'])
  })

  test('手动声明 none 会关掉自动识别出的能力', () => {
    const c = controls({ provider: 'custom', modelId: 'qwen3-32b', declaration: { mode: 'none' } })
    expect(c).toMatchObject({ kind: 'none', dialect: 'none', alwaysOn: false })
  })

  test('手动声明 budget 未填方言时沿用识别出的 qwen 方言', () => {
    const c = controls({ provider: 'custom', modelId: 'qwen3-32b', declaration: { mode: 'budget', budgetMin: 512, budgetMax: 8192 } })
    expect(c).toMatchObject({ dialect: 'qwen', budget: { min: 512, max: 8192 } })
  })

  test('auto 声明等同于不声明', () => {
    expect(controls({ provider: 'custom', modelId: 'glm-4.6', declaration: { mode: 'auto' } }).source).toBe('model-id')
  })

  test('不兼容思考参数的官方订阅渠道不显示', () => {
    expect(resolveReasoningControls({ provider: 'kimi-coding', modelId: 'kimi-k2.5' })).toBeUndefined()
  })
})

describe('档位归一化（换模型时就近向下）', () => {
  const c = controls({ provider: 'custom', modelId: 'glm-4.6' })
  test('toggle：任何深度都等于「思考」', () => {
    expect(normalizeThinkingLevelForControls(c, 'max')).toBe('high')
    expect(normalizeThinkingLevelForControls(c, 'off')).toBe('off')
  })
  test('effort：xhigh → high（向下）', () => {
    const effort = controls({ provider: 'custom', modelId: 'claude-sonnet-4-5' })
    expect(normalizeThinkingLevelForControls(effort, 'xhigh')).toBe('high')
    expect(normalizeThinkingLevelForControls(effort, 'minimal')).toBe('low')
  })
  test('总是思考的模型收到 off → 默认档位', () => {
    const gemini = controls({ provider: 'google', modelId: 'gemini-3.1-pro' })
    expect(normalizeThinkingLevelForControls(gemini, 'off')).toBe('high')
  })
  test('profile 沿用其验证过的规则', () => {
    const glm53 = controls({ provider: 'zhipu', modelId: 'glm-5.3' })
    expect(normalizeThinkingLevelForControls(glm53, 'off')).toBe('low')
  })
  test('按钮短标签', () => {
    expect(formatThinkingLevelLabel(c, 'off')).toBe('不思考')
    expect(formatThinkingLevelLabel(c, 'high')).toBe('思考')
    expect(formatThinkingLevelLabel(controls({ provider: 'openai', modelId: 'gpt-5.2' }), 'xhigh')).toBe('极高')
    expect(formatThinkingLevelLabel(controls({ provider: 'custom', modelId: 'deepseek-reasoner' }), undefined)).toBe('思考')
  })
  test('预算档位落在区间内且单调递增', () => {
    const budget = { budget: { min: 1024, max: 38912 }, levels: [] }
    const values = (['low', 'medium', 'high', 'max'] as const).map((level) => thinkingBudgetForLevel(budget, level)!)
    expect(values).toEqual([...values].sort((a, b) => a - b))
    expect(values[0]).toBeGreaterThanOrEqual(1024)
    expect(values[3]).toBe(38912)
  })
})

describe('请求体序列化（逐方言、逐档位核对）', () => {
  test('OpenAI Chat Completions：reasoning_effort', () => {
    const c = controls({ provider: 'openai', modelId: 'gpt-5.2' })
    expect(applyReasoningToPayload(base, c, 'low')).toEqual({ ...base, reasoning_effort: 'low' })
    expect(applyReasoningToPayload(base, c, 'xhigh')).toEqual({ ...base, reasoning_effort: 'xhigh' })
    expect(applyReasoningToPayload({ ...base, reasoning_effort: 'medium' }, c, 'off')).toEqual({ ...base, reasoning_effort: 'none' })
  })

  test('OpenAI Responses：reasoning.effort，保留 summary', () => {
    const c = controls({ provider: 'openai-responses', modelId: 'gpt-5.6' })
    const body = { model: 'gpt-5.6', input: [], reasoning: { summary: 'auto', effort: 'medium', mode: 'x' } }
    expect(applyReasoningToPayload(body, c, 'max')).toEqual({ model: 'gpt-5.6', input: [], reasoning: { summary: 'auto', effort: 'max' } })
    expect(applyReasoningToPayload(body, c, 'off')).toEqual({ model: 'gpt-5.6', input: [], reasoning: { summary: 'auto', effort: 'none' } })
  })

  test('Anthropic 预算：budget_tokens 小于 max_tokens，去掉 temperature', () => {
    const c = controls({ provider: 'anthropic', modelId: 'claude-sonnet-4-5' })
    const body = { model: 'claude-sonnet-4-5', max_tokens: 8192, temperature: 0.7, messages: [] }
    const out = applyReasoningToPayload(body, c, 'high') as Record<string, unknown>
    const budget = thinkingBudgetForLevel(c, 'high')!
    expect(out.thinking).toEqual({ type: 'enabled', budget_tokens: budget })
    expect(out.max_tokens as number).toBeGreaterThan(budget)
    expect(out.temperature).toBeUndefined()
    expect(applyReasoningToPayload(body, c, 'off')).toEqual({ ...body, thinking: { type: 'disabled' } })
  })

  test('Anthropic adaptive：thinking adaptive + output_config.effort', () => {
    const c = controls({ provider: 'anthropic', modelId: 'claude-opus-4-6' })
    expect(c.dialect).toBe('anthropic-adaptive')
    const out = applyReasoningToPayload({ model: 'claude-opus-4-6', max_tokens: 32000, messages: [] }, c, 'low')
    expect(out).toEqual({ model: 'claude-opus-4-6', max_tokens: 32000, messages: [], thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'low' } })
  })

  test('DeepSeek V4（Anthropic 兼容）：Pro 的 low 映射为 high', () => {
    const c = controls({ provider: 'deepseek', modelId: 'deepseek-v4-pro' })
    const body = { model: 'deepseek-v4-pro', max_tokens: 32000, messages: [], thinking: { type: 'enabled', budget_tokens: 1024 } }
    expect(applyReasoningToPayload(body, c, 'low')).toEqual({ model: 'deepseek-v4-pro', max_tokens: 32000, messages: [], thinking: { type: 'enabled' }, output_config: { effort: 'high' } })
    expect(applyReasoningToPayload(body, c, 'off')).toEqual({ model: 'deepseek-v4-pro', max_tokens: 32000, messages: [], thinking: { type: 'disabled' } })
  })

  test('Gemini thinkingLevel / thinkingBudget', () => {
    const g3 = controls({ provider: 'google', modelId: 'gemini-3.1-pro' })
    expect(applyReasoningToPayload({ contents: [], generationConfig: { maxOutputTokens: 100 } }, g3, 'low'))
      .toEqual({ contents: [], generationConfig: { maxOutputTokens: 100, thinkingConfig: { includeThoughts: true, thinkingLevel: 'LOW' } } })
    const g25 = controls({ provider: 'google', modelId: 'gemini-2.5-flash' })
    expect(applyReasoningToPayload({ contents: [] }, g25, 'off')).toEqual({ contents: [], generationConfig: { thinkingConfig: { thinkingBudget: 0 } } })
    expect(applyReasoningToPayload({ contents: [] }, g25, 'max')).toEqual({ contents: [], generationConfig: { thinkingConfig: { includeThoughts: true, thinkingBudget: 24576 } } })
  })

  test('DeepSeek（OpenAI 兼容）：thinking.type + reasoning_effort', () => {
    const v4 = controls({ provider: 'custom', modelId: 'deepseek-v4-flash' })
    expect(applyReasoningToPayload({ ...base, reasoning_effort: 'high' }, v4, 'max')).toEqual({ ...base, thinking: { type: 'enabled' }, reasoning_effort: 'max' })
    expect(applyReasoningToPayload(base, v4, 'off')).toEqual({ ...base, thinking: { type: 'disabled' } })
    const chat = controls({ provider: 'custom', modelId: 'deepseek-chat' })
    expect(applyReasoningToPayload(base, chat, 'high')).toEqual({ ...base, thinking: { type: 'enabled' } })
  })

  test('Qwen：enable_thinking + thinking_budget', () => {
    const c = controls({ provider: 'qwen', modelId: 'qwen3-235b-a22b' })
    expect(applyReasoningToPayload(base, c, 'medium')).toEqual({ ...base, enable_thinking: true, thinking_budget: thinkingBudgetForLevel(c, 'medium') })
    expect(applyReasoningToPayload({ ...base, reasoning_effort: 'high' }, c, 'off')).toEqual({ ...base, enable_thinking: false })
  })

  test('GLM / Kimi / 豆包：thinking.type', () => {
    for (const modelId of ['glm-4.6', 'kimi-k2.5', 'doubao-seed-1-6-250615']) {
      const c = controls({ provider: 'custom', modelId })
      expect(applyReasoningToPayload(base, c, 'high')).toEqual({ ...base, thinking: { type: 'enabled' } })
      expect(applyReasoningToPayload({ ...base, reasoning_effort: 'low' }, c, 'off')).toEqual({ ...base, thinking: { type: 'disabled' } })
    }
  })

  test('GLM-5.3 profile（zai effort）：始终思考 + reasoning_effort', () => {
    const c = controls({ provider: 'zhipu', modelId: 'glm-5.3' })
    expect(applyReasoningToPayload(base, c, 'high')).toEqual({ ...base, thinking: { type: 'enabled' }, reasoning_effort: 'high' })
  })

  test('中转渠道上的 Claude：reasoning_effort', () => {
    const c = controls({ provider: 'custom', modelId: 'claude-sonnet-4-5' })
    expect(applyReasoningToPayload(base, c, 'medium')).toEqual({ ...base, reasoning_effort: 'medium' })
    expect(applyReasoningToPayload(base, c, 'off')).toEqual(base)
  })

  test('手动声明：OpenRouter 方言', () => {
    const c = controls({ provider: 'custom', modelId: 'my-model', declaration: { mode: 'effort', levels: ['off', 'low', 'high'], dialect: 'openrouter' } })
    expect(applyReasoningToPayload(base, c, 'low')).toEqual({ ...base, reasoning: { effort: 'low' } })
    expect(applyReasoningToPayload(base, c, 'off')).toEqual({ ...base, reasoning: { enabled: false } })
  })

  test('手动声明：自建 vLLM Qwen 的预算区间', () => {
    const c = controls({ provider: 'custom', modelId: 'my-qwen', declaration: { mode: 'budget', dialect: 'qwen', budgetMin: 512, budgetMax: 4096 } })
    expect(applyReasoningToPayload(base, c, 'max')).toEqual({ ...base, enable_thinking: true, thinking_budget: 4096 })
  })

  test('手动声明：开关 + zai', () => {
    const c = controls({ provider: 'custom', modelId: 'some-glm', declaration: { mode: 'toggle', dialect: 'zai' } })
    expect(applyReasoningToPayload(base, c, 'high')).toEqual({ ...base, thinking: { type: 'enabled' } })
  })

  test('手动声明 none：清除上游自动添加的思考字段', () => {
    const c = controls({ provider: 'custom', modelId: 'gpt-5.2', declaration: { mode: 'none' } })
    expect(applyReasoningToPayload({ ...base, reasoning_effort: 'high', chat_template_kwargs: { enable_thinking: true, foo: 1 } }, c, 'high'))
      .toEqual({ ...base, chat_template_kwargs: { foo: 1 } })
  })

  test('纯思考模型不改写请求', () => {
    const c = controls({ provider: 'custom', modelId: 'deepseek-reasoner' })
    expect(applyReasoningToPayload(base, c, 'high')).toEqual(base)
  })

  test('不修改入参', () => {
    const c = controls({ provider: 'custom', modelId: 'glm-4.6' })
    const input = { ...base }
    applyReasoningToPayload(input, c, 'high')
    expect(input).toEqual(base)
  })
})

describe('detectReasoningControlsFromModelId', () => {
  test('剥离 vendor 前缀和 :free 后缀', () => {
    expect(detectReasoningControlsFromModelId('deepseek/deepseek-r1:free', 'openai-completions')?.alwaysOn).toBe(true)
  })
})
