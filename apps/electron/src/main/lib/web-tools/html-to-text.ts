/**
 * 极简 HTML → 可读文本（Markdown 风格）：去掉脚本 / 样式 / 导航等噪声，保留标题、段落、列表、链接文字与表格行。
 * 不追求完美排版，目标是让模型读到干净的正文。
 */
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…', mdash: '—', ndash: '–', middot: '·', copy: '©', reg: '®', yen: '¥', times: '×' }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m
    }
    return ENTITIES[code.toLowerCase()] ?? m
  })
}

export function extractTitle(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  return m ? decodeEntities(m[1]!.replace(/\s+/g, ' ').trim()) : ''
}

export function htmlToText(html: string): string {
  let s = html
  s = s.replace(/<!--[\s\S]*?-->/g, '')
  s = s.replace(/<(script|style|noscript|svg|template|iframe|head|canvas|form|button|select)\b[\s\S]*?<\/\1>/gi, '')
  s = s.replace(/<(nav|footer|aside)\b[\s\S]*?<\/\1>/gi, '\n')
  // 优先取 <article> / <main> 的正文
  const main = s.match(/<article\b[\s\S]*?<\/article>/i)?.[0] ?? s.match(/<main\b[\s\S]*?<\/main>/i)?.[0]
  if (main && main.length > 500) s = main
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, l: string, t: string) => `\n\n${'#'.repeat(Number(l))} ${t.replace(/<[^>]+>/g, '').trim()}\n\n`)
  s = s.replace(/<li[^>]*>/gi, '\n- ')
  s = s.replace(/<(br|hr)\s*\/?>/gi, '\n')
  s = s.replace(/<\/(p|div|section|article|ul|ol|table|blockquote|pre|header|main)>/gi, '\n\n')
  s = s.replace(/<\/(tr)>/gi, '\n')
  s = s.replace(/<\/(td|th)>/gi, ' | ')
  s = s.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, '$1')
  s = s.replace(/<[^>]+>/g, '')
  s = decodeEntities(s)
  s = s.replace(/[ \t\f\v\u00a0]+/g, ' ')
  s = s.split('\n').map((l) => l.trim()).join('\n')
  s = s.replace(/\n{3,}/g, '\n\n')
  return s.trim()
}
