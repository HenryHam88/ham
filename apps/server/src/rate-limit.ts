/** 简单的令牌桶限流与登录失败锁定（内存实现，单进程足够） */

export class TokenBucket {
  private buckets = new Map<string, { tokens: number; updatedAt: number }>()
  constructor(private capacity: number, private refillPerSecond: number) {}

  take(key: string, cost = 1): boolean {
    const now = Date.now()
    const b = this.buckets.get(key) ?? { tokens: this.capacity, updatedAt: now }
    b.tokens = Math.min(this.capacity, b.tokens + ((now - b.updatedAt) / 1000) * this.refillPerSecond)
    b.updatedAt = now
    if (b.tokens < cost) {
      this.buckets.set(key, b)
      return false
    }
    b.tokens -= cost
    this.buckets.set(key, b)
    if (this.buckets.size > 10000) this.prune()
    return true
  }

  private prune(): void {
    const now = Date.now()
    for (const [k, b] of this.buckets) {
      if (now - b.updatedAt > 10 * 60 * 1000) this.buckets.delete(k)
    }
  }
}

/** 同一 IP 15 分钟内失败 10 次，锁定 15 分钟 */
export class AuthFailureTracker {
  private failures = new Map<string, { count: number; firstAt: number; lockedUntil: number }>()
  constructor(private maxFailures = 10, private windowMs = 15 * 60 * 1000, private lockMs = 15 * 60 * 1000) {}

  isLocked(ip: string): boolean {
    const f = this.failures.get(ip)
    return !!f && f.lockedUntil > Date.now()
  }

  remainingLockSeconds(ip: string): number {
    const f = this.failures.get(ip)
    return f ? Math.max(0, Math.ceil((f.lockedUntil - Date.now()) / 1000)) : 0
  }

  fail(ip: string): void {
    const now = Date.now()
    let f = this.failures.get(ip)
    if (!f || now - f.firstAt > this.windowMs) f = { count: 0, firstAt: now, lockedUntil: 0 }
    f.count++
    if (f.count >= this.maxFailures) f.lockedUntil = now + this.lockMs
    this.failures.set(ip, f)
  }

  succeed(ip: string): void {
    this.failures.delete(ip)
  }
}
