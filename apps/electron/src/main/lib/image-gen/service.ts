/**
 * 生图模型服务：渠道读写、Key 解析（可复用聊天渠道 Key）、generate_image 执行与落盘
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FileAttachment } from '@proma/shared'
import type { ToolDefinition } from '@proma/core'
import { listChannels, decryptApiKey } from '../channel-manager'
import { getConfigDir } from '../config-paths'
import { saveAttachment } from '../attachment-service'
import { decryptSecret, encryptSecret, readWebServices, writeWebServices, type ImageChannelStored } from '../web-tools/config'
import { getWebFetchFn } from '../web-tools/service'
import { generateImages, IMAGE_PROVIDER_PRESETS, ImageGenError, type GeneratedImage, type ImageProviderId } from './providers'

export interface ImageChannelView {
  id: string
  name: string
  provider: ImageProviderId
  baseUrl: string
  model: string
  hasKey: boolean
  reuseChannelId?: string
  reuseChannelName?: string
  isDefault: boolean
}

export interface ImageChannelInput {
  id?: string
  name: string
  provider: ImageProviderId
  baseUrl: string
  model: string
  /** undefined：不改；空串：清除 */
  apiKey?: string
  reuseChannelId?: string | null
}

const PROVIDERS = new Set(IMAGE_PROVIDER_PRESETS.map((p) => p.id))

export function listImageChannels(): ImageChannelView[] {
  const cfg = readWebServices().image
  const chats = listChannels()
  return cfg.channels.map((c) => ({
    id: c.id,
    name: c.name,
    provider: c.provider,
    baseUrl: c.baseUrl,
    model: c.model,
    hasKey: !!c.apiKey,
    reuseChannelId: c.reuseChannelId,
    reuseChannelName: c.reuseChannelId ? chats.find((x) => x.id === c.reuseChannelId)?.name : undefined,
    isDefault: cfg.defaultChannelId === c.id,
  }))
}

/** 可复用 Key 的聊天渠道（同服务商优先） */
export function listReusableChatChannels(provider?: ImageProviderId): Array<{ id: string; name: string; provider: string; match: boolean }> {
  const preset = IMAGE_PROVIDER_PRESETS.find((p) => p.id === provider)
  return listChannels()
    .filter((c) => c.enabled !== false)
    .map((c) => ({ id: c.id, name: c.name, provider: c.provider, match: !!preset?.chatProviders.includes(c.provider) }))
    .sort((a, b) => Number(b.match) - Number(a.match))
}

export function saveImageChannel(input: ImageChannelInput): ImageChannelView[] {
  if (!PROVIDERS.has(input.provider)) throw new Error('未知的生图服务商')
  const name = input.name.trim()
  const baseUrl = input.baseUrl.trim()
  const model = input.model.trim()
  if (!name || !baseUrl || !model) throw new Error('名称、地址、模型都需要填写')
  try { const u = new URL(baseUrl); if (!/^https?:$/.test(u.protocol)) throw new Error('') } catch { throw new Error('API 地址格式不正确') }
  const cfg = readWebServices()
  const existing = input.id ? cfg.image.channels.find((c) => c.id === input.id) : undefined
  const next: ImageChannelStored = existing ?? { id: randomUUID(), name, provider: input.provider, baseUrl, apiKey: '', model, createdAt: Date.now() }
  next.name = name
  next.provider = input.provider
  next.baseUrl = baseUrl
  next.model = model
  if (input.apiKey !== undefined) next.apiKey = input.apiKey.trim() ? encryptSecret(input.apiKey.trim()) : ''
  if (input.reuseChannelId !== undefined) next.reuseChannelId = input.reuseChannelId || undefined
  if (!next.apiKey && !next.reuseChannelId) throw new Error('请填写 API Key，或选择复用一个聊天渠道的 Key')
  if (!existing) cfg.image.channels.push(next)
  if (!cfg.image.defaultChannelId || !cfg.image.channels.some((c) => c.id === cfg.image.defaultChannelId)) cfg.image.defaultChannelId = next.id
  writeWebServices(cfg)
  return listImageChannels()
}

export function deleteImageChannel(id: string): ImageChannelView[] {
  const cfg = readWebServices()
  cfg.image.channels = cfg.image.channels.filter((c) => c.id !== id)
  if (cfg.image.defaultChannelId === id) cfg.image.defaultChannelId = cfg.image.channels[0]?.id
  writeWebServices(cfg)
  return listImageChannels()
}

export function setDefaultImageChannel(id: string): ImageChannelView[] {
  const cfg = readWebServices()
  if (!cfg.image.channels.some((c) => c.id === id)) throw new Error('生图渠道不存在')
  cfg.image.defaultChannelId = id
  writeWebServices(cfg)
  return listImageChannels()
}

function resolveKey(c: ImageChannelStored): string {
  const own = decryptSecret(c.apiKey)
  if (own) return own
  if (c.reuseChannelId) {
    try { return decryptApiKey(c.reuseChannelId) } catch { return '' }
  }
  return ''
}

export function getDefaultImageChannel(): ImageChannelStored | null {
  const cfg = readWebServices().image
  return cfg.channels.find((c) => c.id === cfg.defaultChannelId) ?? cfg.channels[0] ?? null
}

/** generate_image 工具是否可用（有默认生图渠道） */
export function isImageGenAvailable(): boolean {
  return !!getDefaultImageChannel()
}

export async function generateWithChannel(channel: ImageChannelStored, prompt: string, size: string | undefined, signal?: AbortSignal): Promise<GeneratedImage[]> {
  return generateImages(
    { provider: channel.provider, baseUrl: channel.baseUrl, apiKey: resolveKey(channel), model: channel.model, prompt, size },
    { fetchFn: await getWebFetchFn(), signal },
  )
}

export async function testImageChannel(id: string): Promise<{ ok: boolean; ms?: number; bytes?: number; error?: string }> {
  const channel = readWebServices().image.channels.find((c) => c.id === id)
  if (!channel) return { ok: false, error: '生图渠道不存在' }
  const started = Date.now()
  try {
    const images = await generateWithChannel(channel, 'A small red apple on a white table, simple illustration', undefined)
    return { ok: true, ms: Date.now() - started, bytes: images[0]?.data.length }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

const EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }

export const CHAT_IMAGE_TOOL: ToolDefinition = {
  name: 'generate_image',
  description: '',
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Detailed description of the image to generate.' },
      size: { type: 'string', description: 'Optional size like 1024x1024, 1024x1536 (portrait) or 1536x1024 (landscape).' },
    },
    required: ['prompt'],
  },
}

export const GENERATE_IMAGE_DESCRIPTION = 'Generate an image from a text description with the user\'s configured image model. Use it when the user asks you to draw, paint, design or create a picture. Write a detailed prompt (subject, style, composition, colors, text to render). Only the prompt is sent to the image service, not the conversation. The image is shown to the user automatically; do not repeat it in your reply.'

function summarize(channel: ImageChannelStored, count: number, extra = ''): string {
  return `已用 ${channel.name}（${channel.model}）生成 ${count} 张图片，已显示给用户${extra}。`
}

/** Chat：图片保存为对话附件，作为 generatedAttachments 追加到回复 */
export async function runGenerateImageForChat(conversationId: string, prompt: string, size: string | undefined, signal?: AbortSignal): Promise<{ text: string; attachments: FileAttachment[] }> {
  const channel = getDefaultImageChannel()
  if (!channel) throw new ImageGenError('还没有配置生图模型：请到「设置 → 生图模型」添加', 'config')
  const images = await generateWithChannel(channel, prompt, size, signal)
  const attachments = images.map((img, i) => saveAttachment({
    conversationId,
    filename: `generated-${Date.now()}-${i + 1}${EXT[img.mimeType] ?? '.png'}`,
    mediaType: img.mimeType,
    data: img.data.toString('base64'),
  }).attachment)
  return { text: summarize(channel, attachments.length), attachments }
}

/** Agent：图片写入工作目录 generated-images/（无工作目录时写到 ~/.proma/generated-images/） */
export async function runGenerateImageForAgent(cwd: string | undefined, prompt: string, size: string | undefined, signal?: AbortSignal): Promise<{ text: string; paths: string[] }> {
  const channel = getDefaultImageChannel()
  if (!channel) throw new ImageGenError('还没有配置生图模型：请到「设置 → 生图模型」添加', 'config')
  const images = await generateWithChannel(channel, prompt, size, signal)
  const dir = join(cwd || getConfigDir(), 'generated-images')
  mkdirSync(dir, { recursive: true })
  const paths = images.map((img, i) => {
    const p = join(dir, `image-${new Date().toISOString().replace(/[:.]/g, '-')}-${i + 1}${EXT[img.mimeType] ?? '.png'}`)
    writeFileSync(p, img.data)
    return p
  })
  return { text: summarize(channel, paths.length, `，文件：${paths.join('、')}`), paths }
}

CHAT_IMAGE_TOOL.description = GENERATE_IMAGE_DESCRIPTION
