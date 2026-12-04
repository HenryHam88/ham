/**
 * 可配置的搜索服务（纯逻辑，不依赖 Electron，fetch 由调用方注入）。
 *
 * 种类：
 *   预置：deepseek / bocha / tavily / brave / exa / serper / jina / google（Google 自定义搜索，key + cx）/ searxng（自建，base URL，可选 key）
 *   custom：自定义 HTTP 搜索接口（GET / POST，Key 放在请求头 / 查询参数 / Bearer，JSON 路径映射结果）
 *   model：OpenAI 兼容的联网模型（Perplexity sonar、通义 enable_search 等），结果取自回答 + 引用来源
 * 多个服务按顺序组成「搜索链」：前一个失败（Key 无效 / 余额不足 / 限流 / 网络 / 映射错误 / 无结果）自动换下一个。
 */
import {
  clampQuery, clip, fetchPageDeepSeek, requestJson, searchWeb, SEARCH_TIMEOUT_MS, WebToolError,
  type FetchFn, type WebSearchResult,
} from './search-core'

export type SearchServiceKind = 'deepseek' | 'bocha' | 'tavily' | 'brave' | 'exa' | 'serper' | 'jina' | 'google' | 'searxng' | 'custom' | 'model'

export const SEARCH_KIND_LABEL: Record<SearchServiceKind, string> = {
  deepseek: 'DeepSeek 搜索', bocha: '博查搜索', tavily: 'Tavily', brave: 'Brave Search', exa: 'Exa', serper: 'Serper（Google）', jina: 'Jina 搜索',
  google: 'Google 自定义搜索', searxng: 'SearXNG（自建）', custom: '自定义搜索接口', model: '联网模型',
}

export interface CustomApiConfig {
  method: 'GET' | 'POST'
  /** GET：查询词的参数名（默认 q） */
  queryParam?: string
  /** GET：数量参数名（可空） */
  countParam?: string
  /** POST：JSON 请求体模板，含 {query} / {count} */
  bodyTemplate?: string
  keyIn: 'none' | 'header' | 'query' | 'bearer'
  /** header / query 时的名字（如 X-API-KEY、api_key） */
  keyName?: string
  headers?: Array<{ name: string; value: string }>
  map: { results: string; title: string; url: string; snippet?: string; content?: string }
}

export interface ModelSearchConfig {
  modelId: string
  /** 额外请求参数（JSON 对象，合并进请求体），如 {"enable_search":true} */
  extraBody?: string
}

/** 保存在磁盘上的搜索服务（key 为 safeStorage 加密串） */
export interface SearchServiceStored {
  id: string
  kind: SearchServiceKind
  name?: string
  enabled: boolean
  key?: string
  baseUrl?: string
  cx?: string
  /** SearXNG：勾选使用的引擎 / 分类，以及上次拉取到的可选项 */
  engines?: string[]
  categories?: string[]
  available?: { engines?: Array<{ name: string; categories: string[]; enabled: boolean }>; categories?: string[]; models?: string[] }
  custom?: CustomApiConfig
  model?: ModelSearchConfig
}

export type { ImageChannelStored, ImageModelStored, ImageProviderId, ImageConfigStored } from '../image-gen/config-core'


/**
 * android.9 及以前：provider（自动 / 指定一个）+ 三个 Key。迁移为有序服务链：
 *  - 自动：DeepSeek → 博查 → Tavily 全部启用（与旧的「自动」顺序一致，没有 Key 的会被跳过）
 *  - 指定某一个：它排第一并启用，其余保留 Key 但停用（旧行为是只用这一个）
 * 旧字段不删除。返回是否做了迁移。
 */
export function migrateSearchServices(search: { provider: string; deepseekKey?: string; bochaKey?: string; tavilyKey?: string; services?: SearchServiceStored[] }): boolean {
  if (Array.isArray(search.services)) return false
  const order: Array<'deepseek' | 'bocha' | 'tavily'> = ['deepseek', 'bocha', 'tavily']
  const keyOf = { deepseek: search.deepseekKey, bocha: search.bochaKey, tavily: search.tavilyKey }
  const sel = search.provider
  const sorted = sel === 'auto' || !order.includes(sel as never) ? order : [sel as 'deepseek' | 'bocha' | 'tavily', ...order.filter((x) => x !== sel)]
  search.services = sorted.map((k) => ({ id: k, kind: k, enabled: sel === 'auto' || !order.includes(sel as never) || k === sel, ...(keyOf[k] ? { key: keyOf[k] } : {}) }))
  return true
}

/** 解密后的、可直接发请求的服务 */
export interface ResolvedSearchService {
  id: string
  kind: SearchServiceKind
  label: string
  key: string
  baseUrl?: string
  cx?: string
  engines?: string[]
  categories?: string[]
  custom?: CustomApiConfig
  model?: ModelSearchConfig
}

const SNIPPET = 200
const CONTENT = 900

const s = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '')

// ===== JSON 路径 =====

/** 取值：`a.b[0].c`、`a.b.0.c`、`$.a`、空路径 / `$` 表示根。取不到返回 undefined */
export function getPath(root: unknown, path: string): unknown {
  const p = path.trim().replace(/^\$\.?/, '')
  if (!p) return root
  const parts = p.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
  let cur: unknown = root
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[part]
  }
  return cur
}

/** 路径可用 `|` 写多个候选（取第一个有值的），例如 `snippet|description` */
function pick(item: unknown, path: string | undefined): string {
  if (!path) return ''
  for (const cand of path.split('|')) {
    const v = getPath(item, cand)
    const t = Array.isArray(v) ? v.map(s).filter(Boolean).join(' ') : s(v)
    if (t) return t
  }
  return ''
}

export function mapCustomResults(data: unknown, map: CustomApiConfig['map'], service: string): WebSearchResult[] {
  const arr = getPath(data, map.results)
  if (!Array.isArray(arr)) throw new WebToolError(`${service} 的结果映射不正确：路径「${map.results || '$'}」没有指向数组。请在编辑页用「检测」核对返回内容与映射`, 'bad_mapping')
  const out: WebSearchResult[] = []
  for (const it of arr) {
    const url = pick(it, map.url)
    if (!url) continue
    const content = pick(it, map.content)
    const snippet = pick(it, map.snippet)
    out.push({ title: pick(it, map.title) || url, url, snippet: clip(snippet || content, SNIPPET), content: content ? clip(content, CONTENT) : undefined })
  }
  if (arr.length > 0 && out.length === 0) throw new WebToolError(`${service} 的结果映射不正确：返回了 ${arr.length} 条，但按路径「${map.url}」取不到网址`, 'bad_mapping')
  return out
}

// ===== 自定义接口 =====

function jsonEscape(v: string): string { return JSON.stringify(v).slice(1, -1) }

export function buildCustomRequest(cfg: CustomApiConfig, baseUrl: string, key: string, query: string, count: number): { url: string; init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string } } {
  let u: URL
  try { u = new URL(baseUrl) } catch { throw new WebToolError(`接口地址不是有效的网址：${baseUrl}`, 'bad_request') }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new WebToolError('接口地址只能是 http / https', 'bad_request')
  const headers: Record<string, string> = {}
  for (const h of cfg.headers ?? []) if (h.name.trim()) headers[h.name.trim()] = h.value.replaceAll('{key}', key)
  if (key) {
    if (cfg.keyIn === 'bearer') headers.Authorization = `Bearer ${key}`
    else if (cfg.keyIn === 'header') headers[(cfg.keyName || 'X-API-KEY').trim()] = key
    else if (cfg.keyIn === 'query') u.searchParams.set((cfg.keyName || 'api_key').trim(), key)
  }
  if (cfg.method === 'GET') {
    u.searchParams.set((cfg.queryParam || 'q').trim(), query)
    if (cfg.countParam?.trim()) u.searchParams.set(cfg.countParam.trim(), String(count))
    return { url: u.toString(), init: { method: 'GET', headers } }
  }
  const tpl = cfg.bodyTemplate?.trim() || '{"q":"{query}","num":{count}}'
  const body = tpl.replaceAll('{query}', jsonEscape(query)).replaceAll('{count}', String(count)).replaceAll('{key}', jsonEscape(key))
  try { JSON.parse(body) } catch { throw new WebToolError('请求体模板不是有效的 JSON（注意 {query} 要放在引号里，{count} 不加引号）', 'bad_request') }
  return { url: u.toString(), init: { method: 'POST', headers, body } }
}

// ===== 联网模型（OpenAI 兼容） =====

function trimSlash(u: string): string { return u.replace(/\/+$/, '') }

function modelBase(baseUrl: string): string {
  let u: URL
  try { u = new URL(baseUrl) } catch { throw new WebToolError(`接口地址不是有效的网址：${baseUrl}`, 'bad_request') }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new WebToolError('接口地址只能是 http / https', 'bad_request')
  return trimSlash(baseUrl).replace(/\/chat\/completions$/, '')
}

export function parseModelAnswer(data: unknown, query: string): WebSearchResult[] {
  const d = data as Record<string, unknown>
  const msg = getPath(d, 'choices.0.message') as Record<string, unknown> | undefined
  const answer = s(msg?.content).trim()
  const sources = new Map<string, { title: string; snippet: string; date?: string }>()
  const add = (url: unknown, title?: unknown, snippet?: unknown, date?: unknown): void => {
    const u = s(url)
    if (!/^https?:\/\//i.test(u) || sources.has(u)) return
    sources.set(u, { title: s(title) || u, snippet: s(snippet), date: s(date) || undefined })
  }
  // Perplexity：search_results[{title,url,snippet,date}] 与 citations[url]
  for (const r of (Array.isArray(d.search_results) ? d.search_results : []) as Array<Record<string, unknown>>) add(r.url, r.title, r.snippet, r.date)
  for (const c of (Array.isArray(d.citations) ? d.citations : []) as unknown[]) add(typeof c === 'string' ? c : (c as Record<string, unknown>)?.url, typeof c === 'string' ? '' : (c as Record<string, unknown>)?.title)
  // 通义 enable_search：search_info.search_results[{title,url,site_name}]
  for (const r of (getPath(d, 'search_info.search_results') as Array<Record<string, unknown>> | undefined) ?? []) add(r.url, r.title, r.snippet ?? r.site_name)
  // OpenAI annotations
  for (const a of (Array.isArray(msg?.annotations) ? msg!.annotations : []) as Array<Record<string, unknown>>) {
    const c = (a.url_citation ?? a) as Record<string, unknown>
    add(c.url, c.title)
  }
  const out: WebSearchResult[] = []
  if (answer) {
    const first = sources.keys().next().value as string | undefined
    out.push({ title: `「${clip(query, 30)}」联网回答`, url: first ?? '', snippet: clip(answer, SNIPPET), content: clip(answer, 3000), site: '模型回答' })
  }
  for (const [url, v] of sources) out.push({ title: v.title, url, snippet: clip(v.snippet, SNIPPET), date: v.date })
  return out
}

export async function searchViaModel(svc: ResolvedSearchService, query: string, fetchFn: FetchFn, signal?: AbortSignal): Promise<WebSearchResult[]> {
  if (!svc.baseUrl) throw new WebToolError(`${svc.label} 还没有填写接口地址`, 'not_configured')
  if (!svc.model?.modelId) throw new WebToolError(`${svc.label} 还没有选择模型`, 'not_configured')
  let extra: Record<string, unknown> = {}
  if (svc.model.extraBody?.trim()) {
    try { const v = JSON.parse(svc.model.extraBody); if (v && typeof v === 'object' && !Array.isArray(v)) extra = v as Record<string, unknown> } catch { throw new WebToolError(`${svc.label} 的额外请求参数不是有效的 JSON 对象`, 'bad_request') }
  }
  const base = modelBase(svc.baseUrl)
  const data = await requestJson(fetchFn, svc.label, `${base}/chat/completions`, {
    method: 'POST', headers: svc.key ? { Authorization: `Bearer ${svc.key}` } : {},
    body: { model: svc.model.modelId, messages: [{ role: 'user', content: query }], stream: false, ...extra },
  }, 60_000, signal)
  return parseModelAnswer(data, query)
}

/** 拉取 OpenAI 兼容接口的模型列表（GET /models） */
export async function pullModelList(baseUrl: string, key: string, fetchFn: FetchFn, signal?: AbortSignal): Promise<string[]> {
  const base = modelBase(baseUrl)
  const data = await requestJson(fetchFn, '模型列表', `${base}/models`, { method: 'GET', headers: key ? { Authorization: `Bearer ${key}` } : {} }, 15_000, signal) as Record<string, unknown>
  const arr = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : Array.isArray(data) ? data : []
  const ids = (arr as unknown[]).map((m) => (typeof m === 'string' ? m : s((m as Record<string, unknown>)?.id ?? (m as Record<string, unknown>)?.name))).filter(Boolean)
  if (ids.length === 0) throw new WebToolError('接口没有返回模型列表（/models 为空或格式不是 OpenAI 兼容的）', 'empty')
  return [...new Set(ids)].sort()
}

// ===== SearXNG =====

export interface SearxngInfo { engines: Array<{ name: string; categories: string[]; enabled: boolean }>; categories: string[] }

export async function pullSearxngConfig(baseUrl: string, key: string, fetchFn: FetchFn, signal?: AbortSignal): Promise<SearxngInfo> {
  const base = modelBase(baseUrl).replace(/\/search$/, '')
  const data = await requestJson(fetchFn, 'SearXNG', `${base}/config`, { method: 'GET', headers: key ? { Authorization: `Bearer ${key}` } : {} }, 15_000, signal) as Record<string, unknown>
  const engines = (Array.isArray(data.engines) ? data.engines : []) as Array<Record<string, unknown>>
  const list = engines.map((e) => ({ name: s(e.name), categories: (Array.isArray(e.categories) ? e.categories : []).map(s).filter(Boolean), enabled: e.enabled !== false })).filter((e) => e.name)
  const cats = (Array.isArray(data.categories) ? data.categories : [...new Set(list.flatMap((e) => e.categories))]).map(s).filter(Boolean)
  if (list.length === 0 && cats.length === 0) throw new WebToolError('SearXNG 的 /config 没有返回引擎或分类（是否填成了别的站点？）', 'empty')
  return { engines: list, categories: [...new Set(cats)] }
}

// ===== 统一入口 =====

function withKeyHeaders(key: string, name: string): Record<string, string> { return key ? { [name]: key } : {} }

export async function searchWithService(svc: ResolvedSearchService, query: string, count: number, fetchFn: FetchFn, signal?: AbortSignal): Promise<WebSearchResult[]> {
  const q = clampQuery(query)
  if (!q) throw new WebToolError('搜索词不能为空', 'bad_request')
  const n = Math.min(Math.max(Math.round(count) || 8, 1), 20)
  const L = svc.label
  const needKey = (): void => { if (!svc.key) throw new WebToolError(`${L} 还没有填写 API Key`, 'not_configured') }
  switch (svc.kind) {
    case 'deepseek': case 'bocha': case 'tavily':
      needKey()
      return searchWeb(svc.kind, svc.key, q, n, fetchFn, signal, svc.kind === 'deepseek' ? svc.baseUrl : undefined)
    case 'brave': {
      needKey()
      const d = await requestJson(fetchFn, L, `https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q, count: String(n) })}`, { method: 'GET', headers: { 'X-Subscription-Token': svc.key } }, SEARCH_TIMEOUT_MS, signal)
      return ((getPath(d, 'web.results') as Array<Record<string, unknown>> | undefined) ?? []).map((r) => ({
        title: s(r.title), url: s(r.url), snippet: clip(s(r.description).replace(/<[^>]+>/g, ''), SNIPPET),
        content: clip(Array.isArray(r.extra_snippets) ? s(r.description) + ' ' + (r.extra_snippets as unknown[]).map(s).join(' ') : s(r.description), CONTENT) || undefined,
        site: s((r.profile as Record<string, unknown> | undefined)?.name) || undefined, date: s(r.page_age) || undefined,
      }))
    }
    case 'exa': {
      needKey()
      const d = await requestJson(fetchFn, L, 'https://api.exa.ai/search', { method: 'POST', headers: withKeyHeaders(svc.key, 'x-api-key'), body: { query: q, numResults: n, contents: { text: { maxCharacters: CONTENT } } } }, SEARCH_TIMEOUT_MS, signal)
      return ((getPath(d, 'results') as Array<Record<string, unknown>> | undefined) ?? []).map((r) => ({
        title: s(r.title), url: s(r.url), snippet: clip(s(r.text ?? r.summary), SNIPPET), content: clip(s(r.text ?? r.summary), CONTENT) || undefined, date: s(r.publishedDate) || undefined,
      }))
    }
    case 'serper': {
      needKey()
      const d = await requestJson(fetchFn, L, 'https://google.serper.dev/search', { method: 'POST', headers: withKeyHeaders(svc.key, 'X-API-KEY'), body: { q, num: n } }, SEARCH_TIMEOUT_MS, signal)
      return ((getPath(d, 'organic') as Array<Record<string, unknown>> | undefined) ?? []).map((r) => ({ title: s(r.title), url: s(r.link), snippet: clip(s(r.snippet), SNIPPET), date: s(r.date) || undefined }))
    }
    case 'jina': {
      needKey()
      const d = await requestJson(fetchFn, L, `https://s.jina.ai/?${new URLSearchParams({ q })}`, { method: 'GET', headers: { Authorization: `Bearer ${svc.key}`, 'X-Respond-With': 'no-content' } }, SEARCH_TIMEOUT_MS, signal)
      return ((getPath(d, 'data') as Array<Record<string, unknown>> | undefined) ?? []).slice(0, n).map((r) => ({
        title: s(r.title), url: s(r.url), snippet: clip(s(r.description ?? r.content), SNIPPET), content: clip(s(r.content ?? r.description), CONTENT) || undefined, date: s(r.date) || undefined,
      }))
    }
    case 'google': {
      needKey()
      if (!svc.cx) throw new WebToolError(`${L} 还没有填写搜索引擎 ID（cx）`, 'not_configured')
      const d = await requestJson(fetchFn, L, `https://www.googleapis.com/customsearch/v1?${new URLSearchParams({ key: svc.key, cx: svc.cx, q, num: String(Math.min(n, 10)) })}`, { method: 'GET' }, SEARCH_TIMEOUT_MS, signal)
      return ((getPath(d, 'items') as Array<Record<string, unknown>> | undefined) ?? []).map((r) => ({ title: s(r.title), url: s(r.link), snippet: clip(s(r.snippet), SNIPPET), site: s(r.displayLink) || undefined }))
    }
    case 'searxng': {
      if (!svc.baseUrl) throw new WebToolError(`${L} 还没有填写站点地址`, 'not_configured')
      const base = modelBase(svc.baseUrl).replace(/\/search$/, '')
      const params = new URLSearchParams({ q, format: 'json' })
      if (svc.engines?.length) params.set('engines', svc.engines.join(','))
      if (svc.categories?.length) params.set('categories', svc.categories.join(','))
      const d = await requestJson(fetchFn, L, `${base}/search?${params}`, { method: 'GET', headers: svc.key ? { Authorization: `Bearer ${svc.key}` } : {} }, SEARCH_TIMEOUT_MS, signal)
      return ((getPath(d, 'results') as Array<Record<string, unknown>> | undefined) ?? []).slice(0, n).map((r) => ({
        title: s(r.title), url: s(r.url), snippet: clip(s(r.content), SNIPPET), content: clip(s(r.content), CONTENT) || undefined, site: s(r.engine) || undefined, date: s(r.publishedDate) || undefined,
      }))
    }
    case 'custom': {
      if (!svc.baseUrl) throw new WebToolError(`${L} 还没有填写接口地址`, 'not_configured')
      if (!svc.custom) throw new WebToolError(`${L} 还没有配置请求与结果映射`, 'not_configured')
      if (svc.custom.keyIn !== 'none' && !svc.key) throw new WebToolError(`${L} 还没有填写 API Key`, 'not_configured')
      const { url, init } = buildCustomRequest(svc.custom, svc.baseUrl, svc.key, q, n)
      const d = await requestJson(fetchFn, L, url, { method: init.method, headers: init.headers, body: init.body }, SEARCH_TIMEOUT_MS, signal)
      return mapCustomResults(d, svc.custom.map, L).slice(0, n)
    }
    case 'model':
      return searchViaModel(svc, q, fetchFn, signal)
  }
}

/** 过滤掉没有网址的条目（模型回答条目除外） */
function usable(results: WebSearchResult[]): WebSearchResult[] {
  return results.filter((r) => r.url || r.content).map((r) => ({ ...r, title: r.title || r.url || '（无标题）' }))
}

export interface ChainAttempt { service: string; label: string; error: string; code?: string }

export class SearchChainError extends WebToolError {
  constructor(message: string, code: WebToolError['code'], readonly attempts: ChainAttempt[]) { super(message, code) }
}

/**
 * 按顺序尝试搜索链：失败 / 无结果就换下一个。全部失败时抛出带每个服务原因的 SearchChainError（模型能读到）。
 * `run` 可由调用方包装（子代理用它接共享限流队列）。
 */
export async function searchChain(
  chain: ResolvedSearchService[], query: string, count: number, fetchFn: FetchFn, signal?: AbortSignal,
  run: (svc: ResolvedSearchService, index: number, fn: () => Promise<WebSearchResult[]>) => Promise<WebSearchResult[]> = (_s, _i, fn) => fn(),
  onFallback?: (from: ResolvedSearchService, reason: string) => void,
): Promise<{ results: WebSearchResult[]; service: ResolvedSearchService }> {
  if (chain.length === 0) throw new WebToolError(NO_SEARCH_SERVICE_MESSAGE, 'not_configured')
  const attempts: ChainAttempt[] = []
  let emptyFrom: ResolvedSearchService | null = null
  for (let i = 0; i < chain.length; i++) {
    const svc = chain[i]!
    if (signal?.aborted) throw new WebToolError('搜索已取消', 'timeout')
    try {
      const results = usable(await run(svc, i, () => searchWithService(svc, query, count, fetchFn, signal)))
      if (results.length > 0) return { results, service: svc }
      emptyFrom ??= svc
      attempts.push({ service: svc.id, label: svc.label, error: '没有返回结果', code: 'empty' })
      if (i < chain.length - 1) onFallback?.(svc, '没有返回结果')
    } catch (error) {
      if (signal?.aborted) throw error
      const msg = error instanceof WebToolError ? error.message : error instanceof Error ? error.message : String(error)
      attempts.push({ service: svc.id, label: svc.label, error: msg, code: error instanceof WebToolError ? error.code : undefined })
      if (i < chain.length - 1) onFallback?.(svc, msg)
    }
  }
  // 有服务正常响应但确实没有结果：按「无结果」返回（其余服务的失败不再报错）
  if (emptyFrom) return { results: [], service: emptyFrom }
  const detail = attempts.map((a) => `${a.label}：${a.error}`).join('；')
  const codes = new Set(attempts.map((a) => a.code))
  const code: WebToolError['code'] = attempts.length === 1 ? ((attempts[0]!.code as WebToolError['code']) ?? 'http') : codes.has('quota') ? 'quota' : 'http'
  throw new SearchChainError(attempts.length === 1 ? detail : `所有搜索服务都失败了（共 ${attempts.length} 个）——${detail}。请到「设置 → 联网搜索」检查，或改用 WebFetch 读取已知网址`, code, attempts)
}

export const NO_SEARCH_SERVICE_MESSAGE = '尚未配置可用的搜索服务：请到「设置 → 联网搜索」添加并启用至少一个搜索服务（DeepSeek、博查、Tavily、Brave、Exa、Serper、Jina、Google、SearXNG、自定义接口或联网模型；已配置官方 DeepSeek 模型渠道时会自动复用其 Key）。网页读取（WebFetch）无需配置，仍可使用。'

// ===== 检测 =====

export interface ServiceTestPart {
  ok: boolean
  count?: number
  ms?: number
  sample?: string
  title?: string
  error?: string
  code?: string
  reason?: string
}

export interface ServiceTestResult {
  ok: boolean
  count?: number
  ms?: number
  sample?: string
  results?: Array<{ title: string; url: string; snippet: string }>
  error?: string
  /** auth / quota / timeout / offline / bad_mapping / not_configured … */
  code?: string
  /** 一句话原因分类（界面直接显示） */
  reason?: string
  /** DeepSeek：分别报告搜索与网页抓取（抓取检测用 https://example.com） */
  search?: ServiceTestPart
  fetch?: ServiceTestPart
}

const REASON: Record<string, string> = {
  auth: 'Key 无效或没有权限', quota: '余额不足或被限流', offline: '无法连接（网络或地址不可达）', timeout: '连接超时', bad_mapping: '返回内容与映射对不上',
  bad_request: '请求被拒绝或参数有误', not_configured: '配置不完整', empty: '没有返回结果', http: '服务返回错误',
}

export async function testSearchService(svc: ResolvedSearchService, fetchFn: FetchFn, query = 'Proma AI', signal?: AbortSignal): Promise<ServiceTestResult> {
  const t0 = Date.now()
  let search: ServiceTestResult
  try {
    const results = usable(await searchWithService(svc, query, 5, fetchFn, signal))
    const ms = Date.now() - t0
    if (results.length === 0) {
      search = { ok: false, ms, code: 'empty', reason: REASON.empty, error: `${svc.label} 响应正常，但「${query}」没有返回结果` + (svc.kind === 'custom' ? '（若接口确有结果，请检查结果数组路径）' : '') }
    } else {
      search = { ok: true, count: results.length, ms, sample: results[0]!.title, results: results.slice(0, 5).map((r) => ({ title: r.title, url: r.url, snippet: r.snippet })) }
    }
  } catch (error) {
    const e = error instanceof WebToolError ? error : new WebToolError(error instanceof Error ? error.message : String(error), 'http')
    search = { ok: false, ms: Date.now() - t0, code: e.code, reason: REASON[e.code] ?? '失败', error: e.message }
  }
  if (svc.kind !== 'deepseek') return search

  const t1 = Date.now()
  let fetchPart: ServiceTestPart
  try {
    const page = await fetchPageDeepSeek('https://example.com', svc.key, fetchFn, signal, svc.baseUrl)
    const body = page.content.replace(/\s+/g, ' ').trim()
    fetchPart = { ok: true, ms: Date.now() - t1, title: page.title || page.url, sample: body ? (body.length > 80 ? `${body.slice(0, 80)}…` : body) : undefined }
  } catch (error) {
    const e = error instanceof WebToolError ? error : new WebToolError(error instanceof Error ? error.message : String(error), 'http')
    fetchPart = { ok: false, ms: Date.now() - t1, code: e.code, reason: REASON[e.code] ?? '失败', error: e.message }
  }
  const searchPart: ServiceTestPart = { ok: search.ok, count: search.count, ms: search.ms, sample: search.sample, error: search.error, code: search.code, reason: search.reason }
  const ok = search.ok && fetchPart.ok
  const bits = [!search.ok ? `搜索：${search.error}` : '', !fetchPart.ok ? `抓取：${fetchPart.error}` : ''].filter(Boolean)
  return {
    ...search,
    ok,
    error: bits.length ? bits.join('；') : search.error,
    code: ok ? search.code : (!search.ok ? search.code : fetchPart.code),
    reason: ok ? search.reason : (!search.ok ? search.reason : fetchPart.reason),
    search: searchPart,
    fetch: fetchPart,
  }
}
