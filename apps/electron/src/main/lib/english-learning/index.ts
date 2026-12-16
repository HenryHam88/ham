/**
 * 英语学习模式 —— 主进程服务（桌面、安卓、自托管服务器共用）
 *
 * IPC：
 *   learning:get          (messageId, text)                 → 缓存条目或 null（不发请求）
 *   learning:prepare      (messageId, text)                 → 后台预翻译：整段译文 + 词义表（已有则直接返回）
 *   learning:translate    (messageId, text)                 → { translation }
 *   learning:word         (messageId, text, word, context)  → { meaning }（先查缓存 / 进行中的预翻译，再按需单独请求）
 *   learning:grammar      (messageId, text)                 → { corrections }
 *   learning:default-model ()                               → { channelId, modelId } | null
 *
 * 缓存：<配置目录>/english-learning/cache.json，键 = 消息 id + 内容哈希；重复点击不会重复请求。
 * 翻译模型：设置里选的模型；未选时自动用 deepseek-flash 等 DeepSeek 模型。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getAdapter } from '@proma/core'
import { getConfigDir } from '../config-paths'
import { listChannels, resolveChannelRuntimeApiKey } from '../channel-manager'
import { getSettings } from '../settings-service'
import { getFetchFn } from '../proxy-fetch'
import { getEffectiveProxyUrl } from '../proxy-settings-service'
import {
  LearningCache, buildGrammarPrompt, buildTranslatePrompt, buildWordPrompt, buildWordsPrompt, cleanTranslation,
  extractWords, normalizeWord, parseGrammar, parseSingleMeaning, parseWordMap, pickDefaultModel, ENGLISH_ONLY_INSTRUCTION,
  type GrammarCorrection, type LearningEntry,
} from './core'

export { ENGLISH_ONLY_INSTRUCTION }

const REQUEST_TIMEOUT_MS = 120_000

/** 带错误码的错误（界面据此显示「去设置模型」或「重试」） */
export class LearningError extends Error {
  constructor(public readonly code: 'NO_MODEL' | 'REQUEST_FAILED' | 'BAD_RESPONSE', message: string) {
    super(`${code}: ${message}`)
  }
}

/** 英语学习模式是否开启（供聊天 / Agent 注入英文回答指令） */
export function isEnglishLearningEnabled(): boolean {
  try {
    return getSettings().englishLearning?.enabled === true
  } catch {
    return false
  }
}

// ===== 缓存（懒加载 + 防抖原子写入） =====

let cache: LearningCache | null = null
let saveTimer: NodeJS.Timeout | null = null

function cachePath(): string {
  return join(getConfigDir(), 'english-learning', 'cache.json')
}

function getCache(): LearningCache {
  if (cache) return cache
  try {
    const p = cachePath()
    cache = existsSync(p) ? LearningCache.fromJSON(JSON.parse(readFileSync(p, 'utf8'))) : new LearningCache()
  } catch (error) {
    console.warn('[英语学习] 读取缓存失败，重新开始:', error)
    cache = new LearningCache()
  }
  return cache
}

function scheduleSave(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    flushCache()
  }, 400)
  saveTimer.unref?.()
}

export function flushCache(): void {
  if (!cache) return
  try {
    const p = cachePath()
    mkdirSync(join(getConfigDir(), 'english-learning'), { recursive: true })
    const tmp = `${p}.tmp-${process.pid}`
    writeFileSync(tmp, JSON.stringify(cache.toJSON()), 'utf8')
    renameSync(tmp, p)
  } catch (error) {
    console.warn('[英语学习] 写入缓存失败:', error)
  }
}

function update(messageId: string, text: string, patch: Partial<Pick<LearningEntry, 'translation' | 'words' | 'grammar'>>): LearningEntry {
  const entry = getCache().update(messageId, text, patch)
  scheduleSave()
  return entry
}

// ===== 模型调用 =====

function resolveModel(): { channelId: string; modelId: string } {
  const settings = getSettings().englishLearning
  const channels = listChannels()
  if (settings?.channelId && settings.modelId) {
    const ch = channels.find((c) => c.id === settings.channelId)
    if (ch && ch.models.some((m) => m.id === settings.modelId)) return { channelId: settings.channelId, modelId: settings.modelId }
  }
  const auto = pickDefaultModel(channels)
  if (auto) return auto
  // 没有 DeepSeek：退回 Agent 默认模型
  const s = getSettings()
  if (s.agentChannelId && s.agentModelId && channels.some((c) => c.id === s.agentChannelId)) return { channelId: s.agentChannelId, modelId: s.agentModelId }
  throw new LearningError('NO_MODEL', '未配置翻译模型，请在「设置 → 语言与学习」中选择')
}

/** 把通用的单轮请求（复用各渠道的标题生成请求格式）调整为翻译所需：更大输出上限、DeepSeek 关闭思考 */
export function adaptRequestBody(body: string, modelId: string, maxTokens: number): string {
  try {
    const json = JSON.parse(body) as Record<string, unknown>
    if ('max_tokens' in json) json.max_tokens = maxTokens
    if ('max_output_tokens' in json) json.max_output_tokens = maxTokens
    if ('max_completion_tokens' in json) json.max_completion_tokens = maxTokens
    const gen = json.generationConfig as Record<string, unknown> | undefined
    if (gen && typeof gen === 'object') gen.maxOutputTokens = maxTokens
    if (/deepseek/i.test(modelId) && Array.isArray(json.messages) && !('system' in json)) {
      json.thinking = { type: 'disabled' }
    }
    if ('temperature' in json || Array.isArray(json.messages)) json.temperature = 0.2
    return JSON.stringify(json)
  } catch {
    return body
  }
}

async function complete(prompt: string, maxTokens: number): Promise<string> {
  const { channelId, modelId } = resolveModel()
  const channel = listChannels().find((c) => c.id === channelId)
  if (!channel) throw new LearningError('NO_MODEL', '翻译模型所在的渠道已不存在，请重新选择')
  if (channel.provider === 'openai-codex' || channel.provider === 'github-copilot') {
    throw new LearningError('NO_MODEL', '该渠道不支持翻译请求，请选择其他模型')
  }
  let apiKey: string
  try {
    apiKey = await resolveChannelRuntimeApiKey(channelId)
  } catch {
    throw new LearningError('NO_MODEL', '翻译模型的 API Key 无法读取，请在模型配置中重新填写')
  }
  const adapter = getAdapter(channel.provider)
  const request = adapter.buildTitleRequest({ baseUrl: channel.baseUrl, apiKey, modelId, prompt })
  const fetchFn = getFetchFn(await getEffectiveProxyUrl())
  let response: Response
  try {
    response = await fetchFn(request.url, {
      method: 'POST',
      headers: request.headers,
      body: adaptRequestBody(request.body, modelId, maxTokens),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    throw new LearningError('REQUEST_FAILED', /timeout|abort/i.test(msg) ? '翻译请求超时' : `网络错误：${msg}`)
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new LearningError('REQUEST_FAILED', `翻译请求失败（HTTP ${response.status}）${text ? `：${text.slice(0, 160)}` : ''}`)
  }
  const data: unknown = await response.json().catch(() => null)
  const out = data ? adapter.parseTitleResponse(data) : null
  if (!out || !out.trim()) throw new LearningError('BAD_RESPONSE', '翻译模型没有返回内容')
  return out
}

// ===== 业务 =====

const inflight = new Map<string, Promise<unknown>>()

function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key)
  if (existing) return existing as Promise<T>
  const p = fn().finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

function assertText(messageId: unknown, text: unknown): asserts text is string {
  if (typeof messageId !== 'string' || !messageId || typeof text !== 'string') throw new LearningError('BAD_RESPONSE', '参数无效')
}

export async function translateMessage(messageId: string, text: string): Promise<{ translation: string }> {
  assertText(messageId, text)
  const cached = getCache().get(messageId, text)?.translation
  if (cached) return { translation: cached }
  return once(`t:${messageId}:${text.length}:${text.slice(0, 64)}`, async () => {
    const raw = await complete(buildTranslatePrompt(text), 8192)
    const translation = cleanTranslation(raw)
    if (!translation) throw new LearningError('BAD_RESPONSE', '翻译结果为空')
    update(messageId, text, { translation })
    return { translation }
  })
}

async function fillWordMap(messageId: string, text: string): Promise<Record<string, string>> {
  const known = getCache().get(messageId, text)?.words ?? {}
  const words = extractWords(text).filter((w) => !(w in known))
  if (words.length === 0) return known
  return once(`w:${messageId}:${text.length}:${text.slice(0, 64)}`, async () => {
    const result: Record<string, string> = {}
    // 分批，避免单次输出过长
    for (let i = 0; i < words.length; i += 120) {
      const batch = words.slice(i, i + 120)
      const map = parseWordMap(await complete(buildWordsPrompt(text, batch), 6000))
      Object.assign(result, map)
      update(messageId, text, { words: map })
    }
    return { ...known, ...result }
  })
}

/** 后台预翻译：整段译文 + 词义表（两项并行，任一失败不影响另一项落盘） */
export async function prepareMessage(messageId: string, text: string): Promise<LearningEntry> {
  assertText(messageId, text)
  const results = await Promise.allSettled([translateMessage(messageId, text), fillWordMap(messageId, text)])
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
  if (failed && results.every((r) => r.status === 'rejected')) throw failed.reason
  return getCache().get(messageId, text) ?? update(messageId, text, {})
}

export async function lookupWord(messageId: string, text: string, rawWord: string, context: string): Promise<{ meaning: string }> {
  assertText(messageId, text)
  const word = normalizeWord(String(rawWord ?? ''))
  if (!word) throw new LearningError('BAD_RESPONSE', '无效的单词')
  const hit = getCache().get(messageId, text)?.words[word]
  if (hit) return { meaning: hit }
  // 预翻译进行中：等它完成再查（避免重复请求）
  const pending = inflight.get(`w:${messageId}:${text.length}:${text.slice(0, 64)}`)
  if (pending) {
    await pending.catch(() => undefined)
    const after = getCache().get(messageId, text)?.words[word]
    if (after) return { meaning: after }
  }
  return once(`one:${messageId}:${word}`, async () => {
    const meaning = parseSingleMeaning(await complete(buildWordPrompt(word, String(context || text).slice(0, 1200)), 400))
    if (!meaning) throw new LearningError('BAD_RESPONSE', '没有得到释义')
    update(messageId, text, { words: { [word]: meaning } })
    return { meaning }
  })
}

export async function checkGrammar(messageId: string, text: string): Promise<{ corrections: GrammarCorrection[] }> {
  assertText(messageId, text)
  const cached = getCache().get(messageId, text)?.grammar
  if (cached) return { corrections: cached }
  return once(`g:${messageId}:${text.length}:${text.slice(0, 64)}`, async () => {
    const corrections = parseGrammar(await complete(buildGrammarPrompt(text), 3000))
    if (!corrections) throw new LearningError('BAD_RESPONSE', '语法检查结果无法解析')
    update(messageId, text, { grammar: corrections })
    return { corrections }
  })
}

export function registerEnglishLearningIpc(ipcMain: Electron.IpcMain): void {
  ipcMain.handle('learning:get', (_e, messageId: string, text: string) => {
    if (typeof messageId !== 'string' || typeof text !== 'string') return null
    return getCache().get(messageId, text)
  })
  ipcMain.handle('learning:prepare', (_e, messageId: string, text: string) => prepareMessage(messageId, text))
  ipcMain.handle('learning:translate', (_e, messageId: string, text: string) => translateMessage(messageId, text))
  ipcMain.handle('learning:word', (_e, messageId: string, text: string, word: string, context: string) => lookupWord(messageId, text, word, context))
  ipcMain.handle('learning:grammar', (_e, messageId: string, text: string) => checkGrammar(messageId, text))
  ipcMain.handle('learning:default-model', () => pickDefaultModel(listChannels()))
}
