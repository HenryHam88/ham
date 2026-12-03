/**
 * 文档内联预览（纯 JS，无需 OfficeCLI / LibreOffice，安卓与桌面一致）：
 *   .doc/.dot/.wps（Word 97 二进制）→ word-extractor 提取文字
 *   .xls/.xlsm/.ods → SheetJS 读成表格
 *   .ppt（PowerPoint 97 二进制）→ 解析 OLE 复合文档里的文字记录
 *   .rtf → 内置 RTF 解析器（document-parser）
 *   .odt → 解析 content.xml，保留标题/段落/列表/表格
 *   .epub → 按阅读顺序拼接章节 HTML（小图内嵌）
 *   .csv/.tsv → 表格
 * 输出沿用 OfficePreviewResult（html 交给渲染层 DOMPurify 净化后显示）。
 */
import { readFileSync, statSync, existsSync } from 'node:fs'
import { basename, extname, posix } from 'node:path'
import AdmZip from 'adm-zip'
import { DOMParser } from '@xmldom/xmldom'
import * as XLSX from 'xlsx'
import type { OfficePreviewResult } from '@proma/shared'
import { extractTextFromFile } from './document-parser'

export const DOC_PREVIEW_EXTS = new Set(['.doc', '.dot', '.wps', '.xls', '.xlsm', '.ods', '.ppt', '.rtf', '.odt', '.epub', '.csv', '.tsv'])

const MAX_BYTES = 50 * 1024 * 1024
const MAX_SHEETS = 12
const MAX_ROWS = 1000
const MAX_COLS = 50
const MAX_SLIDES = 120
const MAX_EPUB_CHAPTERS = 300
const MAX_EPUB_HTML = 4 * 1024 * 1024
const MAX_EPUB_IMAGE = 1.5 * 1024 * 1024
const MAX_EPUB_IMAGES_TOTAL = 8 * 1024 * 1024

export class DocPreviewError extends Error {}

export const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const wrap = (kind: OfficePreviewResult['kind'], title: string, notices: string[], body: string): string =>
  `<div class="office-preview office-preview-${kind}"><div class="office-preview-title">${escapeHtml(title)}</div>${notices.length ? `<div class="office-preview-notice">${escapeHtml(notices.join('；'))}</div>` : ''}${body}</div>`

const TEXT_ONLY_NOTICE = '仅提取了文字内容，排版和图片可能与原文件不同；可用右上角「用其它应用打开」查看完整格式'

function textToHtml(text: string): string {
  const paras = text.replace(/\r\n?/g, '\n').split(/\n+/).map((p) => p.trim()).filter(Boolean)
  return paras.length > 0 ? paras.map((p) => `<p>${escapeHtml(p)}</p>`).join('') : '<div class="office-empty">没有可提取的文字内容</div>'
}

function columnName(i: number): string {
  let n = i; let s = ''
  do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1 } while (n >= 0)
  return s
}

export function renderTable(rows: string[][]): string {
  if (rows.length === 0) return '<div class="office-empty">这个表格没有可预览的数据</div>'
  const cols = Math.max(...rows.map((r) => r.length), 1)
  const head = Array.from({ length: cols }, (_, i) => `<th>${columnName(i)}</th>`).join('')
  const body = rows.map((r, ri) => `<tr><th class="office-row-heading">${ri + 1}</th>${Array.from({ length: cols }, (_, i) => `<td>${escapeHtml(r[i] ?? '')}</td>`).join('')}</tr>`).join('')
  return `<div class="office-table-wrap"><table><thead><tr><th></th>${head}</tr></thead><tbody>${body}</tbody></table></div>`
}

// ===== CSV / TSV =====

export function decodeText(buf: Buffer): string {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8')
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le')
  const utf8 = buf.toString('utf8')
  if (!utf8.includes('\uFFFD')) return utf8
  try { return new TextDecoder('gb18030').decode(buf) } catch { return utf8 }
}

export function parseCsv(text: string, delimiter: string, maxRows = Infinity, maxCols = Infinity): { rows: string[][]; truncatedRows: boolean; truncatedCols: boolean } {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let truncatedRows = false
  let truncatedCols = false
  const pushField = (): void => { if (row.length < maxCols) row.push(field); else truncatedCols = true; field = '' }
  const pushRow = (): boolean => {
    pushField()
    if (row.length > 1 || row[0] !== '') {
      if (rows.length >= maxRows) { truncatedRows = true; return false }
      rows.push(row)
    }
    row = []
    return true
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++ } else quoted = false } else field += ch
    } else if (ch === '"' && field === '') quoted = true
    else if (ch === delimiter) pushField()
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; if (!pushRow()) return { rows, truncatedRows, truncatedCols } }
    else field += ch
  }
  if (field !== '' || row.length > 0) pushRow()
  return { rows, truncatedRows, truncatedCols }
}

function detectDelimiter(ext: string, text: string): string {
  if (ext === '.tsv') return '\t'
  const first = text.split(/\r?\n/, 1)[0] ?? ''
  const count = (c: string): number => first.split(c).length - 1
  const best = [',', ';', '\t'].map((c) => [c, count(c)] as const).sort((a, b) => b[1] - a[1])[0]!
  return best[1] > 0 ? best[0] : ','
}

function convertCsv(path: string): OfficePreviewResult {
  const ext = extname(path).toLowerCase()
  const text = decodeText(readFileSync(path))
  const { rows, truncatedRows, truncatedCols } = parseCsv(text, detectDelimiter(ext, text), MAX_ROWS, MAX_COLS)
  const notices = [truncatedRows ? `只显示前 ${MAX_ROWS} 行` : '', truncatedCols ? `每行只显示前 ${MAX_COLS} 列` : ''].filter(Boolean)
  return { resolvedPath: path, kind: 'spreadsheet', html: wrap('spreadsheet', basename(path), notices, renderTable(rows)), text: rows.map((r) => r.join('\t')).join('\n') }
}

// ===== XLS / ODS（SheetJS）=====

function convertSheetJs(path: string): OfficePreviewResult {
  // SheetJS 会把任意文本当 CSV 读；先按文件头确认是 OLE（.xls）/ ZIP（.ods、改了扩展名的 xlsx）/ XML·HTML 表格
  const head = readFileSync(path).subarray(0, 8)
  const isOle = head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0
  const isZip = head[0] === 0x50 && head[1] === 0x4b
  const isMarkup = head[0] === 0x3c || (head[0] === 0xef && head[3] === 0x3c)
  if (!isOle && !isZip && !isMarkup) throw new DocPreviewError(`不是有效的${extname(path).slice(1).toUpperCase()}文件（文件头不对，可能已损坏）`)
  const wb = XLSX.read(readFileSync(path), { type: 'buffer', cellDates: true, sheetRows: MAX_ROWS + 1, dense: false })
  const names = wb.SheetNames
  if (names.length === 0) throw new DocPreviewError('表格里没有工作表')
  let truncatedRows = false
  let truncatedCols = false
  const text: string[] = []
  const sections = names.slice(0, MAX_SHEETS).map((name) => {
    const sheet = wb.Sheets[name]!
    const all = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, blankrows: false, defval: '' })
    if (all.length > MAX_ROWS) truncatedRows = true
    const rows = all.slice(0, MAX_ROWS).map((r) => {
      if (r.length > MAX_COLS) truncatedCols = true
      const cells = r.slice(0, MAX_COLS).map((c) => String(c ?? ''))
      while (cells.length > 0 && !cells[cells.length - 1]) cells.pop()
      return cells
    })
    text.push(`[${name}]`, ...rows.map((r) => r.join('\t')))
    return `<section class="office-sheet"><h3>${escapeHtml(name)}</h3>${renderTable(rows)}</section>`
  })
  const notices = [names.length > MAX_SHEETS ? `仅显示前 ${MAX_SHEETS} 个工作表` : '', truncatedRows ? `每个工作表最多显示 ${MAX_ROWS} 行` : '', truncatedCols ? `每行最多显示 ${MAX_COLS} 列` : ''].filter(Boolean)
  return { resolvedPath: path, kind: 'spreadsheet', html: wrap('spreadsheet', basename(path), notices, sections.join('')), text: text.join('\n') }
}

// ===== DOC / RTF（提取文字）=====

async function convertTextDocument(path: string): Promise<OfficePreviewResult> {
  let text: string
  try { text = await extractTextFromFile(path) } catch (e) { throw new DocPreviewError(e instanceof Error ? e.message : String(e)) }
  return { resolvedPath: path, kind: 'document', html: wrap('document', basename(path), [TEXT_ONLY_NOTICE], textToHtml(text)), text }
}

// ===== PPT（OLE 复合文档里的文字记录）=====

interface PptRecord { type: number; ver: number; instance: number; start: number; end: number }

/** 解析 PPT 记录流，按幻灯片收集文字（TextCharsAtom UTF-16LE / TextBytesAtom Latin-1） */
export function extractPptSlides(stream: Uint8Array): string[][] {
  const buf = Buffer.from(stream.buffer, stream.byteOffset, stream.byteLength)
  const slides: string[][] = []
  const outline: Array<{ id: number; texts: string[] }> = []
  const readHeader = (pos: number): PptRecord | null => {
    if (pos + 8 > buf.length) return null
    const verInst = buf.readUInt16LE(pos)
    const type = buf.readUInt16LE(pos + 2)
    const len = buf.readUInt32LE(pos + 4)
    const end = pos + 8 + len
    if (end > buf.length) return null
    return { type, ver: verInst & 0xf, instance: verInst >> 4, start: pos + 8, end }
  }
  const atomText = (r: PptRecord): string | null => {
    if (r.type === 0x0fa0) return buf.subarray(r.start, r.end).toString('utf16le').replace(/\r\n?|\v/g, '\n')
    if (r.type === 0x0fa8) return buf.subarray(r.start, r.end).toString('latin1').replace(/\r\n?|\v/g, '\n')
    return null
  }
  const walk = (from: number, to: number, sink: string[] | null, depth: number): void => {
    let pos = from
    while (pos < to && depth < 24) {
      const r = readHeader(pos)
      if (!r || r.end > to) return
      if (r.ver === 0xf) {
        if (r.type === 0x03ee) { const texts: string[] = []; walk(r.start, r.end, texts, depth + 1); slides.push(texts) }
        else if (r.type === 0x03f8 || r.type === 0x03f0 || r.type === 0x1388) { /* 母版 / 备注 / 其它：跳过 */ }
        else if (r.type === 0x0ff0 && r.instance === 0) {
          // 幻灯片文字列表：SlidePersistAtom(0x03F3) 分隔每页
          let p = r.start; let cur: { id: number; texts: string[] } | null = null
          while (p < r.end) {
            const c = readHeader(p); if (!c) break
            if (c.type === 0x03f3) { cur = { id: outline.length, texts: [] }; outline.push(cur) }
            else { const t = atomText(c); if (t && cur) cur.texts.push(t) }
            p = c.end
          }
        } else walk(r.start, r.end, sink, depth + 1)
      } else {
        const t = atomText(r)
        if (t && sink) sink.push(t)
      }
      pos = r.end
    }
  }
  walk(0, buf.length, null, 0)
  const withText = slides.filter((s) => s.length > 0)
  if (withText.length > 0 || outline.every((o) => o.texts.length === 0)) return slides
  return outline.map((o) => o.texts)
}

function convertPpt(path: string): OfficePreviewResult {
  const cfb = XLSX.CFB.read(readFileSync(path), { type: 'buffer' })
  const entry = XLSX.CFB.find(cfb, 'PowerPoint Document')
  if (!entry?.content) throw new DocPreviewError('不是有效的 PPT 文件')
  const slides = extractPptSlides(entry.content as Uint8Array)
  const shown = slides.slice(0, MAX_SLIDES)
  const text: string[] = []
  const html = shown.map((texts, i) => {
    const lines = texts.flatMap((t) => t.split('\n')).map((l) => l.trim()).filter(Boolean)
    text.push(`幻灯片 ${i + 1}`, ...lines)
    const title = lines[0] ?? '（无标题）'
    const body = lines.length > 1 ? `<ul>${lines.slice(1).map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>` : '<div class="office-empty">这页没有更多可提取文字</div>'
    return `<section class="office-slide"><div class="office-slide-index">幻灯片 ${i + 1}</div><h3>${escapeHtml(title)}</h3>${body}</section>`
  }).join('')
  const notices = [TEXT_ONLY_NOTICE.replace('排版和图片', '版式和图片'), slides.length > MAX_SLIDES ? `仅显示前 ${MAX_SLIDES} 页幻灯片` : ''].filter(Boolean)
  return { resolvedPath: path, kind: 'presentation', html: wrap('presentation', basename(path), notices, html || '<div class="office-empty">这个 PPT 没有可提取的文字内容</div>'), text: text.join('\n') }
}

// ===== ODT =====

type XNode = { nodeType: number; nodeName: string; localName?: string; childNodes: ArrayLike<XNode>; textContent: string | null; getAttribute?: (n: string) => string }
const lname = (n: XNode): string => (n.localName ?? n.nodeName.replace(/^.*:/, ''))
const children = (n: XNode): XNode[] => Array.from(n.childNodes)

function odtInline(n: XNode): string {
  let out = ''
  for (const c of children(n)) {
    if (c.nodeType === 3) { out += escapeHtml(c.textContent ?? ''); continue }
    if (c.nodeType !== 1) continue
    const name = lname(c)
    if (name === 's') out += '&nbsp;'.repeat(Math.max(1, Number(c.getAttribute?.('text:c')) || 1))
    else if (name === 'tab') out += '&emsp;'
    else if (name === 'line-break') out += '<br>'
    else if (name === 'a') out += odtInline(c)
    else if (name === 'span' || name === 'bookmark' || name === 'note' || name === 'ruby' || name === 'ruby-base') out += name === 'note' ? '' : odtInline(c)
    else if (name === 'frame' || name === 'annotation') out += ''
    else out += odtInline(c)
  }
  return out
}

function odtBlocks(n: XNode, limit: { left: number }): string {
  let out = ''
  for (const c of children(n)) {
    if (c.nodeType !== 1 || limit.left <= 0) continue
    limit.left--
    const name = lname(c)
    if (name === 'h') out += `<h${Math.min(6, Math.max(1, Number(c.getAttribute?.('text:outline-level')) || 1))}>${odtInline(c)}</h${Math.min(6, Math.max(1, Number(c.getAttribute?.('text:outline-level')) || 1))}>`
    else if (name === 'p') { const t = odtInline(c); out += t ? `<p>${t}</p>` : '' }
    else if (name === 'list') out += `<ul>${children(c).filter((x) => x.nodeType === 1 && lname(x) === 'list-item').map((li) => `<li>${odtBlocks(li, limit)}</li>`).join('')}</ul>`
    else if (name === 'table') {
      const rows = children(c).flatMap((x) => (lname(x) === 'table-row' ? [x] : ['table-header-rows', 'table-rows'].includes(lname(x)) ? children(x).filter((y) => lname(y) === 'table-row') : []))
      out += `<div class="office-table-wrap"><table><tbody>${rows.slice(0, 500).map((r) => `<tr>${children(r).filter((x) => x.nodeType === 1 && lname(x) === 'table-cell').map((cell) => `<td>${odtBlocks(cell, limit)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    } else if (name === 'section' || name === 'index-body' || name === 'table-of-content') out += odtBlocks(c, limit)
  }
  return out
}

function convertOdt(path: string): OfficePreviewResult {
  const zip = new AdmZip(path)
  const entry = zip.getEntry('content.xml')
  if (!entry) throw new DocPreviewError('不是有效的 ODT 文件（缺少 content.xml）')
  const doc = new DOMParser().parseFromString(entry.getData().toString('utf8'), 'text/xml') as unknown as { getElementsByTagName: (n: string) => ArrayLike<XNode> }
  const textRoot = doc.getElementsByTagName('office:text')[0]
  if (!textRoot) throw new DocPreviewError('ODT 里没有正文')
  const limit = { left: 20000 }
  const body = odtBlocks(textRoot, limit)
  return { resolvedPath: path, kind: 'document', html: wrap('document', basename(path), limit.left <= 0 ? ['内容过长，只显示了前面一部分'] : [], body || '<div class="office-empty">没有可提取的文字内容</div>'), text: body.replace(/<[^>]+>/g, ' ') }
}

// ===== EPUB =====

const IMG_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' }

function convertEpub(path: string): OfficePreviewResult {
  const zip = new AdmZip(path)
  const text = (name: string): string | null => { const e = zip.getEntry(name); return e ? e.getData().toString('utf8') : null }
  const container = text('META-INF/container.xml')
  const opfPath = container?.match(/full-path="([^"]+)"/)?.[1]
  const opf = opfPath ? text(opfPath) : null
  if (!opfPath || !opf) throw new DocPreviewError('不是有效的 EPUB 文件（缺少 OPF 清单）')
  const base = posix.dirname(opfPath)
  const manifest = new Map<string, { href: string; type: string }>()
  for (const m of opf.matchAll(/<item\b[^>]*>/g)) {
    const id = m[0].match(/\bid="([^"]*)"/)?.[1]; const href = m[0].match(/\bhref="([^"]*)"/)?.[1]; const type = m[0].match(/media-type="([^"]*)"/)?.[1] ?? ''
    if (id && href) manifest.set(id, { href: decodeURIComponent(href), type })
  }
  const spine = [...opf.matchAll(/<itemref\b[^>]*\bidref="([^"]*)"/g)].map((m) => m[1]!).filter((id) => manifest.has(id))
  if (spine.length === 0) throw new DocPreviewError('EPUB 里没有可阅读的章节')
  const rawTitle = opf.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/)?.[1]?.trim()
  // 转换工具常写入占位标题（Unknown Title / Untitled），这时用文件名更有用
  const title = rawTitle && !/^(unknown title|untitled|unknown)$/i.test(rawTitle) ? rawTitle : basename(path)
  let imageBudget = MAX_EPUB_IMAGES_TOTAL
  let total = 0
  const chapters: string[] = []
  for (const id of spine.slice(0, MAX_EPUB_CHAPTERS)) {
    const item = manifest.get(id)!
    const chapterPath = posix.normalize(posix.join(base, item.href))
    const raw = text(chapterPath)
    if (!raw) continue
    let body = raw.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? raw
    body = body.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '')
    body = body.replace(/<img\b[^>]*>/gi, (tag) => {
      const src = tag.match(/\bsrc="([^"]*)"/i)?.[1]
      if (!src || /^data:/i.test(src)) return tag
      const ep = posix.normalize(posix.join(posix.dirname(chapterPath), decodeURIComponent(src)))
      const e = zip.getEntry(ep)
      const mime = IMG_MIME[posix.extname(ep).toLowerCase()]
      if (!e || !mime || e.header.size > MAX_EPUB_IMAGE || imageBudget < e.header.size) return ''
      imageBudget -= e.header.size
      return `<img src="data:${mime};base64,${e.getData().toString('base64')}" alt="">`
    }).replace(/<image\b[^>]*>/gi, '')
    total += body.length
    chapters.push(body)
    if (total > MAX_EPUB_HTML) break
  }
  const notices = [spine.length > chapters.length ? '内容较长，只显示了前面的章节' : ''].filter(Boolean)
  const html = chapters.join('<hr class="epub-chapter-break">')
  return { resolvedPath: path, kind: 'document', html: wrap('document', title, notices, html), text: html.replace(/<[^>]+>/g, ' ') }
}

// ===== 入口 =====

export async function convertDocumentToHtml(path: string): Promise<OfficePreviewResult> {
  if (!existsSync(path)) throw new DocPreviewError('文件不存在')
  const st = statSync(path)
  if (st.size > MAX_BYTES) throw new DocPreviewError(`文件超过 ${MAX_BYTES / 1024 / 1024} MB，无法在此预览，请用其它应用打开`)
  if (st.size === 0) throw new DocPreviewError('文件是空的')
  const ext = extname(path).toLowerCase()
  try {
    switch (ext) {
      case '.csv': case '.tsv': return convertCsv(path)
      case '.xls': case '.xlsm': case '.ods': return convertSheetJs(path)
      case '.ppt': return convertPpt(path)
      case '.odt': return convertOdt(path)
      case '.epub': return convertEpub(path)
      case '.doc': case '.dot': case '.wps': case '.rtf': return await convertTextDocument(path)
      default: throw new DocPreviewError(`暂不支持 ${ext} 格式的预览`)
    }
  } catch (e) {
    if (e instanceof DocPreviewError) throw e
    throw new DocPreviewError(`无法解析这个${ext.slice(1).toUpperCase()}文件：${e instanceof Error ? e.message : String(e)}`)
  }
}
