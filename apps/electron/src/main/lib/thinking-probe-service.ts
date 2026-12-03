/**
 * 思考参数检测（模型编辑页「检测」按钮）
 *
 * 用该渠道/模型发一个极小的真实请求（一句 "Reply with OK."），带上所选档位的思考参数，
 * 看服务端是接受还是拒绝，并给出原因。收到首个流事件即中止，尽量少消耗额度。
 */
import { getAdapter, streamSSE } from '@proma/core'
import {
  isThinkingAdjustable,
  normalizeThinkingLevel,
  resolveThinkingControl,
  THINKING_LEVEL_LABELS,
  type ThinkingProbeInput,
  type ThinkingProbeResult,
} from '@proma/shared'
import { getChannelById, resolveChannelRuntimeApiKey } from './channel-manager'
import { getFetchFn } from './proxy-fetch'
import { getEffectiveProxyUrl } from './proxy-settings-service'

const PROBE_TIMEOUT_MS = 25_000
const SUBSCRIPTION_PROVIDERS = new Set(['openai-codex', 'github-copilot', 'xai'])

/** 只保留请求体里与思考相关的字段，便于在界面上展示「发了什么」 */
const THINKING_FIELD_KEYS = ['thinking', 'output_config', 'reasoning_effort', 'reasoning', 'enable_thinking', 'thinking_budget', 'max_tokens'] as const

export function pickThinkingFields(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of THINKING_FIELD_KEYS) if (key in body) out[key] = body[key]
  const gen = body.generationConfig as Record<string, unknown> | undefined
  if (gen && 'thinkingConfig' in gen) out['generationConfig.thinkingConfig'] = gen.thinkingConfig
  return out
}

/** 服务端拒绝信息里是否在说思考参数 */
export function looksLikeThinkingRejection(message: string): boolean {
  return /thinking|reasoning|effort|budget|enable_thinking|output_config|thinkingConfig|thinking_budget|unknown (field|parameter)|unrecognized|not supported|unsupported|extra (inputs|fields)|additional properties/i.test(message)
}

function extractErrorMessage(text: string): string {
  try {
    const json = JSON.parse(text) as { error?: { message?: string } | string; message?: string; msg?: string }
    if (typeof json.error === 'string') return json.error
    return json.error?.message ?? json.message ?? json.msg ?? text
  } catch {
    return text
  }
}

export async function probeThinking(input: ThinkingProbeInput): Promise<ThinkingProbeResult> {
  const started = Date.now()
  const done = (r: Omit<ThinkingProbeResult, 'latencyMs'>): ThinkingProbeResult => ({ ...r, latencyMs: Date.now() - started })

  const saved = input.channelId ? getChannelById(input.channelId) : undefined
  const provider = input.provider ?? saved?.provider
  const baseUrl = input.baseUrl?.trim() || saved?.baseUrl
  if (!provider || !baseUrl) return done({ status: 'error', reason: '缺少渠道信息（供应商或地址）', sentFields: {} })
  if (SUBSCRIPTION_PROVIDERS.has(provider)) {
    return done({ status: 'unavailable', reason: '订阅登录渠道只能在 Agent 实际对话中验证，无法单独检测', sentFields: {} })
  }

  let apiKey = input.apiKey?.trim() ?? ''
  if (!apiKey && input.channelId) {
    try {
      apiKey = await resolveChannelRuntimeApiKey(input.channelId)
    } catch {
      return done({ status: 'error', reason: '读取已保存的 API Key 失败', sentFields: {} })
    }
  }
  if (!apiKey) return done({ status: 'error', reason: '请先填写 API Key', sentFields: {} })

  const config = input.config ?? saved?.models.find((m) => m.id === input.modelId)?.thinking
  const control = resolveThinkingControl({ provider, modelId: input.modelId, config })
  if (control.kind === 'none') {
    return done({ status: 'unavailable', reason: '当前识别为不支持思考，没有可检测的思考参数。如果模型其实支持，请先在上方手动声明。', sentFields: {} })
  }
  const level = isThinkingAdjustable(control)
    ? normalizeThinkingLevel(control, input.level ?? (control.levels.find((l) => l !== 'off') && control.defaultLevel), { explicit: true })
    : undefined

  let adapter
  try {
    adapter = getAdapter(provider)
  } catch (error) {
    return done({ status: 'error', reason: error instanceof Error ? error.message : String(error), sentFields: {} })
  }
  const request = adapter.buildStreamRequest({
    baseUrl,
    apiKey,
    modelId: input.modelId,
    history: [],
    userMessage: 'Reply with OK.',
    readImageAttachments: () => [],
    thinkingControl: control,
    thinkingEnabled: level !== 'off',
    thinkingLevel: level,
    thinkingBudget: input.budgetTokens,
  })
  const sentFields = pickThinkingFields(JSON.parse(request.body) as Record<string, unknown>)
  const levelLabel = level ? THINKING_LEVEL_LABELS[level] : '默认'

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  const fetchFn = getFetchFn(await getEffectiveProxyUrl())
  let firstEvent = false
  let thinkingObserved = false
  try {
    await streamSSE({
      request,
      adapter,
      signal: controller.signal,
      fetchFn,
      onEvent: (event) => {
        firstEvent = true
        if (event.type === 'reasoning') thinkingObserved = true
        // 拿到正文或思考内容就够了：中止，少花额度
        if (event.type === 'reasoning' || event.type === 'chunk') controller.abort()
      },
    })
  } catch (error) {
    const err = error as { status?: number; message?: string; name?: string }
    if (controller.signal.aborted && firstEvent) {
      // 主动中止：已拿到首个事件，说明请求被接受
    } else if (controller.signal.aborted) {
      clearTimeout(timer)
      return done({ status: 'error', reason: `请求超时（${PROBE_TIMEOUT_MS / 1000} 秒无响应）`, sentFields, level })
    } else {
      clearTimeout(timer)
      const status = typeof err.status === 'number' ? err.status : undefined
      const raw = (err.message ?? String(error)).replace(/^[\s\S]*?API 错误 \(\d+\):\s*/, '')
      const detail = extractErrorMessage(raw).slice(0, 400)
      if (status === 401 || status === 403) {
        return done({ status: 'error', httpStatus: status, reason: 'API Key 无效或没有权限（与思考参数无关）', detail, sentFields, level })
      }
      if (status === 404) {
        return done({ status: 'error', httpStatus: status, reason: '地址或模型不存在（与思考参数无关）', detail, sentFields, level })
      }
      if (status === 429) {
        return done({ status: 'error', httpStatus: status, reason: '被限流了，稍后再试', detail, sentFields, level })
      }
      if (status && status >= 400 && status < 500) {
        const aboutThinking = looksLikeThinkingRejection(detail)
        return done({
          status: aboutThinking ? 'rejected' : 'error',
          httpStatus: status,
          reason: aboutThinking ? `服务端拒绝了「${levelLabel}」的思考参数` : '请求被拒绝（未必是思考参数导致，见详情）',
          detail,
          sentFields,
          level,
        })
      }
      if (!status && looksLikeThinkingRejection(detail)) {
        return done({ status: 'rejected', reason: `服务端在流中报错，疑似不接受「${levelLabel}」的思考参数`, detail, sentFields, level })
      }
      return done({ status: 'error', httpStatus: status, reason: status ? `服务端错误（${status}）` : '请求失败', detail, sentFields, level })
    }
  }
  clearTimeout(timer)
  return done({
    status: 'supported',
    thinkingObserved,
    reason: control.kind === 'always'
      ? (thinkingObserved ? '请求成功，返回了思考内容（此模型总是思考）' : '请求成功（此模型总是思考，本次未返回可见的思考内容）')
      : level === 'off'
        ? '请求成功：服务端接受了「关闭思考」'
        : thinkingObserved
          ? `请求成功，服务端接受「${levelLabel}」并返回了思考内容`
          : `请求成功，服务端接受「${levelLabel}」的参数（本次未返回可见的思考内容，部分服务商不回传思考过程）`,
    sentFields,
    level,
  })
}
