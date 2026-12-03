/**
 * 生图配置的纯逻辑（无 electron 依赖，便于单测）：数据结构、android.6 配置迁移、
 * 生图模型识别与排序、拉取结果解析、按名字解析模型、generate_image 工具描述。
 */

export type ImageProviderId = 'ark' | 'dashscope' | 'siliconflow' | 'zhipu' | 'openai' | 'custom'

export interface ImageModelStored {
  id: string
  name: string
  enabled: boolean
  /** fetched：从供应商拉取；manual：手动添加；preset：预设清单 / android.6 迁移 */
  source: 'fetched' | 'manual' | 'preset'
}

export interface ImageChannelStored {
  id: string
  name: string
  provider: ImageProviderId
  baseUrl: string
  /** 加密后的 Key；为空且 reuseChannelId 存在时复用聊天渠道的 Key */
  apiKey: string
  reuseChannelId?: string
  /** 该配置总开关：关闭后其下所有模型都不会被使用 */
  enabled: boolean
  models: ImageModelStored[]
  createdAt: number
  /** android.6 的单模型字段：迁移后保留（只读），不丢数据 */
  model?: string
}

export interface ImageConfigStored {
  channels: ImageChannelStored[]
  /** android.6 的默认渠道：迁移后保留，由 defaultModel 取代 */
  defaultChannelId?: string
  defaultModel?: { channelId: string; modelId: string }
}

/**
 * android.6 → android.7：单 model 字段 → models 列表（启用）+ enabled=true + defaultModel。
 * 就地修改；返回是否有改动（调用方据此回写）。可重复调用（幂等）。
 */
export function migrateImageConfig(image: Partial<ImageConfigStored> & { channels?: Array<Partial<ImageChannelStored>> }): boolean {
  let changed = false
  if (!Array.isArray(image.channels)) { image.channels = []; changed = true }
  for (const c of image.channels as Array<Partial<ImageChannelStored>>) {
    if (!Array.isArray(c.models)) {
      c.models = c.model ? [{ id: c.model, name: c.model, enabled: true, source: 'preset' }] : []
      changed = true
    }
    if (typeof c.enabled !== 'boolean') { c.enabled = true; changed = true }
    if ((c.provider as string) === undefined) { c.provider = 'custom'; changed = true }
  }
  if (!image.defaultModel) {
    const chans = image.channels as ImageChannelStored[]
    const ch = chans.find((x) => x.id === image.defaultChannelId) ?? chans[0]
    const m = ch?.models.find((x) => x.enabled) ?? ch?.models[0]
    if (ch && m) { image.defaultModel = { channelId: ch.id, modelId: m.id }; changed = true }
  }
  return changed
}

// ===== 生图模型识别 =====

const IMAGE_MODEL_RE = /(seedream|seededit|seedance-?image|wanx|(^|[/_.-])wan\d|flux|kolors|cogview|gpt-image|dall-?e|qwen-image|stable-?diffusion|sdxl|(^|[/_.-])sd[-_]?\d|imagen|midjourney|hunyuan-?image|playground|recraft|ideogram|janus|text-to-image|t2i|(^|[/_.-])image([/_.-]|$)|-image)/i
const NOT_IMAGE_RE = /(embed|rerank|tts|asr|whisper|speech|audio|-vl\b|vision|ocr)/i

export function isImageModelId(id: string): boolean {
  return IMAGE_MODEL_RE.test(id) && !NOT_IMAGE_RE.test(id)
}

export interface FetchedImageModel { id: string; name: string; isImage: boolean }

/** 解析各家 /models 响应：OpenAI 风格 { data: [{id}] }、{ models: [...] }、{ result: [...] } 或纯数组 */
export function parseModelsResponse(body: unknown): FetchedImageModel[] {
  const b = body as Record<string, unknown> | unknown[] | null
  const list: unknown[] = Array.isArray(b) ? b
    : Array.isArray((b as Record<string, unknown>)?.data) ? ((b as Record<string, unknown>).data as unknown[])
      : Array.isArray((b as Record<string, unknown>)?.models) ? ((b as Record<string, unknown>).models as unknown[])
        : Array.isArray((b as Record<string, unknown>)?.result) ? ((b as Record<string, unknown>).result as unknown[]) : []
  const seen = new Set<string>()
  const out: FetchedImageModel[] = []
  for (const item of list) {
    const o = (typeof item === 'string' ? { id: item } : item) as Record<string, unknown> | null
    const id = String(o?.id ?? o?.model ?? o?.name ?? '').replace(/^models\//, '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({ id, name: String(o?.display_name ?? o?.displayName ?? id), isImage: isImageModelId(id) })
  }
  return sortImageFirst(out)
}

/** 生图模型排在前面，各自按 id 排序 */
export function sortImageFirst<T extends { id: string; isImage?: boolean }>(models: T[]): T[] {
  return [...models].sort((a, b) => Number(!!b.isImage) - Number(!!a.isImage) || a.id.localeCompare(b.id))
}

/** 拉取结果合并到现有模型列表：手动添加的保留，已有的保留启用状态，新增的默认关闭 */
export function mergeFetchedModels(prev: ImageModelStored[], fetched: FetchedImageModel[]): ImageModelStored[] {
  const byId = new Map(fetched.map((m) => [m.id, m]))
  const manualKept = prev.filter((m) => m.source !== 'fetched' && !byId.has(m.id))
  const merged: ImageModelStored[] = fetched.map((m) => {
    const old = prev.find((p) => p.id === m.id)
    return { id: m.id, name: m.name, enabled: old?.enabled ?? false, source: old && old.source !== 'fetched' ? old.source : 'fetched' }
  })
  return [...manualKept, ...merged]
}

// ===== 解析可用模型 / 默认模型 =====

export interface ResolvedImageModel { channel: ImageChannelStored; model: ImageModelStored; label: string }

/** 所有「配置已启用 且 模型已启用」的生图模型；label 在重名时带上配置名以便区分 */
export function listEnabledImageModels(image: ImageConfigStored): ResolvedImageModel[] {
  const all: Array<Omit<ResolvedImageModel, 'label'>> = []
  for (const channel of image.channels) {
    if (!channel.enabled) continue
    for (const model of channel.models) if (model.enabled) all.push({ channel, model })
  }
  const count = new Map<string, number>()
  for (const x of all) count.set(x.model.id, (count.get(x.model.id) ?? 0) + 1)
  return all.map((x) => ({ ...x, label: (count.get(x.model.id) ?? 0) > 1 ? `${x.model.id} @ ${x.channel.name}` : x.model.id }))
}

/** 默认模型：优先用户选择（须仍然启用），否则退回第一个可用的 */
export function resolveDefaultImageModel(image: ImageConfigStored): { resolved: ResolvedImageModel | null; fellBack: boolean } {
  const enabled = listEnabledImageModels(image)
  if (enabled.length === 0) return { resolved: null, fellBack: false }
  const d = image.defaultModel
  const hit = d ? enabled.find((x) => x.channel.id === d.channelId && x.model.id === d.modelId) : undefined
  return hit ? { resolved: hit, fellBack: false } : { resolved: enabled[0] ?? null, fellBack: !!d }
}

export class ImageModelResolveError extends Error {}

/** 把 LLM / 用户给的名字解析成已启用的模型：label、id、显示名、「配置名/模型 id」，不区分大小写 */
export function resolveRequestedImageModel(image: ImageConfigStored, requested: string | undefined): ResolvedImageModel {
  const enabled = listEnabledImageModels(image)
  if (enabled.length === 0) {
    throw new ImageModelResolveError(image.channels.length === 0
      ? '还没有配置生图模型：请到「设置 → 生图模型」添加'
      : '没有已启用的生图模型：请到「设置 → 生图模型」打开配置开关并启用至少一个模型')
  }
  const want = requested?.trim()
  if (!want) {
    const d = resolveDefaultImageModel(image).resolved
    if (d) return d
    throw new ImageModelResolveError('没有可用的默认生图模型')
  }
  const w = want.toLowerCase()
  const matches = (pick: (x: ResolvedImageModel) => string[]) => enabled.filter((x) => pick(x).some((s) => s.toLowerCase() === w))
  const stages = [
    matches((x) => [x.label]),
    matches((x) => [x.model.id]),
    matches((x) => [x.model.name]),
    matches((x) => [`${x.channel.name}/${x.model.id}`, `${x.channel.name}:${x.model.id}`, `${x.channel.name} ${x.model.id}`]),
  ]
  for (const hits of stages) {
    if (hits.length === 1) return hits[0]!
    if (hits.length > 1) {
      const def = resolveDefaultImageModel(image).resolved
      const pick = hits.find((x) => x.channel.id === def?.channel.id) ?? hits[0]!
      return pick
    }
  }
  throw new ImageModelResolveError(`没有名为「${want}」的已启用生图模型。可用：${enabled.map((x) => x.label).join('、')}`)
}

/** generate_image 的工具描述 + 可选模型名（供 enum） */
export function describeImageTool(image: ImageConfigStored): { enabledLabels: string[]; defaultLabel: string | null; modelHint: string } {
  const enabled = listEnabledImageModels(image)
  const def = resolveDefaultImageModel(image).resolved
  const labels = enabled.map((x) => x.label)
  const modelHint = enabled.length === 0
    ? 'No image model is currently enabled; the call will fail until the user enables one in Settings → 生图模型.'
    : `Optional. Image model to use; omit to use the default (${def?.label}). Enabled models: ${labels.join(', ')}. Pass one of these exactly when the user asks for a specific model (e.g. "用 wanx 画").`
  return { enabledLabels: labels, defaultLabel: def?.label ?? null, modelHint }
}
