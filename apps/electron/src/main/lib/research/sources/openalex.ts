/** OpenAlex（免费、无需 Key；带 mailto 进入礼貌池） */
import type { ResearchHttp } from '../http'
import { invertedIndexToText, normalizeArxivId, normalizeDoi } from '../text'
import type { RawPaper } from './common'

interface OaWork {
  id?: string; doi?: string | null; display_name?: string | null; title?: string | null; publication_year?: number | null
  authorships?: { author?: { display_name?: string } }[]
  primary_location?: { source?: { display_name?: string } | null; landing_page_url?: string | null; pdf_url?: string | null } | null
  best_oa_location?: { pdf_url?: string | null; landing_page_url?: string | null } | null
  open_access?: { oa_url?: string | null } | null
  cited_by_count?: number
  abstract_inverted_index?: Record<string, number[]> | null
  ids?: { arxiv?: string } | null
  locations?: { landing_page_url?: string | null }[]
}

export function mapOpenAlexWork(w: OaWork): RawPaper | null {
  const title = (w.display_name || w.title || '').trim()
  if (!title) return null
  const arxivFromLoc = (w.locations ?? []).map((l) => l.landing_page_url ?? '').find((u) => u.includes('arxiv.org'))
  const pdf = w.best_oa_location?.pdf_url || w.primary_location?.pdf_url || undefined
  return {
    source: 'openalex',
    title,
    authors: (w.authorships ?? []).map((a) => a.author?.display_name ?? '').filter(Boolean),
    year: w.publication_year ?? undefined,
    venue: w.primary_location?.source?.display_name ?? undefined,
    doi: normalizeDoi(w.doi),
    arxivId: normalizeArxivId(w.ids?.arxiv || arxivFromLoc),
    openalexId: w.id?.split('/').pop(),
    url: w.doi ? `https://doi.org/${normalizeDoi(w.doi)}` : (w.primary_location?.landing_page_url ?? w.id ?? undefined),
    pdfUrl: pdf ?? w.open_access?.oa_url ?? undefined,
    abstract: invertedIndexToText(w.abstract_inverted_index),
    citationCount: w.cited_by_count,
  }
}

export class OpenAlexClient {
  constructor(private readonly http: ResearchHttp, private readonly base: string) {}

  private mailto(): string { return this.http.contactEmail ? `&mailto=${encodeURIComponent(this.http.contactEmail)}` : '' }

  async search(query: string, limit = 25, signal?: AbortSignal): Promise<RawPaper[]> {
    const url = `${this.base}/works?search=${encodeURIComponent(query)}&per-page=${Math.min(50, limit)}${this.mailto()}`
    const j = await this.http.getJson<{ results?: OaWork[] }>('openalex', url, { signal })
    return (j.results ?? []).map(mapOpenAlexWork).filter((x): x is RawPaper => !!x)
  }

  /** 按标题找最接近的一篇（L3 标题核验） */
  async findByTitle(title: string, signal?: AbortSignal): Promise<RawPaper[]> {
    const url = `${this.base}/works?filter=title.search:${encodeURIComponent(title.replace(/[,:|]/g, ' '))}&per-page=5${this.mailto()}`
    const j = await this.http.getJson<{ results?: OaWork[] }>('openalex', url, { signal })
    return (j.results ?? []).map(mapOpenAlexWork).filter((x): x is RawPaper => !!x)
  }
}
