/**
 * 联网搜索 / 网页抓取的纯逻辑（不依赖 Electron，便于单元测试，fetch 由调用方注入）。
 *
 * 搜索服务：
 *   - DeepSeek Search  POST {base}/tools/search  {query(1-128), count(1-50), need_content}（默认 base = https://api.deepseek.com/v1，可改为中转站）
 *   - 博查 Bocha       POST https://api.bocha.cn/v1/web-search         {query, count, summary, freshness}
 *   - Tavily           POST https://api.tavily.com/search              {query, max_results}
 * 网页抓取：本地抓取（超时 / 跳转 / 大小上限 / 编码 / HTML→文本 / 截断），失败或需 JS 渲染时退回
 *   DeepSeek Fetch    POST {base}/tools/fetch   {url} → {title, content(markdown)}（与搜索共用同一套地址和 Key）
 */
import { extractTitle, htmlToText } from './html-to-text'

export type FetchFn = typeof globalThis.fetch
export type ConcreteSearchProvider = 'deepseek' | 'bocha' | 'tavily'

export interface WebSearchResult {
  title: string
  url: string
  snippet: string
  /** 给模型读的长摘要 / 正文片段 */
  content?: string
  site?: string
  date?: string
}

export const SEARCH_TIMEOUT_MS = 20_000
export const FETCH_TIMEOUT_MS = 20_000
export const FETCH_MAX_BYTES = 3 * 1024 * 1024
export const FETCH_MAX_CHARS = 20_000
const SEARCH_CONTENT_CHARS = 900
export const DEFAULT_DEEPSEEK_TOOLS_BASE = 'https://api.deepseek.com/v1'

/** 规范化 DeepSeek 工具接口地址：去空白和尾斜杠；路径里没有 /vN 时补上 /v1；空则用官方默认。非 http(s) 会抛错。 */
export function normalizeDeepSeekBase(raw?: string): string {
  const src = (raw ?? '').trim() || DEFAULT_DEEPSEEK_TOOLS_BASE
  let u: URL
  try { u = new URL(src) } catch { throw new WebToolError('接口地址不是有效的网址（需要以 http:// 或 https:// 开头）', 'bad_request') }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new WebToolError('接口地址只能是 http / https', 'bad_request')
  let path = u.pathname.replace(/\/+$/, '')
  if (!/\/v\d+$/i.test(path)) path += '/v1'
  return `${u.origin}${path}`
}

/** 空地址或主机为 *.deepseek.com 视为官方接口（才允许复用官方模型渠道的 Key） */
export function isOfficialDeepSeekToolsBase(baseUrl?: string): boolean {
  if (!(baseUrl ?? '').trim()) return true
  try { return new URL(normalizeDeepSeekBase(baseUrl)).hostname.toLowerCase().endsWith('deepseek.com') } catch { return false }
}

/** 自定义中转地址不得复用官方 DeepSeek 渠道 Key，避免把官方 Key 发到第三方 */
export function resolveDeepSeekServiceKey(ownKey: string, baseUrl: string | undefined, officialChannelKey: string): string {
  const own = (ownKey ?? '').trim()
  if (own) return own
  if (isOfficialDeepSeekToolsBase(baseUrl)) return (officialChannelKey ?? '').trim()
  return ''
}

export function deepseekToolsUrl(baseUrl: string | undefined, kind: 'search' | 'fetch'): string {
  return `${normalizeDeepSeekBase(baseUrl)}/tools/${kind}`
}

export interface DeepSeekFetchEndpoint { key: string; baseUrl?: string; label?: string; id?: string }

export class WebToolError extends Error {
  constructor(message: string, readonly code: 'offline' | 'auth' | 'quota' | 'bad_request' | 'blocked' | 'http' | 'timeout' | 'not_configured' | 'empty' | 'bad_mapping') {
    super(message)
  }
}

const OFFLINE_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'])

/** 把 fetch 抛出的底层错误转成用户能看懂的话（离线立即失败，不卡住） */
export function describeNetworkError(error: unknown, target: string): WebToolError {
  if (error instanceof WebToolError) return error
  const e = error as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } }
  if (e?.name === 'AbortError' || e?.name === 'TimeoutError') return new WebToolError(`连接 ${target} 超时，请检查网络后重试`, 'timeout')
  const code = e?.cause?.code ?? e?.code
  if (code && OFFLINE_CODES.has(code)) return new WebToolError(`网络不可用，无法连接 ${target}（${code}）。请检查网络连接或代理设置`, 'offline')
  return new WebToolError(`请求 ${target} 失败：${e?.cause?.message ?? e?.message ?? String(error)}`, 'http')
}

export function statusError(service: string, status: number, body: string): WebToolError {
  const brief = body.replace(/\s+/g, ' ').slice(0, 200)
  if (status === 401 || status === 403) return new WebToolError(`${service} 的 API Key 无效或没有权限（HTTP ${status}）。请到「设置 → 联网搜索」检查 Key`, 'auth')
  if (status === 402) return new WebToolError(`${service} 余额不足（HTTP 402）：${brief}`, 'quota')
  if (status === 429) return new WebToolError(`${service} 请求过于频繁（HTTP 429）：${brief}`, 'quota')
  if (status === 400 || status === 422) return new WebToolError(`${service} 拒绝了请求（HTTP ${status}）：${brief}`, 'bad_request')
  return new WebToolError(`${service} 返回错误（HTTP ${status}）：${brief}`, 'http')
}

async function postJson(fetchFn: FetchFn, service: string, url: string, headers: Record<string, string>, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  return requestJson(fetchFn, service, url, { method: 'POST', headers, body }, timeoutMs, signal)
}

/** 通用 JSON 请求：GET / POST，超时、状态码与网络错误统一转成 WebToolError */
export async function requestJson(fetchFn: FetchFn, service: string, url: string, opts: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: unknown }, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  const onAbort = (): void => ctl.abort()
  signal?.addEventListener('abort', onAbort)
  try {
    let res: Response
    const method = opts.method ?? 'POST'
    try {
      res = await fetchFn(url, method === 'GET'
        ? { method, headers: { Accept: 'application/json', ...(opts.headers ?? {}) }, signal: ctl.signal }
        : { method, headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(opts.headers ?? {}) }, body: typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body ?? {}), signal: ctl.signal })
    } catch (error) {
      throw describeNetworkError(error, service)
    }
    const text = await res.text()
    if (!res.ok) throw statusError(service, res.status, text)
    try { return JSON.parse(text) } catch { throw new WebToolError(`${service} 返回了无法解析的响应（不是 JSON）：${text.replace(/\s+/g, ' ').slice(0, 80)}`, 'bad_mapping') }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** 搜索词按 DeepSeek 限制截断到 128 个字符（按 Unicode 码点） */
export function clampQuery(query: string): string {
  const q = query.replace(/\s+/g, ' ').trim()
  return Array.from(q).slice(0, 128).join('')
}

export function clip(s: string | undefined | null, n: number): string {
  if (!s) return ''
  return s.length > n ? s.slice(0, n) + '…' : s
}

export async function searchWeb(
  provider: ConcreteSearchProvider,
  apiKey: string,
  query: string,
  count: number,
  fetchFn: FetchFn,
  signal?: AbortSignal,
  baseUrl?: string,
): Promise<WebSearchResult[]> {
  const q = clampQuery(query)
  if (!q) throw new WebToolError('搜索词不能为空', 'bad_request')
  const n = Math.min(Math.max(Math.round(count) || 8, 1), 20)
  if (provider === 'deepseek') {
    const data = await postJson(fetchFn, 'DeepSeek 搜索', deepseekToolsUrl(baseUrl, 'search'), { Authorization: `Bearer ${apiKey}` }, { query: q, count: n, need_content: false }, SEARCH_TIMEOUT_MS, signal) as { results?: Array<Record<string, unknown>> }
    return (data.results ?? []).map((r) => {
      const summary = String(r.summary ?? r.content ?? '')
      const snippetSrc = String(r.snippet ?? '').trim() || summary
      return {
        title: String(r.title ?? ''), url: String(r.url ?? ''),
        snippet: clip(snippetSrc.replace(/\s+/g, ' ').trim(), 200),
        content: clip(summary, SEARCH_CONTENT_CHARS) || undefined,
        site: (r.site_name as string | null) ?? undefined, date: (r.date as string | null) ?? undefined,
      }
    })
  }
  if (provider === 'bocha') {
    const data = await postJson(fetchFn, '博查搜索', 'https://api.bocha.cn/v1/web-search', { Authorization: `Bearer ${apiKey}` }, { query: q, count: n, summary: true, freshness: 'noLimit' }, SEARCH_TIMEOUT_MS, signal) as { code?: number; msg?: string; message?: string; data?: { webPages?: { value?: Array<Record<string, unknown>> } } }
    if (typeof data.code === 'number' && data.code !== 200) throw new WebToolError(`博查搜索返回错误（${data.code}）：${data.msg ?? data.message ?? ''}`, data.code === 401 || data.code === 403 ? 'auth' : 'http')
    return (data.data?.webPages?.value ?? []).map((r) => ({
      title: String(r.name ?? ''), url: String(r.url ?? ''), snippet: String(r.snippet ?? ''),
      content: clip(String(r.summary ?? ''), SEARCH_CONTENT_CHARS) || undefined,
      site: (r.siteName as string | undefined) ?? undefined, date: (r.datePublished as string | undefined) ?? (r.dateLastCrawled as string | undefined),
    }))
  }
  const data = await postJson(fetchFn, 'Tavily', 'https://api.tavily.com/search', { Authorization: `Bearer ${apiKey}` }, { query: q, max_results: n, search_depth: 'basic' }, SEARCH_TIMEOUT_MS, signal) as { results?: Array<Record<string, unknown>> }
  return (data.results ?? []).map((r) => ({
    title: String(r.title ?? ''), url: String(r.url ?? ''), snippet: clip(String(r.content ?? ''), 200),
    content: clip(String(r.content ?? ''), SEARCH_CONTENT_CHARS) || undefined,
    date: (r.published_date as string | undefined) ?? undefined,
  }))
}

// ===== 网页抓取 =====

/** 只允许公网 http(s)；拒绝本机 / 内网地址，避免模型借抓取访问本机内核或局域网设备 */
export function assertPublicHttpUrl(raw: string): URL {
  let u: URL
  try { u = new URL(raw.trim()) } catch { throw new WebToolError(`不是有效的网址：${raw}`, 'bad_request') }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new WebToolError('只能抓取 http / https 网页', 'blocked')
  if (u.username || u.password) throw new WebToolError('网址不能包含用户名或密码', 'blocked')
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const privateV4 = /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === '::1' || h === '::' || privateV4.test(h) || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h)) {
    throw new WebToolError('出于安全考虑，不能抓取本机或局域网地址', 'blocked')
  }
  return u
}

function pickCharset(contentType: string, head: Uint8Array): string {
  const fromHeader = /charset=([\w-]+)/i.exec(contentType)?.[1]
  if (fromHeader) return fromHeader.toLowerCase()
  const sniff = new TextDecoder('latin1').decode(head.slice(0, 4096))
  const meta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(sniff)?.[1]
  return (meta ?? 'utf-8').toLowerCase()
}

function decode(bytes: Uint8Array, charset: string): string {
  const cs = charset === 'gb2312' || charset === 'gbk' ? 'gb18030' : charset
  try { return new TextDecoder(cs).decode(bytes) } catch { return new TextDecoder('utf-8').decode(bytes) }
}

export interface FetchedPage { url: string; title: string; content: string; truncated: boolean; via: 'local' | 'deepseek' }

export function truncateText(text: string, max = FETCH_MAX_CHARS): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  return { text: text.slice(0, max) + `\n\n…（内容过长，已截断，原文共约 ${text.length} 字）`, truncated: true }
}

export async function fetchPageLocal(rawUrl: string, fetchFn: FetchFn, signal?: AbortSignal): Promise<FetchedPage> {
  let url = assertPublicHttpUrl(rawUrl)
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS)
  const onAbort = (): void => ctl.abort()
  signal?.addEventListener('abort', onAbort)
  try {
    let res: Response | undefined
    // 手动跟随跳转（最多 5 次），每一跳都重新做公网地址校验
    for (let hop = 0; hop < 6; hop++) {
      try {
        res = await fetchFn(url.toString(), {
          redirect: 'manual', signal: ctl.signal,
          headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Mobile Safari/537.36 Proma', Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
        })
      } catch (error) { throw describeNetworkError(error, url.hostname) }
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        if (hop === 5) throw new WebToolError('网页跳转次数过多', 'http')
        url = assertPublicHttpUrl(new URL(res.headers.get('location')!, url).toString())
        continue
      }
      break
    }
    if (!res) throw new WebToolError('抓取失败', 'http')
    if (!res.ok) throw new WebToolError(`网页返回 HTTP ${res.status}`, res.status === 401 || res.status === 403 ? 'blocked' : 'http')
    const ct = (res.headers.get('content-type') ?? '').toLowerCase()
    if (ct && !/text\/|html|xml|json|javascript/.test(ct)) throw new WebToolError(`该链接不是网页（${ct.split(';')[0]}），无法读取正文`, 'bad_request')
    // 读取并限制大小
    const reader = res.body?.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        chunks.push(value)
        if (total >= FETCH_MAX_BYTES) { try { await reader.cancel() } catch { /* ignore */ } break }
      }
    }
    const bytes = new Uint8Array(total)
    let off = 0
    for (const c of chunks) { bytes.set(c.subarray(0, Math.min(c.byteLength, total - off)), off); off += c.byteLength; if (off >= total) break }
    const textRaw = decode(bytes, pickCharset(ct, bytes))
    const isHtml = ct.includes('html') || /^\s*<(!doctype|html)/i.test(textRaw)
    const title = isHtml ? extractTitle(textRaw) : ''
    const body = isHtml ? htmlToText(textRaw) : textRaw.trim()
    const { text, truncated } = truncateText(body)
    return { url: url.toString(), title, content: text, truncated, via: 'local' }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

export async function fetchPageDeepSeek(rawUrl: string, apiKey: string, fetchFn: FetchFn, signal?: AbortSignal, baseUrl?: string): Promise<FetchedPage> {
  const url = assertPublicHttpUrl(rawUrl)
  const data = await postJson(fetchFn, 'DeepSeek 网页抓取', deepseekToolsUrl(baseUrl, 'fetch'), { Authorization: `Bearer ${apiKey}` }, { url: url.toString() }, 45_000, signal) as { title?: string; content?: string }
  const { text, truncated } = truncateText(String(data.content ?? '').trim())
  return { url: url.toString(), title: String(data.title ?? ''), content: text, truncated, via: 'deepseek' }
}

/** 正文过短时多半是需要 JS 渲染的页面（SPA）或反爬页 */
export function looksEmpty(page: FetchedPage): boolean {
  return page.content.replace(/\s+/g, '').length < 200
}

/** 先本地抓取；失败（非网络离线 / 非地址被拒）或正文过短时，按顺序尝试 DeepSeek 类服务的抓取接口（失败换下一个） */
export async function fetchPage(rawUrl: string, opts: { fetchFn: FetchFn; deepseekKey?: string; deepseekFetch?: DeepSeekFetchEndpoint[]; signal?: AbortSignal }): Promise<FetchedPage> {
  const endpoints: DeepSeekFetchEndpoint[] = (opts.deepseekFetch && opts.deepseekFetch.length > 0)
    ? opts.deepseekFetch
    : (opts.deepseekKey ? [{ key: opts.deepseekKey }] : [])
  let local: FetchedPage | undefined
  let localError: WebToolError | undefined
  try {
    local = await fetchPageLocal(rawUrl, opts.fetchFn, opts.signal)
    if (!looksEmpty(local) || endpoints.length === 0) return local
  } catch (error) {
    localError = describeNetworkError(error, (() => { try { return new URL(rawUrl).hostname } catch { return rawUrl } })())
    const fatal = localError.code === 'offline'
      || (localError.code === 'blocked' && !localError.message.startsWith('网页返回'))
      || (localError.code === 'bad_request' && localError.message.startsWith('不是有效的网址'))
    if (fatal) throw localError
    if (endpoints.length === 0) throw localError
  }
  const attempts: string[] = []
  let lastError: WebToolError | undefined
  for (const ep of endpoints) {
    const label = ep.label || 'DeepSeek 网页抓取'
    try {
      const remote = await fetchPageDeepSeek(rawUrl, ep.key, opts.fetchFn, opts.signal, ep.baseUrl)
      if (local && looksEmpty(remote)) { attempts.push(`${label}：正文过短`); continue }
      return remote
    } catch (error) {
      lastError = describeNetworkError(error, label)
      attempts.push(`${label}：${lastError.message}`)
    }
  }
  if (local) return local
  if (attempts.length > 1) {
    const code = lastError?.code ?? 'http'
    throw new WebToolError(`DeepSeek 网页抓取全部失败（共 ${attempts.length} 个）——${attempts.join('；')}`, code)
  }
  throw lastError ?? localError ?? new WebToolError('DeepSeek 网页抓取失败', 'http')
}

// ===== 给模型的结果格式 =====

/** WebSearch 工具结果：JSON 数组（界面 web-search-result.tsx 渲染为卡片，模型读 content 摘要） */
export function formatSearchResults(results: WebSearchResult[]): string {
  if (results.length === 0) return '[]'
  return JSON.stringify(results.map((r) => ({ title: r.title, url: r.url, snippet: r.snippet, ...(r.site ? { site: r.site } : {}), ...(r.date ? { date: r.date } : {}), ...(r.content ? { content: r.content } : {}) })))
}

export function formatFetchedPage(page: FetchedPage): string {
  return `# ${page.title || page.url}\n\n来源：${page.url}\n\n${page.content}`
}
