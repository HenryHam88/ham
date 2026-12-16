/**
 * rehype 插件：把消息正文里的英文单词包成 <span class="lw">，供点词查释义。
 * 跳过代码（code/pre）、公式（KaTeX 输出）、SVG、链接地址等，不改变其余渲染结构，
 * 因此公式 / 表格的横向滚动修正（mobile.css / globals.css）保持不变。
 */
interface HastNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

const WORD = /[A-Za-z](?:[A-Za-z'\u2019-]*[A-Za-z])?/g
const SKIP_TAGS = new Set(['a', 'code', 'pre', 'svg', 'math', 'script', 'style', 'kbd', 'samp', 'annotation', 'semantics'])

function classList(node: HastNode): string[] {
  const c = node.properties?.className
  return Array.isArray(c) ? c.map(String) : typeof c === 'string' ? c.split(/\s+/) : []
}

function shouldSkip(node: HastNode): boolean {
  if (node.type !== 'element') return false
  if (node.tagName && SKIP_TAGS.has(node.tagName)) return true
  return classList(node).some((c) => c.startsWith('katex') || c === 'math' || c === 'math-inline' || c === 'math-display')
}

function splitText(value: string): HastNode[] | null {
  WORD.lastIndex = 0
  if (!WORD.test(value)) return null
  WORD.lastIndex = 0
  const out: HastNode[] = []
  let last = 0
  for (const m of value.matchAll(WORD)) {
    const start = m.index ?? 0
    if (start > last) out.push({ type: 'text', value: value.slice(last, start) })
    out.push({ type: 'element', tagName: 'span', properties: { className: ['lw'] }, children: [{ type: 'text', value: m[0] }] })
    last = start + m[0].length
  }
  if (last < value.length) out.push({ type: 'text', value: value.slice(last) })
  return out
}

function walk(node: HastNode): void {
  if (!node.children || shouldSkip(node)) return
  const next: HastNode[] = []
  let changed = false
  for (const child of node.children) {
    if (child.type === 'text' && typeof child.value === 'string') {
      const parts = splitText(child.value)
      if (parts) { next.push(...parts); changed = true; continue }
    } else {
      walk(child)
    }
    next.push(child)
  }
  if (changed) node.children = next
}

export function rehypeLearnWords() {
  return (tree: HastNode): void => { walk(tree) }
}
