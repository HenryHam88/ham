/** Semantic Scholar Graph API（无 Key 时共享限额约 1 次/秒，可在设置填 Key） */
import type { ResearchHttp } from '../http'
import { normalizeArxivId, normalizeDoi } from '../text'
import type { RawPaper } from './common'

const FIELDS = 'title,year,authors,venue,externalIds,abstract,citationCount,openAccessPdf,url'

interface S2Paper {
  paperId?: string; title?: string; year?: number | null; venue?: string | null; abstract?: string | null; citationCount?: number | null; url?: string | null
  authors?: { name?: string }[]; externalIds?: { DOI?: string; ArXiv?: string } | null; openAccessPdf?: { url?: string } | null
}

export function mapS2Paper(p: S2Paper): RawPaper | null {
  if (!p.title?.trim()) return null
  return {
    source: 'semanticscholar',
    title: p.title.trim(),
    authors: (p.authors ?? []).map((a) => a.name ?? '').filter(Boolean),
    year: p.year ?? undefined,
    venue: p.venue || undefined,
    doi: normalizeDoi(p.externalIds?.DOI),
    arxivId: normalizeArxivId(p.externalIds?.ArXiv),
    s2Id: p.paperId,
    url: p.url ?? undefined,
    pdfUrl: p.openAccessPdf?.url || undefined,
    abstract: p.abstract ?? undefined,
    citationCount: p.citationCount ?? undefined,
  }
}

export class SemanticScholarClient {
  constructor(private readonly http: ResearchHttp, private readonly base: string, private readonly apiKey?: () => string | undefined) {}

  private headers(): Record<string, string> {
    const k = this.apiKey?.()
    return k ? { 'x-api-key': k } : {}
  }

  async search(query: string, limit = 20, signal?: AbortSignal): Promise<RawPaper[]> {
    const url = `${this.base}/graph/v1/paper/search?query=${encodeURIComponent(query)}&limit=${Math.min(100, limit)}&fields=${FIELDS}`
    const j = await this.http.getJson<{ data?: S2Paper[] }>('semanticscholar', url, { signal, headers: this.headers() })
    return (j.data ?? []).map(mapS2Paper).filter((x): x is RawPaper => !!x)
  }

  /** 标题最佳匹配（/paper/search/match）；无结果返回 []（接口 404） */
  async findByTitle(title: string, signal?: AbortSignal): Promise<RawPaper[]> {
    const url = `${this.base}/graph/v1/paper/search/match?query=${encodeURIComponent(title)}&fields=${FIELDS}`
    try {
      const j = await this.http.getJson<{ data?: S2Paper[] }>('semanticscholar', url, { signal, headers: this.headers() })
      return (j.data ?? []).map(mapS2Paper).filter((x): x is RawPaper => !!x)
    } catch (e) {
      if ((e as { code?: string }).code === 'not-found') return []
      throw e
    }
  }
}
