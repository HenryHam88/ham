/**
 * 并发控制（纯逻辑，无定时器依赖，便于单测）
 *
 * AimdController：按模型渠道的自适应并发（加性增、乘性减）。
 *  - 首次限流前「慢启动」：每次成功 +1（约每轮翻倍），直到用户设置的上限；
 *  - 出现 429：上限减半（最低 1），之后每次成功只加 1/limit（约每轮 +1）；
 *  - 同一波限流（冷却窗口内）只减一次，避免几百个并发请求同时 429 把上限打到 1。
 *  - 全力模式：不降速，上限恒为用户设置值；429 时只短暂暂停新请求（冷却），随后立即恢复。
 *
 * Scheduler：全局先进先出队列，名额由「设置上限」（按种类）与「自适应上限」（按渠道）共同决定。
 */

export interface AimdOptions {
  /** 用户设置的上限 */
  max: number
  /** 初始上限（默认 min(max, 4)） */
  initial?: number
  /** 全力模式 */
  fullPower?: boolean
  /** 关闭自适应时恒等于 max */
  adaptive?: boolean
  /** 同一波限流的合并窗口 */
  decreaseWindowMs?: number
  now?: () => number
}

export class AimdController {
  private limitValue: number
  private max: number
  private slowStart = true
  private lastDecreaseAt = -Infinity
  private cooldownUntil = 0
  readonly fullPower: boolean
  readonly adaptive: boolean
  private readonly decreaseWindowMs: number
  private readonly now: () => number
  /** 统计 */
  rateLimits = 0
  successes = 0

  constructor(opts: AimdOptions) {
    this.max = Math.max(1, Math.floor(opts.max))
    this.fullPower = !!opts.fullPower
    this.adaptive = opts.adaptive !== false && !this.fullPower
    this.decreaseWindowMs = opts.decreaseWindowMs ?? 2000
    this.now = opts.now ?? Date.now
    this.limitValue = this.adaptive ? Math.min(this.max, Math.max(1, opts.initial ?? Math.min(this.max, 4))) : this.max
  }

  get limit(): number { return Math.max(1, Math.floor(this.limitValue)) }
  get cap(): number { return this.max }

  setMax(max: number): void {
    this.max = Math.max(1, Math.floor(max))
    if (!this.adaptive) this.limitValue = this.max
    else this.limitValue = Math.min(this.limitValue, this.max)
  }

  onSuccess(): void {
    this.successes++
    if (!this.adaptive) return
    if (this.slowStart) this.limitValue = Math.min(this.max, this.limitValue + 1)
    else this.limitValue = Math.min(this.max, this.limitValue + 1 / Math.max(1, this.limitValue))
  }

  /** 收到 429；返回建议的全局冷却毫秒数 */
  onRateLimit(retryAfterMs?: number): number {
    this.rateLimits++
    const t = this.now()
    const pause = Math.min(10_000, Math.max(retryAfterMs ?? 0, this.fullPower ? 1500 : 1000))
    this.cooldownUntil = Math.max(this.cooldownUntil, t + pause)
    if (!this.adaptive) return pause
    if (t - this.lastDecreaseAt >= this.decreaseWindowMs) {
      this.slowStart = false
      this.limitValue = Math.max(1, Math.floor(this.limitValue / 2))
      this.lastDecreaseAt = t
    }
    return pause
  }

  /** 冷却剩余时间（新请求应先等待） */
  cooldownRemaining(): number { return Math.max(0, this.cooldownUntil - this.now()) }
}

export interface ScheduledItem {
  id: string
  kind: 'light' | 'full'
  channelId: string
  /** 被放行时调用；执行结束后必须调用 scheduler.done(id) */
  start: () => void
}

/**
 * 全局调度器：所有运行共用的先进先出队列。
 * 放行条件：该种类（轻量 / 完整）正在运行数 < 设置上限，且该渠道正在运行数 < 该渠道的自适应上限、不在冷却中。
 * 队首不满足条件时跳过它看后面的（例如完整名额满了，轻量任务仍可启动），保证不会互相饿死。
 */
export class Scheduler {
  private queue: ScheduledItem[] = []
  private active = new Map<string, ScheduledItem>()

  constructor(
    private readonly kindCap: (kind: 'light' | 'full') => number,
    private readonly channelCap: (channelId: string) => number,
    private readonly channelBlocked: (channelId: string) => boolean = () => false,
  ) {}

  get queued(): number { return this.queue.length }
  get running(): number { return this.active.size }

  runningOf(kind: 'light' | 'full'): number {
    let n = 0
    for (const it of this.active.values()) if (it.kind === kind) n++
    return n
  }

  runningOnChannel(channelId: string): number {
    let n = 0
    for (const it of this.active.values()) if (it.channelId === channelId) n++
    return n
  }

  isQueued(id: string): boolean { return this.queue.some((q) => q.id === id) }
  isActive(id: string): boolean { return this.active.has(id) }

  enqueue(item: ScheduledItem): void {
    if (this.active.has(item.id) || this.isQueued(item.id)) return
    this.queue.push(item)
    this.pump()
  }

  /** 从队列移除（未开始的） */
  cancel(id: string): boolean {
    const before = this.queue.length
    this.queue = this.queue.filter((q) => q.id !== id)
    return this.queue.length !== before
  }

  done(id: string): void {
    if (this.active.delete(id)) this.pump()
  }

  pump(): void {
    if (this.queue.length === 0) return
    const kindRunning = { light: this.runningOf('light'), full: this.runningOf('full') }
    const chanRunning = new Map<string, number>()
    for (const it of this.active.values()) chanRunning.set(it.channelId, (chanRunning.get(it.channelId) ?? 0) + 1)
    const start: ScheduledItem[] = []
    const rest: ScheduledItem[] = []
    for (const it of this.queue) {
      const cr = chanRunning.get(it.channelId) ?? 0
      if (kindRunning[it.kind] < this.kindCap(it.kind) && cr < this.channelCap(it.channelId) && !this.channelBlocked(it.channelId)) {
        kindRunning[it.kind]++
        chanRunning.set(it.channelId, cr + 1)
        start.push(it)
      } else {
        rest.push(it)
      }
    }
    this.queue = rest
    for (const it of start) {
      this.active.set(it.id, it)
      try { it.start() } catch (error) { console.error('[子代理] 启动失败:', error); this.active.delete(it.id) }
    }
  }
}
