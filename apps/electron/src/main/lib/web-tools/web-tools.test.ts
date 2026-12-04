import { describe, expect, test } from 'bun:test'
import { assertPublicHttpUrl, clampQuery, fetchPage, isOfficialDeepSeekToolsBase, normalizeDeepSeekBase, resolveDeepSeekServiceKey, searchWeb, WebToolError, type FetchFn } from './search-core'
import { htmlToText, extractTitle } from './html-to-text'
import { formatServerToolResult, isBadRequest, mapServerToolName, serverBlockToActivity } from './deepseek-native'

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): { fn: FetchFn; calls: Array<{ url: string; body?: unknown }> } {
  const calls: Array<{ url: string; body?: unknown }> = []
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return handler(url, init)
  }) as unknown as FetchFn
  return { fn, calls }
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })

describe('searchWeb', () => {
  test('deepseek maps results', async () => {
    const m = mockFetch(() => json({ results: [{ title: 'A', url: 'https://a.com', snippet: 's', summary: 'sum' }] }))
    const r = await searchWeb('deepseek', 'k', 'q', 5, m.fn)
    expect(m.calls[0].url).toBe('https://api.deepseek.com/v1/tools/search')
    expect((m.calls[0].body as { query: string }).query).toBe('q')
    expect(r[0].url).toBe('https://a.com')
    expect(r[0].title).toBe('A')
    expect(r[0].snippet).toBe('s')
    expect(r[0].content).toBe('sum')
  })
  test('deepseek uses summary as snippet when snippet is missing, and respects a custom base', async () => {
    const long = 'hello  ' + 'word '.repeat(80)
    const m = mockFetch(() => json({ results: [{ title: 'A', url: 'https://a.com', summary: long, site_name: 'S', date: '2026' }] }))
    const r = await searchWeb('deepseek', 'k', 'q', 5, m.fn, undefined, 'https://www.hejuapi.com')
    expect(m.calls[0].url).toBe('https://www.hejuapi.com/v1/tools/search')
    expect(r[0].snippet.startsWith('hello word')).toBe(true)
    expect(r[0].snippet.endsWith('…')).toBe(true)
    expect(r[0].snippet.length).toBeLessThanOrEqual(201)
    expect(r[0].content).toContain('hello')
    expect(r[0].site).toBe('S')
  })
  test('bocha maps webPages', async () => {
    const m = mockFetch(() => json({ data: { webPages: { value: [{ name: 'B', url: 'https://b.cn', snippet: 'x', siteName: 'b' }] } } }))
    const r = await searchWeb('bocha', 'k', 'q', 5, m.fn)
    expect(m.calls[0].url).toContain('api.bocha.cn')
    expect(r[0].title).toBe('B')
  })
  test('tavily maps results', async () => {
    const m = mockFetch(() => json({ results: [{ title: 'T', url: 'https://t.com', content: 'c' }] }))
    const r = await searchWeb('tavily', 'k', 'q', 5, m.fn)
    expect(r[0].url).toBe('https://t.com')
  })
  test('401 becomes a readable WebToolError', async () => {
    const m = mockFetch(() => json({ error: 'bad key' }, 401))
    await expect(searchWeb('deepseek', 'k', 'q', 5, m.fn)).rejects.toBeInstanceOf(WebToolError)
  })
  test('offline fails fast with a network error', async () => {
    const fn = (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }) }) as unknown as FetchFn
    await expect(searchWeb('bocha', 'k', 'q', 5, fn)).rejects.toBeInstanceOf(WebToolError)
  })
  test('clampQuery limits to 128 code points', () => {
    expect([...clampQuery('字'.repeat(300))].length).toBeLessThanOrEqual(128)
  })
})

describe('fetch safety and fallback', () => {
  test('blocks local and private addresses', () => {
    for (const u of ['http://localhost/', 'http://127.0.0.1:8080/', 'http://192.168.1.2/', 'http://10.0.0.1/', 'http://169.254.1.1/', 'http://[::1]/', 'file:///etc/passwd', 'http://u:p@a.com/']) {
      expect(() => assertPublicHttpUrl(u)).toThrow()
    }
    expect(assertPublicHttpUrl('https://example.com/x').hostname).toBe('example.com')
  })
  test('local fetch extracts text and title', async () => {
    const m = mockFetch(() => new Response('<html><head><title>Hello &amp; world</title></head><body><script>x()</script><p>' + 'Body text. '.repeat(30) + '</p></body></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }))
    const page = await fetchPage('https://example.com/', { fetchFn: m.fn })
    expect(page.title).toBe('Hello & world')
    expect(page.content).toContain('Body text.')
    expect(page.content).not.toContain('x()')
    expect(page.via).toBe('local')
  })
  test('near-empty page falls back to DeepSeek fetch', async () => {
    const m = mockFetch((url) => url.includes('api.deepseek.com')
      ? json({ title: 'JS page', content: '# Rendered\n' + 'content '.repeat(40) })
      : new Response('<html><body><div id="root"></div></body></html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    const page = await fetchPage('https://spa.example.com/', { fetchFn: m.fn, deepseekKey: 'k' })
    expect(page.via).toBe('deepseek')
    expect(page.title).toBe('JS page')
  })
  test('redirect to a private address is refused', async () => {
    const m = mockFetch(() => new Response('', { status: 302, headers: { location: 'http://127.0.0.1/admin' } }))
    await expect(fetchPage('https://example.com/', { fetchFn: m.fn })).rejects.toBeInstanceOf(WebToolError)
  })
  test('html helpers', () => {
    expect(extractTitle('<title> A </title>')).toBe('A')
    expect(htmlToText('<p>a</p><p>b</p>')).toContain('a')
  })
})

describe('deepseek native mapping', () => {
  test('server_tool_use and search result become WebSearch activities', () => {
    const inputs = new Map()
    const start = serverBlockToActivity({ type: 'server_tool_use', id: 's1', name: 'deepseek_web_search', input: { query: 'q' } }, inputs)
    expect(start).toMatchObject({ type: 'start', toolName: 'WebSearch', toolCallId: 's1' })
    const res = serverBlockToActivity({ type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', title: 'T', url: 'https://t.com', page_age: '2026' }] }, inputs)
    expect(res).toMatchObject({ type: 'result', toolName: 'WebSearch', input: { query: 'q' }, isError: false })
    expect(JSON.parse(res!.result!)).toEqual([{ title: 'T', url: 'https://t.com', snippet: '2026' }])
  })
  test('fetch result and errors', () => {
    expect(mapServerToolName('deepseek_read_url')).toBe('WebFetch')
    const f = formatServerToolResult({ type: 'web_fetch_tool_result', tool_use_id: 'x', content: { type: 'web_fetch_result', url: 'https://a.com', content: { type: 'document', title: 'Doc', source: { type: 'text', data: 'hello' } } } })
    expect(f.text).toContain('# Doc')
    expect(f.text).toContain('hello')
    const e = formatServerToolResult({ type: 'web_search_tool_result', tool_use_id: 'x', content: { type: 'web_search_tool_result_error', error_code: 'max_uses_exceeded' } })
    expect(e.isError).toBe(true)
  })
  test('isBadRequest', () => {
    expect(isBadRequest(Object.assign(new Error('x'), { status: 400 }))).toBe(true)
    expect(isBadRequest(new Error('deepseek API 错误 (400): other tools cannot be used together'))).toBe(true)
    expect(isBadRequest(Object.assign(new Error('x'), { status: 500 }))).toBe(false)
  })
})

describe('DeepSeek 工具地址规范化与 Key 回退', () => {
  test('trim、去尾斜杠、缺版本路径时补 /v1；空则官方默认', () => {
    expect(normalizeDeepSeekBase()).toBe('https://api.deepseek.com/v1')
    expect(normalizeDeepSeekBase('')).toBe('https://api.deepseek.com/v1')
    expect(normalizeDeepSeekBase('  https://www.hejuapi.com  ')).toBe('https://www.hejuapi.com/v1')
    expect(normalizeDeepSeekBase('https://www.hejuapi.com/')).toBe('https://www.hejuapi.com/v1')
    expect(normalizeDeepSeekBase('https://www.hejuapi.com/v1')).toBe('https://www.hejuapi.com/v1')
    expect(normalizeDeepSeekBase('https://www.hejuapi.com/v1/')).toBe('https://www.hejuapi.com/v1')
    expect(normalizeDeepSeekBase('https://api.deepseek.com')).toBe('https://api.deepseek.com/v1')
    expect(normalizeDeepSeekBase('https://api.deepseek.com/v1')).toBe('https://api.deepseek.com/v1')
    expect(normalizeDeepSeekBase('https://relay.example/compatible-mode/v1')).toBe('https://relay.example/compatible-mode/v1')
  })
  test('拒绝非 http(s)', () => {
    expect(() => normalizeDeepSeekBase('ftp://x.com')).toThrow(WebToolError)
    expect(() => normalizeDeepSeekBase('not a url')).toThrow(WebToolError)
  })
  test('官方地址才允许复用渠道 Key；中转站不会泄露官方 Key', () => {
    expect(isOfficialDeepSeekToolsBase(undefined)).toBe(true)
    expect(isOfficialDeepSeekToolsBase('')).toBe(true)
    expect(isOfficialDeepSeekToolsBase('https://api.deepseek.com/v1')).toBe(true)
    expect(isOfficialDeepSeekToolsBase('https://www.hejuapi.com/v1')).toBe(false)
    expect(resolveDeepSeekServiceKey('', '', 'sk-official')).toBe('sk-official')
    expect(resolveDeepSeekServiceKey('', 'https://api.deepseek.com/v1', 'sk-official')).toBe('sk-official')
    expect(resolveDeepSeekServiceKey('', 'https://www.hejuapi.com/v1', 'sk-official')).toBe('')
    expect(resolveDeepSeekServiceKey('sk-relay', 'https://www.hejuapi.com/v1', 'sk-official')).toBe('sk-relay')
  })
})
