/**
 * 界面语言（中文 / English）—— 运行时 DOM 翻译
 *
 * HAM 的界面文案直接写在组件里（中文）。切换到英文时，这里在页面上监听 DOM 变化，
 * 把界面文字节点和 placeholder / title / aria-label 属性按词典（en-dict.json，构建期由界面字符串抽取生成）替换成英文；
 * 切回中文时还原原文。消息正文、输入框、代码、公式等用户 / AI 内容不翻译。
 *
 * - 精确匹配：去掉首尾空白、合并空白后查表
 * - 模板匹配：词典里含 {0}/{1} 的条目转成正则（如「已选择 {0} 个文件」）
 * - React 之后改写同一节点时（characterData / 属性变化）会自动重新翻译
 */
import { translateTemplateList, type TemplateEntry, buildTemplates, normalizeKey } from './i18n-core'

export type UiLang = 'zh' | 'en'

/** 不翻译的区域：消息正文、可编辑内容、代码、公式、终端、编辑器，以及显式标注的区域 */
const EXCLUDE_SELECTOR = [
  '[data-no-i18n]', '.message-item .prose', '.learning-translation', 'textarea', 'input', '[contenteditable="true"]',
  'pre', 'code', '.katex', '.cm-editor', '.xterm', '.ProseMirror', '.monaco-editor', '.ink-mde',
].join(',')
const ATTRS = ['placeholder', 'title', 'aria-label'] as const
const CJK = /[\u4e00-\u9fff]/

let exact: Map<string, string> | null = null
let templates: TemplateEntry[] = []
let lang: UiLang = 'zh'
let observer: MutationObserver | null = null
let loading: Promise<void> | null = null

/** 文本节点：原文 / 当前写入的译文 */
const textState = new WeakMap<Text, { orig: string; out: string }>()
const touchedTexts = new Set<WeakRef<Text>>()
const attrState = new WeakMap<Element, Map<string, { orig: string; out: string }>>()
const touchedEls = new Set<WeakRef<Element>>()
let titleOrig: string | null = null

const listeners = new Set<(l: UiLang) => void>()

export function getUiLang(): UiLang {
  return lang
}

export function onUiLangChange(fn: (l: UiLang) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

async function loadDict(): Promise<void> {
  if (exact) return
  if (!loading) {
    loading = import('./en-dict.json').then((mod) => {
      const dict = (mod.default ?? mod) as Record<string, string>
      const map = new Map<string, string>()
      for (const [k, v] of Object.entries(dict)) {
        if (!/\{\d+\}/.test(k)) map.set(normalizeKey(k), v)
      }
      exact = map
      templates = buildTemplates(dict)
    })
  }
  await loading
}

/** 翻译一段界面文字（找不到时返回原文）；供 confirm / alert / 程序生成的文案使用 */
export function t(text: string): string {
  if (lang !== 'en' || !exact || !text || !CJK.test(text)) return text
  return translateString(text) ?? text
}

function translateString(text: string): string | null {
  const key = normalizeKey(text)
  if (!key) return null
  const hit = exact?.get(key)
  if (hit !== undefined) {
    const lead = text.match(/^\s*/)?.[0] ?? ''
    const trail = text.match(/\s*$/)?.[0] ?? ''
    return lead + hit + trail
  }
  const viaTemplate = translateTemplateList(key, templates, (part) => (CJK.test(part) ? (exact?.get(normalizeKey(part)) ?? part) : part))
  if (viaTemplate !== null) {
    const lead = text.match(/^\s*/)?.[0] ?? ''
    const trail = text.match(/\s*$/)?.[0] ?? ''
    return lead + viaTemplate + trail
  }
  // 多行文案：逐行查
  if (key.includes('\n')) {
    const lines = text.split('\n')
    const outLines = lines.map((l) => (CJK.test(l) ? (translateString(l) ?? l) : l))
    if (outLines.some((l, i) => l !== lines[i])) return outLines.join('\n')
  }
  return null
}

/** 排除区域内仍需翻译的界面元素：显式标记 data-i18n，或消息正文 / 代码块 / 译文区里的按钮（复制等） */
const OPT_IN_SELECTOR = '[data-i18n], button, [role="button"]'
const OPT_IN_HOSTS = '.message-item .prose, pre, .learning-translation'

function excluded(el: Element | null): boolean {
  if (!el) return false
  const ex = el.closest(EXCLUDE_SELECTOR)
  if (!ex) return false
  const optIn = el.closest(OPT_IN_SELECTOR)
  if (!optIn || optIn === ex || !ex.contains(optIn)) return true
  if (optIn.hasAttribute('data-i18n')) return false
  return !ex.matches(OPT_IN_HOSTS)
}

function handleText(node: Text): void {
  const data = node.data
  const st = textState.get(node)
  if (st && data === st.out) return
  if (!CJK.test(data)) {
    if (st) textState.delete(node)
    return
  }
  const parent = node.parentElement
  if (!parent || parent.tagName === 'SCRIPT' || parent.tagName === 'STYLE' || excluded(parent)) return
  const out = translateString(data)
  if (out === null || out === data) return
  textState.set(node, { orig: data, out })
  touchedTexts.add(new WeakRef(node))
  node.data = out
}

function handleAttr(el: Element, name: string): void {
  const value = el.getAttribute(name)
  let map = attrState.get(el)
  const st = map?.get(name)
  if (value === null) return
  if (st && value === st.out) return
  if (!CJK.test(value)) return
  if (name !== 'aria-label' && excluded(el) && el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') return
  if ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && name !== 'placeholder' && name !== 'title') return
  const out = translateString(value)
  if (out === null || out === value) return
  if (!map) { map = new Map(); attrState.set(el, map) }
  map.set(name, { orig: value, out })
  touchedEls.add(new WeakRef(el))
  el.setAttribute(name, out)
}

function walk(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) { handleText(root as Text); return }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return
  if (root.nodeType === Node.ELEMENT_NODE) {
    const el = root as Element
    for (const a of ATTRS) if (el.hasAttribute(a)) handleAttr(el, a)
  }
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  let n = tw.nextNode()
  while (n) {
    if (n.nodeType === Node.TEXT_NODE) handleText(n as Text)
    else for (const a of ATTRS) if ((n as Element).hasAttribute(a)) handleAttr(n as Element, a)
    n = tw.nextNode()
  }
}

function translateTitle(): void {
  const cur = document.title
  if (!CJK.test(cur)) return
  const out = translateString(cur)
  if (out && out !== cur) { titleOrig = cur; document.title = out }
}

function start(): void {
  if (observer || typeof document === 'undefined') return
  walk(document.body)
  translateTitle()
  observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'characterData') handleText(r.target as Text)
      else if (r.type === 'attributes' && r.attributeName) handleAttr(r.target as Element, r.attributeName)
      else for (const n of r.addedNodes) walk(n)
    }
  })
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] })
  const titleEl = document.querySelector('title')
  if (titleEl) observer.observe(titleEl, { subtree: true, childList: true, characterData: true })
}

function stopAndRestore(): void {
  observer?.disconnect()
  observer = null
  for (const ref of touchedTexts) {
    const node = ref.deref()
    const st = node && textState.get(node)
    if (node && st && node.data === st.out) node.data = st.orig
    if (node) textState.delete(node)
  }
  touchedTexts.clear()
  for (const ref of touchedEls) {
    const el = ref.deref()
    const map = el && attrState.get(el)
    if (el && map) for (const [name, st] of map) if (el.getAttribute(name) === st.out) el.setAttribute(name, st.orig)
    if (el) attrState.delete(el)
  }
  touchedEls.clear()
  if (titleOrig !== null) { document.title = titleOrig; titleOrig = null }
}

/** 切换界面语言（立即生效；切回中文时还原） */
export async function setUiLang(next: UiLang): Promise<void> {
  if (next === lang && (next === 'zh' || observer)) return
  if (next === 'en') {
    await loadDict()
    lang = 'en'
    document.documentElement.lang = 'en'
    start()
  } else {
    lang = 'zh'
    document.documentElement.lang = 'zh-CN'
    stopAndRestore()
  }
  for (const fn of listeners) fn(lang)
}

// 原生 confirm / alert / prompt 对话框的文案同样翻译
if (typeof window !== 'undefined' && !(window as unknown as { __hamI18nDialogs?: boolean }).__hamI18nDialogs) {
  ;(window as unknown as { __hamI18nDialogs?: boolean }).__hamI18nDialogs = true
  const wrap = <F extends (...args: never[]) => unknown>(fn: F | undefined): F | undefined => fn
    ? (((message?: unknown, ...rest: unknown[]) => (fn as unknown as (...a: unknown[]) => unknown).call(window, typeof message === 'string' ? t(message) : message, ...rest)) as unknown as F)
    : fn
  window.confirm = wrap(window.confirm) ?? window.confirm
  window.alert = wrap(window.alert) ?? window.alert
  window.prompt = wrap(window.prompt) ?? window.prompt
}
