/** 各文献来源统一的候选文献结构（入库前） */
import type { LiteratureSourceId } from '@proma/shared'

export interface RawPaper {
  source: LiteratureSourceId
  title: string
  authors: string[]
  year?: number
  venue?: string
  doi?: string
  arxivId?: string
  openalexId?: string
  s2Id?: string
  url?: string
  pdfUrl?: string
  abstract?: string
  citationCount?: number
}

export interface SourceBaseUrls {
  openalex: string
  semanticscholar: string
  arxiv: string
  crossref: string
  datacite: string
}

/** 默认地址；测试与 mock 通过环境变量 PROMA_RESEARCH_<SOURCE>_URL 覆盖 */
export function resolveBaseUrls(env: Record<string, string | undefined> = process.env): SourceBaseUrls {
  return {
    openalex: env.PROMA_RESEARCH_OPENALEX_URL || 'https://api.openalex.org',
    semanticscholar: env.PROMA_RESEARCH_S2_URL || 'https://api.semanticscholar.org',
    arxiv: env.PROMA_RESEARCH_ARXIV_URL || 'https://export.arxiv.org',
    crossref: env.PROMA_RESEARCH_CROSSREF_URL || 'https://api.crossref.org',
    datacite: env.PROMA_RESEARCH_DATACITE_URL || 'https://api.datacite.org',
  }
}
