/**
 * 联网搜索 / 生图服务配置（~/.proma/web-services.json）
 *
 * - search：搜索服务（自动 / DeepSeek / 博查 / Tavily）与各自 Key（safeStorage 加密）
 * - toggles：每个 Chat 对话 / Agent 会话的「联网」开关（按 ID 持久化）
 * - image：生图渠道（见 image-gen/），这里只负责读写
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import { getConfigDir } from '../config-paths'
import { writeJsonFileAtomic } from '../safe-file'
import { listChannels, decryptApiKey } from '../channel-manager'
import { migrateSearchServices, SEARCH_KIND_LABEL, type ResolvedSearchService, type SearchServiceStored } from './search-services'
import { resolveDeepSeekServiceKey, type DeepSeekFetchEndpoint } from './search-core'

export type { SearchServiceStored }
import { migrateImageConfig, type ImageConfigStored } from '../image-gen/config-core'

export type SearchProviderId = 'auto' | 'deepseek' | 'bocha' | 'tavily'

export type { ImageChannelStored, ImageModelStored, ImageProviderId, ImageConfigStored } from '../image-gen/config-core'

export interface WebServicesFile {
  search: {
    provider: SearchProviderId
    deepseekKey?: string
    bochaKey?: string
    tavilyKey?: string
    /** android.10 起：有序的搜索服务链（旧字段保留不删，便于回退） */
    services?: SearchServiceStored[]
  }
  toggles: Record<string, boolean>
  image: ImageConfigStored
}

const DEFAULT: WebServicesFile = { search: { provider: 'auto' }, toggles: {}, image: { channels: [] } }

function freshDefault(): WebServicesFile {
  const d = structuredClone(DEFAULT)
  migrateSearchServices(d.search)
  return d
}

function filePath(): string { return join(getConfigDir(), 'web-services.json') }

export function readWebServices(): WebServicesFile {
  const p = filePath()
  if (!existsSync(p)) return freshDefault()
  try {
    const raw = JSON.parse(readFileSync(p, 'utf-8')) as Partial<WebServicesFile>
    const file: WebServicesFile = {
      search: { ...DEFAULT.search, ...(raw.search ?? {}) },
      toggles: raw.toggles ?? {},
      image: { ...(raw.image ?? {}), channels: raw.image?.channels ?? [] } as ImageConfigStored,
    }
    if (migrateSearchServices(file.search)) {
      try { writeJsonFileAtomic(p, file) } catch (error) { console.error('[联网配置] 迁移搜索服务回写失败:', error) }
    }
    // android.6 的单 model 配置迁移为模型列表 + 具体默认模型；迁移结果立即落盘（旧字段保留，不丢数据）
    if (migrateImageConfig(file.image)) {
      try { writeJsonFileAtomic(p, file) } catch (error) { console.error('[联网配置] 迁移生图配置回写失败:', error) }
    }
    return file
  } catch (error) {
    console.error('[联网配置] 读取失败，使用默认值:', error)
    return freshDefault()
  }
}

export function writeWebServices(next: WebServicesFile): void {
  writeJsonFileAtomic(filePath(), next)
}

export function encryptSecret(plain: string): string {
  if (!plain) return ''
  if (!safeStorage.isEncryptionAvailable()) return plain
  return safeStorage.encryptString(plain).toString('base64')
}

export function decryptSecret(enc?: string): string {
  if (!enc) return ''
  if (!safeStorage.isEncryptionAvailable()) return enc
  try { return safeStorage.decryptString(Buffer.from(enc, 'base64')) } catch { return '' }
}

// ===== 每个对话 / 会话的「联网」开关 =====

export function isWebEnabled(id: string | undefined): boolean {
  if (!id) return false
  return readWebServices().toggles[id] === true
}

export function setWebEnabled(id: string, enabled: boolean): void {
  const cfg = readWebServices()
  if (enabled) cfg.toggles[id] = true
  else delete cfg.toggles[id]
  writeWebServices(cfg)
}

// ===== 复用聊天渠道的 Key =====

/** 是否是官方 DeepSeek 地址（api.deepseek.com，含 /anthropic、/v1 等） */
export function isOfficialDeepSeekUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return true
  try { return new URL(baseUrl).hostname.endsWith('deepseek.com') } catch { return false }
}

/** 第一个已启用、指向官方地址的 DeepSeek 渠道的 Key（用于 DeepSeek 搜索 / 抓取接口） */
export function findDeepSeekChannelKey(): string {
  for (const ch of listChannels()) {
    if (!ch.enabled || ch.provider !== 'deepseek' || !isOfficialDeepSeekUrl(ch.baseUrl)) continue
    try {
      const key = decryptApiKey(ch.id)
      if (key) return key
    } catch { /* 下一个 */ }
  }
  return ''
}

export function resolveDeepSeekToolsKey(): string {
  return decryptSecret(readWebServices().search.deepseekKey) || findDeepSeekChannelKey()
}

// ===== 搜索服务链 =====

export function listSearchServices(): SearchServiceStored[] {
  return readWebServices().search.services ?? []
}

export function serviceLabel(s: SearchServiceStored): string {
  return s.name?.trim() || SEARCH_KIND_LABEL[s.kind]
}

/** 解密并判断是否具备发请求的条件；不可用的返回 null（链里直接跳过） */
export function resolveService(s: SearchServiceStored): ResolvedSearchService | null {
  let key = decryptSecret(s.key)
  if (s.kind === 'deepseek') key = resolveDeepSeekServiceKey(key, s.baseUrl, findDeepSeekChannelKey())
  const label = serviceLabel(s)
  const base: ResolvedSearchService = { id: s.id, kind: s.kind, label, key, baseUrl: s.baseUrl, cx: s.cx, engines: s.engines, categories: s.categories, custom: s.custom, model: s.model }
  switch (s.kind) {
    case 'searxng': return s.baseUrl ? base : null
    case 'custom': return s.baseUrl && s.custom && (s.custom.keyIn === 'none' || key) ? base : null
    case 'model': return s.baseUrl && s.model?.modelId ? base : null
    case 'google': return key && s.cx ? base : null
    default: return key ? base : null
  }
}

/** 当前生效的搜索链：已启用且配置完整的服务，按设置顺序 */
export function resolveSearchChain(): ResolvedSearchService[] {
  const out: ResolvedSearchService[] = []
  for (const s of listSearchServices()) {
    if (!s.enabled) continue
    const r = resolveService(s)
    if (r) out.push(r)
  }
  return out
}

/** 已启用且配置完整的 DeepSeek 类服务（用于网页抓取，按设置顺序，失败换下一个） */
export function resolveDeepSeekFetchChain(): DeepSeekFetchEndpoint[] {
  const out: DeepSeekFetchEndpoint[] = []
  for (const s of listSearchServices()) {
    if (!s.enabled || s.kind !== 'deepseek') continue
    const r = resolveService(s)
    if (r) out.push({ id: r.id, key: r.key, baseUrl: r.baseUrl, label: r.label })
  }
  return out
}
