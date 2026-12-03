/**
 * 多来源文献检索：并行查询已启用的来源，单个来源失败（熔断 / 网络）时降级为其余来源；
 * 合并去重（DOI → arXiv ID → 标题近似），按关键词相关度与引用数预排序。
 */
import type { LiteratureSourceId, Paper, SourceHealth } from '@proma/shared'
import { ResearchHttp, SourceError } from './http'
import { ArxivClient } from './sources/arxiv'
import { CrossrefClient } from './sources/crossref'
import { OpenAlexClient } from './sources/openalex'
import { SemanticScholarClient } from './sources/semantic-scholar'
import { resolveBaseUrls, type RawPaper, type SourceBaseUrls } from './sources/common'
import { keywordScore, makeCiteKey, normalizeArxivId, normalizeDoi, normalizeTitle, shortHash, titleSimilarity } from './text'

export const API_SOURCES: LiteratureSourceId[] = ['openalex', 'semanticscholar', 'arxiv', 'crossref']
export const ALL_SOURCES: LiteratureSourceId[] = [...API_SOURCES, 'web']

/** 联网搜索结果（由内核的联网栈提供） */
export interface WebHit { title: string; url: string; snippet?: string }
export type WebSearchFn = (query: string, count: number, signal?: AbortSignal) => Promise<WebHit[]>

export interface LiteratureClients {
  http: ResearchHttp
  openalex: OpenAlexClient
  semanticscholar: SemanticScholarClient
  arxiv: ArxivClient
  crossref: CrossrefClient
  web?: WebSearchFn
}

export function createLiteratureClients(http: ResearchHttp, opts: { base?: SourceBaseUrls; s2Key?: () => string | undefined; web?: WebSearchFn } = {}): LiteratureClients {
  const base = opts.base ?? resolveBaseUrls()
  return {
    http,
    openalex: new OpenAlexClient(http, base.openalex),
    semanticscholar: new SemanticScholarClient(http, base.semanticscholar, opts.s2Key),
    arxiv: new ArxivClient(http, base.arxiv),
    crossref: new CrossrefClient(http, base.crossref, base.datacite),
    web: opts.web,
  }
}

/** 网页结果 → 候选文献：从链接里识别 DOI / arXiv；其它作为灰色文献 */
export function webHitToRaw(h: WebHit): RawPaper | null {
  if (!h.title || !/^https?:/i.test(h.url)) return null
  const arxivId = /arxiv\.org\/(abs|pdf)\//.test(h.url) ? normalizeArxivId(h.url) : undefined
  return { source: 'web', title: h.title.replace(/\s*[-|–]\s*(arXiv|ScienceDirect|Springer|IEEE Xplore|ResearchGate|知网|百度学术).*$/i, '').trim(), authors: [], doi: normalizeDoi(h.url), arxivId, url: h.url, abstract: h.snippet }
}

export interface SourceRunResult { source: LiteratureSourceId; query: string; count: number; error?: string }

export async function searchSource(c: LiteratureClients, source: LiteratureSourceId, query: string, limit: number, signal?: AbortSignal): Promise<RawPaper[]> {
  switch (source) {
    case 'openalex': return c.openalex.search(query, limit, signal)
    case 'semanticscholar': return c.semanticscholar.search(query, limit, signal)
    case 'arxiv': return c.arxiv.search(query, limit, signal)
    case 'crossref': return c.crossref.search(query, limit, signal)
    case 'web': {
      if (!c.web) return []
      const hits = await c.web(query, Math.min(limit, 10), signal)
      return hits.map(webHitToRaw).filter((x): x is RawPaper => !!x)
    }
  }
}

/** 一条检索式查所有启用来源；失败的来源记录错误，不影响其它来源 */
export async function searchAll(c: LiteratureClients, query: string, enabled: Record<LiteratureSourceId, boolean>, limit: number, signal?: AbortSignal): Promise<{ papers: RawPaper[]; runs: SourceRunResult[] }> {
  const sources = ALL_SOURCES.filter((s) => enabled[s] && (s !== 'web' || !!c.web))
  const settled = await Promise.all(sources.map(async (s): Promise<{ s: LiteratureSourceId; r?: RawPaper[]; e?: string }> => {
    try { return { s, r: await searchSource(c, s, query, limit, signal) } } catch (e) {
      if (signal?.aborted) throw e
      return { s, e: e instanceof SourceError ? e.message : (e instanceof Error ? e.message : String(e)) }
    }
  }))
  return {
    papers: settled.flatMap((x) => x.r ?? []),
    runs: settled.map((x) => ({ source: x.s, query, count: x.r?.length ?? 0, error: x.e })),
  }
}

export function sourceHealth(c: LiteratureClients, enabled: Record<LiteratureSourceId, boolean>): SourceHealth[] {
  return c.http.health(ALL_SOURCES, enabled)
}

function pickLonger(a?: string, b?: string): string | undefined { return (b?.length ?? 0) > (a?.length ?? 0) ? b : a }

function rawId(r: { doi?: string; arxivId?: string; openalexId?: string; s2Id?: string; title: string; year?: number }): string {
  if (r.doi) return `doi:${r.doi}`
  if (r.arxivId) return `arxiv:${r.arxivId}`
  return `t:${shortHash(normalizeTitle(r.title) + (r.year ?? ''))}`
}

/** 把一条候选合并进现有文献（补齐缺失字段、合并来源） */
export function mergeInto(p: Paper, r: RawPaper): Paper {
  return {
    ...p,
    title: p.title.length >= 8 ? p.title : r.title,
    authors: p.authors.length ? p.authors : r.authors,
    year: p.year ?? r.year,
    venue: p.venue && p.venue !== 'arXiv' ? p.venue : (r.venue ?? p.venue),
    doi: p.doi ?? r.doi,
    arxivId: p.arxivId ?? r.arxivId,
    openalexId: p.openalexId ?? r.openalexId,
    s2Id: p.s2Id ?? r.s2Id,
    url: p.url ?? r.url,
    pdfUrl: p.pdfUrl ?? r.pdfUrl,
    abstract: pickLonger(p.abstract, r.source === 'web' ? undefined : r.abstract) ?? p.abstract ?? r.abstract,
    citationCount: Math.max(p.citationCount ?? 0, r.citationCount ?? 0) || p.citationCount || r.citationCount,
    sources: p.sources.includes(r.source) ? p.sources : [...p.sources, r.source],
  }
}

/**
 * 去重合并：先按 DOI、arXiv ID 精确匹配，再按标题相似度 ≥ 0.92（且年份相差不超过 1）合并。
 * existing 中的文献保留原 ID 与引用键。
 */
export function dedupPapers(existing: Paper[], incoming: RawPaper[], now = Date.now()): { papers: Paper[]; added: number; merged: number } {
  const papers = existing.map((p) => ({ ...p }))
  const byDoi = new Map<string, number>(), byArxiv = new Map<string, number>()
  const keys = new Set(papers.map((p) => p.citeKey))
  const index = (p: Paper, i: number): void => { if (p.doi) byDoi.set(p.doi, i); if (p.arxivId) byArxiv.set(p.arxivId, i) }
  papers.forEach(index)
  let added = 0, merged = 0
  for (const r of incoming) {
    if (!r.title || normalizeTitle(r.title).length < 4) continue
    let at = r.doi ? byDoi.get(r.doi) : undefined
    if (at === undefined && r.arxivId) at = byArxiv.get(r.arxivId)
    if (at === undefined) {
      const nt = normalizeTitle(r.title)
      at = papers.findIndex((p) => {
        if (p.year && r.year && Math.abs(p.year - r.year) > 1) return false
        const np = normalizeTitle(p.title)
        return np === nt || (Math.min(np.length, nt.length) > 15 && titleSimilarity(np, nt) >= 0.92)
      })
      if (at < 0) at = undefined
    }
    if (at !== undefined) {
      papers[at] = mergeInto(papers[at]!, r)
      index(papers[at]!, at)
      merged++
      continue
    }
    const p: Paper = {
      id: rawId(r), citeKey: makeCiteKey(r.authors, r.year, r.title, keys), title: r.title, authors: r.authors, year: r.year, venue: r.venue,
      doi: r.doi, arxivId: r.arxivId, openalexId: r.openalexId, s2Id: r.s2Id, url: r.url, pdfUrl: r.pdfUrl, abstract: r.abstract,
      citationCount: r.citationCount, sources: [r.source], screen: 'pending', addedAt: now,
    }
    // 罕见：不同条目哈希碰撞
    if (papers.some((x) => x.id === p.id)) p.id = `${p.id}-${shortHash(r.url ?? String(now + added))}`
    papers.push(p)
    index(p, papers.length - 1)
    added++
  }
  return { papers, added, merged }
}

/** 预排序分：关键词相关度为主，引用数（对数）和新近度为辅 */
export function preScore(p: Paper, keywords: string[], nowYear = new Date().getFullYear()): number {
  const kw = keywordScore(keywords, p.title, p.abstract ?? '')
  const cites = Math.min(1, Math.log10(1 + (p.citationCount ?? 0)) / 4)
  const recency = p.year ? Math.max(0, 1 - (nowYear - p.year) / 25) : 0.3
  const hasAbstract = p.abstract && p.abstract.length > 80 ? 0.05 : 0
  return 0.7 * kw + 0.15 * cites + 0.1 * recency + hasAbstract
}
