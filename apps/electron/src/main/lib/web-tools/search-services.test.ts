import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  buildCustomRequest, getPath, mapCustomResults, migrateSearchServices, parseModelAnswer, pullModelList, pullSearxngConfig,
  searchChain, searchWithService, testSearchService, type ResolvedSearchService, type SearchServiceStored,
} from './search-services'
import { fetchPage, WebToolError, type FetchFn } from './search-core'

// ---- 本地 mock 搜索服务：同一个 Bun.serve，按路径前缀区分各家 ----
let server: ReturnType<typeof Bun.serve>
let base = ''
const hits: Array<{ path: string; method: string; headers: Record<string, string>; body?: unknown }> = []
const state = { status: 200, mode: 'ok' as 'ok' | 'empty' | 'html' }
const j = (v: unknown, status = 200): Response => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const u = new URL(req.url)
      const hdr = Object.fromEntries(req.headers.entries())
      const body = req.method === 'POST' ? await req.json().catch(() => undefined) : undefined
      hits.push({ path: u.pathname + u.search, method: req.method, headers: hdr, body })
      if (state.status !== 200) return j({ error: 'nope' }, state.status)
      if (state.mode === 'html') return new Response('<html>oops</html>', { headers: { 'content-type': 'text/html' } })
      const E = state.mode === 'empty'
      const p = u.pathname
      if (p.startsWith('/brave')) return j({ web: { results: E ? [] : [{ title: 'Brave A', url: 'https://a.example/b', description: '<b>desc</b>', page_age: '2026-01-01', profile: { name: 'A' } }] } })
      if (p.startsWith('/exa')) return j({ results: E ? [] : [{ title: 'Exa A', url: 'https://a.example/e', text: 'exa text', publishedDate: '2026' }] })
      if (p.startsWith('/serper')) return j({ organic: E ? [] : [{ title: 'Serper A', link: 'https://a.example/s', snippet: 'sn', date: 'Jan' }] })
      if (p.startsWith('/jina')) return j({ data: E ? [] : [{ title: 'Jina A', url: 'https://a.example/j', description: 'jd', content: 'jc' }] })
      if (p.startsWith('/google')) return j({ items: E ? [] : [{ title: 'Google A', link: 'https://a.example/g', snippet: 'gs', displayLink: 'a.example' }] })
      if (p === '/searx/config') return j({ engines: [{ name: 'duckduckgo', categories: ['general'], enabled: true }, { name: 'github', categories: ['it'], enabled: false }], categories: ['general', 'it'] })
      if (p === '/searx/search') return j({ results: E ? [] : [{ title: 'Searx A', url: 'https://a.example/x', content: 'xc', engine: 'duckduckgo' }] })
      if (p === '/custom/search') return j({ data: { items: E ? [] : [{ name: 'Custom A', link: 'https://a.example/c', info: { text: 'ct' } }] } })
      if (p === '/custom/broken') return j({ data: { items: [{ nm: 'x' }] } })
      if (p === '/models/v1/models') return j({ data: [{ id: 'sonar' }, { id: 'sonar-pro' }] })
      if (p === '/models/v1/chat/completions') {
        return j((body as { enable_search?: boolean } | undefined)?.enable_search
          ? { choices: [{ message: { content: 'Qwen answer' } }], search_info: { search_results: [{ title: 'Q src', url: 'https://a.example/q', site_name: 'qsite' }] } }
          : { choices: [{ message: { content: 'Sonar says hi [1]' } }], citations: ['https://a.example/p1', 'https://a.example/p2'], search_results: [{ title: 'P1', url: 'https://a.example/p1', snippet: 'p1s', date: '2026' }] })
      }
      if (p === '/relay/v1/tools/search' || p === '/relay2/v1/tools/search') {
        if ((hdr.authorization || '') !== 'Bearer relay-key' && p.startsWith('/relay/')) return j({ error: 'bad key' }, 401)
        return j({ results: E ? [] : [{ title: 'Relay A', url: 'https://a.example/r', summary: '## Hello\n\nThis is a long markdown summary from the relay. ' + 'more '.repeat(40), date: '2026-01-01', site_name: 'Relay' }] })
      }
      if (p === '/relay/v1/tools/fetch' || p === '/relay2/v1/tools/fetch') {
        if ((hdr.authorization || '') !== 'Bearer relay-key' && p.startsWith('/relay/')) return j({ error: 'bad key' }, 401)
        return j({ title: 'Example Domain', content: 'Example Domain is a reserved page used as an example. ' + 'text '.repeat(80) })
      }
      if (p.startsWith('/official-ds/')) return j({ error: 'official should not be called' }, 500)
      return j({ error: 'unknown' }, 404)
    },
  })
  base = `http://127.0.0.1:${server.port}`
})
afterAll(() => server.stop(true))

/** 把各预置服务的真实域名改写到本地 mock，其余地址原样 */
const REWRITE: Array<[string, string]> = [
  ['https://api.search.brave.com/', '/brave/'], ['https://api.exa.ai/', '/exa/'], ['https://google.serper.dev/', '/serper/'],
  ['https://s.jina.ai/', '/jina/'], ['https://www.googleapis.com/customsearch/', '/google/'],
  ['https://api.deepseek.com/', '/official-ds/'],
]
const fetchFn: FetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
  let url = String(input instanceof Request ? input.url : input)
  for (const [from, to] of REWRITE) if (url.startsWith(from)) url = base + to + url.slice(from.length)
  return fetch(url, init)
}) as unknown as FetchFn

const svc = (over: Partial<ResolvedSearchService> & Pick<ResolvedSearchService, 'kind'>): ResolvedSearchService => ({ id: over.kind, label: over.kind, key: 'K', ...over })
const last = () => hits[hits.length - 1]!

describe('预置服务', () => {
  test('Brave：GET + X-Subscription-Token，去 HTML 标签', async () => {
    const r = await searchWithService(svc({ kind: 'brave' }), '你好', 5, fetchFn)
    expect(last().headers['x-subscription-token']).toBe('K')
    expect(last().path).toContain('count=5')
    expect(r[0]).toMatchObject({ title: 'Brave A', url: 'https://a.example/b', snippet: 'desc', site: 'A' })
  })
  test('Exa：POST x-api-key + numResults', async () => {
    const r = await searchWithService(svc({ kind: 'exa' }), 'q', 3, fetchFn)
    expect(last().headers['x-api-key']).toBe('K')
    expect(last().body).toMatchObject({ query: 'q', numResults: 3 })
    expect(r[0]!.content).toBe('exa text')
  })
  test('Serper：POST X-API-KEY，organic.link', async () => {
    const r = await searchWithService(svc({ kind: 'serper' }), 'q', 4, fetchFn)
    expect(last().headers['x-api-key']).toBe('K')
    expect(last().body).toMatchObject({ q: 'q', num: 4 })
    expect(r[0]!.url).toBe('https://a.example/s')
  })
  test('Jina：Bearer + data[]', async () => {
    const r = await searchWithService(svc({ kind: 'jina' }), 'q', 4, fetchFn)
    expect(last().headers.authorization).toBe('Bearer K')
    expect(r[0]).toMatchObject({ title: 'Jina A', content: 'jc' })
  })
  test('Google 自定义搜索：key + cx；缺 cx 报配置不完整', async () => {
    const r = await searchWithService(svc({ kind: 'google', cx: 'CX1' }), 'q', 20, fetchFn)
    expect(last().path).toContain('cx=CX1')
    expect(last().path).toContain('key=K')
    expect(last().path).toContain('num=10')
    expect(r[0]!.site).toBe('a.example')
    await expect(searchWithService(svc({ kind: 'google' }), 'q', 5, fetchFn)).rejects.toMatchObject({ code: 'not_configured' })
  })
  test('SearXNG：format=json、引擎与分类参数、可选 Key；/config 拉取引擎', async () => {
    const r = await searchWithService(svc({ kind: 'searxng', key: '', baseUrl: `${base}/searx/`, engines: ['duckduckgo', 'bing'], categories: ['general'] }), 'q', 5, fetchFn)
    expect(last().path).toContain('format=json')
    expect(last().path).toContain('engines=duckduckgo%2Cbing')
    expect(last().headers.authorization).toBeUndefined()
    expect(r[0]!.title).toBe('Searx A')
    await searchWithService(svc({ kind: 'searxng', key: 'tok', baseUrl: `${base}/searx` }), 'q', 5, fetchFn)
    expect(last().headers.authorization).toBe('Bearer tok')
    const info = await pullSearxngConfig(`${base}/searx`, '', fetchFn)
    expect(info.engines.map((e) => e.name)).toEqual(['duckduckgo', 'github'])
    expect(info.engines[1]!.enabled).toBe(false)
    expect(info.categories).toEqual(['general', 'it'])
  })
  test('缺少 Key / 地址：not_configured，不发请求', async () => {
    const n = hits.length
    await expect(searchWithService(svc({ kind: 'brave', key: '' }), 'q', 5, fetchFn)).rejects.toMatchObject({ code: 'not_configured' })
    await expect(searchWithService(svc({ kind: 'searxng', key: '' }), 'q', 5, fetchFn)).rejects.toMatchObject({ code: 'not_configured' })
    await expect(searchWithService(svc({ kind: 'brave' }), '   ', 5, fetchFn)).rejects.toMatchObject({ code: 'bad_request' })
    expect(hits.length).toBe(n)
  })
})

const CUSTOM = { method: 'GET' as const, queryParam: 'query', countParam: 'n', keyIn: 'header' as const, keyName: 'X-Token', map: { results: 'data.items', title: 'name', url: 'link', snippet: 'info.text|desc' } }

describe('自定义 HTTP 接口', () => {
  test('GET：查询词 / 数量参数、Key 放请求头、额外请求头、JSON 路径映射', async () => {
    const r = await searchWithService(svc({ kind: 'custom', baseUrl: `${base}/custom/search`, custom: { ...CUSTOM, headers: [{ name: 'X-Extra', value: 'e-{key}' }] } }), '天气 北京', 7, fetchFn)
    expect(last().path).toContain('query=%E5%A4%A9%E6%B0%94+%E5%8C%97%E4%BA%AC')
    expect(last().path).toContain('n=7')
    expect(last().headers['x-token']).toBe('K')
    expect(last().headers['x-extra']).toBe('e-K')
    expect(r[0]).toMatchObject({ title: 'Custom A', url: 'https://a.example/c', snippet: 'ct' })
  })
  test('POST：请求体模板（引号转义）+ Bearer', async () => {
    const cfg = { ...CUSTOM, method: 'POST' as const, keyIn: 'bearer' as const, bodyTemplate: '{"q":"{query}","limit":{count},"lang":"zh"}' }
    const { init } = buildCustomRequest(cfg, `${base}/custom/search`, 'K', 'say "hi"\nnow', 6)
    expect(JSON.parse(init.body!)).toEqual({ q: 'say "hi"\nnow', limit: 6, lang: 'zh' })
    expect(init.headers.Authorization).toBe('Bearer K')
    await searchWithService(svc({ kind: 'custom', baseUrl: `${base}/custom/search`, custom: cfg }), 'q', 6, fetchFn)
    expect(last().method).toBe('POST')
    expect(last().body).toMatchObject({ q: 'q', limit: 6 })
  })
  test('Key 放查询参数；keyIn=none 不要求 Key', async () => {
    const r = buildCustomRequest({ ...CUSTOM, keyIn: 'query', keyName: 'api_key' }, `${base}/x?a=1`, 'K', 'q', 5)
    expect(r.url).toContain('api_key=K')
    expect(r.url).toContain('a=1')
    const out = await searchWithService(svc({ kind: 'custom', key: '', baseUrl: `${base}/custom/search`, custom: { ...CUSTOM, keyIn: 'none' } }), 'q', 5, fetchFn)
    expect(out.length).toBe(1)
    await expect(searchWithService(svc({ kind: 'custom', key: '', baseUrl: `${base}/custom/search`, custom: CUSTOM }), 'q', 5, fetchFn)).rejects.toMatchObject({ code: 'not_configured' })
  })
  test('映射错误：路径不是数组 / 取不到网址 / 返回不是 JSON，都给出明确原因', async () => {
    await expect(searchWithService(svc({ kind: 'custom', baseUrl: `${base}/custom/search`, custom: { ...CUSTOM, map: { ...CUSTOM.map, results: 'nope' } } }), 'q', 5, fetchFn)).rejects.toMatchObject({ code: 'bad_mapping', message: expect.stringContaining('没有指向数组') })
    await expect(searchWithService(svc({ kind: 'custom', baseUrl: `${base}/custom/broken`, custom: CUSTOM }), 'q', 5, fetchFn)).rejects.toMatchObject({ code: 'bad_mapping', message: expect.stringContaining('取不到网址') })
    state.mode = 'html'
    await expect(searchWithService(svc({ kind: 'custom', baseUrl: `${base}/custom/search`, custom: CUSTOM }), 'q', 5, fetchFn)).rejects.toMatchObject({ code: 'bad_mapping' })
    state.mode = 'ok'
  })
  test('无效地址 / 无效模板被拒绝', () => {
    expect(() => buildCustomRequest(CUSTOM, 'not a url', 'K', 'q', 5)).toThrow(WebToolError)
    expect(() => buildCustomRequest(CUSTOM, 'ftp://x.com', 'K', 'q', 5)).toThrow('http')
    expect(() => buildCustomRequest({ ...CUSTOM, method: 'POST', bodyTemplate: '{"q": {query}}' }, `${base}/x`, 'K', 'q', 5)).toThrow('JSON')
  })
  test('JSON 路径：点 / 下标 / $ / 根数组', () => {
    const d = { a: { b: [{ c: 1 }, { c: 2 }] }, list: [1, 2] }
    expect(getPath(d, 'a.b[1].c')).toBe(2)
    expect(getPath(d, '$.a.b.0.c')).toBe(1)
    expect(getPath(d, '$')).toBe(d)
    expect(getPath(d, 'a.x.y')).toBeUndefined()
    expect(mapCustomResults([{ t: 'T', u: 'https://x.y' }], { results: '$', title: 't', url: 'u' }, 'S')[0]!.url).toBe('https://x.y')
  })
})

describe('联网模型（OpenAI 兼容）', () => {
  const m = (over: Partial<ResolvedSearchService> = {}) => svc({ kind: 'model', baseUrl: `${base}/models/v1`, model: { modelId: 'sonar' }, ...over })
  test('Perplexity 风格：回答 + search_results + citations 去重', async () => {
    const r = await searchWithService(m(), '最新消息', 5, fetchFn)
    expect(last().path).toBe('/models/v1/chat/completions')
    expect(last().headers.authorization).toBe('Bearer K')
    expect(last().body).toMatchObject({ model: 'sonar', stream: false, messages: [{ role: 'user', content: '最新消息' }] })
    expect(r[0]).toMatchObject({ site: '模型回答', content: 'Sonar says hi [1]', url: 'https://a.example/p1' })
    expect(r.map((x) => x.url)).toEqual(['https://a.example/p1', 'https://a.example/p1', 'https://a.example/p2'])
    expect(r[1]!.title).toBe('P1')
  })
  test('通义 enable_search：额外参数并入请求体，读 search_info', async () => {
    const r = await searchWithService(m({ model: { modelId: 'qwen-plus', extraBody: '{"enable_search":true}' } }), 'q', 5, fetchFn)
    expect((last().body as { enable_search: boolean }).enable_search).toBe(true)
    expect(r.some((x) => x.url === 'https://a.example/q' && x.title === 'Q src')).toBe(true)
  })
  test('拉取模型列表（/models）；地址写成 /chat/completions 也行', async () => {
    expect(await pullModelList(`${base}/models/v1/chat/completions`, 'K', fetchFn)).toEqual(['sonar', 'sonar-pro'])
    await expect(pullModelList(`${base}/nothing`, '', fetchFn)).rejects.toBeInstanceOf(WebToolError)
  })
  test('配置缺失 / 额外参数不是 JSON', async () => {
    await expect(searchWithService(m({ model: undefined }), 'q', 5, fetchFn)).rejects.toMatchObject({ code: 'not_configured' })
    await expect(searchWithService(m({ model: { modelId: 'x', extraBody: '{bad' } }), 'q', 5, fetchFn)).rejects.toMatchObject({ code: 'bad_request' })
  })
  test('只有回答没有引用 / OpenAI annotations', () => {
    expect(parseModelAnswer({ choices: [{ message: { content: 'only' } }] }, 'q')).toHaveLength(1)
    const r = parseModelAnswer({ choices: [{ message: { content: 'a', annotations: [{ type: 'url_citation', url_citation: { url: 'https://z.com/1', title: 'Z' } }] } }] }, 'q')
    expect(r[1]).toMatchObject({ title: 'Z', url: 'https://z.com/1' })
  })
})

describe('检测', () => {
  test('成功：条数、耗时、首条标题、预览', async () => {
    const r = await testSearchService(svc({ kind: 'brave' }), fetchFn)
    expect(r).toMatchObject({ ok: true, count: 1, sample: 'Brave A' })
    expect(typeof r.ms).toBe('number')
    expect(r.results![0]!.url).toBe('https://a.example/b')
  })
  test.each([[401, 'auth', 'Key 无效'], [403, 'auth', 'Key 无效'], [402, 'quota', '余额'], [429, 'quota', '限流']])('HTTP %i → %s', async (status, code, reason) => {
    state.status = status
    const r = await testSearchService(svc({ kind: 'serper' }), fetchFn)
    state.status = 200
    expect(r).toMatchObject({ ok: false, code })
    expect(r.reason).toContain(reason)
    expect(r.error).toContain(String(status))
  })
  test('402 与 429 文案不同', async () => {
    state.status = 402
    const a = await testSearchService(svc({ kind: 'exa' }), fetchFn)
    state.status = 429
    const b = await testSearchService(svc({ kind: 'exa' }), fetchFn)
    state.status = 200
    expect(a.error).toContain('余额不足')
    expect(b.error).toContain('过于频繁')
  })
  test('无法连接 / 无结果 / 映射不对', async () => {
    const dead: FetchFn = (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) }) as unknown as FetchFn
    expect(await testSearchService(svc({ kind: 'jina' }), dead)).toMatchObject({ ok: false, code: 'offline' })
    state.mode = 'empty'
    expect(await testSearchService(svc({ kind: 'jina' }), fetchFn)).toMatchObject({ ok: false, code: 'empty' })
    state.mode = 'ok'
    const r = await testSearchService(svc({ kind: 'custom', baseUrl: `${base}/custom/search`, custom: { ...CUSTOM, map: { ...CUSTOM.map, results: 'zzz' } } }), fetchFn)
    expect(r).toMatchObject({ ok: false, code: 'bad_mapping' })
    expect(r.reason).toContain('映射')
  })
})

describe('搜索链：顺序与自动回退', () => {
  const A = svc({ kind: 'serper', id: 'a', label: 'A 服务' })
  const B = svc({ kind: 'brave', id: 'b', label: 'B 服务' })
  const C = svc({ kind: 'exa', id: 'c', label: 'C 服务' })
  test('第一个可用就用第一个，不碰后面的', async () => {
    const n = hits.length
    const r = await searchChain([A, B], 'q', 5, fetchFn)
    expect(r.service.id).toBe('a')
    expect(hits.slice(n).every((h) => h.path.startsWith('/serper'))).toBe(true)
  })
  test('429 / 401 / 网络错误 / 空结果都会换下一个，并通知回退原因', async () => {
    const seen: string[] = []
    const flaky: FetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = String(input instanceof Request ? input.url : input)
      if (u.includes('serper')) return j({ error: 'rate' }, 429)
      if (u.includes('brave')) return j({ error: 'key' }, 401)
      if (u.includes('exa.ai')) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })
      return fetchFn(input, init)
    }) as unknown as FetchFn
    const r = await searchChain([A, B, C, svc({ kind: 'jina', id: 'd', label: 'D 服务' })], 'q', 5, flaky, undefined, undefined, (from, why) => seen.push(`${from.id}:${why.slice(0, 12)}`))
    expect(r.service.id).toBe('d')
    expect(seen).toHaveLength(3)
    expect(seen[0]).toContain('a:')
  })
  test('全部失败：给模型一条带每个服务原因的清晰错误', async () => {
    state.status = 401
    const err = await searchChain([A, B], 'q', 5, fetchFn).catch((e) => e as WebToolError) as WebToolError
    state.status = 200
    expect(err).toBeInstanceOf(WebToolError)
    expect(err.message).toContain('所有搜索服务都失败了（共 2 个）')
    expect(err.message).toContain('A 服务：')
    expect(err.message).toContain('B 服务：')
    expect(err.message).toContain('WebFetch')
  })
  test('只有一个服务失败：直接给该服务的原因；空链提示去设置', async () => {
    state.status = 402
    const e1 = await searchChain([A], 'q', 5, fetchFn).catch((e) => e as WebToolError) as WebToolError
    state.status = 200
    expect(e1.message).toContain('余额不足')
    expect(e1.code).toBe('quota')
    await expect(searchChain([], 'q', 5, fetchFn)).rejects.toMatchObject({ code: 'not_configured', message: expect.stringContaining('设置 → 联网搜索') })
  })
  test('都没有结果：返回空结果而不是报错', async () => {
    state.mode = 'empty'
    const r = await searchChain([A, B], 'q', 5, fetchFn)
    state.mode = 'ok'
    expect(r.results).toEqual([])
  })
  test('run 包装（子代理共享限流队列）逐个服务调用', async () => {
    const order: string[] = []
    state.status = 500
    const r = await searchChain([A, B], 'q', 5, fetchFn, undefined, async (s, i, fn) => { order.push(`${s.id}${i}`); if (s.id === 'a') return fn().catch(() => { state.status = 200; throw new Error('x') }); return fn() })
    expect(order).toEqual(['a0', 'b1'])
    expect(r.service.id).toBe('b')
  })
})

describe('旧配置迁移', () => {
  const ids = (s: { services?: SearchServiceStored[] }) => s.services!.map((x) => `${x.id}:${x.enabled ? 'on' : 'off'}${x.key ? '+key' : ''}`)
  test('自动：三项全部启用，顺序 DeepSeek → 博查 → Tavily，Key 原样保留', () => {
    const s = { provider: 'auto', bochaKey: 'ENC1', tavilyKey: 'ENC2' } as Parameters<typeof migrateSearchServices>[0]
    expect(migrateSearchServices(s)).toBe(true)
    expect(ids(s)).toEqual(['deepseek:on', 'bocha:on+key', 'tavily:on+key'])
    expect(s.services![1]!.key).toBe('ENC1')
    expect(s.bochaKey).toBe('ENC1')
  })
  test('指定某一个：它排第一并启用，其余保留 Key 但停用', () => {
    const s = { provider: 'tavily', deepseekKey: 'D', tavilyKey: 'T' } as Parameters<typeof migrateSearchServices>[0]
    migrateSearchServices(s)
    expect(ids(s)).toEqual(['tavily:on+key', 'deepseek:off+key', 'bocha:off'])
  })
  test('已迁移过不会重复迁移（不覆盖用户的新配置）', () => {
    const s = { provider: 'auto', services: [{ id: 'x', kind: 'brave', enabled: true }] } as Parameters<typeof migrateSearchServices>[0]
    expect(migrateSearchServices(s)).toBe(false)
    expect(s.services).toHaveLength(1)
  })
})

describe('子代理 / Agent 入口也走搜索链', () => {
  test('RunWebAccess：第一个服务 429 立即换第二个（不原地退避）', async () => {
    const { RunWebAccess } = await import('../subagents/web-access')
    const { KeyedRateLimiter } = await import('../subagents/keyed-limiter')
    const waits: string[] = []
    const web = new RunWebAccess({
      resolveProvider: () => [svc({ kind: 'serper', id: 'a', label: 'A 服务' }), svc({ kind: 'brave', id: 'b', label: 'B 服务' })],
      fetchFn: async () => ((async (input: string | URL | Request, init?: RequestInit) => String(input).includes('serper') ? j({}, 429) : fetchFn(input, init)) as unknown as FetchFn),
      deepseekFetchKey: () => undefined,
      limiter: new KeyedRateLimiter(() => ({ maxConcurrent: 3, minIntervalMs: 0 }), { maxRetries: 2, backoff: { baseMs: 1, maxMs: 2 } }),
    })
    const out = JSON.parse(await web.search('q', 5, undefined, { onWait: (t) => waits.push(t) })) as Array<{ title: string }>
    expect(out[0]!.title).toBe('Brave A')
    expect(waits.some((w) => w.includes('改用下一个搜索服务'))).toBe(true)
    expect(waits.some((w) => w.includes('秒后重试'))).toBe(false)
  })
})

describe('DeepSeek 中转站', () => {
  test('搜索走自定义 base，summary 作为 snippet；不打官方地址', async () => {
    hits.length = 0
    const r = await searchWithService(svc({ kind: 'deepseek', key: 'relay-key', baseUrl: `${base}/relay` }), 'q', 5, fetchFn)
    expect(last().path).toBe('/relay/v1/tools/search')
    expect(last().headers.authorization).toBe('Bearer relay-key')
    expect(last().body).toMatchObject({ query: 'q', count: 5, need_content: false })
    expect(hits.some((h) => h.path.startsWith('/official-ds/'))).toBe(false)
    expect(r[0]).toMatchObject({ title: 'Relay A', url: 'https://a.example/r', site: 'Relay' })
    expect(r[0]!.snippet.length).toBeGreaterThan(20)
    expect(r[0]!.snippet.endsWith('…') || r[0]!.snippet.startsWith('Hello')).toBe(true)
    expect(r[0]!.content).toContain('Hello')
  })
  test('没有自己的 Key 时不发请求（不会把官方 Key 发到中转站）', async () => {
    hits.length = 0
    await expect(searchWithService(svc({ kind: 'deepseek', key: '', baseUrl: `${base}/relay` }), 'q', 5, fetchFn)).rejects.toMatchObject({ code: 'not_configured' })
    expect(hits).toHaveLength(0)
  })
  test('检测同时报告搜索和抓取 example.com', async () => {
    hits.length = 0
    const r = await testSearchService(svc({ kind: 'deepseek', key: 'relay-key', baseUrl: `${base}/relay` }), fetchFn)
    expect(r.ok).toBe(true)
    expect(r.search?.ok).toBe(true)
    expect(r.search?.count).toBe(1)
    expect(r.fetch?.ok).toBe(true)
    expect(r.fetch?.title).toBe('Example Domain')
    expect(hits.map((h) => h.path).sort()).toEqual(['/relay/v1/tools/fetch', '/relay/v1/tools/search'])
  })
  test('网页抓取：第一个 DeepSeek 失败则改用下一个中转', async () => {
    hits.length = 0
    state.status = 200
    state.mode = 'ok'
    const page = await fetchPage('https://spa.example.com/', {
      fetchFn: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input)
        if (!url.includes('/tools/fetch')) return new Response('<html><body><div id="root"></div></body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
        return fetchFn(input, init)
      }) as unknown as FetchFn,
      deepseekFetch: [
        { key: 'official-k', baseUrl: 'https://api.deepseek.com/v1', label: '官方' },
        { key: 'relay-key', baseUrl: `${base}/relay`, label: '中转' },
      ],
    })
    expect(page.via).toBe('deepseek')
    expect(page.title).toBe('Example Domain')
    expect(hits.some((h) => h.path.startsWith('/official-ds/'))).toBe(true)
    expect(hits.some((h) => h.path === '/relay/v1/tools/fetch')).toBe(true)
    expect(hits.find((h) => h.path === '/relay/v1/tools/fetch')?.headers.authorization).toBe('Bearer relay-key')
    expect(hits.find((h) => h.path.startsWith('/official-ds/'))?.headers.authorization).toBe('Bearer official-k')
  })
})
