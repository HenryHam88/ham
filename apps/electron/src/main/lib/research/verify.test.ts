import { describe, expect, test } from 'bun:test'
import type { Paper, ResearchClaim, LiteratureSourceId } from '@proma/shared'
import { ResearchHttp } from './http'
import { createLiteratureClients, dedupPapers, searchAll } from './literature'
import { verifyCitations, verifyIdentity } from './verify'
import { formatReference, renderCitations, orderCitations, toBibtex, formatInText } from './citation-style'
import { createMockState, mockScholarResponse, MOCK_BASE } from './__mocks__/mock-scholar'

function clients(state = createMockState()) {
  const http = new ResearchHttp({ fetchFn: async (u) => mockScholarResponse(u, state), sleep: async () => {}, maxRetries: 0, intervals: { openalex: 0, semanticscholar: 0, arxiv: 0, crossref: 0, datacite: 0 } })
  return { c: createLiteratureClients(http, { base: MOCK_BASE('http://mock') }), state }
}
const paper = (o: Partial<Paper>): Paper => ({ id: o.id ?? o.citeKey!, citeKey: o.citeKey!, title: o.title!, authors: o.authors ?? [], sources: ['web'], screen: 'included', addedAt: 0, ...o })

describe('四层引用核验', () => {
  test('真实 arXiv 论文：L1/L2/L3 全过', async () => {
    const { c } = clients()
    const r = await verifyIdentity(c, paper({ citeKey: 'v', title: 'Attention is all you need', arxivId: '1706.03762', doi: '10.48550/arxiv.1706.03762' }))
    expect(r.layers).toEqual({ id: 'pass', doi: 'pass', title: 'pass' })
    expect(r.status).toBe('verified')
    expect(r.detail).toContain('DataCite')
  })
  test('编造的 DOI + 编造的标题 → hallucinated，删除', async () => {
    const { c } = clients()
    const r = await verifyIdentity(c, paper({ citeKey: 'fake', title: 'Quantum yield forecasting with hyperdimensional soil embeddings', doi: '10.9999/fake.2023.001' }))
    expect(r.layers.doi).toBe('fail')
    expect(r.status).toBe('hallucinated')
    expect(r.action).toBe('removed')
  })
  test('编造的 arXiv ID → L1 fail', async () => {
    const { c } = clients()
    const r = await verifyIdentity(c, paper({ citeKey: 'x', title: 'Neural soil oracles', arxivId: '2405.99999' }))
    expect(r.layers.id).toBe('fail')
    expect(r.status).toBe('hallucinated')
  })
  test('真实 DOI 配错标题（张冠李戴）→ 可疑或编造，不会通过', async () => {
    const { c } = clients()
    const r = await verifyIdentity(c, paper({ citeKey: 'm', title: 'Crop yield prediction with transformers at continental scale', doi: '10.3389/fpls.2019.01750' }))
    expect(r.layers.doi).toBe('pass')
    expect(r.layers.title).toBe('fail')
    expect(r.status).not.toBe('verified')
  })
  test('只有标题、标题略有差异 → 通过', async () => {
    const { c } = clients()
    const r = await verifyIdentity(c, paper({ citeKey: 'k', title: 'A CNN-RNN Framework for Crop Yield Prediction.' }))
    expect(r.status).toBe('verified')
  })
  test('所有接口宕机 → skipped，不误删', async () => {
    const state = createMockState(); for (const s of ['openalex', 's2', 'arxiv', 'crossref', 'datacite']) state.down.add(s)
    const { c } = clients(state)
    const r = await verifyIdentity(c, paper({ citeKey: 'k', title: 'A CNN-RNN framework for crop yield prediction', doi: '10.3389/fpls.2019.01750' }))
    expect(r.status).toBe('skipped')
    expect(r.action).toBe('kept')
  })
  test('句子级：未知引用键被删，L4 由质检判定', async () => {
    const { c } = clients()
    const real = paper({ citeKey: 'khaki2020cnn', title: 'A CNN-RNN framework for crop yield prediction', doi: '10.3389/fpls.2019.01750', abstract: 'RMSE of 9% and 8%' })
    const fake = paper({ citeKey: 'fake2023', title: 'Imaginary paper about soil spirits', doi: '10.9999/nope' })
    const claims: ResearchClaim[] = [
      { id: 'c1', sectionId: 's', text: 'CNN-RNN 模型误差约为平均产量的 9%。', citeKeys: ['khaki2020cnn'], support: 'unverified' },
      { id: 'c2', sectionId: 's', text: '土壤灵性决定产量。', citeKeys: ['fake2023', 'ghost2020'], support: 'unverified' },
      { id: 'c3', sectionId: 's', text: 'CNN-RNN 能预测股价。', citeKeys: ['khaki2020cnn'], support: 'unverified' },
    ]
    const judge = async (items: { claim: ResearchClaim }[]) => items.map(({ claim }) => ({ claimId: claim.id, support: claim.id === 'c1' ? 'supported' as const : 'unsupported' as const, excerpt: claim.id === 'c1' ? 'RMSE of 9% and 8%' : undefined }))
    const r = await verifyCitations(c, [real, fake], claims, judge)
    expect(r.checks.find((x) => x.citeKey === 'fake2023')!.status).toBe('hallucinated')
    const c2 = r.claims.find((x) => x.id === 'c2')!
    expect(c2.citeKeys).toEqual([])
    expect(c2.support).toBe('unsupported')
    expect(r.claims.find((x) => x.id === 'c1')!.excerpt).toContain('9%')
    expect(r.claims.find((x) => x.id === 'c3')!.support).toBe('unsupported')
    expect(r.checks.find((x) => x.citeKey === 'khaki2020cnn')!.layers.support).toBe('pass')
  })
  test('端到端：mock 检索 + 去重得到的文献都能核验通过', async () => {
    const { c } = clients()
    const all: Record<LiteratureSourceId, boolean> = { openalex: true, semanticscholar: true, arxiv: true, crossref: true, web: false }
    const r = await searchAll(c, 'crop yield prediction', all, 20)
    const { papers } = dedupPapers([], r.papers)
    expect(papers.length).toBeGreaterThanOrEqual(4)
    const v = await verifyCitations(c, papers, [], null)
    expect(v.checks.every((x) => x.status === 'verified')).toBe(true)
  })
})

describe('引用格式', () => {
  const p1 = paper({ citeKey: 'vaswani2017attention', title: 'Attention Is All You Need', authors: ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar', 'Jakob Uszkoreit'], year: 2017, arxivId: '1706.03762', venue: 'arXiv', sources: ['arxiv'] })
  const p2 = paper({ citeKey: 'khaki2020cnn', title: 'A CNN-RNN framework for crop yield prediction', authors: ['Saeed Khaki', 'Lizhi Wang'], year: 2020, venue: 'Frontiers in Plant Science', doi: '10.3389/fpls.2019.01750', sources: ['crossref'] })
  const p3 = paper({ citeKey: 'zhang2021', title: '基于深度学习的玉米估产', authors: ['张三', '李四'], year: 2021, venue: '农业工程学报', sources: ['openalex'] })
  test('GB/T 7714', () => {
    expect(formatReference(p1, 'gbt7714', 1)).toBe('[1] VASWANI A, SHAZEER N, PARMAR N, et al. Attention Is All You Need[EB/OL]. arXiv:1706.03762, 2017.')
    expect(formatReference(p2, 'gbt7714', 2)).toBe('[2] KHAKI S, WANG L. A CNN-RNN framework for crop yield prediction[J]. Frontiers in Plant Science, 2020. DOI:10.3389/fpls.2019.01750.')
    expect(formatReference(p3, 'gbt7714', 3)).toBe('[3] 张三, 李四. 基于深度学习的玉米估产[J]. 农业工程学报, 2021.')
  })
  test('APA / IEEE', () => {
    expect(formatReference(p2, 'apa', 1)).toBe('Khaki, S., & Wang, L. (2020). A CNN-RNN framework for crop yield prediction. *Frontiers in Plant Science*. https://doi.org/10.3389/fpls.2019.01750')
    expect(formatReference(p2, 'ieee', 4)).toBe('[4] S. Khaki and L. Wang, "A CNN-RNN framework for crop yield prediction," *Frontiers in Plant Science*, 2020, doi: 10.3389/fpls.2019.01750.')
    expect(formatInText([p1, p2], [1, 2], 'apa')).toBe('(Vaswani et al., 2017; Khaki & Wang, 2020)')
    expect(formatInText([], [1, 2, 3, 5], 'ieee')).toBe('[1–3, 5]')
  })
  test('正文编号按首次出现顺序，未知键保留', () => {
    const texts = ['见 [@khaki2020cnn] 与 [@vaswani2017attention; @khaki2020cnn]，以及 [@ghost]。']
    const ordered = orderCitations(texts, new Map([p1, p2].map((p) => [p.citeKey, p])))
    expect(ordered.map((p) => p.citeKey)).toEqual(['khaki2020cnn', 'vaswani2017attention'])
    expect(renderCitations(texts[0]!, ordered, 'gbt7714')).toBe('见 [1] 与 [1, 2]，以及 [@ghost]。')
  })
  test('BibTeX', () => {
    const b = toBibtex(p2)
    expect(b).toContain('@article{khaki2020cnn,')
    expect(b).toContain('doi = {10.3389/fpls.2019.01750}')
    expect(toBibtex(p1)).toContain('eprint = {1706.03762}')
  })
})
