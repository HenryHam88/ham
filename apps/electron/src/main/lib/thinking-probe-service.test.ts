import { describe, expect, mock, test } from 'bun:test'

// 只测纯函数与不发请求的分支：隔离掉依赖 Electron 的渠道/代理模块
mock.module('./channel-manager', () => ({ getChannelById: () => undefined, resolveChannelRuntimeApiKey: async () => '' }))
mock.module('./proxy-fetch', () => ({ getFetchFn: () => fetch }))
mock.module('./proxy-settings-service', () => ({ getEffectiveProxyUrl: async () => undefined }))

const { looksLikeThinkingRejection, pickThinkingFields, probeThinking } = await import('./thinking-probe-service')

describe('pickThinkingFields', () => {
  test('只保留思考相关字段', () => {
    const body = {
      model: 'x', messages: [], stream: true,
      thinking: { type: 'enabled', budget_tokens: 4096 }, max_tokens: 8192,
      reasoning_effort: 'high', enable_thinking: true, thinking_budget: 1024,
      output_config: { effort: 'low' }, reasoning: { effort: 'medium' },
    }
    expect(pickThinkingFields(body)).toEqual({
      thinking: { type: 'enabled', budget_tokens: 4096 }, output_config: { effort: 'low' },
      reasoning_effort: 'high', reasoning: { effort: 'medium' }, enable_thinking: true,
      thinking_budget: 1024, max_tokens: 8192,
    })
  })
  test('Gemini thinkingConfig 展开成路径键', () => {
    expect(pickThinkingFields({ contents: [], generationConfig: { temperature: 1, thinkingConfig: { thinkingLevel: 'high' } } }))
      .toEqual({ 'generationConfig.thinkingConfig': { thinkingLevel: 'high' } })
  })
  test('无思考字段时为空', () => {
    expect(pickThinkingFields({ model: 'x', messages: [] })).toEqual({})
  })
})

describe('looksLikeThinkingRejection', () => {
  test.each([
    'Unrecognized request argument supplied: reasoning_effort',
    'thinking is not supported for this model',
    'Extra inputs are not permitted: enable_thinking',
    'Invalid value for output_config.effort',
    'budget_tokens must be less than max_tokens',
    'Unknown parameter: thinkingConfig',
  ])('识别为思考参数被拒：%s', (msg) => {
    expect(looksLikeThinkingRejection(msg)).toBe(true)
  })
  test.each([
    'Invalid API key provided',
    'Rate limit exceeded, please retry later',
    'The model `foo` does not exist',
    'Insufficient balance',
  ])('与思考无关：%s', (msg) => {
    expect(looksLikeThinkingRejection(msg)).toBe(false)
  })
})

describe('probeThinking 不发请求的分支', () => {
  test('订阅登录渠道 → unavailable', async () => {
    const r = await probeThinking({ provider: 'openai-codex', baseUrl: 'https://example.invalid', apiKey: 'k', modelId: 'gpt-5.5', level: 'high' })
    expect(r.status).toBe('unavailable')
    expect(r.sentFields).toEqual({})
  })
  test('识别为不支持思考的模型 → unavailable', async () => {
    const r = await probeThinking({ provider: 'custom', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', modelId: 'plain-chat-model', level: 'high', config: { mode: 'none' } })
    expect(r.status).toBe('unavailable')
    expect(r.reason).toContain('不支持思考')
  })
})
