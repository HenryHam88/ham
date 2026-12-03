/**
 * 拉取生图供应商的模型列表（对应 ChannelForm 的「从供应商获取」）
 *
 * 多数供应商是 OpenAI 风格的 GET {base}/models；百炼用 compatible-mode 的 /models；硅基流动可按 sub_type 过滤。
 * 没有列表接口或请求失败时，退回预设清单并给出明确说明（fallback = true）。
 */
import { isImageModelId, parseModelsResponse, sortImageFirst, type FetchedImageModel } from './config-core'
import { IMAGE_PROVIDER_PRESETS, type FetchFn, type ImageProviderId } from './providers'

export interface FetchImageModelsResult {
  /** 成功从供应商拿到列表 */
  success: boolean
  /** 使用了预设清单（供应商没有列表接口 / 拉取失败 / 列表里没有生图模型） */
  fallback: boolean
  message: string
  models: FetchedImageModel[]
}

const TIMEOUT_MS = 15_000

function trimBase(u: string): string { return u.trim().replace(/\/+$/, '') }

export function modelsUrls(provider: ImageProviderId, baseUrl: string): string[] {
  const base = trimBase(baseUrl)
  switch (provider) {
    case 'dashscope': {
      const origin = base.replace(/\/(api\/v1|compatible-mode\/v1)$/, '')
      return [`${origin}/compatible-mode/v1/models`]
    }
    case 'siliconflow': return [`${base}/models?sub_type=text-to-image`, `${base}/models`]
    default: return [`${base}/models`]
  }
}

function presetModels(provider: ImageProviderId): FetchedImageModel[] {
  const p = IMAGE_PROVIDER_PRESETS.find((x) => x.id === provider)
  return (p?.models ?? []).map((id) => ({ id, name: id, isImage: true }))
}

function httpMessage(status: number, text: string): string {
  if (status === 401 || status === 403) return `API Key 无效或没有权限（${status}）`
  if (status === 404) return '该地址没有模型列表接口（404）'
  if (status === 429) return '请求过于频繁（429），稍后再试'
  return `服务返回 ${status}${text ? `：${text.slice(0, 120)}` : ''}`
}

export async function fetchImageModels(
  input: { provider: ImageProviderId; baseUrl: string; apiKey: string },
  fetchFn: FetchFn,
  signal?: AbortSignal,
): Promise<FetchImageModelsResult> {
  const presets = presetModels(input.provider)
  const fallbackWith = (reason: string): FetchImageModelsResult => presets.length > 0
    ? { success: false, fallback: true, message: `${reason}，已列出预设的 ${presets.length} 个生图模型，可手动添加其它模型 ID`, models: presets }
    : { success: false, fallback: false, message: `${reason}。可在下方手动添加模型 ID`, models: [] }

  if (!input.baseUrl.trim()) return { success: false, fallback: false, message: '请先填写 API 地址', models: [] }
  if (!input.apiKey) return { success: false, fallback: false, message: '请先填写 API Key，或选择复用一个聊天渠道的 Key', models: [] }

  let lastReason = ''
  for (const url of modelsUrls(input.provider, input.baseUrl)) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    const onAbort = (): void => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const res = await fetchFn(url, { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${input.apiKey}` }, signal: controller.signal })
      const text = await res.text()
      if (!res.ok) { lastReason = httpMessage(res.status, text); if (res.status === 401 || res.status === 403) break; continue }
      let body: unknown
      try { body = JSON.parse(text) } catch { lastReason = '返回内容不是有效的 JSON'; continue }
      const models = parseModelsResponse(body)
      if (models.length === 0) { lastReason = '供应商返回的模型列表为空'; continue }
      const imageCount = models.filter((m) => m.isImage).length
      // 列表里一个生图模型都没有（如百炼 compatible-mode 只有聊天模型）：把预设生图模型补进来
      if (imageCount === 0 && presets.length > 0) {
        const have = new Set(models.map((m) => m.id))
        const extra = presets.filter((m) => !have.has(m.id))
        return { success: true, fallback: true, message: `已获取 ${models.length} 个模型，但其中没有识别出生图模型，已补充预设的 ${extra.length} 个生图模型`, models: sortImageFirst([...extra, ...models]) }
      }
      return { success: true, fallback: false, message: `已获取 ${models.length} 个模型，其中 ${imageCount} 个是生图模型（已排在最前）`, models }
    } catch (error) {
      if (signal?.aborted) return { success: false, fallback: false, message: '已取消', models: [] }
      lastReason = controller.signal.aborted ? '请求超时' : `无法连接：${error instanceof Error ? error.message : String(error)}`
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
  return fallbackWith(lastReason || '拉取失败')
}

export { isImageModelId }
