/**
 * 四层引用核验（受 AutoResearchClaw 的 verify 启发，独立实现）：
 *  L1 标识符：arXiv ID 能在 arXiv 查到；DOI 格式合法
 *  L2 DOI 解析：Crossref，查不到再试 DataCite
 *  L3 标题匹配：Semantic Scholar / OpenAlex 按标题检索，取最高相似度（≥0.80 通过，0.50–0.80 可疑）
 *  L4 内容支撑：由质检代理（LLM）判断文献摘要/卡片是否支撑引用它的句子
 * 结论：verified / suspicious（标红保留）/ hallucinated（从文稿删除）/ skipped（来源全部不可用，无法判断，不删）
 */
import type { CitationCheck, ClaimSupport, LayerOutcome, Paper, ResearchClaim } from '@proma/shared'
import type { LiteratureClients } from './literature'
import { isValidArxivSyntax, isValidDoiSyntax, titleSimilarity } from './text'

export const TITLE_PASS = 0.8
export const TITLE_SUSPICIOUS = 0.5

export interface SupportVerdict { claimId: string; support: ClaimSupport; excerpt?: string; note?: string }
/** L4：判断一批句子是否被对应文献支撑（由质检代理实现） */
export type SupportJudge = (items: { claim: ResearchClaim; papers: Paper[] }[], signal?: AbortSignal) => Promise<SupportVerdict[]>

function errCode(e: unknown): string | undefined { return (e as { code?: string })?.code }

/** 单篇文献 L1–L3 */
export async function verifyIdentity(c: LiteratureClients, p: Paper, signal?: AbortSignal): Promise<Omit<CitationCheck, 'layers'> & { layers: Omit<CitationCheck['layers'], 'support'> }> {
  const layers: { id: LayerOutcome; doi: LayerOutcome; title: LayerOutcome } = { id: 'skip', doi: 'skip', title: 'skip' }
  const notes: string[] = []
  const titles: string[] = []
  let errors = 0

  // L1
  if (p.arxivId) {
    if (!isValidArxivSyntax(p.arxivId)) { layers.id = 'fail'; notes.push(`arXiv ID 格式不对：${p.arxivId}`) } else {
      try {
        const r = await c.arxiv.getById(p.arxivId, signal)
        if (r) { layers.id = 'pass'; titles.push(r.title) } else { layers.id = 'fail'; notes.push(`arXiv 上没有 ${p.arxivId}`) }
      } catch (e) { layers.id = 'error'; errors++; notes.push(`arXiv 暂不可用（${errCode(e) ?? 'error'}）`) }
    }
  } else if (p.doi) {
    layers.id = isValidDoiSyntax(p.doi) ? 'pass' : 'fail'
    if (layers.id === 'fail') notes.push(`DOI 格式不对：${p.doi}`)
  }

  // L2
  if (p.doi && layers.id !== 'fail') {
    try {
      const r = await c.crossref.resolveDoi(p.doi, signal)
      if (r) { layers.doi = 'pass'; titles.push(r.paper.title); notes.push(`DOI 在 ${r.registry === 'crossref' ? 'Crossref' : 'DataCite'} 登记`) } else { layers.doi = 'fail'; notes.push(`DOI ${p.doi} 在 Crossref / DataCite 都查不到`) }
    } catch (e) { layers.doi = 'error'; errors++; notes.push(`DOI 解析服务暂不可用（${errCode(e) ?? 'error'}）`) }
  }

  // L3：先用 L1/L2 拿到的权威标题比对，再按标题检索
  let best = 0, matched: string | undefined
  for (const t of titles) { const s = titleSimilarity(p.title, t); if (s > best) { best = s; matched = t } }
  if (best < TITLE_PASS) {
    for (const finder of [() => c.semanticscholar.findByTitle(p.title, signal), () => c.openalex.findByTitle(p.title, signal)]) {
      try {
        for (const r of await finder()) { const s = titleSimilarity(p.title, r.title); if (s > best) { best = s; matched = r.title } }
        if (best >= TITLE_PASS) break
      } catch (e) { if (signal?.aborted) throw e; errors++ }
    }
  }
  const searched = titles.length > 0 || errors < 2 + (p.arxivId ? 1 : 0) + (p.doi ? 1 : 0)
  if (best >= TITLE_PASS) layers.title = 'pass'
  else if (!searched && best === 0) layers.title = 'error'
  else layers.title = 'fail'
  if (matched && best < 1) notes.push(`最接近的标题（相似度 ${best.toFixed(2)}）：${matched}`)

  let status: CitationCheck['status']
  const anyFail = layers.id === 'fail' || layers.doi === 'fail'
  if (layers.title === 'pass' && !anyFail) status = 'verified'
  else if (layers.title === 'error' && !anyFail) status = 'skipped'
  else if (anyFail && best < TITLE_PASS) status = 'hallucinated'
  else if (best >= TITLE_SUSPICIOUS) status = 'suspicious'
  else status = 'hallucinated'
  // 来自检索接口的文献本身是真实的：标识符都对得上、只是标题检索不可用时不判为编造
  if (status === 'hallucinated' && !anyFail && (layers.id === 'pass' || layers.doi === 'pass')) status = 'suspicious'

  return {
    paperId: p.id, citeKey: p.citeKey, title: p.title, layers, titleSimilarity: Number(best.toFixed(3)), matchedTitle: matched,
    status, action: status === 'hallucinated' ? 'removed' : status === 'suspicious' ? 'flagged' : 'kept', detail: notes.join('；'),
  }
}

/** 并发核验多篇（每个来源仍受 HTTP 层限速） */
export async function verifyCitations(c: LiteratureClients, papers: Paper[], claims: ResearchClaim[], judge: SupportJudge | null, opts: { concurrency?: number; signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<{ checks: CitationCheck[]; claims: ResearchClaim[] }> {
  const checks: CitationCheck[] = new Array(papers.length)
  let next = 0, done = 0
  const worker = async (): Promise<void> => {
    while (next < papers.length) {
      const i = next++
      const r = await verifyIdentity(c, papers[i]!, opts.signal)
      checks[i] = { ...r, layers: { ...r.layers, support: 'skip' } }
      opts.onProgress?.(++done, papers.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 4, papers.length) }, worker))

  const byKey = new Map(papers.map((p) => [p.citeKey, p]))
  const bad = new Set(checks.filter((x) => x.status === 'hallucinated').map((x) => x.citeKey))
  const outClaims = claims.map((cl) => ({ ...cl }))
  // 引用了被判编造 / 不存在文献的句子：去掉这些引用；没有剩余引用的句子标为无支撑
  for (const cl of outClaims) {
    const unknown = cl.citeKeys.filter((k) => !byKey.has(k) || bad.has(k))
    if (unknown.length) {
      cl.citeKeys = cl.citeKeys.filter((k) => !unknown.includes(k))
      cl.note = `已删除无法核实的引用：${unknown.join(', ')}`
      if (!cl.citeKeys.length) cl.support = 'unsupported'
    }
  }
  if (judge) {
    const items = outClaims.filter((cl) => cl.citeKeys.length).map((claim) => ({ claim, papers: claim.citeKeys.map((k) => byKey.get(k)!).filter(Boolean) }))
    const verdicts = items.length ? await judge(items, opts.signal) : []
    const vmap = new Map(verdicts.map((v) => [v.claimId, v]))
    for (const cl of outClaims) {
      const v = vmap.get(cl.id)
      if (!v) continue
      cl.support = v.support
      cl.excerpt = v.excerpt
      cl.excerptPaperId = cl.citeKeys.map((k) => byKey.get(k)).find((p) => p && v.excerpt && (p.abstract ?? '').includes(v.excerpt.slice(0, 30)))?.id ?? byKey.get(cl.citeKeys[0]!)?.id
      if (v.note) cl.note = [cl.note, v.note].filter(Boolean).join('；')
    }
    // L4 汇总到每篇文献：所有引用它的句子都不被支撑 → fail
    for (const ch of checks) {
      const related = outClaims.filter((cl) => cl.citeKeys.includes(ch.citeKey) && cl.support !== 'unverified')
      if (!related.length) continue
      const ok = related.filter((cl) => cl.support === 'supported' || cl.support === 'partial').length
      ch.layers.support = ok > 0 ? 'pass' : 'fail'
      if (ok === 0 && ch.status === 'verified') { ch.status = 'suspicious'; ch.action = 'flagged'; ch.detail = [ch.detail, '文献内容不支撑引用它的句子'].filter(Boolean).join('；') }
    }
  }
  return { checks, claims: outClaims }
}
