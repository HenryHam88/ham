import { describe, expect, test } from 'bun:test'
import type { ProviderType } from '../types/channel'
import {
  applyThinkingToBody,
  detectBuiltinThinkingControl,
  manualThinkingEncoding,
  resolveThinkingControl,
  type ModelThinkingConfig,
} from './thinking-control'

const body = { model: 'm', messages: [], max_tokens: 4096 }
const ctl = (provider: ProviderType, modelId: string, config?: ModelThinkingConfig) => resolveThinkingControl({ provider, modelId, config })

describe('自定义 / OpenAI 兼容 / 中转渠道：按模型家族识别', () => {
  const openaiCompatible: ProviderType[] = ['custom', 'openai']
  test.each(openaiCompatible)('%s：qwen3 → enable_thinking + thinking_budget', (provider) => {
    const c = ctl(provider, 'qwen3-235b-a22b')
    expect(c.kind).toBe('levels')
    expect(c.encoding).toBe('qwen-thinking')
    expect(c.canDisable).toBe(true)
    expect(applyThinkingToBody(body, c, { level: 'low' })).toMatchObject({ enable_thinking: true, thinking_budget: expect.any(Number) })
    expect(applyThinkingToBody(body, c, { level: 'off' })).toMatchObject({ enable_thinking: false })
  })
  test('网关前缀 Qwen/Qwen3-32B 也识别', () => {
    expect(ctl('custom', 'Qwen/Qwen3-32B').encoding).toBe('qwen-thinking')
  })
  test('qwen3 thinking 专用版 → 总是思考；instruct → 不支持', () => {
    expect(ctl('custom', 'qwen3-235b-a22b-thinking-2507').kind).toBe('always')
    expect(ctl('custom', 'qwen3-235b-a22b-instruct-2507').kind).toBe('none')
  })
  test.each(['glm-4.5', 'glm-4.6', 'glm-4.7', 'zai-org/GLM-4.6', 'kimi-k2.5', 'deepseek-v3.1', 'deepseek-v3.2-exp'])('%s → thinking.type 开关', (model) => {
    const c = ctl('custom', model)
    expect(c.kind).toBe('toggle')
    expect(c.encoding).toBe('zai-thinking')
    expect(applyThinkingToBody(body, c, { level: 'high' })).toMatchObject({ thinking: { type: 'enabled' } })
    expect(applyThinkingToBody(body, c, { level: 'off' })).toMatchObject({ thinking: { type: 'disabled' } })
  })
  test('glm-5.3 / deepseek-v4 / gpt-5 走已验证的 profile（effort）', () => {
    expect(ctl('custom', 'glm-5.3').source).toBe('profile')
    const ds = ctl('custom', 'deepseek-v4-pro')
    expect(ds.kind).toBe('levels')
    expect(applyThinkingToBody(body, ds, { level: 'high' })).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: expect.any(String) })
    expect(applyThinkingToBody(body, ds, { level: 'off' })).toMatchObject({ thinking: { type: 'disabled' } })
    expect(ctl('deepseek', 'deepseek-v4-pro').source).toBe('profile')
    const gpt = ctl('custom', 'gpt-5.5')
    expect(gpt.source).toBe('profile')
    expect(gpt.encoding).toBe('openai-reasoning-effort')
    expect(ctl('custom', 'openai/gpt-5.5').encoding).toBe('openai-reasoning-effort')
  })
  test('o3 / gpt-oss / grok-3-mini → reasoning_effort', () => {
    expect(ctl('custom', 'o3-mini').encoding).toBe('openai-reasoning-effort')
    const oss = ctl('custom', 'gpt-oss-120b')
    expect(oss.levels).toEqual(['low', 'medium', 'high'])
    expect(applyThinkingToBody(body, oss, { level: 'high' })).toMatchObject({ reasoning_effort: 'high' })
    expect(ctl('custom', 'grok-3-mini').levels).toEqual(['low', 'high'])
  })
  test('豆包 seed → thinking.type + reasoning_effort', () => {
    const c = ctl('custom', 'doubao-seed-1-6-250615')
    expect(c.encoding).toBe('doubao-thinking')
    expect(applyThinkingToBody(body, c, { level: 'low' })).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'low' })
  })
  test('claude / gemini 经 OpenAI 协议中转 → reasoning_effort', () => {
    const claude = ctl('custom', 'anthropic/claude-sonnet-4-5')
    expect(claude.encoding).toBe('openai-reasoning-effort')
    expect(claude.levels).toEqual(['off', 'low', 'medium', 'high'])
    expect(applyThinkingToBody(body, claude, { level: 'medium' })).toMatchObject({ reasoning_effort: 'medium' })
    const flash = ctl('custom', 'gemini-2.5-flash')
    expect(applyThinkingToBody(body, flash, { level: 'off' })).toMatchObject({ reasoning_effort: 'none' })
    expect(ctl('custom', 'gemini-2.5-pro').canDisable).toBe(false)
  })
  test('总是思考：kimi-k2-thinking / deepseek-r1 / minimax-m2 / grok-4', () => {
    for (const m of ['kimi-k2-thinking', 'deepseek-r1', 'deepseek-reasoner', 'MiniMax-M2', 'grok-4']) expect(ctl('custom', m).kind).toBe('always')
  })
  test('不认识的自建模型 → 不显示（等用户手动声明）', () => {
    expect(ctl('custom', 'my-vllm').kind).toBe('none')
    expect(ctl('custom', 'deepseek-chat').kind).toBe('none')
  })
  test('Anthropic 兼容中转：claude 原生；qwen3 / glm → thinking.budget_tokens', () => {
    expect(ctl('anthropic-compatible', 'claude-opus-4-6').encoding).toBe('anthropic-adaptive')
    expect(ctl('anthropic-compatible', 'qwen3-235b-a22b').encoding).toBe('anthropic-budget')
    const glm = ctl('anthropic-compatible', 'glm-4.6')
    expect(glm.kind).toBe('toggle')
    expect(applyThinkingToBody(body, glm, { level: 'high' })).toMatchObject({ thinking: { type: 'enabled', budget_tokens: 16384 } })
  })
  test('不接受思考字段的渠道仍不猜（kimi-coding 上的 glm-4.6）', () => {
    expect(detectBuiltinThinkingControl('kimi-coding', 'glm-4.6').kind).toBe('none')
  })
  test('订阅渠道不按家族猜（github-copilot 上的 claude）', () => {
    expect(detectBuiltinThinkingControl('github-copilot', 'claude-sonnet-4-5').kind).toBe('none')
  })
  test('手动声明仍然优先：my-vllm 声明档位 / qwen3 声明为不支持', () => {
    expect(ctl('custom', 'my-vllm', { mode: 'levels', levels: ['off', 'low', 'high'] }).kind).toBe('levels')
    expect(ctl('custom', 'qwen3-235b-a22b', { mode: 'none' }).kind).toBe('none')
  })
  test('custom 渠道手动声明档位：方言按家族推断（qwen → enable_thinking）', () => {
    const c = ctl('custom', 'qwen3-32b', { mode: 'levels', levels: ['off', 'low', 'high'] })
    expect(c.encoding).toBe('qwen-thinking')
    const b = ctl('custom', 'qwen3-32b', { mode: 'budget', budgetMax: 8192, defaultBudget: 2048 })
    expect(applyThinkingToBody(body, b, { level: 'high', budgetTokens: 4096 })).toMatchObject({ enable_thinking: true, thinking_budget: 4096 })
    expect(ctl('custom', 'glm-4.6', { mode: 'toggle' }).encoding).toBe('zai-thinking')
  })
})

describe('ModelThinkingConfig.encoding（手动请求格式）', () => {
  test('manualThinkingEncoding 忽略 pi / none / 未知值', () => {
    expect(manualThinkingEncoding({ mode: 'auto', encoding: 'pi' })).toBeUndefined()
    expect(manualThinkingEncoding({ mode: 'auto', encoding: 'none' })).toBeUndefined()
    expect(manualThinkingEncoding({ mode: 'auto', encoding: 'bogus' as never })).toBeUndefined()
    expect(manualThinkingEncoding({ mode: 'auto', encoding: 'zai-thinking' })).toBe('zai-thinking')
  })
  test('手动档位 + 编码：覆盖按渠道推断的编码', () => {
    const c = ctl('custom', 'my-vllm', { mode: 'levels', levels: ['off', 'low', 'medium', 'high'], encoding: 'qwen-thinking' })
    expect(c.encoding).toBe('qwen-thinking')
    expect(applyThinkingToBody(body, c, { level: 'medium' })).toMatchObject({ enable_thinking: true, thinking_budget: expect.any(Number) })
  })
  test('手动开关 + 编码 zai-thinking', () => {
    const c = ctl('custom', 'my-vllm', { mode: 'toggle', encoding: 'zai-thinking' })
    expect(applyThinkingToBody(body, c, { level: 'high' })).toMatchObject({ thinking: { type: 'enabled' } })
    expect(applyThinkingToBody(body, c, { level: 'off' })).toMatchObject({ thinking: { type: 'disabled' } })
  })
  test('手动预算 + 编码 anthropic-budget（OpenAI 协议渠道也照写）', () => {
    const c = ctl('custom', 'my-vllm', { mode: 'budget', budgetMax: 20000, defaultBudget: 6000, encoding: 'anthropic-budget' })
    expect(c.encoding).toBe('anthropic-budget')
    expect(applyThinkingToBody(body, c, { level: 'high', budgetTokens: 8192 })).toMatchObject({ thinking: { type: 'enabled', budget_tokens: 8192 } })
  })
  test('自动识别 + 编码：档位不变，只换方言，改由 Proma 编码', () => {
    const auto = ctl('custom', 'qwen3-235b-a22b')
    const c = ctl('custom', 'qwen3-235b-a22b', { mode: 'auto', encoding: 'generic-thinking' })
    expect(c.levels).toEqual(auto.levels)
    expect(c.encoding).toBe('generic-thinking')
    expect(c.source).toBe('custom')
    expect(applyThinkingToBody(body, c, { level: 'high' })).toMatchObject({ enable_thinking: true })
    expect(applyThinkingToBody(body, c, { level: 'high' })).not.toHaveProperty('thinking_budget')
  })
  test('自动识别为不支持时，单给编码不会凭空出现控件', () => {
    expect(ctl('custom', 'my-vllm', { mode: 'auto', encoding: 'qwen-thinking' }).kind).toBe('none')
  })
  test('手动 gemini-level 只保留 Gemini 支持的档位', () => {
    const c = ctl('custom', 'qwen3-32b', { mode: 'auto', encoding: 'gemini-level' })
    expect(c.levels.every((l) => ['minimal', 'low', 'medium', 'high'].includes(l))).toBe(true)
  })
})

describe('Agent：Pi catalog 认识但方言不同的模型（通用端点）', () => {
  const pi = { levels: ['off', 'low', 'medium', 'high'] as const, defaultLevel: 'medium' as const }
  test('custom 上的 qwen3：Proma 编码 enable_thinking，而不是交给 Pi 写 reasoning_effort', () => {
    const c = resolveThinkingControl({ provider: 'custom', modelId: 'qwen3-235b-a22b', piCapability: { source: 'pi-catalog', levels: [...pi.levels], defaultLevel: pi.defaultLevel } })
    expect(c.encoding).toBe('qwen-thinking')
    expect(c.source).toBe('builtin')
  })
  test('custom 上的 o3：effort 方言 Pi 本来就会，仍交给 Pi', () => {
    const c = resolveThinkingControl({ provider: 'custom', modelId: 'o3-mini', piCapability: { source: 'pi-catalog', levels: ['low', 'medium', 'high'], defaultLevel: 'medium' } })
    expect(c.encoding).toBe('pi')
  })
  test('custom 上的 kimi-k2-thinking：catalog 给了档位也显示「总是思考」', () => {
    const c = resolveThinkingControl({ provider: 'custom', modelId: 'kimi-k2-thinking', piCapability: { source: 'pi-catalog', levels: ['off', 'low', 'high'], defaultLevel: 'high' } })
    expect(c.kind).toBe('always')
  })
  test('原生渠道（qwen）保持 Pi 编码', () => {
    const c = resolveThinkingControl({ provider: 'qwen', modelId: 'qwen3-235b-a22b', piCapability: { source: 'pi-catalog', levels: [...pi.levels], defaultLevel: pi.defaultLevel } })
    expect(c.encoding).toBe('pi')
  })
})

