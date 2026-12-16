/**
 * 英语学习模式 —— 渲染层客户端
 * 经 window.__promaTransport 调用主进程 / 内核的 learning:* IPC（桌面、安卓、网页通用），
 * 并在内存里再缓存一层（同一会话内重复点击零延迟）。
 */
import { androidInvoke, cleanIpcError } from '@/lib/android-invoke'

export interface GrammarCorrection { original: string; corrected: string; note?: string }
export interface LearningEntry { messageId: string; hash: string; translation?: string; words: Record<string, string>; grammar?: GrammarCorrection[] }

export interface LearningErrorInfo {
  /** NO_MODEL：未配置 / 无法使用翻译模型；其余为可重试的请求错误 */
  code: 'NO_MODEL' | 'REQUEST_FAILED' | 'BAD_RESPONSE'
  message: string
}

export function toLearningError(error: unknown): LearningErrorInfo {
  const raw = cleanIpcError(error)
  const m = raw.match(/^(NO_MODEL|REQUEST_FAILED|BAD_RESPONSE):\s*(.*)$/s)
  if (m) return { code: m[1] as LearningErrorInfo['code'], message: m[2] || raw }
  return { code: 'REQUEST_FAILED', message: raw }
}

export function normalizeWord(word: string): string {
  return word.replace(/[\u2019\u2018]/g, "'").toLowerCase().replace(/^['-]+|['-]+$/g, '')
}

/** 主要是英文才显示翻译 / 做语法纠错（与主进程 core.isMostlyEnglish 一致） */
export function isMostlyEnglish(text: string): boolean {
  const prose = text
    .replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ').replace(/\$[^$\n]+\$/g, ' ').replace(/https?:\/\/\S+/g, ' ')
  const latin = (prose.match(/[A-Za-z]/g) ?? []).length
  const cjk = (prose.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) ?? []).length
  const words = (prose.match(/[A-Za-z](?:[A-Za-z'\u2019-]*[A-Za-z])?/g) ?? []).length
  return words >= 2 && latin / Math.max(1, latin + cjk * 2) >= 0.6
}

const wordMemo = new Map<string, string>()
const translationMemo = new Map<string, string>()
const grammarMemo = new Map<string, GrammarCorrection[]>()
const prepared = new Set<string>()

const k = (messageId: string, text: string): string => `${messageId}\u0000${text.length}\u0000${text}`

/** 已缓存的词义（同步，供弹层瞬时显示） */
export function cachedWord(messageId: string, text: string, word: string): string | undefined {
  return wordMemo.get(`${k(messageId, text)}\u0000${normalizeWord(word)}`)
}

function absorb(messageId: string, text: string, entry: LearningEntry | null | undefined): void {
  if (!entry) return
  const base = k(messageId, text)
  for (const [w, m] of Object.entries(entry.words ?? {})) wordMemo.set(`${base}\u0000${w}`, m)
  if (entry.translation) translationMemo.set(base, entry.translation)
  if (entry.grammar) grammarMemo.set(base, entry.grammar)
}

export async function getEntry(messageId: string, text: string): Promise<LearningEntry | null> {
  const entry = await androidInvoke<LearningEntry | null>('learning:get', messageId, text).catch(() => null)
  absorb(messageId, text, entry)
  return entry
}

/** 后台预翻译（每条消息每次运行只触发一次；失败静默，点开时再按需请求） */
export function prepareInBackground(messageId: string, text: string): void {
  const key = k(messageId, text)
  if (prepared.has(key)) return
  prepared.add(key)
  void androidInvoke<LearningEntry>('learning:prepare', messageId, text)
    .then((entry) => absorb(messageId, text, entry))
    .catch((e) => { console.warn('[英语学习] 预翻译失败（点开时会重试）:', toLearningError(e).message) })
}

export async function translate(messageId: string, text: string): Promise<string> {
  const memo = translationMemo.get(k(messageId, text))
  if (memo) return memo
  const r = await androidInvoke<{ translation: string }>('learning:translate', messageId, text)
  translationMemo.set(k(messageId, text), r.translation)
  return r.translation
}

export async function lookupWord(messageId: string, text: string, word: string, context: string): Promise<string> {
  const key = `${k(messageId, text)}\u0000${normalizeWord(word)}`
  const memo = wordMemo.get(key)
  if (memo) return memo
  const r = await androidInvoke<{ meaning: string }>('learning:word', messageId, text, word, context)
  wordMemo.set(key, r.meaning)
  return r.meaning
}

export async function checkGrammar(messageId: string, text: string): Promise<GrammarCorrection[]> {
  const memo = grammarMemo.get(k(messageId, text))
  if (memo) return memo
  const r = await androidInvoke<{ corrections: GrammarCorrection[] }>('learning:grammar', messageId, text)
  grammarMemo.set(k(messageId, text), r.corrections)
  return r.corrections
}

export function cachedGrammar(messageId: string, text: string): GrammarCorrection[] | undefined {
  return grammarMemo.get(k(messageId, text))
}

export function cachedTranslation(messageId: string, text: string): string | undefined {
  return translationMemo.get(k(messageId, text))
}

/** 消息 id → 原文（点词时取上下文用） */
export const messageTextRegistry = new Map<string, string>()
