/**
 * 文献接口模拟（OpenAlex / Semantic Scholar / arXiv / Crossref / DataCite），单测与宿主端到端共用。
 * 语料是几篇真实论文；查不到的 DOI / arXiv ID / 标题按真实接口的方式返回 404 或空结果，
 * 用来验证核验能抓住编造的引用。控制：down 集合里的来源返回 503。
 */
export interface MockWork { title: string; authors: string[]; year: number; venue: string; doi?: string; arxivId?: string; abstract: string; cites: number }

export const MOCK_CORPUS: MockWork[] = [
  { title: 'Attention Is All You Need', authors: ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar'], year: 2017, venue: 'Advances in Neural Information Processing Systems', arxivId: '1706.03762', doi: '10.48550/arxiv.1706.03762', abstract: 'We propose the Transformer, a model architecture based solely on attention mechanisms. On WMT 2014 English-to-German translation it achieves 28.4 BLEU, improving over the best results by over 2 BLEU.', cites: 120000 },
  { title: 'Deep learning for crop yield prediction: a systematic literature review', authors: ['Thomas van Klompenburg', 'Ayalew Kassahun', 'Cagatay Catal'], year: 2020, venue: 'Computers and Electronics in Agriculture', doi: '10.1016/j.compag.2020.105709', abstract: 'Machine learning is an important decision support tool for crop yield prediction. This systematic review of 50 studies finds that CNN is the most widely used deep learning algorithm and that temperature, rainfall and soil type are the most used features.', cites: 900 },
  { title: 'Crop yield prediction using machine learning: A systematic literature review', authors: ['Thomas van Klompenburg', 'Ayalew Kassahun', 'Cagatay Catal'], year: 2020, venue: 'Computers and Electronics in Agriculture', doi: '10.1016/j.compag.2020.105709x', abstract: 'Crop yield prediction is an essential task for decision makers. We review machine learning algorithms used for crop yield prediction; neural networks are the most frequently used.', cites: 1200 },
  { title: 'A CNN-RNN framework for crop yield prediction', authors: ['Saeed Khaki', 'Lizhi Wang', 'Sotirios V. Archontoulis'], year: 2020, venue: 'Frontiers in Plant Science', doi: '10.3389/fpls.2019.01750', abstract: 'We present a CNN-RNN framework for crop yield prediction using environmental data and management practices. The model achieved RMSE of 9% and 8% of the average yields for corn and soybean in the US Corn Belt.', cites: 400 },
  { title: 'Transfer learning for remote sensing based crop yield estimation with limited labels', authors: ['Anna Li', 'Bo Chen'], year: 2023, venue: 'arXiv', arxivId: '2301.01234', abstract: 'Labeled yield data are scarce in developing regions. We study transfer learning from data-rich regions and find domain shift reduces accuracy substantially; few-shot fine tuning recovers part of the gap.', cites: 12 },
  { title: 'Satellite imagery and weather data fusion for county-level maize yield forecasting', authors: ['Jun Wang', 'Li Zhang', 'Mei Liu'], year: 2022, venue: 'Remote Sensing of Environment', doi: '10.1016/j.rse.2022.113000', abstract: 'We fuse MODIS vegetation indices with weather data to forecast maize yield at county level in China. Fusion models outperform single-source models; performance drops in drought years.', cites: 85 },
  { title: 'Uncertainty quantification for agricultural yield models', authors: ['Maria Garcia', 'Peter Schmidt'], year: 2021, venue: 'Agricultural Systems', doi: '10.1016/j.agsy.2021.103100', abstract: 'Most yield prediction studies report point estimates only. We show that ignoring uncertainty leads to overconfident decisions and propose conformal prediction intervals for yield models.', cites: 60 },
  { title: 'Explainable machine learning for yield forecasting under climate change', authors: ['Sara Rossi', 'Ken Ito'], year: 2024, venue: 'Environmental Research Letters', doi: '10.1088/1748-9326/ad1234', abstract: 'Black-box models are hard to trust for policy. We apply SHAP explanations to yield forecasts and find heat stress during flowering is the dominant driver; explanations disagree across model families.', cites: 20 },
]

export interface MockState { down: Set<string>; calls: Record<string, number> }

export function createMockState(): MockState { return { down: new Set(), calls: {} } }

function norm(s: string): string { return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() }

function matchQuery(w: MockWork, q: string): boolean {
  const words = norm(q).split(' ').filter((x) => x.length > 2)
  const hay = norm(`${w.title} ${w.abstract}`)
  return words.filter((x) => hay.includes(x)).length >= Math.max(1, Math.ceil(words.length / 3))
}

function bestTitle(q: string): MockWork | undefined {
  const nq = norm(q)
  return MOCK_CORPUS.find((w) => norm(w.title) === nq) ?? MOCK_CORPUS.find((w) => norm(w.title).includes(nq) || nq.includes(norm(w.title)))
}

const oa = (w: MockWork, i: number): Record<string, unknown> => {
  const words = w.abstract.split(' ')
  const inv: Record<string, number[]> = {}
  words.forEach((x, k) => { (inv[x] ??= []).push(k) })
  return { id: `https://openalex.org/W${1000 + i}`, doi: w.doi ? `https://doi.org/${w.doi}` : null, display_name: w.title, publication_year: w.year, authorships: w.authors.map((a) => ({ author: { display_name: a } })), primary_location: { source: { display_name: w.venue } }, cited_by_count: w.cites, abstract_inverted_index: inv, ids: w.arxivId ? { arxiv: `https://arxiv.org/abs/${w.arxivId}` } : {} }
}
const s2 = (w: MockWork, i: number): Record<string, unknown> => ({ paperId: `s2-${i}`, title: w.title, year: w.year, venue: w.venue, abstract: w.abstract, citationCount: w.cites, authors: w.authors.map((name) => ({ name })), externalIds: { DOI: w.doi, ArXiv: w.arxivId }, url: `https://www.semanticscholar.org/paper/s2-${i}` })
const cr = (w: MockWork): Record<string, unknown> => ({ DOI: w.doi, title: [w.title], author: w.authors.map((a) => { const p = a.split(' '); return { given: p.slice(0, -1).join(' '), family: p[p.length - 1] } }), issued: { 'date-parts': [[w.year]] }, 'container-title': [w.venue], 'is-referenced-by-count': w.cites, abstract: `<jats:p>${w.abstract}</jats:p>` })
const atom = (ws: MockWork[]): string => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">${ws.map((w) => `<entry><id>http://arxiv.org/abs/${w.arxivId}v1</id><published>${w.year}-01-01T00:00:00Z</published><title>${w.title}</title><summary>${w.abstract}</summary>${w.authors.map((a) => `<author><name>${a}</name></author>`).join('')}<link title="pdf" href="http://arxiv.org/pdf/${w.arxivId}v1" type="application/pdf"/></entry>`).join('')}</feed>`

/** 处理一个请求 URL（路径前缀 /openalex /s2 /arxiv /crossref /datacite） */
export function mockScholarResponse(rawUrl: string, state: MockState): Response {
  const u = new URL(rawUrl)
  const [, svc] = u.pathname.split('/')
  state.calls[svc!] = (state.calls[svc!] ?? 0) + 1
  if (state.down.has(svc!)) return new Response('unavailable', { status: 503 })
  const path = u.pathname.slice(svc!.length + 1)
  const q = u.searchParams
  if (svc === 'openalex' && path === '/works') {
    const f = q.get('filter') ?? ''
    if (f.startsWith('title.search:')) { const w = bestTitle(f.slice(13)); return Response.json({ results: w ? [oa(w, MOCK_CORPUS.indexOf(w))] : [] }) }
    return Response.json({ results: MOCK_CORPUS.map(oa).filter((_, i) => matchQuery(MOCK_CORPUS[i]!, q.get('search') ?? '')) })
  }
  if (svc === 's2' && path === '/graph/v1/paper/search') return Response.json({ data: MOCK_CORPUS.map(s2).filter((_, i) => matchQuery(MOCK_CORPUS[i]!, q.get('query') ?? '')) })
  if (svc === 's2' && path === '/graph/v1/paper/search/match') { const w = bestTitle(q.get('query') ?? ''); return w ? Response.json({ data: [s2(w, MOCK_CORPUS.indexOf(w))] }) : Response.json({ error: 'Title match not found' }, { status: 404 }) }
  if (svc === 'arxiv' && path === '/api/query') {
    const idList = q.get('id_list')
    if (idList) { const w = MOCK_CORPUS.find((x) => x.arxivId === idList); return new Response(w ? atom([w]) : '<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/api/errors#incorrect_id</id><title>Error</title></entry></feed>') }
    const sq = (q.get('search_query') ?? '').replace(/all:/g, ' ').replace(/AND/g, ' ')
    return new Response(atom(MOCK_CORPUS.filter((w) => w.arxivId && matchQuery(w, sq))))
  }
  if (svc === 'crossref' && path === '/works') return Response.json({ message: { items: MOCK_CORPUS.filter((w) => w.doi && !w.doi.startsWith('10.48550') && matchQuery(w, q.get('query.bibliographic') ?? '')).map(cr) } })
  if (svc === 'crossref' && path.startsWith('/works/')) { const doi = decodeURIComponent(path.slice(7)).toLowerCase(); const w = MOCK_CORPUS.find((x) => x.doi === doi && !doi.startsWith('10.48550')); return w ? Response.json({ message: cr(w) }) : new Response('Resource not found.', { status: 404 }) }
  if (svc === 'datacite' && path.startsWith('/dois/')) { const doi = decodeURIComponent(path.slice(6)).toLowerCase(); const w = MOCK_CORPUS.find((x) => x.doi === doi && doi.startsWith('10.48550')); return w ? Response.json({ data: { attributes: { titles: [{ title: w.title }], creators: w.authors.map((name) => ({ name })), publicationYear: w.year, publisher: 'arXiv' } } }) : Response.json({ errors: [{ status: '404' }] }, { status: 404 }) }
  return new Response('not found', { status: 404 })
}

export const MOCK_BASE = (origin: string): { openalex: string; semanticscholar: string; arxiv: string; crossref: string; datacite: string } => ({ openalex: `${origin}/openalex`, semanticscholar: `${origin}/s2`, arxiv: `${origin}/arxiv`, crossref: `${origin}/crossref`, datacite: `${origin}/datacite` })
