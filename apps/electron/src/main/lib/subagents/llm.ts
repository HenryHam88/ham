/**
 * 子代理的模型调用：复用 @proma/core 的供应商适配器（与 Chat 相同的工具调用协议），外加
 *  - 渠道级自适应并发闸门：每次请求前等待限流冷却；观察到 429 立即通知 AIMD；
 *  - 用量统计：旁路解析 SSE 中的 usage（Anthropic message_start / message_delta，
 *    OpenAI 末尾 usage 块，Google usageMetadata），拿不到时按字符数估算；
 *  - OpenAI 兼容请求自动加 stream_options.include_usage。
 *
 * 通过 LlmCaller 接口注入，测试可替换为本地 mock 服务或纯函数。
 */
import {
  getAdapter, streamSSE,
  type ContinuationMessage, type ThinkingBlock, type ToolCall, type ToolDefinition,
} from '@proma/core'
import type { ProviderType } from '@proma/shared'
import { parseRetryAfter, RateLimitedError } from './retry'

export interface LlmTarget {
  channelId: string
  channelName: string
  provider: ProviderType
  baseUrl: string
  apiKey: string
  modelId: string
}

export interface LlmUsage { input: number; output: number; cached: number; estimated: boolean }

export interface LlmTurnInput {
  system: string
  userMessage: string
  tools?: ToolDefinition[]
  serverTools?: Array<Record<string, unknown>>
  continuation?: ContinuationMessage[]
  signal?: AbortSignal
  /** 收到任何流式数据（看门狗心跳） */
  onActivity?: () => void
}

export interface LlmTurnOutput {
  content: string
  reasoning: string
  thinkingBlocks: ThinkingBlock[]
  toolCalls: ToolCall[]
  stopReason?: string
  serverBlocks: Array<Record<string, unknown>>
  usage: LlmUsage
}

export type LlmCaller = (target: LlmTarget, input: LlmTurnInput) => Promise<LlmTurnOutput>

/** 渠道闸门：由运行管理器提供（AIMD 冷却 + 429 回报） */
export interface LlmGate {
  waitCooldown(channelId: string, signal?: AbortSignal): Promise<void>
  onRateLimit(channelId: string, retryAfterMs?: number): void
  onSuccess(channelId: string): void
}

/** 从一行 SSE JSON 中累积 usage（各家字段不同，取最大值避免重复累加） */
export function accumulateUsage(acc: { input: number; output: number; cached: number; seen: boolean }, json: unknown): void {
  if (!json || typeof json !== 'object') return
  const o = json as Record<string, unknown>
  const pick = (u: unknown): void => {
    if (!u || typeof u !== 'object') return
    const x = u as Record<string, unknown>
    const n = (k: string): number => (typeof x[k] === 'number' ? x[k] as number : 0)
    const cachedDetail = (x.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens
    const input = n('input_tokens') + n('cache_read_input_tokens') + n('cache_creation_input_tokens') || n('prompt_tokens') || n('promptTokenCount')
    const output = n('output_tokens') || n('completion_tokens') || n('candidatesTokenCount')
    const cached = n('cache_read_input_tokens') || n('prompt_cache_hit_tokens') || (typeof cachedDetail === 'number' ? cachedDetail : 0) || n('cachedContentTokenCount')
    if (input || output || cached) acc.seen = true
    acc.input = Math.max(acc.input, input)
    acc.output = Math.max(acc.output, output)
    acc.cached = Math.max(acc.cached, cached)
  }
  pick(o.usage)
  pick((o.message as Record<string, unknown> | undefined)?.usage)
  pick(o.usageMetadata)
  pick((o.response as Record<string, unknown> | undefined)?.usage)
}

/** 旁路读取响应体中的 SSE 行（不影响 streamSSE 读取） */
function teeUsage(res: Response, acc: { input: number; output: number; cached: number; seen: boolean }, onData: () => void): Response {
  if (!res.body) return res
  const decoder = new TextDecoder()
  let buffer = ''
  const scan = (text: string): void => {
    buffer += text
    let idx: number
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (!line.startsWith('data:') || !line.includes('sage')) continue
      try { accumulateUsage(acc, JSON.parse(line.slice(5).trim())) } catch { /* 非 JSON 行 */ }
    }
  }
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      onData()
      try { scan(decoder.decode(chunk, { stream: true })) } catch { /* 忽略 */ }
      controller.enqueue(chunk)
    },
  })
  return new Response(res.body.pipeThrough(transform), { status: res.status, statusText: res.statusText, headers: res.headers })
}

/** 已知支持 stream_options.include_usage 的 OpenAI 兼容渠道（自定义渠道不加，避免严格端点 400） */
const INCLUDE_USAGE_PROVIDERS = new Set<string>(['openai', 'qwen', 'doubao-api', 'zhipu'])

/** OpenAI 兼容：请求流式 usage */
export function withIncludeUsage(body: string, provider: string): string {
  if (!INCLUDE_USAGE_PROVIDERS.has(provider)) return body
  try {
    const o = JSON.parse(body) as Record<string, unknown>
    if (o.stream === true && Array.isArray(o.messages) && !o.stream_options) o.stream_options = { include_usage: true }
    return JSON.stringify(o)
  } catch {
    return body
  }
}

export function estimateTokens(text: string): number {
  // 中文约 1 字 ≈ 1 token，英文约 4 字符 ≈ 1 token；取折中
  let cjk = 0
  for (const ch of text) if (ch.charCodeAt(0) > 0x2e80) cjk++
  return Math.ceil(cjk + (text.length - cjk) / 4)
}

export interface CoreLlmCallerOptions {
  gate?: LlmGate
  fetchFn?: () => Promise<typeof globalThis.fetch>
  /** 首字节超时 */
  timeoutMs?: number
}

export function createCoreLlmCaller(opts: CoreLlmCallerOptions = {}): LlmCaller {
  return async (target, input) => {
    const adapter = getAdapter(target.provider)
    const request = adapter.buildStreamRequest({
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      modelId: target.modelId,
      history: [],
      userMessage: input.userMessage,
      systemMessage: input.system,
      readImageAttachments: () => [],
      tools: input.tools && input.tools.length > 0 ? input.tools : undefined,
      serverTools: input.serverTools,
      continuationMessages: input.continuation && input.continuation.length > 0 ? input.continuation : undefined,
    })
    request.body = withIncludeUsage(request.body, target.provider)
    const acc = { input: 0, output: 0, cached: 0, seen: false }
    const baseFetch = opts.fetchFn ? await opts.fetchFn() : fetch
    const gate = opts.gate
    let rateLimitedOnce: RateLimitedError | undefined
    // 429 不走 streamSSE 内部的固定重试（无抖动、不看 Retry-After）：立刻中止，交给运行器按渠道 AIMD + 退避重试
    const inner = new AbortController()
    const onOuterAbort = (): void => inner.abort(input.signal?.reason)
    if (input.signal?.aborted) inner.abort(input.signal.reason)
    else input.signal?.addEventListener('abort', onOuterAbort, { once: true })
    const fetchFn = (async (url: RequestInfo | URL, init?: RequestInit) => {
      await gate?.waitCooldown(target.channelId, input.signal)
      const res = await baseFetch(url, init)
      if (res.status === 429) {
        const retryAfterMs = parseRetryAfter(res.headers.get('retry-after'))
        gate?.onRateLimit(target.channelId, retryAfterMs)
        rateLimitedOnce = new RateLimitedError(`${target.channelName} 限流（HTTP 429）`, retryAfterMs)
        await res.text().catch(() => '')
        inner.abort(rateLimitedOnce)
        throw rateLimitedOnce
      }
      return res.ok ? teeUsage(res, acc, () => input.onActivity?.()) : res
    }) as typeof globalThis.fetch

    let out
    try {
      out = await streamSSE({
        request,
        adapter,
        signal: inner.signal,
        fetchFn,
        timeoutMs: opts.timeoutMs ?? 60_000,
        onEvent: () => input.onActivity?.(),
      })
    } catch (error) {
      if (rateLimitedOnce && !input.signal?.aborted) throw rateLimitedOnce
      throw error
    } finally {
      input.signal?.removeEventListener('abort', onOuterAbort)
    }
    gate?.onSuccess(target.channelId)
    const usage: LlmUsage = acc.seen
      ? { input: acc.input, output: acc.output, cached: acc.cached, estimated: false }
      : {
          input: estimateTokens(input.system + input.userMessage + JSON.stringify(input.continuation ?? [])),
          output: estimateTokens(out.content + out.reasoning + JSON.stringify(out.toolCalls)),
          cached: 0,
          estimated: true,
        }
    return {
      content: out.content,
      reasoning: out.reasoning,
      thinkingBlocks: out.thinkingBlocks,
      toolCalls: out.toolCalls,
      stopReason: out.stopReason,
      serverBlocks: out.serverBlocks,
      usage,
    }
  }
}
