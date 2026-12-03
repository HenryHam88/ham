/** 文本工具：标题归一化、相似度、DOI / arXiv ID 解析、引用键生成、关键词打分（纯函数） */
import { createHash } from 'node:crypto'

export function normalizeTitle(t: string): string {
  return t.toLowerCase().normalize('NFKD').replace(/<[^>]+>/g, ' ').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

export function tokens(t: string): string[] {
  const n = normalizeTitle(t)
  const out: string[] = []
  for (const w of n.split(' ')) {
    if (!w) continue
    if (/\p{Script=Han}/u.test(w)) { for (const ch of w) if (/\p{Script=Han}/u.test(ch)) out.push(ch); else out.push(ch) } else out.push(w)
  }
  return out
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]!
}

/** 标题相似度 0–1：取「编辑距离比」与「词集合 Jaccard」的较大值 */
export function titleSimilarity(a: string, b: string): number {
  const na = normalizeTitle(a), nb = normalizeTitle(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  const lev = 1 - levenshtein(na.slice(0, 300), nb.slice(0, 300)) / Math.max(Math.min(na.length, 300), Math.min(nb.length, 300))
  const ta = new Set(tokens(na)), tb = new Set(tokens(nb))
  let inter = 0
  for (const x of ta) if (tb.has(x)) inter++
  const jac = inter / (ta.size + tb.size - inter || 1)
  return Math.max(0, Math.min(1, Math.max(lev, jac)))
}

export function normalizeDoi(raw?: string | null): string | undefined {
  if (!raw) return undefined
  const m = String(raw).trim().match(/10\.\d{4,9}\/[^\s"<>]+/i)
  return m ? m[0].replace(/[.,;)\]]+$/, '').toLowerCase() : undefined
}

export function isValidDoiSyntax(doi: string): boolean { return /^10\.\d{4,9}\/\S+$/i.test(doi) }

/** arXiv ID（新格式 2101.00001 / 旧格式 hep-th/9901001），去掉版本号 */
export function normalizeArxivId(raw?: string | null): string | undefined {
  if (!raw) return undefined
  const s = String(raw)
  const m = s.match(/(\d{4}\.\d{4,5})(v\d+)?/) || s.match(/([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?/i)
  return m ? m[1] : undefined
}

export function isValidArxivSyntax(id: string): boolean { return /^\d{4}\.\d{4,5}$/.test(id) || /^[a-z-]+(\.[A-Z]{2})?\/\d{7}$/i.test(id) }

export function shortHash(s: string): string { return createHash('sha1').update(s).digest('hex').slice(0, 10) }

const STOP = new Set(['a', 'an', 'the', 'of', 'on', 'in', 'for', 'and', 'to', 'with', 'via', 'from', 'by', 'towards', 'toward', 'is', 'are', 'using', 'based', 'at', 'as'])

/** 引用键：第一作者姓 + 年份 + 标题首个实词，如 vaswani2017attention；重复时加 b/c… */
export function makeCiteKey(authors: string[], year: number | undefined, title: string, taken: Set<string>): string {
  const first = authors[0] ?? ''
  const parts = first.trim().split(/[\s,]+/).filter(Boolean)
  let family = (first.includes(',') ? parts[0] : parts[parts.length - 1]) ?? ''
  family = family.normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()
  if (/\p{Script=Han}/u.test(family)) family = 'zh' + shortHash(first).slice(0, 4)
  const word = normalizeTitle(title).split(' ').find((w) => w.length > 2 && !STOP.has(w) && /^[a-z0-9]+$/.test(w)) ?? 'work'
  const base = `${family || 'anon'}${year ?? 'nd'}${word}`.slice(0, 40)
  let key = base
  for (let i = 0; taken.has(key); i++) key = base + String.fromCharCode(98 + (i % 24)) + (i >= 24 ? String(i) : '')
  taken.add(key)
  return key
}

/** 关键词相关度（0–1）：BM25 风格的词频饱和 + 标题加权 */
export function keywordScore(keywords: string[], title: string, abstract = ''): number {
  if (!keywords.length) return 0
  const tt = tokens(title), ta = tokens(abstract)
  const tf = (arr: string[], w: string): number => arr.filter((x) => x === w).length
  let score = 0, max = 0
  for (const kw of keywords) {
    const kws = tokens(kw).filter((w) => !STOP.has(w))
    if (!kws.length) continue
    max += 1
    let hit = 0
    for (const w of kws) {
      const f = 2.5 * tf(tt, w) + tf(ta, w)
      hit += f / (f + 1.2)
    }
    score += hit / kws.length
  }
  return max ? Math.min(1, score / max) : 0
}

/** 从 OpenAlex 的倒排索引恢复摘要 */
export function invertedIndexToText(idx?: Record<string, number[]> | null): string | undefined {
  if (!idx) return undefined
  const words: string[] = []
  for (const [w, positions] of Object.entries(idx)) for (const p of positions) words[p] = w
  const s = words.filter(Boolean).join(' ').trim()
  return s || undefined
}

export function stripTags(s?: string | null): string | undefined {
  if (!s) return undefined
  const t = s.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim()
  return t || undefined
}

/** 估算 token 数（无用量返回时）：中日韩字符约 1 token / 字，其它约 4 字符 / token */
export function estimateTokens(s: string): number {
  let cjk = 0
  for (const ch of s) if (/[\u3000-\u9fff\uac00-\ud7af]/.test(ch)) cjk++
  return Math.ceil(cjk + (s.length - cjk) / 4)
}

export function hasCjk(s: string): boolean { return /\p{Script=Han}/u.test(s) }
