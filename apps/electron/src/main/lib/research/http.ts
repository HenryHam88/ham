/**
 * 科研模式的文献接口 HTTP 层（纯逻辑，不依赖 electron）：
 *  - 礼貌请求头（User-Agent 带联系邮箱，OpenAlex / Crossref 礼貌池）
 *  - 每个来源独立的最小请求间隔（限速队列）
 *  - 429 / 5xx 按 Retry-After 或指数退避重试
 *  - 熔断：连续失败 N 次后暂停该来源一段时间，期间直接报「来源暂不可用」，由上层降级到其它来源
 */
import type { LiteratureSourceId, SourceHealth } from '@proma/shared'

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export class SourceError extends Error {
  constructor(message: string, readonly source: LiteratureSourceId, readonly status?: number, readonly code: 'http' | 'network' | 'circuit-open' | 'not-found' | 'parse' | 'aborted' = 'http') {
    super(message)
    this.name = 'SourceError'
  }
}

/** 各来源默认最小请求间隔（毫秒）：arXiv 要求 3 秒一次；S2 无 Key 约 1 次/秒 */
export const DEFAULT_INTERVAL_MS: Record<LiteratureSourceId, number> = {
  openalex: 120,
  semanticscholar: 1100,
  arxiv: 3000,
  crossref: 150,
  web: 300,
}

export interface HttpClientOptions {
  fetchFn?: FetchLike
  userAgent?: string
  contactEmail?: string
  intervals?: Partial<Record<LiteratureSourceId | 'datacite', number>>
  maxRetries?: number
  timeoutMs?: number
  breakerThreshold?: number
  breakerCooldownMs?: number
  /** 测试用：可替换的 sleep */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  now?: () => number
}

type Bucket = LiteratureSourceId | 'datacite'

interface BreakerState { failures: number; openUntil: number; lastError?: string; calls: number }

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return }
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = (): void => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function parseRetryAfter(value: string | null, now: number): number | null {
  if (!value) return null
  const sec = Number(value)
  if (Number.isFinite(sec)) return Math.max(0, sec * 1000)
  const at = Date.parse(value)
  return Number.isFinite(at) ? Math.max(0, at - now) : null
}

export class ResearchHttp {
  private readonly fetchFn: FetchLike
  private readonly opts: Required<Omit<HttpClientOptions, 'fetchFn' | 'contactEmail' | 'intervals'>> & { contactEmail?: string; intervals: Record<Bucket, number> }
  private readonly nextSlot = new Map<Bucket, number>()
  private readonly breakers = new Map<Bucket, BreakerState>()

  constructor(options: HttpClientOptions = {}) {
    this.fetchFn = options.fetchFn ?? ((u, i) => fetch(u, i))
    this.opts = {
      userAgent: options.userAgent ?? 'Proma-Research/0.19.58 (+https://github.com/HenryHam88/proma-android)',
      contactEmail: options.contactEmail,
      intervals: { ...DEFAULT_INTERVAL_MS, datacite: 250, ...(options.intervals ?? {}) } as Record<Bucket, number>,
      maxRetries: options.maxRetries ?? 3,
      timeoutMs: options.timeoutMs ?? 20_000,
      breakerThreshold: options.breakerThreshold ?? 3,
      breakerCooldownMs: options.breakerCooldownMs ?? 60_000,
      sleep: options.sleep ?? defaultSleep,
      now: options.now ?? (() => Date.now()),
    }
  }

  get contactEmail(): string | undefined { return this.opts.contactEmail }

  private breaker(b: Bucket): BreakerState {
    let s = this.breakers.get(b)
    if (!s) { s = { failures: 0, openUntil: 0, calls: 0 }; this.breakers.set(b, s) }
    return s
  }

  isOpen(b: Bucket): boolean { return this.breaker(b).openUntil > this.opts.now() }

  health(sources: LiteratureSourceId[], enabled: Record<LiteratureSourceId, boolean>): SourceHealth[] {
    return sources.map((source) => {
      const s = this.breaker(source)
      const state: SourceHealth['state'] = !enabled[source] ? 'disabled' : this.isOpen(source) ? 'down' : s.failures > 0 ? 'degraded' : 'ok'
      return { source, state, failures: s.failures, lastError: s.lastError, retryAt: s.openUntil > this.opts.now() ? s.openUntil : undefined, calls: s.calls }
    })
  }

  private async waitSlot(b: Bucket, signal?: AbortSignal): Promise<void> {
    const now = this.opts.now()
    const slot = Math.max(now, this.nextSlot.get(b) ?? 0)
    this.nextSlot.set(b, slot + this.opts.intervals[b])
    if (slot > now) await this.opts.sleep(slot - now, signal)
  }

  private fail(b: Bucket, msg: string): void {
    const s = this.breaker(b)
    s.failures++
    s.lastError = msg
    if (s.failures >= this.opts.breakerThreshold) s.openUntil = this.opts.now() + this.opts.breakerCooldownMs
  }

  /** GET 一个文献接口；404 抛 not-found（不计入熔断） */
  async get(b: Bucket, url: string, init: { headers?: Record<string, string>; signal?: AbortSignal; accept?: string } = {}): Promise<Response> {
    const source = (b === 'datacite' ? 'crossref' : b) as LiteratureSourceId
    if (this.isOpen(b)) throw new SourceError(`${b} 暂不可用（连续失败，稍后自动重试）`, source, undefined, 'circuit-open')
    const ua = this.opts.contactEmail ? `${this.opts.userAgent} mailto:${this.opts.contactEmail}` : this.opts.userAgent
    let lastErr: SourceError | null = null
    for (let attempt = 0; attempt <= this.opts.maxRetries; attempt++) {
      await this.waitSlot(b, init.signal)
      this.breaker(b).calls++
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs)
      const onAbort = (): void => ctrl.abort()
      init.signal?.addEventListener('abort', onAbort, { once: true })
      try {
        const res = await this.fetchFn(url, { headers: { 'User-Agent': ua, Accept: init.accept ?? 'application/json', ...(init.headers ?? {}) }, signal: ctrl.signal })
        if (res.ok) { const s = this.breaker(b); s.failures = 0; s.openUntil = 0; return res }
        if (res.status === 404) throw new SourceError('未找到', source, 404, 'not-found')
        if (res.status === 429 || res.status >= 500 || res.status === 408) {
          lastErr = new SourceError(`${b} HTTP ${res.status}`, source, res.status)
          if (attempt < this.opts.maxRetries) {
            const ra = parseRetryAfter(res.headers.get('retry-after'), this.opts.now())
            const backoff = ra ?? Math.min(30_000, 800 * 2 ** attempt + Math.floor(Math.random() * 250))
            await this.opts.sleep(Math.min(backoff, 30_000), init.signal)
            continue
          }
          break
        }
        // 其它 4xx：请求本身有问题，不重试、不熔断
        throw new SourceError(`${b} HTTP ${res.status}`, source, res.status)
      } catch (error) {
        if (error instanceof SourceError) {
          if (error.code === 'not-found' || (error.status && error.status < 500 && error.status !== 429 && error.status !== 408)) throw error
          lastErr = error
          continue
        }
        if (init.signal?.aborted) throw new SourceError('已取消', source, undefined, 'aborted')
        lastErr = new SourceError(`${b} 网络错误：${error instanceof Error ? error.message : String(error)}`, source, undefined, 'network')
        if (attempt < this.opts.maxRetries) await this.opts.sleep(Math.min(8000, 500 * 2 ** attempt), init.signal)
      } finally {
        clearTimeout(timer)
        init.signal?.removeEventListener('abort', onAbort)
      }
    }
    const err = lastErr ?? new SourceError(`${b} 请求失败`, source)
    this.fail(b, err.message)
    throw err
  }

  async getJson<T>(b: Bucket, url: string, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<T> {
    const res = await this.get(b, url, init)
    try { return (await res.json()) as T } catch { throw new SourceError(`${b} 返回的不是 JSON`, (b === 'datacite' ? 'crossref' : b) as LiteratureSourceId, undefined, 'parse') }
  }
}
