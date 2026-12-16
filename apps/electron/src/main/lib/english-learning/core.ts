/**
 * 英语学习模式 —— 纯逻辑（无 Electron / 网络依赖，便于单测）
 *
 * - 文本哈希与缓存键（消息 id + 内容哈希）
 * - 从 Markdown 中提取可点的英文单词（跳过代码块、行内代码、公式、链接地址）
 * - 构造翻译 / 词义 / 语法纠错提示词，并稳健解析模型返回
 * - 缓存结构（容量上限、按更新时间淘汰）
 * - 默认翻译模型选择（优先 deepseek-flash）
 */
import { createHash } from 'node:crypto'

export interface GrammarCorrection {
  original: string
  corrected: string
  note?: string
}

export interface LearningEntry {
  messageId: string
  hash: string
  /** 整条消息的中文翻译（Markdown） */
  translation?: string
  /** 单词（小写）→ 语境中的中文释义 */
  words: Record<string, string>
  /** 用户消息的语法纠错；空数组 = 没有错误 */
  grammar?: GrammarCorrection[]
  updatedAt: number
}

export const MAX_CACHE_ENTRIES = 3000
export const MAX_PRECOMPUTED_WORDS = 300

export function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)
}

export function cacheKey(messageId: string, text: string): string {
  return `${messageId}:${hashText(text)}`
}

/** 单词归一化：小写、统一撇号、去掉首尾的撇号 / 连字符 */
export function normalizeWord(word: string): string {
  return word.replace(/[\u2019\u2018]/g, "'").toLowerCase().replace(/^['-]+|['-]+$/g, '')
}

/** 去掉不该参与点词 / 统计的部分：代码块、行内代码、公式、链接地址、HTML 标签 */
export function stripNonProse(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/~~~[\s\S]*?(~~~|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\\\[[\s\S]*?\\\]/g, ' ')
    .replace(/\\\([\s\S]*?\\\)/g, ' ')
    .replace(/\$[^$\n]+\$/g, ' ')
    .replace(/\]\([^)]*\)/g, '] ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<[^>]+>/g, ' ')
}

export const WORD_RE = /[A-Za-z](?:[A-Za-z'\u2019-]*[A-Za-z])?/g

/** 提取去重后的英文单词（按首次出现顺序，最多 limit 个） */
export function extractWords(markdown: string, limit = MAX_PRECOMPUTED_WORDS): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of stripNonProse(markdown).matchAll(WORD_RE)) {
    const w = normalizeWord(m[0])
    if (!w || seen.has(w)) continue
    seen.add(w)
    out.push(w)
    if (out.length >= limit) break
  }
  return out
}

/** 是否主要是英文（拉丁字母占比 ≥ 60%，且至少两个单词）—— 决定是否显示翻译 / 做语法纠错 */
export function isMostlyEnglish(text: string): boolean {
  const prose = stripNonProse(text)
  const latin = (prose.match(/[A-Za-z]/g) ?? []).length
  const cjk = (prose.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) ?? []).length
  const words = (prose.match(WORD_RE) ?? []).length
  return words >= 2 && latin / Math.max(1, latin + cjk * 2) >= 0.6
}

// ===== 提示词 =====

export function buildTranslatePrompt(text: string): string {
  return `把下面这条消息完整翻译成简体中文。要求：
- 只输出译文，不要任何解释、前言或引号。
- 保留原有 Markdown 结构（标题、列表、表格、加粗等）。
- 代码块、行内代码、数学公式（$...$、$$...$$）、链接地址原样保留，不要翻译。
- 译文自然流畅，专业术语准确。

消息：
<<<
${text}
>>>`
}

export function buildWordsPrompt(text: string, words: string[]): string {
  return `下面是一段英文消息和其中出现的单词列表。请给出每个单词在这段消息语境中的中文意思。
要求：
- 只输出一个 JSON 对象：键是单词（与列表完全一致，小写），值是该词在此语境下的简短中文释义（2~8 个字，不要音标、例句、词性）。
- 列表里的每个单词都要有释义；专有名词给出中文名或音译。

消息：
<<<
${text}
>>>

单词列表：${JSON.stringify(words)}`
}

export function buildWordPrompt(word: string, context: string): string {
  return `单词 "${word}" 出现在下面这段话里。请只输出它在此语境中的简短中文意思（2~8 个字），不要音标、例句、词性或任何解释。

语境：
<<<
${context}
>>>`
}

export function buildGrammarPrompt(text: string): string {
  return `你是英语老师。检查下面这条英文消息的语法、用词和拼写错误（忽略口语化的标点和大小写小问题，忽略代码与专有名词）。
只输出一个 JSON 对象：{"corrections":[{"original":"有错误的原句或片段","corrected":"改正后的句子或片段","note":"用中文简短说明原因（不超过 25 字）"}]}
没有错误时输出 {"corrections":[]}。最多列出 8 处。

消息：
<<<
${text}
>>>`
}

// ===== 解析 =====

/** 从模型输出里取出 JSON 对象（容忍 ```json 包裹、前后多余文字） */
export function parseJsonObject(raw: string): Record<string, unknown> | null {
  if (!raw) return null
  let s = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '')
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  s = s.slice(start, end + 1)
  try {
    const v = JSON.parse(s)
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
  } catch {
    return null
  }
}

export function cleanMeaning(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const m = value.trim().replace(/^["'“”「」]+|["'“”「」]+$/g, '').replace(/\s+/g, ' ')
  if (!m) return null
  return m.length > 40 ? `${m.slice(0, 40)}…` : m
}

/** 解析词义表：键统一归一化；只接受有效字符串 */
export function parseWordMap(raw: string): Record<string, string> {
  const obj = parseJsonObject(raw)
  if (!obj) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(obj)) {
    const word = normalizeWord(k)
    const meaning = cleanMeaning(v)
    if (word && meaning) out[word] = meaning
  }
  return out
}

/** 解析单词释义（模型偶尔会带引号或多行，取第一行） */
export function parseSingleMeaning(raw: string): string | null {
  const line = (raw ?? '').trim().split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  return cleanMeaning(line.replace(/^(释义|意思|中文)[:：]\s*/, ''))
}

export function parseGrammar(raw: string): GrammarCorrection[] | null {
  const obj = parseJsonObject(raw)
  if (!obj || !Array.isArray(obj.corrections)) return null
  const out: GrammarCorrection[] = []
  for (const item of obj.corrections) {
    if (!item || typeof item !== 'object') continue
    const { original, corrected, note } = item as Record<string, unknown>
    if (typeof original !== 'string' || typeof corrected !== 'string') continue
    const o = original.trim()
    const c = corrected.trim()
    if (!o || !c || o === c) continue
    out.push({ original: o.slice(0, 500), corrected: c.slice(0, 500), ...(typeof note === 'string' && note.trim() ? { note: note.trim().slice(0, 80) } : {}) })
    if (out.length >= 8) break
  }
  return out
}

export function cleanTranslation(raw: string): string | null {
  let t = (raw ?? '').trim()
  t = t.replace(/^<<<\s*/, '').replace(/\s*>>>$/, '').trim()
  return t || null
}

// ===== 缓存 =====

export class LearningCache {
  private entries = new Map<string, LearningEntry>()

  constructor(private readonly max = MAX_CACHE_ENTRIES) {}

  static fromJSON(data: unknown, max = MAX_CACHE_ENTRIES): LearningCache {
    const cache = new LearningCache(max)
    const list = data && typeof data === 'object' && Array.isArray((data as { entries?: unknown }).entries)
      ? (data as { entries: unknown[] }).entries
      : []
    for (const e of list) {
      if (!e || typeof e !== 'object') continue
      const entry = e as LearningEntry
      if (typeof entry.messageId !== 'string' || typeof entry.hash !== 'string') continue
      cache.entries.set(`${entry.messageId}:${entry.hash}`, {
        messageId: entry.messageId,
        hash: entry.hash,
        translation: typeof entry.translation === 'string' ? entry.translation : undefined,
        words: entry.words && typeof entry.words === 'object' ? { ...entry.words } : {},
        grammar: Array.isArray(entry.grammar) ? entry.grammar : undefined,
        updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
      })
    }
    cache.prune()
    return cache
  }

  toJSON(): { version: 1; entries: LearningEntry[] } {
    return { version: 1, entries: [...this.entries.values()] }
  }

  get size(): number {
    return this.entries.size
  }

  get(messageId: string, text: string): LearningEntry | null {
    return this.entries.get(cacheKey(messageId, text)) ?? null
  }

  /** 合并写入（词义表合并，其余字段有值才覆盖） */
  update(messageId: string, text: string, patch: Partial<Pick<LearningEntry, 'translation' | 'words' | 'grammar'>>, now = Date.now()): LearningEntry {
    const key = cacheKey(messageId, text)
    const prev = this.entries.get(key)
    const next: LearningEntry = {
      messageId,
      hash: hashText(text),
      translation: patch.translation ?? prev?.translation,
      words: { ...(prev?.words ?? {}), ...(patch.words ?? {}) },
      grammar: patch.grammar ?? prev?.grammar,
      updatedAt: now,
    }
    this.entries.delete(key)
    this.entries.set(key, next)
    this.prune()
    return next
  }

  private prune(): void {
    if (this.entries.size <= this.max) return
    const sorted = [...this.entries.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)
    for (const [key] of sorted.slice(0, this.entries.size - this.max)) this.entries.delete(key)
  }
}

// ===== 默认模型 =====

export interface ChannelLike {
  id: string
  provider: string
  baseUrl?: string
  enabled?: boolean
  models: Array<{ id: string; enabled?: boolean }>
}

const UNSUPPORTED_PROVIDERS = new Set(['openai-codex', 'github-copilot'])

/** 默认翻译模型：deepseek-flash（优先 hejuapi 渠道）→ 其它 flash 版 DeepSeek → 任意 DeepSeek */
export function pickDefaultModel(channels: ChannelLike[]): { channelId: string; modelId: string } | null {
  const usable = channels.filter((c) => c.enabled !== false && !UNSUPPORTED_PROVIDERS.has(c.provider))
  const candidates: Array<{ channelId: string; modelId: string; score: number }> = []
  for (const c of usable) {
    for (const m of c.models) {
      if (m.enabled === false) continue
      const id = m.id.toLowerCase()
      if (!id.includes('deepseek')) continue
      let score = 1
      if (id.includes('flash')) score = 3
      if (id === 'deepseek-flash') score = 4
      if (/hejuapi\.com/i.test(c.baseUrl ?? '')) score += 0.5
      candidates.push({ channelId: c.id, modelId: m.id, score })
    }
  }
  candidates.sort((a, b) => b.score - a.score)
  return candidates[0] ? { channelId: candidates[0].channelId, modelId: candidates[0].modelId } : null
}

/** 英语学习模式下注入给 AI 的系统指令 */
export const ENGLISH_ONLY_INSTRUCTION = `\n\n## English learning mode\nThe user is practicing English. Always write your replies entirely in natural, clear English, even if the user writes in Chinese or another language. Keep code, file paths, commands and technical identifiers unchanged. Do not add Chinese translations; the app translates on demand.`
