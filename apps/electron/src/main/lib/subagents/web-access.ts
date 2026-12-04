/**
 * 子代理联网：WebSearch / WebFetch 走共享限流队列与运行内缓存。
 *
 * - 搜索服务沿用「设置 → 联网搜索」（自动：DeepSeek → 博查 → Tavily），每个服务一个共享队列，
 *   429 自动退避重试；402（余额不足）、401/403（Key 无效）直接报给子代理。
 * - 同一次运行里完全相同的搜索词只真正请求一次（并发中的相同请求合并），结果共享，
 *   同时记为「重复工作」交给看门狗统计。
 * - 网页抓取：本机抓取优先，近空时退回 DeepSeek 抓取接口；拒绝本机 / 局域网地址（沿用 search-core）。
 *   全局并发 + 每个域名并发限制，避免对同一站点发起几百个并发请求。
 */
import {
  fetchPage, formatFetchedPage, formatSearchResults, WebToolError,
  type DeepSeekFetchEndpoint, type FetchFn, type WebSearchResult,
} from '../web-tools/search-core'
import { searchChain, searchWithService, type ResolvedSearchService } from '../web-tools/search-services'
import { KeyedRateLimiter, type KeyLimits } from './keyed-limiter'
import { parseRetryAfter, RateLimitedError } from './retry'

/** 搜索服务的保守默认限额（官方未公开时取常见免费档的安全值） */
const PROVIDER_LIMITS: Record<string, KeyLimits> = {
  deepseek: { maxConcurrent: 8, minIntervalMs: 50 },
  bocha: { maxConcurrent: 5, minIntervalMs: 120 },
  tavily: { maxConcurrent: 5, minIntervalMs: 120 },
  fetch: { maxConcurrent: 16, minIntervalMs: 0 },
  'deepseek-fetch': { maxConcurrent: 6, minIntervalMs: 50 },
}
const HOST_LIMITS: KeyLimits = { maxConcurrent: 3, minIntervalMs: 200 }

function limitsFor(key: string): KeyLimits {
  if (key.startsWith('host:')) return HOST_LIMITS
  return PROVIDER_LIMITS[key] ?? { maxConcurrent: 4, minIntervalMs: 100 }
}

/** 限流错误：保留 WebToolError 身份（search-core 会原样透传），并携带 Retry-After */
export class SearchRateLimitError extends WebToolError {
  constructor(message: string, readonly retryAfterMs?: number) { super(message, 'quota') }
}

/** 包装 fetch：429 立即转成可重试的限流错误（search-core 会把 WebToolError 原样抛出） */
export function rateLimitAwareFetch(fetchFn: FetchFn, service: string): FetchFn {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await fetchFn(input, init)
    if (res.status === 429) {
      const retryAfterMs = parseRetryAfter(res.headers.get('retry-after'))
      await res.text().catch(() => '')
      throw new SearchRateLimitError(`${service} 请求过于频繁（HTTP 429）`, retryAfterMs)
    }
    return res
  }) as FetchFn
}

export interface WebAccessDeps {
  /** 当前生效的搜索链（按顺序；失败 / 限流自动换下一个） */
  resolveProvider: () => ResolvedSearchService[]
  fetchFn: () => Promise<FetchFn>
  /** @deprecated 仅兼容旧测试；优先使用 deepseekFetch */
  deepseekFetchKey?: () => string | undefined
  /** 已启用的 DeepSeek 类服务（含中转），网页抓取按此顺序失败换下一个 */
  deepseekFetch?: () => DeepSeekFetchEndpoint[]
  limiter?: KeyedRateLimiter
}

export interface WebCallObserver {
  /** 等待限流（用于子代理实时状态） */
  onWait?: (text: string) => void
  /** 命中运行内缓存（重复的搜索词） */
  onDuplicate?: (query: string) => void
}


let sharedLimiter: KeyedRateLimiter | null = null
/** 全进程共享（所有运行、所有子代理共用同一个搜索服务队列） */
export function getSharedWebLimiter(): KeyedRateLimiter {
  return (sharedLimiter ??= new KeyedRateLimiter(limitsFor))
}

/** 最后一个服务：429 转成可退避重试的限流错误 */
function searchViaLimitAware(svc: ResolvedSearchService, query: string, n: number, fetchFn: FetchFn, signal?: AbortSignal): Promise<WebSearchResult[]> {
  return searchWithService(svc, query, n, rateLimitAwareFetch(fetchFn, svc.label), signal)
}

/** 一次运行内的联网访问（带搜索缓存） */
export class RunWebAccess {
  private searchCache = new Map<string, Promise<WebSearchResult[]>>()
  private readonly limiter: KeyedRateLimiter
  searches = 0
  duplicateSearches = 0
  fetches = 0

  constructor(private readonly deps: WebAccessDeps) {
    this.limiter = deps.limiter ?? getSharedWebLimiter()
  }

  get searchAvailable(): boolean { return this.deps.resolveProvider().length > 0 }

  async search(query: string, count: number | undefined, signal?: AbortSignal, obs: WebCallObserver = {}): Promise<string> {
    const chain = this.deps.resolveProvider()
    if (chain.length === 0) {
      throw new WebToolError('尚未配置搜索服务（设置 → 联网搜索）。可以改用 WebFetch 读取已知网址，或在结论里说明无法搜索。', 'not_configured')
    }
    const n = Math.min(Math.max(Math.round(count ?? 8) || 8, 1), 20)
    const cacheKey = `${chain.map((c) => c.id).join('>')}|${n}|${query.replace(/\s+/g, ' ').trim().toLowerCase()}`
    const hit = this.searchCache.get(cacheKey)
    if (hit) {
      this.duplicateSearches++
      obs.onDuplicate?.(query)
      return formatSearchResults(await hit)
    }
    this.searches++
    const p = (async () => {
      const base = await this.deps.fetchFn()
      const { results } = await searchChain(chain, query, n, base, signal, (svc, index, fn) => {
        // 后面还有备选服务时，限流（429）不原地退避重试，直接换下一个；最后一个服务才退避重试
        const last = index === chain.length - 1
        return this.limiter.run(svc.id, async () => {
          try {
            return last ? await searchViaLimitAware(svc, query, n, base, signal) : await fn()
          } catch (error) {
            if (error instanceof SearchRateLimitError) throw new RateLimitedError(error.message, error.retryAfterMs)
            throw error
          }
        }, signal, ({ attempt, delayMs }) => obs.onWait?.(`${svc.label}限流，${Math.ceil(delayMs / 1000)} 秒后重试（第 ${attempt} 次）`))
          .catch((error) => {
            if (error instanceof RateLimitedError) throw new WebToolError(`${svc.label}持续限流，已重试多次仍失败，请稍后再试或减少并发`, 'quota')
            throw error
          })
      }, (from, reason) => obs.onWait?.(`${from.label} 失败（${reason.slice(0, 60)}），改用下一个搜索服务`))
      return results
    })()
    this.searchCache.set(cacheKey, p)
    try {
      return formatSearchResults(await p)
    } catch (error) {
      // 失败结果不缓存，下次可重试
      this.searchCache.delete(cacheKey)
      throw error
    }
  }

  async fetch(url: string, signal?: AbortSignal, obs: WebCallObserver = {}): Promise<string> {
    this.fetches++
    let host = 'unknown'
    try { host = new URL(url).hostname.toLowerCase() } catch { /* 交给 fetchPage 报错 */ }
    const fetchFn = rateLimitAwareFetch(await this.deps.fetchFn(), host)
    const deepseekFetch = this.deps.deepseekFetch?.() ?? (this.deps.deepseekFetchKey?.() ? [{ key: this.deps.deepseekFetchKey()! }] : [])
    const run = async (): Promise<string> => {
      try {
        return await this.limiter.run(`host:${host}`, async () => {
          try {
            return formatFetchedPage(await fetchPage(url, { fetchFn, deepseekFetch, signal }))
          } catch (error) {
            if (error instanceof SearchRateLimitError) throw new RateLimitedError(error.message, error.retryAfterMs)
            throw error
          }
        }, signal, ({ delayMs }) => obs.onWait?.(`${host} 限流，${Math.ceil(delayMs / 1000)} 秒后重试`))
      } catch (error) {
        if (error instanceof RateLimitedError) throw new WebToolError(`${host} 持续限流，暂时无法读取`, 'quota')
        throw error
      }
    }
    // 全局抓取并发（外层）+ 每域名并发与退避（内层）
    return this.limiter.run('fetch', run, signal)
  }
}
