/**
 * 按 key 的共享限流队列（联网搜索服务、网页抓取、按域名）。
 *
 * 几百个子代理同时搜索时，所有调用都经过这里：
 *  - 每个 key 有并发上限与最小发起间隔（QPS）；
 *  - 服务返回 429：该 key 进入冷却（指数退避 + 抖动，尊重 Retry-After），并发上限减半，
 *    调用方的这次请求自动排队重试，不会直接失败；连续成功后逐步恢复并发；
 *  - 只有超过重试上限才把错误交回调用方（子代理会看到「搜索服务繁忙」并可稍后再试）。
 */
import { backoffDelay, RateLimitedError, sleep } from './retry'

export interface KeyLimits {
  maxConcurrent: number
  /** 两次发起之间的最小间隔（毫秒） */
  minIntervalMs: number
}

interface KeyState {
  limits: KeyLimits
  /** 当前自适应并发上限 */
  current: number
  active: number
  queue: Array<() => void>
  lastStartAt: number
  cooldownUntil: number
  consecutive429: number
  successStreak: number
  /** 统计 */
  calls: number
  rateLimited: number
}

export interface KeyedLimiterOptions {
  maxRetries?: number
  backoff?: { baseMs?: number; maxMs?: number }
  now?: () => number
  /** 测试注入 */
  random?: () => number
}

export interface LimiterStats { key: string; active: number; queued: number; current: number; calls: number; rateLimited: number; cooldownMs: number }

export class KeyedRateLimiter {
  private states = new Map<string, KeyState>()
  private readonly maxRetries: number
  private readonly now: () => number

  constructor(private readonly limitsFor: (key: string) => KeyLimits, private readonly opts: KeyedLimiterOptions = {}) {
    this.maxRetries = opts.maxRetries ?? 6
    this.now = opts.now ?? Date.now
  }

  private state(key: string): KeyState {
    let s = this.states.get(key)
    if (!s) {
      const limits = this.limitsFor(key)
      s = { limits, current: limits.maxConcurrent, active: 0, queue: [], lastStartAt: 0, cooldownUntil: 0, consecutive429: 0, successStreak: 0, calls: 0, rateLimited: 0 }
      this.states.set(key, s)
    }
    return s
  }

  private async acquire(s: KeyState, signal?: AbortSignal): Promise<void> {
    if (s.active < s.current && s.queue.length === 0) {
      s.active++
    } else {
      // 被 release 唤醒时名额已由 release 代为占用
      await new Promise<void>((resolve, reject) => {
        const entry = (): void => { signal?.removeEventListener('abort', onAbort); resolve() }
        const onAbort = (): void => { s.queue = s.queue.filter((q) => q !== entry); reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })) }
        signal?.addEventListener('abort', onAbort, { once: true })
        s.queue.push(entry)
      })
    }
    // 冷却与最小间隔（在持有名额的情况下等待，保证顺序）
    for (;;) {
      const t = this.now()
      const wait = Math.max(s.cooldownUntil - t, s.lastStartAt + s.limits.minIntervalMs - t)
      if (wait <= 0) break
      try { await sleep(wait, signal) } catch (e) { this.release(s); throw e }
    }
    s.lastStartAt = this.now()
  }

  private release(s: KeyState): void {
    s.active = Math.max(0, s.active - 1)
    while (s.queue.length > 0 && s.active < s.current) {
      s.active++
      s.queue.shift()!()
    }
  }

  /** 在限流队列中执行 fn；fn 抛 RateLimitedError 时自动退避重试 */
  async run<T>(key: string, fn: () => Promise<T>, signal?: AbortSignal, onWait?: (info: { attempt: number; delayMs: number }) => void): Promise<T> {
    const s = this.state(key)
    for (let attempt = 1; ; attempt++) {
      await this.acquire(s, signal)
      s.calls++
      try {
        const out = await fn()
        s.consecutive429 = 0
        if (++s.successStreak >= 5 && s.current < s.limits.maxConcurrent) { s.current++; s.successStreak = 0 }
        return out
      } catch (error) {
        if (!(error instanceof RateLimitedError)) throw error
        s.rateLimited++
        s.successStreak = 0
        s.consecutive429++
        s.current = Math.max(1, Math.floor(s.current / 2))
        const delay = backoffDelay(s.consecutive429, { baseMs: this.opts.backoff?.baseMs ?? 1000, maxMs: this.opts.backoff?.maxMs ?? 30_000, random: this.opts.random }, error.retryAfterMs)
        s.cooldownUntil = Math.max(s.cooldownUntil, this.now() + delay)
        if (attempt > this.maxRetries) throw error
        onWait?.({ attempt, delayMs: delay })
      } finally {
        this.release(s)
      }
    }
  }

  stats(): LimiterStats[] {
    const t = this.now()
    return [...this.states.entries()].map(([key, s]) => ({ key, active: s.active, queued: s.queue.length, current: s.current, calls: s.calls, rateLimited: s.rateLimited, cooldownMs: Math.max(0, s.cooldownUntil - t) }))
  }
}
