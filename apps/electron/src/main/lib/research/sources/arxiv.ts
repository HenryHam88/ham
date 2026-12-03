/** arXiv（Atom 接口，官方要求 3 秒一次请求） */
import { DOMParser } from '@xmldom/xmldom'
import type { ResearchHttp } from '../http'
import { normalizeArxivId, normalizeDoi } from '../text'
import type { RawPaper } from './common'

function text(el: Element | null | undefined): string { return (el?.textContent ?? '').replace(/\s+/g, ' ').trim() }

export function parseArxivAtom(xml: string): RawPaper[] {
  const doc = new DOMParser({ errorHandler: { warning: () => {}, error: () => {}, fatalError: () => {} } }).parseFromString(xml, 'text/xml')
  const entries = Array.from(doc.getElementsByTagName('entry'))
  const out: RawPaper[] = []
  for (const e of entries) {
    const idUrl = text(e.getElementsByTagName('id')[0])
    const title = text(e.getElementsByTagName('title')[0])
    // arXiv 对不存在的 id 会返回一条标题为 Error 的条目
    if (!title || /^error$/i.test(title) || !idUrl.includes('arxiv.org/abs/')) continue
    const authors = Array.from(e.getElementsByTagName('author')).map((a) => text(a.getElementsByTagName('name')[0])).filter(Boolean)
    const published = text(e.getElementsByTagName('published')[0])
    const links = Array.from(e.getElementsByTagName('link'))
    const pdf = links.find((l) => l.getAttribute('title') === 'pdf' || l.getAttribute('type') === 'application/pdf')?.getAttribute('href') ?? undefined
    const doiEl = e.getElementsByTagName('arxiv:doi')[0]
    const jref = text(e.getElementsByTagName('arxiv:journal_ref')[0])
    const arxivId = normalizeArxivId(idUrl.split('/abs/')[1])
    out.push({
      source: 'arxiv', title, authors,
      year: published ? Number(published.slice(0, 4)) : undefined,
      venue: jref || 'arXiv',
      doi: normalizeDoi(text(doiEl)),
      arxivId,
      url: arxivId ? `https://arxiv.org/abs/${arxivId}` : idUrl,
      pdfUrl: pdf ?? (arxivId ? `https://arxiv.org/pdf/${arxivId}` : undefined),
      abstract: text(e.getElementsByTagName('summary')[0]) || undefined,
    })
  }
  return out
}

export class ArxivClient {
  constructor(private readonly http: ResearchHttp, private readonly base: string) {}

  async search(query: string, limit = 20, signal?: AbortSignal): Promise<RawPaper[]> {
    const q = query.split(/\s+/).filter(Boolean).map((w) => `all:${w}`).join('+AND+')
    const url = `${this.base}/api/query?search_query=${encodeURIComponent(q).replace(/%2B/g, '+')}&start=0&max_results=${Math.min(50, limit)}&sortBy=relevance`
    const res = await this.http.get('arxiv', url, { signal, accept: 'application/atom+xml' })
    return parseArxivAtom(await res.text())
  }

  /** L1：按 ID 查（不存在返回 null） */
  async getById(id: string, signal?: AbortSignal): Promise<RawPaper | null> {
    const res = await this.http.get('arxiv', `${this.base}/api/query?id_list=${encodeURIComponent(id)}&max_results=1`, { signal, accept: 'application/atom+xml' })
    return parseArxivAtom(await res.text())[0] ?? null
  }
}
