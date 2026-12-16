/** 运行时翻译的纯函数部分（可单测） */

export interface TemplateEntry {
  re: RegExp
  out: string
  /** 模板中最长的一段字面中文，用于快速预筛 */
  anchor: string
  literalLength: number
}

export function normalizeKey(text: string): string {
  return text.replace(/[ \t\r\f\v\u00a0]+/g, ' ').replace(/ *\n */g, '\n').trim()
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 把 {0}/{1} 模板编译成正则；字面部分太短（< 2 个汉字）的模板不用，避免误伤 */
export function buildTemplates(dict: Record<string, string>): TemplateEntry[] {
  const list: TemplateEntry[] = []
  for (const [rawKey, out] of Object.entries(dict)) {
    const key = normalizeKey(rawKey)
    if (!/\{\d+\}/.test(key)) continue
    const parts = key.split(/\{\d+\}/)
    const literal = parts.join('')
    const cjk = literal.match(/[\u4e00-\u9fff]/g)?.length ?? 0
    if (cjk < 2) continue
    const order = [...key.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]))
    let pattern = '^'
    parts.forEach((p, i) => {
      pattern += escapeRe(p)
      if (i < order.length) pattern += `(?<p${i}>[\\s\\S]+?)`
    })
    pattern += '$'
    // 输出里的 {n} 换成对应捕获组的序号
    const outMapped = out.replace(/\{(\d+)\}/g, (_m, n: string) => {
      const idx = order.indexOf(Number(n))
      return idx >= 0 ? `{#${idx}}` : _m
    })
    const anchor = parts.reduce((a, b) => (b.length > a.length ? b : a), '').trim()
    try {
      list.push({ re: new RegExp(pattern), out: outMapped, anchor, literalLength: literal.length })
    } catch {
      /* 忽略无法编译的模板 */
    }
  }
  return list.sort((a, b) => b.literalLength - a.literalLength)
}

/** 用模板翻译；占位符的值若本身是可翻译的中文（如状态名）也一并翻译 */
export function translateTemplateList(key: string, templates: TemplateEntry[], translatePart: (s: string) => string = (s) => s): string | null {
  for (const tpl of templates) {
    if (tpl.anchor && !key.includes(tpl.anchor)) continue
    const m = tpl.re.exec(key)
    if (!m) continue
    const groups = m.slice(1)
    return tpl.out.replace(/\{#(\d+)\}/g, (_x, i: string) => translatePart(groups[Number(i)] ?? ''))
  }
  return null
}
