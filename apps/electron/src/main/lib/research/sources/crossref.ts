/** Crossref（DOI 元数据与检索）与 DataCite（Crossref 查不到的 DOI，如数据集、Zenodo） */
import type { ResearchHttp } from '../http'
import { normalizeDoi, stripTags } from '../text'
import type { RawPaper } from './common'

interface CrItem {
  DOI?: string; title?: string[]; author?: { given?: string; family?: string; name?: string }[]
  issued?: { 'date-parts'?: number[][] }; published?: { 'date-parts'?: number[][] }; 'container-title'?: string[]
  'is-referenced-by-count'?: number; abstract?: string; URL?: string; link?: { URL?: string; 'content-type'?: string }[]
}

export function mapCrossrefItem(it: CrItem): RawPaper | null {
  const title = stripTags(it.title?.[0])
  if (!title) return null
  const year = it.issued?.['date-parts']?.[0]?.[0] ?? it.published?.['date-parts']?.[0]?.[0]
  return {
    source: 'crossref', title,
    authors: (it.author ?? []).map((a) => a.name ?? [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean),
    year: year ?? undefined,
    venue: it['container-title']?.[0],
    doi: normalizeDoi(it.DOI),
    url: it.DOI ? `https://doi.org/${normalizeDoi(it.DOI)}` : it.URL,
    pdfUrl: it.link?.find((l) => l['content-type'] === 'application/pdf')?.URL,
    abstract: stripTags(it.abstract),
    citationCount: it['is-referenced-by-count'],
  }
}

export class CrossrefClient {
  constructor(private readonly http: ResearchHttp, private readonly base: string, private readonly dataciteBase: string) {}

  private mailto(prefix: '?' | '&'): string { return this.http.contactEmail ? `${prefix}mailto=${encodeURIComponent(this.http.contactEmail)}` : '' }

  async search(query: string, limit = 20, signal?: AbortSignal): Promise<RawPaper[]> {
    const url = `${this.base}/works?query.bibliographic=${encodeURIComponent(query)}&rows=${Math.min(50, limit)}&select=DOI,title,author,issued,container-title,is-referenced-by-count,abstract,URL,link${this.mailto('&')}`
    const j = await this.http.getJson<{ message?: { items?: CrItem[] } }>('crossref', url, { signal })
    return (j.message?.items ?? []).map(mapCrossrefItem).filter((x): x is RawPaper => !!x)
  }

  /** L2：DOI 解析；Crossref 404 再查 DataCite；都没有返回 null */
  async resolveDoi(doi: string, signal?: AbortSignal): Promise<{ registry: 'crossref' | 'datacite'; paper: RawPaper } | null> {
    try {
      const j = await this.http.getJson<{ message?: CrItem }>('crossref', `${this.base}/works/${encodeURIComponent(doi)}${this.mailto('?')}`, { signal })
      const p = j.message ? mapCrossrefItem(j.message) : null
      if (p) return { registry: 'crossref', paper: p }
    } catch (e) {
      if ((e as { code?: string }).code !== 'not-found') throw e
    }
    try {
      const j = await this.http.getJson<{ data?: { attributes?: { titles?: { title?: string }[]; creators?: { name?: string }[]; publicationYear?: number; publisher?: string; url?: string } } }>('datacite', `${this.dataciteBase}/dois/${encodeURIComponent(doi)}`, { signal })
      const a = j.data?.attributes
      const title = a?.titles?.[0]?.title
      if (!title) return null
      return { registry: 'datacite', paper: { source: 'crossref', title, authors: (a?.creators ?? []).map((c) => c.name ?? '').filter(Boolean), year: a?.publicationYear, venue: a?.publisher, doi, url: a?.url } }
    } catch (e) {
      if ((e as { code?: string }).code === 'not-found') return null
      throw e
    }
  }
}
