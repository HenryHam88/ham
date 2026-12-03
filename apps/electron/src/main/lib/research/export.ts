/**
 * 文稿导出：Word（.docx，自己生成 OOXML）、PDF（HTML → 宿主打印；安卓由 Kotlin 离屏 WebView 生成）、
 * Markdown（.md）、LaTeX（.zip，内含 .tex 与 .bib，不在手机上编译）。
 * 核查结果体现在导出里：可疑引用标红（Markdown 用 ⚠ 标注），没有支撑的句子标红。
 */
import { statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import type { ChartSpec, Manuscript, Paper, ResearchExportResult, ResearchPlan, VerificationReport } from '@proma/shared'
import { CITATION_STYLE_LABEL, MANUSCRIPT_TYPE_LABEL } from '@proma/shared'
import type { ResearchStore } from './store'
import { formatReference, orderCitations, renderCitations, toBibtex, CITE_RE, parseCiteKeys } from './citation-style'
import { hasCjk } from './text'
import { chartToSvg } from './chart-svg'

export type ExportFormat = 'docx' | 'pdf' | 'md' | 'tex'
export interface ExportOptions {
  /** 界面把 SVG 图表栅格化后的 PNG（base64，键为图表 ID），用于 Word */
  chartPngs?: Record<string, string>
  /** 导出时是否保留核查标记（默认保留） */
  marks?: boolean
}

export type PdfRenderer = (html: string, outPath: string) => Promise<void>
let pdfRenderer: PdfRenderer | null = null
/** 安卓宿主 / 桌面在启动时注入 HTML → PDF 的实现 */
export function setResearchPdfRenderer(r: PdfRenderer | null): void { pdfRenderer = r }

interface Doc {
  ms: Manuscript
  ordered: Paper[]
  byKey: Map<string, Paper>
  flaggedKeys: Set<string>
  badSentences: string[]
  charts: ChartSpec[]
  analysisNarrative?: string
  cjk: boolean
}

function load(store: ResearchStore, id: string): Doc {
  const p = store.getProject(id)
  if (!p) throw new Error('科研项目不存在')
  const ms = store.getArtifact<Manuscript>(id, 'manuscript')?.data
  if (!ms) throw new Error('还没有文稿可以导出')
  const papers = store.getPapers(id)
  const byKey = new Map(papers.map((x) => [x.citeKey, x]))
  const report = store.getArtifact<VerificationReport>(id, 'verification')?.data
  const flaggedKeys = new Set((report?.checks ?? []).filter((c) => c.status === 'suspicious').map((c) => c.citeKey))
  const badSentences = (report?.claims ?? []).filter((c) => c.support === 'unsupported').map((c) => c.text)
  const b = p.branches.find((x) => x.id === p.activeBranchId)
  const plan = b ? store.getArtifact<ResearchPlan>(id, 'plan', b.planVersion, b.id)?.data : undefined
  const ordered = orderCitations([ms.abstract, ...ms.sections.map((s) => s.content)], byKey)
  return { ms: { ...ms, style: p.citationStyle }, ordered, byKey, flaggedKeys, badSentences, charts: plan?.analysis?.charts ?? [], analysisNarrative: plan?.analysis?.narrative, cjk: hasCjk(ms.title + ms.sections.map((s) => s.heading).join('')) }
}

function safeName(s: string): string { return s.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'manuscript' }

/** 去掉文稿里已不存在于文献库的引用键（防御：用户手动编辑后可能写错） */
function cleanKeys(text: string, known: Map<string, Paper>): string {
  return text.replace(CITE_RE, (all, g: string) => { const keys = parseCiteKeys(g).filter((k) => known.has(k)); return keys.length ? `[${keys.map((k) => `@${k}`).join('; ')}]` : '' })
}

// ---------------- Markdown ----------------
export function toMarkdown(d: Doc, marks = true): string {
  const L = d.cjk
  const lines = [`# ${d.ms.title}`, '', `> ${MANUSCRIPT_TYPE_LABEL[d.ms.type]} · ${CITATION_STYLE_LABEL[d.ms.style]} · 由 Proma 科研模式生成，引用已经过四层核验`, '']
  if (d.ms.abstract) lines.push(`## ${L ? '摘要' : 'Abstract'}`, '', d.ms.abstract, '')
  for (const s of d.ms.sections) {
    let c = cleanKeys(s.content, d.byKey)
    if (marks) for (const bad of d.badSentences) if (c.includes(bad)) c = c.replace(bad, `${bad}⚠`)
    c = renderCitations(c, d.ordered, d.ms.style, (r, ps) => (marks && ps.some((x) => d.flaggedKeys.has(x.citeKey)) ? `${r}⚠` : r))
    lines.push(`## ${s.heading}`, '', c, '')
  }
  if (d.charts.length) {
    lines.push(`## ${L ? '图表' : 'Figures'}`, '')
    d.charts.forEach((c, i) => lines.push(`**${L ? '图' : 'Figure'} ${i + 1}** ${c.title}`, '', chartToSvg(c, 640, 360), ''))
  }
  lines.push(`## ${L ? '参考文献' : 'References'}`, '')
  d.ordered.forEach((p, i) => lines.push(`${d.ms.style === 'apa' ? '- ' : ''}${formatReference(p, d.ms.style, i + 1)}${marks && d.flaggedKeys.has(p.citeKey) ? ' ⚠（核验存疑）' : ''}`))
  if (marks && (d.flaggedKeys.size || d.badSentences.length)) lines.push('', L ? '> ⚠ 表示核验存疑或缺少文献支撑的内容，请人工核对。' : '> ⚠ marks content whose citation could not be fully verified or that lacks support.')
  return lines.join('\n') + '\n'
}

// ---------------- LaTeX ----------------
function texEscape(s: string): string {
  return s.replace(/\\/g, '\\textbackslash{}').replace(/([&%$#_{}])/g, '\\$1').replace(/~/g, '\\textasciitilde{}').replace(/\^/g, '\\textasciicircum{}')
}
function mdInlineToTex(s: string): string {
  return texEscape(s).replace(/\*\*(.+?)\*\*/g, '\\textbf{$1}').replace(/\*(.+?)\*/g, '\\emph{$1}')
}
export function toLatex(d: Doc, marks = true): { tex: string; bib: string } {
  const cls = d.cjk ? '\\documentclass[UTF8,a4paper,12pt]{ctexart}' : '\\documentclass[a4paper,11pt]{article}'
  const bibStyle = d.ms.style === 'apa' ? 'apalike' : d.ms.style === 'ieee' ? 'IEEEtran' : 'gbt7714-numerical'
  const body: string[] = []
  for (const s of d.ms.sections) {
    body.push(`\\section{${texEscape(s.heading)}}`)
    for (const para of cleanKeys(s.content, d.byKey).split(/\n{2,}/)) {
      // 先把引用标记换成占位，转义后再还原为 \cite
      const cites: string[] = []
      let t = para.replace(CITE_RE, (_a, g: string) => { cites.push(parseCiteKeys(g).join(',')); return `\u0000${cites.length - 1}\u0000` })
      if (marks) for (const bad of d.badSentences) { const b = bad.replace(CITE_RE, '').trim(); if (b && t.includes(b.slice(0, 20))) t = t.replace(b.slice(0, 20), `\u0001${b.slice(0, 20)}`) }
      t = t.split('\n').map((line) => (/^\s*[-*]\s+/.test(line) ? `\\item ${line.replace(/^\s*[-*]\s+/, '')}` : line)).join('\n')
      let tex = mdInlineToTex(t).replace(/\u0000(\d+)\u0000/g, (_a, n: string) => { const keys = cites[Number(n)]!; return `${marks && keys.split(',').some((k) => d.flaggedKeys.has(k)) ? '\\textcolor{red}' : ''}{\\cite{${keys}}}` })
      tex = tex.replace(/\u0001/g, marks ? '\\textcolor{red}{[?]}' : '')
      if (tex.includes('\\item ')) tex = `\\begin{itemize}\n${tex}\n\\end{itemize}`
      body.push(tex, '')
    }
  }
  const tex = `${cls}
\\usepackage[margin=2.5cm]{geometry}
\\usepackage{xcolor}
\\usepackage{hyperref}
${d.ms.style === 'gbt7714' ? '\\usepackage{gbt7714}\n' : ''}\\title{${texEscape(d.ms.title)}}
\\date{\\today}
\\begin{document}
\\maketitle
${d.ms.abstract ? `\\begin{abstract}\n${mdInlineToTex(d.ms.abstract)}\n\\end{abstract}\n` : ''}
${body.join('\n')}
${d.ms.style === 'gbt7714' ? '' : `\\bibliographystyle{${bibStyle}}\n`}\\bibliography{references}
\\end{document}
% 由 Proma 科研模式生成。GB/T 7714 需要 gbt7714 宏包（TeX Live 自带）；用 xelatex + bibtex 编译。
`
  const bib = d.ordered.map(toBibtex).join('\n\n') + '\n'
  return { tex, bib }
}

// ---------------- HTML（PDF 用） ----------------
function esc(s: string): string { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }
function mdBlockToHtml(md: string): string {
  return md.split(/\n{2,}/).map((p) => {
    const lines = p.split('\n')
    if (lines.every((l) => /^\s*[-*]\s+/.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*]\s+/, ''))}</li>`).join('')}</ul>`
    if (/^###\s+/.test(p)) return `<h3>${inline(p.replace(/^###\s+/, ''))}</h3>`
    return `<p>${inline(p).replace(/\n/g, '<br>')}</p>`
  }).join('\n')
}
function inline(s: string): string { return s.replace(/\u0002(\d+)\u0002/g, '\u0002$1\u0002').split(/(\u0002\d+\u0002|\u0003[^\u0003]*\u0003)/).map((part) => (part.startsWith('\u0002') || part.startsWith('\u0003') ? part : esc(part).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\*(.+?)\*/g, '<i>$1</i>'))).join('') }

export function toHtml(d: Doc, marks = true): string {
  const L = d.cjk
  const sections = d.ms.sections.map((s) => {
    let c = cleanKeys(s.content, d.byKey)
    const spans: string[] = []
    c = renderCitations(c, d.ordered, d.ms.style, (r, ps) => { spans.push(`<span class="cite${marks && ps.some((x) => d.flaggedKeys.has(x.citeKey)) ? ' flag' : ''}">${esc(r)}</span>`); return `\u0002${spans.length - 1}\u0002` })
    let html = mdBlockToHtml(c)
    if (marks) for (const bad of d.badSentences) { const t = esc(bad.replace(CITE_RE, '').trim()).slice(0, 30); if (t && html.includes(t)) html = html.replace(t, `<mark class="bad">${t}</mark>`) }
    html = html.replace(/\u0002(\d+)\u0002/g, (_a, n: string) => spans[Number(n)]!)
    return `<h2>${esc(s.heading)}</h2>\n${html}`
  }).join('\n')
  const charts = d.charts.map((c, i) => `<figure>${chartToSvg(c, 640, 360)}<figcaption>${L ? '图' : 'Figure'} ${i + 1} ${esc(c.title)}</figcaption></figure>`).join('\n')
  const refs = d.ordered.map((p, i) => `<li class="${marks && d.flaggedKeys.has(p.citeKey) ? 'flag' : ''}">${esc(formatReference(p, d.ms.style, i + 1)).replace(/\*(.+?)\*/g, '<i>$1</i>')}</li>`).join('\n')
  return `<!doctype html><html lang="${L ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><title>${esc(d.ms.title)}</title><style>
@page { size: A4; margin: 22mm 20mm; }
body { font-family: ${L ? '"Noto Serif CJK SC","Source Han Serif SC","Songti SC",serif' : '"Times New Roman",Georgia,serif'}; font-size: 11.5pt; line-height: 1.75; color: #111; }
h1 { font-size: 20pt; text-align: center; margin: 0 0 6pt; } .meta { text-align:center; color:#666; font-size:9.5pt; margin-bottom: 14pt; }
h2 { font-size: 14pt; margin: 16pt 0 6pt; border-bottom: 0.5pt solid #ccc; padding-bottom: 2pt; } p { margin: 0 0 8pt; text-align: justify; ${L ? 'text-indent: 2em;' : ''} }
.abstract { background: #f6f6f6; padding: 8pt 12pt; border-radius: 4pt; font-size: 10.5pt; } .cite { color: #1d4ed8; } .flag { color: #c00; } mark.bad { background: #fde2e2; color: #900; }
ol.refs, ul.refs { font-size: 9.5pt; padding-left: ${d.ms.style === 'apa' ? '0' : '0'}; list-style: none; } ol.refs li { margin-bottom: 4pt; } figure { text-align: center; margin: 10pt 0; page-break-inside: avoid; } figcaption { font-size: 9.5pt; color: #444; } svg { max-width: 100%; height: auto; }
.note { font-size: 8.5pt; color: #888; margin-top: 18pt; }
</style></head><body>
<h1>${esc(d.ms.title)}</h1><div class="meta">${MANUSCRIPT_TYPE_LABEL[d.ms.type]} · ${CITATION_STYLE_LABEL[d.ms.style]}</div>
${d.ms.abstract ? `<div class="abstract"><b>${L ? '摘要' : 'Abstract'}：</b>${esc(d.ms.abstract)}</div>` : ''}
${sections}
${charts ? `<h2>${L ? '图表' : 'Figures'}</h2>${charts}` : ''}
<h2>${L ? '参考文献' : 'References'}</h2><ol class="refs">${refs}</ol>
${marks && (d.flaggedKeys.size || d.badSentences.length) ? `<div class="note">${L ? '红色标记为核验存疑或缺少文献支撑的内容，请人工核对。' : 'Red marks content whose citation could not be fully verified or that lacks support.'}</div>` : ''}
<div class="note">Proma ${L ? '科研模式' : 'Research mode'}</div>
</body></html>`
}

// ---------------- DOCX ----------------
function x(s: string): string { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') }
interface Run { text: string; bold?: boolean; italic?: boolean; color?: string; highlight?: boolean }
function runXml(r: Run): string {
  const pr = [r.bold ? '<w:b/>' : '', r.italic ? '<w:i/>' : '', r.color ? `<w:color w:val="${r.color}"/>` : '', r.highlight ? '<w:shd w:val="clear" w:color="auto" w:fill="FDE2E2"/>' : ''].join('')
  return `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}<w:t xml:space="preserve">${x(r.text)}</w:t></w:r>`
}
function para(runs: Run[], style?: string, extra = ''): string { return `<w:p>${style || extra ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${extra}</w:pPr>` : ''}${runs.map(runXml).join('')}</w:p>` }
function mdRuns(s: string, base: Partial<Run> = {}): Run[] {
  const out: Run[] = []
  for (const part of s.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/)) {
    if (!part) continue
    if (part.startsWith('**')) out.push({ ...base, text: part.slice(2, -2), bold: true })
    else if (part.startsWith('*') && part.length > 2) out.push({ ...base, text: part.slice(1, -1), italic: true })
    else out.push({ ...base, text: part })
  }
  return out
}

export function toDocx(d: Doc, marks: boolean, chartPngs: Record<string, string>): Buffer {
  const L = d.cjk
  const zip = new AdmZip()
  const body: string[] = []
  const rels: string[] = []
  body.push(para([{ text: d.ms.title }], 'Title'))
  body.push(para([{ text: `${MANUSCRIPT_TYPE_LABEL[d.ms.type]} · ${CITATION_STYLE_LABEL[d.ms.style]}`, color: '666666' }], undefined, '<w:jc w:val="center"/>'))
  if (d.ms.abstract) { body.push(para([{ text: L ? '摘要' : 'Abstract' }], 'Heading1')); body.push(para(mdRuns(d.ms.abstract))) }
  for (const s of d.ms.sections) {
    body.push(para([{ text: s.heading }], 'Heading1'))
    for (const p of cleanKeys(s.content, d.byKey).split(/\n{2,}/)) {
      for (const line of p.split(/\n/)) {
        const bullet = /^\s*[-*]\s+/.test(line)
        const text = line.replace(/^\s*[-*]\s+/, '')
        const runs: Run[] = []
        let last = 0
        const bad = marks ? d.badSentences.map((b) => b.replace(CITE_RE, '').trim().slice(0, 30)).filter((b) => b && text.includes(b)) : []
        const pushText = (t: string): void => {
          let rest = t
          for (const b of bad) { const i = rest.indexOf(b); if (i >= 0) { runs.push(...mdRuns(rest.slice(0, i))); runs.push({ text: b, color: '990000', highlight: true }); rest = rest.slice(i + b.length) } }
          runs.push(...mdRuns(rest))
        }
        for (const m of text.matchAll(CITE_RE)) {
          pushText(text.slice(last, m.index))
          const keys = parseCiteKeys(m[1]!).filter((k) => d.byKey.has(k))
          const rendered = renderCitations(`[${keys.map((k) => `@${k}`).join('; ')}]`, d.ordered, d.ms.style)
          runs.push({ text: rendered, color: marks && keys.some((k) => d.flaggedKeys.has(k)) ? 'CC0000' : '1D4ED8' })
          last = m.index! + m[0].length
        }
        pushText(text.slice(last))
        body.push(para(bullet ? [{ text: '• ' }, ...runs] : runs, bullet ? 'ListParagraph' : undefined))
      }
    }
  }
  if (d.charts.length) {
    body.push(para([{ text: L ? '图表' : 'Figures' }], 'Heading1'))
    d.charts.forEach((c, i) => {
      const png = chartPngs[c.id] ?? c.png
      if (png) {
        const rid = `rIdImg${i + 1}`
        zip.addFile(`word/media/chart${i + 1}.png`, Buffer.from(png, 'base64'))
        rels.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/chart${i + 1}.png"/>`)
        const cx = 5486400, cy = 3086100
        body.push(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${i + 1}" name="chart${i + 1}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${i + 1}" name="chart${i + 1}.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`)
      } else {
        // 没有栅格图时用数据表代替
        body.push(para([{ text: `[${L ? '图表数据' : 'Chart data'}] ` + c.data.slice(0, 20).map((r) => Object.values(r).join(' / ')).join('；') }]))
      }
      body.push(para([{ text: `${L ? '图' : 'Figure'} ${i + 1} ${c.title}`, color: '444444' }], undefined, '<w:jc w:val="center"/>'))
    })
  }
  body.push(para([{ text: L ? '参考文献' : 'References' }], 'Heading1'))
  d.ordered.forEach((p, i) => body.push(para(mdRuns(formatReference(p, d.ms.style, i + 1), marks && d.flaggedKeys.has(p.citeKey) ? { color: 'CC0000' } : {}), 'Reference')))
  if (marks && (d.flaggedKeys.size || d.badSentences.length)) body.push(para([{ text: L ? '红色标记为核验存疑或缺少文献支撑的内容，请人工核对。' : 'Red marks unverified or unsupported content.', color: '888888' }]))
  const font = L ? '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体" w:cs="Times New Roman"/>' : '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/>'
  const heading = L ? '<w:rFonts w:eastAsia="黑体"/>' : ''
  zip.addFile('[Content_Types].xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`))
  zip.addFile('_rels/.rels', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`))
  zip.addFile('docProps/core.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${x(d.ms.title)}</dc:title><dc:creator>Proma</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`))
  zip.addFile('word/_rels/document.xml.rels', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${rels.join('')}</Relationships>`))
  zip.addFile('word/styles.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>${font}<w:sz w:val="24"/><w:lang w:val="${L ? 'en-US' : 'en-US'}" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>${L ? '<w:pPr><w:ind w:firstLineChars="200" w:firstLine="480"/><w:jc w:val="both"/></w:pPr>' : '<w:pPr><w:jc w:val="both"/></w:pPr>'}</w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:ind w:firstLine="0" w:firstLineChars="0"/><w:spacing w:after="240"/></w:pPr><w:rPr>${heading}<w:b/><w:sz w:val="36"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:ind w:firstLine="0" w:firstLineChars="0"/><w:spacing w:before="300" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr>${heading}<w:b/><w:sz w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="420" w:firstLine="0" w:firstLineChars="0"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Reference"><w:name w:val="Reference"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="420" w:hanging="420" w:firstLineChars="0"/><w:spacing w:after="60" w:line="300" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="21"/></w:rPr></w:style>
</w:styles>`))
  zip.addFile('word/document.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr></w:body></w:document>`))
  return zip.toBuffer()
}

export async function exportManuscript(store: ResearchStore, id: string, format: ExportFormat, opts: ExportOptions): Promise<ResearchExportResult> {
  const d = load(store, id)
  const marks = opts.marks !== false
  const dir = store.exportsDir(id)
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
  const base = `${safeName(d.ms.title)}-${stamp}`
  let path: string, files: string[] | undefined
  if (format === 'md') { path = join(dir, `${base}.md`); writeFileSync(path, toMarkdown(d, marks)) }
  else if (format === 'tex') {
    const { tex, bib } = toLatex(d, marks)
    const zip = new AdmZip()
    zip.addFile('main.tex', Buffer.from(tex)); zip.addFile('references.bib', Buffer.from(bib))
    zip.addFile('README.txt', Buffer.from('用 xelatex main.tex → bibtex main → xelatex ×2 编译（GB/T 7714 需要 gbt7714 宏包）。也可以直接上传到 Overleaf。\n'))
    path = join(dir, `${base}-latex.zip`); writeFileSync(path, zip.toBuffer()); files = ['main.tex', 'references.bib', 'README.txt']
  } else if (format === 'docx') { path = join(dir, `${base}.docx`); writeFileSync(path, toDocx(d, marks, opts.chartPngs ?? {})) }
  else if (format === 'pdf') {
    if (!pdfRenderer) throw new Error('当前环境不支持导出 PDF（需要在手机或桌面版上导出），可以先导出 Word 或 Markdown')
    path = join(dir, `${base}.pdf`)
    const htmlPath = join(dir, `${base}.html`)
    const html = toHtml(d, marks)
    writeFileSync(htmlPath, html)
    await pdfRenderer(html, path)
  } else throw new Error('不支持的导出格式')
  return { format, path, name: path.split('/').pop()!, size: statSync(path).size, files }
}

/** 测试用：直接取渲染文档 */
export function loadDocForTest(store: ResearchStore, id: string): Doc { return load(store, id) }
