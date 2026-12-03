/**
 * 重试与退避（纯逻辑）：指数退避 + 抖动，尊重 Retry-After；区分可重试错误。
 */

export class RateLimitedError extends Error {
  constructor(message: string, readonly retryAfterMs?: number) {
    super(message)
    this.name = 'RateLimitedError'
  }
}

export interface BackoffOptions {
  baseMs?: number
  maxMs?: number
  /** 抖动比例（0.5 = ±50%，"equal jitter" 的一半区间） */
  jitter?: number
  random?: () => number
}

/** 第 attempt 次（从 1 开始）重试前的等待时间 */
export function backoffDelay(attempt: number, opts: BackoffOptions = {}, retryAfterMs?: number): number {
  const base = opts.baseMs ?? 1000
  const max = opts.maxMs ?? 30_000
  const jitter = opts.jitter ?? 0.5
  const rand = opts.random ?? Math.random
  const exp = Math.min(max, base * Math.pow(2, Math.max(0, attempt - 1)))
  // 抖动：exp * (1 - jitter/2 .. 1 + jitter/2)，避免几百个子代理同时重试造成惊群
  const withJitter = exp * (1 - jitter / 2 + rand() * jitter)
  const delay = Math.max(retryAfterMs ?? 0, withJitter)
  return Math.round(Math.min(Math.max(max, retryAfterMs ?? 0), delay))
}

/** 解析 Retry-After 头（秒或 HTTP 日期） */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined
  const secs = Number(value)
  if (Number.isFinite(secs)) return Math.max(0, Math.min(120_000, secs * 1000))
  const t = Date.parse(value)
  if (Number.isFinite(t)) return Math.max(0, Math.min(120_000, t - now))
  return undefined
}

export type ErrorClass = 'rate_limit' | 'network' | 'server' | 'abort' | 'fatal'

const NETWORK_RE = /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|UND_ERR|socket hang up|fetch failed|network|terminated|First byte timeout|other side closed|响应体为空/i

/** 把模型请求抛出的错误归类，决定是否重试 */
export function classifyError(error: unknown): ErrorClass {
  if (error instanceof RateLimitedError) return 'rate_limit'
  const e = error as { name?: string; message?: string; status?: number; code?: string }
  if (e?.name === 'AbortError' && !/timeout/i.test(String(e.message))) return 'abort'
  if (e?.name === 'TimeoutError') return 'network'
  const status = typeof e?.status === 'number' ? e.status : Number(/\((\d{3})\)/.exec(String(e?.message ?? ''))?.[1])
  if (status === 429) return 'rate_limit'
  if (status === 408 || status === 425 || (status >= 500 && status < 600)) return 'server'
  if (status >= 400 && status < 500) return 'fatal'
  if (NETWORK_RE.test(String(e?.message ?? '')) || NETWORK_RE.test(String(e?.code ?? ''))) return 'network'
  return 'fatal'
}

export function isRetriable(cls: ErrorClass): boolean {
  return cls === 'rate_limit' || cls === 'network' || cls === 'server'
}

/** 可被 AbortSignal 打断的等待 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return }
    const onAbort = (): void => { clearTimeout(timer); reject(abortError()) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, Math.max(0, ms))
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function abortError(message = 'Aborted'): Error {
  const e = new Error(message)
  e.name = 'AbortError'
  return e
}
