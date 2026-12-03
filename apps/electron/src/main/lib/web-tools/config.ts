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

export type SearchProviderId = 'auto' | 'deepseek' | 'bocha' | 'tavily'

export interface ImageChannelStored {
  id: string
  name: string
  provider: ImageProviderId
  baseUrl: string
  /** 加密后的 Key；为空且 reuseChannelId 存在时复用聊天渠道的 Key */
  apiKey: string
  reuseChannelId?: string
  model: string
  createdAt: number
}

export type ImageProviderId = 'ark' | 'dashscope' | 'siliconflow' | 'zhipu' | 'openai'

export interface WebServicesFile {
  search: {
    provider: SearchProviderId
    deepseekKey?: string
    bochaKey?: string
    tavilyKey?: string
  }
  toggles: Record<string, boolean>
  image: {
    channels: ImageChannelStored[]
    defaultChannelId?: string
  }
}

const DEFAULT: WebServicesFile = { search: { provider: 'auto' }, toggles: {}, image: { channels: [] } }

function filePath(): string { return join(getConfigDir(), 'web-services.json') }

export function readWebServices(): WebServicesFile {
  const p = filePath()
  if (!existsSync(p)) return structuredClone(DEFAULT)
  try {
    const raw = JSON.parse(readFileSync(p, 'utf-8')) as Partial<WebServicesFile>
    return {
      search: { ...DEFAULT.search, ...(raw.search ?? {}) },
      toggles: raw.toggles ?? {},
      image: { channels: raw.image?.channels ?? [], defaultChannelId: raw.image?.defaultChannelId },
    }
  } catch (error) {
    console.error('[联网配置] 读取失败，使用默认值:', error)
    return structuredClone(DEFAULT)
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
