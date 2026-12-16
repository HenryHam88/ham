import { describe, expect, test } from 'bun:test'
import { rehypeLearnWords } from './rehype-learn-words'

type N = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: N[] }
const el = (tagName: string, children: N[], className?: string[]): N => ({ type: 'element', tagName, properties: className ? { className } : {}, children })
const text = (value: string): N => ({ type: 'text', value })
const words = (n: N): string[] => n.type === 'element' && n.tagName === 'span' && (n.properties?.className as string[] | undefined)?.includes('lw')
  ? [n.children![0]!.value!] : (n.children ?? []).flatMap(words)
const plain = (n: N): string => n.type === 'text' ? n.value! : (n.children ?? []).map(plain).join('')

describe('rehypeLearnWords', () => {
  test('包裹英文单词，保留原文本与标点', () => {
    const tree = el('root', [el('p', [text("Hello, world! It's 2026 — 中文 ok.")])])
    rehypeLearnWords()(tree)
    expect(words(tree)).toEqual(['Hello', 'world', "It's", 'ok'])
    expect(plain(tree)).toBe("Hello, world! It's 2026 — 中文 ok.")
  })

  test('跳过代码、公式、链接', () => {
    const tree = el('root', [
      el('p', [text('Use '), el('code', [text('npmInstall')]), text(' now')]),
      el('pre', [el('code', [text('const foo = bar')])]),
      el('span', [el('span', [text('alpha beta')])], ['katex']),
      el('a', [text('click here')]),
    ])
    rehypeLearnWords()(tree)
    expect(words(tree)).toEqual(['Use', 'now'])
  })
})
