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
import { decryptSecret, encryptSecret, readWebServices, writeWebServices, type ImageChannelStored, type ImageModelStored } from '../web-tools/config'
import { getWebFetchFn } from '../web-tools/service'
import { generateImages, IMAGE_PROVIDER_PRESETS, ImageGenError, type GeneratedImage } from './providers'
import {
  describeImageTool, isImageModelId, listEnabledImageModels, mergeFetchedModels, resolveDefaultImageModel, resolveRequestedImageModel,
  ImageModelResolveError, type ImageProviderId, type ResolvedImageModel,
} from './config-core'
import { fetchImageModels, type FetchImageModelsResult } from './models-fetch'

export interface ImageModelView extends ImageModelStored { isImage: boolean }

export interface ImageChannelView {
  id: string
  name: string
  provider: ImageProviderId
  baseUrl: string
  hasKey: boolean
  reuseChannelId?: string
  reuseChannelName?: string
  enabled: boolean
  models: ImageModelView[]
}

export interface ImageSettingsView {
  channels: ImageChannelView[]
  /** 用户选的默认模型（可能已失效）；effectiveDefault 是实际会用的（失效时退回第一个可用的） */
  defaultModel?: { channelId: string; modelId: string }
  effectiveDefault: { channelId: string; modelId: string; label: string } | null
}

export interface ImageChannelInput {
  id?: string
  name: string
  provider: ImageProviderId
  baseUrl: string
  /** undefined：不改；空串：清除 */
  apiKey?: string
  reuseChannelId?: string | null
  enabled: boolean
  models: Array<{ id: string; name?: string; enabled: boolean; source?: ImageModelStored['source'] }>
}

/** 拉取 / 测试用的连接草稿：可以是尚未保存的配置 */
export interface ImageConnectionDraft {
  channelId?: string
  provider: ImageProviderId
  baseUrl: string
  /** 输入框里的新 Key；留空则用已保存的 Key / 复用的聊天渠道 Key */
  apiKey?: string
  reuseChannelId?: string | null
}

const PROVIDERS = new Set<string>(IMAGE_PROVIDER_PRESETS.map((p) => p.id))

function view(c: ImageChannelStored, chats: ReturnType<typeof listChannels>): ImageChannelView {
  return {
    id: c.id,
    name: c.name,
    provider: c.provider,
    baseUrl: c.baseUrl,
    hasKey: !!c.apiKey,
    reuseChannelId: c.reuseChannelId,
    reuseChannelName: c.reuseChannelId ? chats.find((x) => x.id === c.reuseChannelId)?.name : undefined,
    enabled: c.enabled,
    models: c.models.map((m) => ({ ...m, isImage: isImageModelId(m.id) })),
  }
}

export function getImageSettings(): ImageSettingsView {
  const cfg = readWebServices().image
  const chats = listChannels()
  const eff = resolveDefaultImageModel(cfg).resolved
  return {
    channels: cfg.channels.map((c) => view(c, chats)),
    defaultModel: cfg.defaultModel,
    effectiveDefault: eff ? { channelId: eff.channel.id, modelId: eff.model.id, label: eff.label } : null,
  }
}

/** 可复用 Key 的聊天渠道（同服务商优先） */
export function listReusableChatChannels(provider?: ImageProviderId): Array<{ id: string; name: string; provider: string; match: boolean }> {
  const preset = IMAGE_PROVIDER_PRESETS.find((p) => p.id === provider)
  return listChannels()
    .filter((c) => c.enabled !== false)
    .map((c) => ({ id: c.id, name: c.name, provider: c.provider, match: !!preset?.chatProviders.includes(c.provider) }))
    .sort((a, b) => Number(b.match) - Number(a.match))
}

function normalizeBaseUrl(raw: string): string {
  const baseUrl = raw.trim()
  try { const u = new URL(baseUrl); if (!/^https?:$/.test(u.protocol)) throw new Error('') } catch { throw new Error('API 地址格式不正确（需要以 http:// 或 https:// 开头）') }
  return baseUrl
}

/** 保存整份配置（新建或更新）。新建时若还没有默认模型，自动把第一个启用的模型设为默认 */
export function saveImageChannel(input: ImageChannelInput): ImageSettingsView {
  if (!PROVIDERS.has(input.provider)) throw new Error('未知的生图服务商')
  const name = input.name.trim()
  if (!name) throw new Error('请填写配置名称')
  const baseUrl = normalizeBaseUrl(input.baseUrl)
  const cfg = readWebServices()
  const existing = input.id ? cfg.image.channels.find((c) => c.id === input.id) : undefined
  const next: ImageChannelStored = existing ?? { id: randomUUID(), name, provider: input.provider, baseUrl, apiKey: '', enabled: true, models: [], createdAt: Date.now() }
  next.name = name
  next.provider = input.provider
  next.baseUrl = baseUrl
  next.enabled = !!input.enabled
  if (input.apiKey !== undefined) next.apiKey = input.apiKey.trim() ? encryptSecret(input.apiKey.trim()) : ''
  if (input.reuseChannelId !== undefined) next.reuseChannelId = input.reuseChannelId || undefined
  if (!next.apiKey && !next.reuseChannelId) throw new Error('请填写 API Key，或选择复用一个聊天渠道的 Key')
  const seen = new Set<string>()
  next.models = input.models.flatMap((m) => {
    const id = m.id.trim()
    if (!id || seen.has(id)) return []
    seen.add(id)
    return [{ id, name: (m.name ?? '').trim() || id, enabled: !!m.enabled, source: m.source ?? 'manual' } satisfies ImageModelStored]
  })
  if (!existing) cfg.image.channels.push(next)
  // 默认模型失效（配置/模型被删）时清掉，由 resolve 退回第一个可用的；还没有默认时设第一个启用的
  const d = cfg.image.defaultModel
  const stillThere = d && cfg.image.channels.some((c) => c.id === d.channelId && c.models.some((m) => m.id === d.modelId))
  if (!stillThere) cfg.image.defaultModel = undefined
  if (!cfg.image.defaultModel) {
    const m = next.enabled ? next.models.find((x) => x.enabled) : undefined
    if (m) cfg.image.defaultModel = { channelId: next.id, modelId: m.id }
  }
  writeWebServices(cfg)
  return getImageSettings()
}

export function deleteImageChannel(id: string): ImageSettingsView {
  const cfg = readWebServices()
  cfg.image.channels = cfg.image.channels.filter((c) => c.id !== id)
  if (cfg.image.defaultModel?.channelId === id) cfg.image.defaultModel = undefined
  writeWebServices(cfg)
  return getImageSettings()
}

export function setDefaultImageModel(channelId: string, modelId: string): ImageSettingsView {
  const cfg = readWebServices()
  const ch = cfg.image.channels.find((c) => c.id === channelId)
  if (!ch || !ch.models.some((m) => m.id === modelId)) throw new Error('生图模型不存在')
  cfg.image.defaultModel = { channelId, modelId }
  writeWebServices(cfg)
  return getImageSettings()
}

function resolveKey(c: Pick<ImageChannelStored, 'apiKey' | 'reuseChannelId'>): string {
  const own = decryptSecret(c.apiKey)
  if (own) return own
  if (c.reuseChannelId) {
    try { return decryptApiKey(c.reuseChannelId) } catch { return '' }
  }
  return ''
}

function draftKey(d: ImageConnectionDraft): string {
  const typed = d.apiKey?.trim()
  if (typed) return typed
  const saved = d.channelId ? readWebServices().image.channels.find((c) => c.id === d.channelId) : undefined
  const reuse = d.reuseChannelId === undefined ? saved?.reuseChannelId : d.reuseChannelId || undefined
  return resolveKey({ apiKey: saved?.apiKey ?? '', reuseChannelId: reuse })
}

/** 「拉取模型」：用输入的地址 + Key（或复用的聊天渠道 Key）取供应商的模型列表 */
export async function fetchImageModelsForDraft(d: ImageConnectionDraft): Promise<FetchImageModelsResult> {
  if (!PROVIDERS.has(d.provider)) throw new Error('未知的生图服务商')
  return fetchImageModels({ provider: d.provider, baseUrl: d.baseUrl, apiKey: draftKey(d) }, await getWebFetchFn())
}

/** 把拉取结果合并进已保存配置里（供设置页拉取后一键应用；纯函数在 config-core） */
export function mergeFetchedIntoInput(prev: ImageModelStored[], fetched: FetchImageModelsResult['models']): ImageModelStored[] {
  return mergeFetchedModels(prev, fetched)
}

/** 默认模型 → 渠道 + 模型；没有任何可用模型时返回 null */
export function getDefaultImageModel(): ResolvedImageModel | null {
  return resolveDefaultImageModel(readWebServices().image).resolved
}

/** generate_image 工具是否可用（至少一个「配置已启用 + 模型已启用」的生图模型） */
export function isImageGenAvailable(): boolean {
  return listEnabledImageModels(readWebServices().image).length > 0
}

export async function generateWithModel(r: ResolvedImageModel, prompt: string, size: string | undefined, signal?: AbortSignal): Promise<GeneratedImage[]> {
  return generateImages(
    { provider: r.channel.provider, baseUrl: r.channel.baseUrl, apiKey: resolveKey(r.channel), model: r.model.id, prompt, size },
    { fetchFn: await getWebFetchFn(), signal },
  )
}

/** 「测试连接」：用选中的模型生成一张测试图（可用未保存的草稿） */
export async function testImageModel(d: ImageConnectionDraft & { modelId: string }): Promise<{ ok: boolean; ms?: number; bytes?: number; error?: string }> {
  if (!d.modelId?.trim()) return { ok: false, error: '请先选择要测试的模型' }
  const key = draftKey(d)
  if (!key) return { ok: false, error: '请先填写 API Key，或选择复用一个聊天渠道的 Key' }
  let baseUrl: string
  try { baseUrl = normalizeBaseUrl(d.baseUrl) } catch (e) { return { ok: false, error: (e as Error).message } }
  const started = Date.now()
  try {
    const images = await generateImages(
      { provider: d.provider, baseUrl, apiKey: key, model: d.modelId.trim(), prompt: 'A small red apple on a white table, simple illustration' },
      { fetchFn: await getWebFetchFn() },
    )
    return { ok: true, ms: Date.now() - started, bytes: images[0]?.data.length }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

const EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }

const IMAGE_TOOL_BASE = 'Generate an image from a text description with the user\'s configured image model. Use it when the user asks you to draw, paint, design or create a picture. Write a detailed prompt (subject, style, composition, colors, text to render). Only the prompt is sent to the image service, not the conversation. The image is shown to the user automatically; do not repeat it in your reply.'

/** 工具描述随启用的模型动态生成（含可选 model 参数的取值） */
export function buildImageToolSpec(): { description: string; modelHint: string; enabledLabels: string[] } {
  const d = describeImageTool(readWebServices().image)
  return { description: `${IMAGE_TOOL_BASE} ${d.modelHint}`, modelHint: d.modelHint, enabledLabels: d.enabledLabels }
}

/** Chat 工具定义（每次对话动态构建，所以新启用 / 停用的模型立刻生效） */
export function buildChatImageTool(): ToolDefinition {
  const spec = buildImageToolSpec()
  return {
    name: 'generate_image',
    description: spec.description,
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Detailed description of the image to generate.' },
        model: { type: 'string', description: spec.modelHint, ...(spec.enabledLabels.length > 0 ? { enum: spec.enabledLabels } : {}) },
        size: { type: 'string', description: 'Optional size like 1024x1024, 1024x1536 (portrait) or 1536x1024 (landscape).' },
      },
      required: ['prompt'],
    },
  }
}

function pickModel(requested: string | undefined): ResolvedImageModel {
  try { return resolveRequestedImageModel(readWebServices().image, requested) } catch (e) {
    if (e instanceof ImageModelResolveError) throw new ImageGenError(e.message, 'config')
    throw e
  }
}

function summarize(r: ResolvedImageModel, count: number, extra = ''): string {
  return `已用 ${r.channel.name}（${r.model.id}）生成 ${count} 张图片，已显示给用户${extra}。`
}

/** Chat：图片保存为对话附件，作为 generatedAttachments 追加到回复 */
export async function runGenerateImageForChat(conversationId: string, prompt: string, size: string | undefined, signal?: AbortSignal, model?: string): Promise<{ text: string; attachments: FileAttachment[] }> {
  const picked = pickModel(model)
  const images = await generateWithModel(picked, prompt, size, signal)
  const attachments = images.map((img, i) => saveAttachment({
    conversationId,
    filename: `generated-${Date.now()}-${i + 1}${EXT[img.mimeType] ?? '.png'}`,
    mediaType: img.mimeType,
    data: img.data.toString('base64'),
  }).attachment)
  return { text: summarize(picked, attachments.length), attachments }
}

/** Agent：图片写入工作目录 generated-images/（无工作目录时写到 ~/.proma/generated-images/） */
export async function runGenerateImageForAgent(cwd: string | undefined, prompt: string, size: string | undefined, signal?: AbortSignal, model?: string): Promise<{ text: string; paths: string[] }> {
  const picked = pickModel(model)
  const images = await generateWithModel(picked, prompt, size, signal)
  const dir = join(cwd || getConfigDir(), 'generated-images')
  mkdirSync(dir, { recursive: true })
  const paths = images.map((img, i) => {
    const p = join(dir, `image-${new Date().toISOString().replace(/[:.]/g, '-')}-${i + 1}${EXT[img.mimeType] ?? '.png'}`)
    writeFileSync(p, img.data)
    return p
  })
  return { text: summarize(picked, paths.length, `，文件：${paths.join('、')}`), paths }
}
