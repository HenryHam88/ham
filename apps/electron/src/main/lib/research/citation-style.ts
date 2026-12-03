/** 参考文献格式：GB/T 7714—2015、APA 第 7 版、IEEE；正文引用标记渲染；BibTeX 生成 */
import type { CitationStyle, Paper } from '@proma/shared'
/** 与 text.ts 的 hasCjk 相同；这里不引用 text.ts，便于界面直接复用本文件（text.ts 依赖 node:crypto） */
function hasCjk(s: string): boolean { return /\p{Script=Han}/u.test(s) }

function splitName(full: string): { given: string; family: string } {
  const s = full.trim()
  if (s.includes(',')) { const [family, given] = s.split(',', 2); return { family: family!.trim(), given: (given ?? '').trim() } }
  if (hasCjk(s)) return { family: s, given: '' }
  const parts = s.split(/\s+/)
  return { family: parts.pop() ?? s, given: parts.join(' ') }
}

function initials(given: string, withDots: boolean): string {
  return given.split(/[\s-]+/).filter(Boolean).map((g) => g[0]!.toUpperCase() + (withDots ? '.' : '')).join(withDots ? ' ' : '')
}

function gbAuthors(authors: string[]): string {
  if (!authors.length) return '佚名'
  const fmt = authors.slice(0, 3).map((a) => { const { family, given } = splitName(a); return hasCjk(a) ? a : `${family.toUpperCase()} ${initials(given, false)}`.trim() })
  return fmt.join(', ') + (authors.length > 3 ? (hasCjk(authors[0]!) ? ', 等' : ', et al') : '')
}

function apaAuthors(authors: string[]): string {
  if (!authors.length) return ''
  const fmt = authors.map((a) => { const { family, given } = splitName(a); return hasCjk(a) ? a : `${family}, ${initials(given, true)}`.replace(/, $/, '') })
  if (fmt.length === 1) return fmt[0]!
  if (fmt.length <= 20) return `${fmt.slice(0, -1).join(', ')}, & ${fmt[fmt.length - 1]}`
  return `${fmt.slice(0, 19).join(', ')}, … ${fmt[fmt.length - 1]}`
}

function ieeeAuthors(authors: string[]): string {
  if (!authors.length) return ''
  const fmt = authors.map((a) => { const { family, given } = splitName(a); return hasCjk(a) ? a : `${initials(given, true)} ${family}`.trim() })
  if (fmt.length > 6) return `${fmt[0]} et al.`
  if (fmt.length <= 2) return fmt.join(' and ')
  return `${fmt.slice(0, -1).join(', ')}, and ${fmt[fmt.length - 1]}`
}

function isPreprint(p: Paper): boolean { return !!p.arxivId && (!p.venue || /arxiv/i.test(p.venue)) }

/** 一条参考文献（纯文本；index 为 1 起的编号） */
export function formatReference(p: Paper, style: CitationStyle, index: number): string {
  const doi = p.doi ? `https://doi.org/${p.doi}` : ''
  const year = p.year ?? (style === 'apa' ? 'n.d.' : '')
  if (style === 'gbt7714') {
    const type = isPreprint(p) ? 'EB/OL' : p.sources.includes('web') && !p.doi ? 'EB/OL' : (p.venue ? 'J' : 'Z')
    const venue = isPreprint(p) ? `arXiv:${p.arxivId}` : (p.venue ?? '')
    const link = doi || (type === 'EB/OL' ? (p.url ?? '') : '')
    return `[${index}] ${gbAuthors(p.authors)}. ${p.title}[${type}]. ${[venue, year].filter(Boolean).join(', ')}${link ? `. ${doi ? `DOI:${p.doi}` : link}` : ''}.`.replace(/\.\./g, '.')
  }
  if (style === 'apa') {
    const a = apaAuthors(p.authors)
    const venue = isPreprint(p) ? `arXiv. https://arxiv.org/abs/${p.arxivId}` : (p.venue ? `*${p.venue}*.` : '')
    const head = a ? `${a} (${year}). ${p.title}.` : `${p.title}. (${year}).`
    return `${head} ${venue}${doi && !isPreprint(p) ? ` ${doi}` : ''}`.replace(/\s+/g, ' ').trim()
  }
  const a = ieeeAuthors(p.authors)
  const venue = isPreprint(p) ? `arXiv:${p.arxivId}` : (p.venue ? `*${p.venue}*` : '')
  return `[${index}] ${a ? `${a}, ` : ''}"${p.title}," ${[venue, year].filter(Boolean).join(', ')}${doi ? `, doi: ${p.doi}` : ''}.`.replace(/,\s*\./, '.')
}

/** 正文内引用：编号体系 [1]、[1, 3]；APA 为 (Vaswani et al., 2017; Devlin et al., 2019) */
export function formatInText(papers: Paper[], numbers: number[], style: CitationStyle): string {
  if (style === 'apa') {
    const parts = papers.map((p) => {
      const fam = p.authors.map((x) => splitName(x).family)
      const who = fam.length === 0 ? p.title.split(/\s+/).slice(0, 3).join(' ') : fam.length === 1 ? fam[0] : fam.length === 2 ? `${fam[0]} & ${fam[1]}` : `${fam[0]} et al.`
      return `${who}, ${p.year ?? 'n.d.'}`
    })
    return `(${parts.join('; ')})`
  }
  const sorted = [...numbers].sort((a, b) => a - b)
  // 连续编号合并为区间：[1-3, 5]
  const out: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j++
    out.push(j - i >= 2 ? `${sorted[i]}–${sorted[j]}` : sorted.slice(i, j + 1).join(', '))
    i = j
  }
  return `[${out.join(', ')}]`
}

export const CITE_RE = /\[@([^\]\s;]+(?:\s*;\s*@?[^\]\s;]+)*)\]/g

export function parseCiteKeys(group: string): string[] { return group.split(';').map((k) => k.trim().replace(/^@/, '')).filter(Boolean) }

/** 按正文首次出现顺序给文献编号（GB/T 7714、IEEE 顺序编码制） */
export function orderCitations(texts: string[], known: Map<string, Paper>): Paper[] {
  const seen = new Set<string>(); const out: Paper[] = []
  for (const t of texts) for (const m of t.matchAll(CITE_RE)) for (const k of parseCiteKeys(m[1]!)) {
    const p = known.get(k)
    if (p && !seen.has(k)) { seen.add(k); out.push(p) }
  }
  return out
}

/** 把正文中的 [@key] 标记渲染为目标格式；未知键保留原样（核查阶段会移除） */
export function renderCitations(text: string, ordered: Paper[], style: CitationStyle, wrap?: (rendered: string, papers: Paper[]) => string): string {
  const num = new Map(ordered.map((p, i) => [p.citeKey, i + 1]))
  return text.replace(CITE_RE, (all, g: string) => {
    const keys = parseCiteKeys(g).filter((k) => num.has(k))
    if (!keys.length) return all
    const papers = keys.map((k) => ordered[num.get(k)! - 1]!)
    const r = formatInText(papers, keys.map((k) => num.get(k)!), style)
    return wrap ? wrap(r, papers) : r
  })
}

function bibEscape(s: string): string { return s.replace(/([&%$#_])/g, '\\$1').replace(/[{}]/g, '') }

export function toBibtex(p: Paper): string {
  const type = isPreprint(p) ? 'misc' : p.venue ? 'article' : 'misc'
  const f: [string, string | undefined][] = [
    ['title', `{${bibEscape(p.title)}}`],
    ['author', p.authors.length ? p.authors.map(bibEscape).join(' and ') : undefined],
    ['year', p.year ? String(p.year) : undefined],
    [type === 'article' ? 'journal' : 'howpublished', p.venue && !isPreprint(p) ? bibEscape(p.venue) : undefined],
    ['doi', p.doi],
    ['eprint', p.arxivId], ['archivePrefix', p.arxivId ? 'arXiv' : undefined],
    ['url', p.url],
  ]
  return `@${type}{${p.citeKey},\n${f.filter(([, v]) => v).map(([k, v]) => `  ${k} = {${v}}`).join(',\n')}\n}`
}
