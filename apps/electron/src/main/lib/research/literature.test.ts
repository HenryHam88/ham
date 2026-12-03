import { describe, expect, test } from 'bun:test'
import { ResearchHttp, SourceError, parseRetryAfter } from './http'
import { createLiteratureClients, dedupPapers, searchAll, preScore, webHitToRaw } from './literature'
import { parseArxivAtom } from './sources/arxiv'
import { mapOpenAlexWork } from './sources/openalex'
import { makeCiteKey, normalizeArxivId, normalizeDoi, titleSimilarity, invertedIndexToText } from './text'
import type { LiteratureSourceId } from '@proma/shared'

const noSleep = async (): Promise<void> => {}
const ALL: Record<LiteratureSourceId, boolean> = { openalex: true, semanticscholar: true, arxiv: true, crossref: true, web: true }

describe('文本工具', () => {
  test('DOI / arXiv 归一化', () => {
    expect(normalizeDoi('https://doi.org/10.1145/3292500.3330701.')).toBe('10.1145/3292500.3330701')
    expect(normalizeArxivId('http://arxiv.org/abs/1706.03762v5')).toBe('1706.03762')
    expect(normalizeArxivId('hep-th/9901001v2')).toBe('hep-th/9901001')
  })
  test('标题相似度', () => {
    expect(titleSimilarity('Attention Is All You Need', 'attention is all you need.')).toBe(1)
    expect(titleSimilarity('Attention Is All You Need', 'Attention is all you need!')).toBeGreaterThan(0.95)
    expect(titleSimilarity('Attention Is All You Need', 'Graph neural networks for weather')).toBeLessThan(0.5)
  })
  test('引用键唯一', () => {
    const taken = new Set<string>()
    expect(makeCiteKey(['Ashish Vaswani'], 2017, 'Attention Is All You Need', taken)).toBe('vaswani2017attention')
    expect(makeCiteKey(['A. Vaswani'], 2017, 'Attention is all you need', taken)).toBe('vaswani2017attentionb')
    expect(makeCiteKey([], undefined, 'On the', taken)).toBe('anonndwork')
  })
  test('OpenAlex 倒排摘要', () => {
    expect(invertedIndexToText({ hello: [0], world: [1, 3], big: [2] })).toBe('hello world big world')
  })
})

describe('HTTP 层：退避与熔断', () => {
  test('429 按 Retry-After 重试后成功', async () => {
    let n = 0; const waits: number[] = []
    const http = new ResearchHttp({ fetchFn: async () => (++n < 3 ? new Response('x', { status: 429, headers: { 'retry-after': '2' } }) : Response.json({ ok: 1 })), sleep: async (ms) => { waits.push(ms) }, intervals: { openalex: 0 } })
    expect(await http.getJson<unknown>('openalex', 'http://x')).toEqual({ ok: 1 })
    expect(n).toBe(3)
    expect(waits.filter((w) => w === 2000).length).toBe(2)
  })
  test('连续失败触发熔断，之后直接报 circuit-open', async () => {
    let n = 0
    const http = new ResearchHttp({ fetchFn: async () => { n++; return new Response('x', { status: 503 }) }, sleep: noSleep, maxRetries: 0, breakerThreshold: 2, intervals: { semanticscholar: 0 } })
    for (let i = 0; i < 2; i++) await expect(http.get('semanticscholar', 'http://x')).rejects.toBeInstanceOf(SourceError)
    const err = await http.get('semanticscholar', 'http://x').catch((e) => e)
    expect(err.code).toBe('circuit-open')
    expect(n).toBe(2)
    expect(http.health(['semanticscholar'], ALL)[0]!.state).toBe('down')
  })
  test('404 不重试不熔断', async () => {
    let n = 0
    const http = new ResearchHttp({ fetchFn: async () => { n++; return new Response('', { status: 404 }) }, sleep: noSleep, intervals: { crossref: 0 } })
    expect((await http.get('crossref', 'http://x').catch((e) => e)).code).toBe('not-found')
    expect(n).toBe(1)
  })
  test('礼貌请求头带联系邮箱', async () => {
    let ua = ''
    const http = new ResearchHttp({ contactEmail: 'me@example.com', fetchFn: async (_u, i) => { ua = (i?.headers as Record<string, string>)['User-Agent'] ?? ''; return Response.json({}) }, sleep: noSleep })
    await http.get('openalex', 'http://x')
    expect(ua).toContain('mailto:me@example.com')
  })
  test('Retry-After 日期格式', () => {
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4000)).toBe(6000)
  })
  test('限速：同一来源按最小间隔排队', async () => {
    let t = 0; const waits: number[] = []
    const http = new ResearchHttp({ fetchFn: async () => Response.json({}), now: () => t, sleep: async (ms) => { waits.push(ms); t += ms }, intervals: { arxiv: 3000 } })
    await Promise.all([http.get('arxiv', 'u'), http.get('arxiv', 'u'), http.get('arxiv', 'u')])
    expect(waits).toEqual([3000, 3000])
  })
})

const ATOM = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
<entry><id>http://arxiv.org/abs/1706.03762v7</id><published>2017-06-12T00:00:00Z</published><title>Attention Is All
 You Need</title><summary>The dominant sequence transduction models...</summary><author><name>Ashish Vaswani</name></author><author><name>Noam Shazeer</name></author>
<link title="pdf" href="http://arxiv.org/pdf/1706.03762v7" rel="related" type="application/pdf"/><arxiv:doi>10.48550/arXiv.1706.03762</arxiv:doi></entry></feed>`

describe('来源解析', () => {
  test('arXiv Atom', () => {
    const [p] = parseArxivAtom(ATOM)
    expect(p!.title).toBe('Attention Is All You Need')
    expect(p!.arxivId).toBe('1706.03762')
    expect(p!.authors).toEqual(['Ashish Vaswani', 'Noam Shazeer'])
    expect(p!.year).toBe(2017)
    expect(parseArxivAtom('<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/api/errors#x</id><title>Error</title></entry></feed>')).toEqual([])
  })
  test('OpenAlex 映射', () => {
    const p = mapOpenAlexWork({ id: 'https://openalex.org/W1', doi: 'https://doi.org/10.1234/ABC', display_name: 'T', publication_year: 2020, authorships: [{ author: { display_name: 'A B' } }], cited_by_count: 5 })
    expect(p).toMatchObject({ doi: '10.1234/abc', openalexId: 'W1', year: 2020, authors: ['A B'] })
  })
  test('网页结果识别 arXiv 链接', () => {
    expect(webHitToRaw({ title: 'Attention Is All You Need - arXiv', url: 'https://arxiv.org/abs/1706.03762' })).toMatchObject({ arxivId: '1706.03762', title: 'Attention Is All You Need' })
  })
})

describe('多来源检索与降级', () => {
  test('一个来源宕机时其它来源照常返回', async () => {
    const fetchFn = async (url: string): Promise<Response> => {
      if (url.includes('semanticscholar')) return new Response('down', { status: 503 })
      if (url.includes('openalex')) return Response.json({ results: [{ id: 'W1', doi: '10.1234/x', display_name: 'Deep Learning for Crops', publication_year: 2021 }] })
      if (url.includes('crossref')) return Response.json({ message: { items: [{ DOI: '10.1234/X', title: ['Deep learning for crops'], issued: { 'date-parts': [[2021]] } }] } })
      if (url.includes('arxiv')) return new Response(ATOM)
      return new Response('', { status: 404 })
    }
    const http = new ResearchHttp({ fetchFn, sleep: noSleep, maxRetries: 0, intervals: { openalex: 0, semanticscholar: 0, arxiv: 0, crossref: 0 } })
    const c = createLiteratureClients(http, { base: { openalex: 'http://openalex', semanticscholar: 'http://semanticscholar', arxiv: 'http://arxiv', crossref: 'http://crossref', datacite: 'http://datacite' }, web: async () => [{ title: 'Attention Is All You Need', url: 'https://arxiv.org/abs/1706.03762v2' }] })
    const r = await searchAll(c, 'deep learning', ALL, 10)
    expect(r.runs.find((x) => x.source === 'semanticscholar')!.error).toContain('503')
    const d = dedupPapers([], r.papers)
    expect(d.papers.length).toBe(2)
    expect(d.papers.find((p) => p.doi === '10.1234/x')!.sources.sort()).toEqual(['crossref', 'openalex'])
    expect(d.papers.find((p) => p.arxivId === '1706.03762')!.sources.sort()).toEqual(['arxiv', 'web'])
  })
  test('标题近似去重 + 保留已有引用键', () => {
    const first = dedupPapers([], [{ source: 'openalex', title: 'Graph Neural Networks: A Review of Methods and Applications', authors: ['Jie Zhou'], year: 2020 }])
    const second = dedupPapers(first.papers, [{ source: 'semanticscholar', title: 'Graph neural networks: a review of methods and applications.', authors: [], year: 2021, abstract: 'long abstract '.repeat(10) }])
    expect(second.papers.length).toBe(1)
    expect(second.merged).toBe(1)
    expect(second.papers[0]!.citeKey).toBe(first.papers[0]!.citeKey)
    expect(second.papers[0]!.abstract).toContain('long abstract')
  })
  test('预排序：相关文献分更高', () => {
    const [a, b] = dedupPapers([], [
      { source: 'openalex', title: 'Crop yield prediction with deep learning', authors: [], year: 2022, citationCount: 50 },
      { source: 'openalex', title: 'A history of medieval poetry', authors: [], year: 2022, citationCount: 500 },
    ]).papers
    expect(preScore(a!, ['crop yield', 'deep learning'])).toBeGreaterThan(preScore(b!, ['crop yield', 'deep learning']))
  })
})
