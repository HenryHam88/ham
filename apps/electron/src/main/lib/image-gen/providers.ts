/**
 * 生图服务商适配（纯函数，fetch 可注入，便于单测）
 *
 * - 火山方舟 Seedream：POST {base}/images/generations（b64_json）
 * - 阿里百炼 DashScope：异步任务（X-DashScope-Async: enable）+ 轮询 GET /api/v1/tasks/{id}
 *   先走 text2image/image-synthesis（input.prompt），被拒（400/404）时改走 image-generation/generation（input.messages）
 * - 硅基流动：POST {base}/images/generations（image_size；返回 URL 1 小时过期 → 立即下载）
 * - 智谱 CogView：POST {base}/images/generations（返回 URL）
 * - OpenAI 兼容：POST {base}/images/generations（b64_json 或 URL）
 *
 * 只发提示词，不发聊天历史。总超时约 2 分钟；轮询指数退避。
 */

import type { ImageProviderId } from './config-core'
export type { ImageProviderId }
export type FetchFn = typeof globalThis.fetch

export interface ImageProviderPreset {
  id: ImageProviderId
  label: string
  baseUrl: string
  models: string[]
  /** 可复用 Key 的聊天渠道 provider 类型 */
  chatProviders: string[]
  keyHint: string
}

export const IMAGE_PROVIDER_PRESETS: ImageProviderPreset[] = [
  { id: 'ark', label: '火山方舟 Seedream', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: ['doubao-seedream-4-0-250828', 'doubao-seedream-3-0-t2i-250415'], chatProviders: ['volcengine', 'ark', 'doubao'], keyHint: '火山方舟控制台 → API Key' },
  { id: 'dashscope', label: '阿里百炼（通义万相 / 千问生图）', baseUrl: 'https://dashscope.aliyuncs.com', models: ['wan2.7-image', 'qwen-image-2.0', 'qwen-image', 'wanx2.1-t2i-turbo'], chatProviders: ['qwen', 'dashscope', 'qwen-anthropic'], keyHint: '百炼控制台 → API-KEY（与通义千问渠道相同）' },
  { id: 'siliconflow', label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', models: ['Kwai-Kolors/Kolors', 'Qwen/Qwen-Image'], chatProviders: ['siliconflow'], keyHint: 'cloud.siliconflow.cn → API 密钥' },
  { id: 'zhipu', label: '智谱 CogView', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['cogview-4-250304', 'cogview-4'], chatProviders: ['zhipu'], keyHint: 'open.bigmodel.cn → API Keys（与智谱渠道相同）' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: ['gpt-image-1', 'dall-e-3'], chatProviders: ['openai', 'openai-responses'], keyHint: 'platform.openai.com → API keys' },
  { id: 'custom', label: '自定义（OpenAI 兼容）', baseUrl: '', models: [], chatProviders: ['custom', 'openai-compatible'], keyHint: '服务商的 API Key；地址填到 /v1 为止，会请求 {地址}/images/generations' },
]

export class ImageGenError extends Error {
  constructor(message: string, readonly code: 'refused' | 'auth' | 'timeout' | 'network' | 'bad_response' | 'http' | 'aborted' | 'config') {
    super(message)
    this.name = 'ImageGenError'
  }
}

export interface ImageGenRequest {
  provider: ImageProviderId
  baseUrl: string
  apiKey: string
  model: string
  prompt: string
  /** 如 1024x1024；缺省按服务商默认 */
  size?: string
}

export interface GeneratedImage { data: Buffer; mimeType: string }

export interface ImageGenOptions {
  fetchFn: FetchFn
  signal?: AbortSignal
  timeoutMs?: number
  /** 轮询间隔序列（毫秒），用尽后重复最后一个 */
  pollDelaysMs?: number[]
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  maxImageBytes?: number
}

export const IMAGE_TIMEOUT_MS = 120_000
const DEFAULT_POLL = [1000, 2000, 3000, 5000]
const REFUSAL_RE = /sensitive|content[_\s-]?policy|moderation|inspection|safety|risk|违规|敏感|审核|DataInspectionFailed|IPInfringement|OutputImageRisk|InputTextRisk/i

function trimBase(u: string): string { return u.replace(/\/+$/, '') }

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ImageGenError('已取消', 'aborted'))
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new ImageGenError('已取消', 'aborted')) }, { once: true })
  })
}

function extractError(body: unknown, fallback: string): { message: string; code: string } {
  const b = (body ?? {}) as Record<string, unknown>
  const e = (typeof b.error === 'object' && b.error ? b.error : b) as Record<string, unknown>
  const output = (b.output ?? {}) as Record<string, unknown>
  const message = String(e.message ?? output.message ?? b.message ?? (typeof b.error === 'string' ? b.error : '') ?? '') || fallback
  const code = String(e.code ?? output.code ?? b.code ?? '')
  return { message, code }
}

function toError(status: number, body: unknown): ImageGenError {
  const { message, code } = extractError(body, `HTTP ${status}`)
  const text = `${code ? `${code}: ` : ''}${message}`.slice(0, 400)
  if (REFUSAL_RE.test(text)) return new ImageGenError(`生图请求被服务方拒绝（内容安全审核）：${text}。可以修改描述后重试。`, 'refused')
  if (status === 401 || status === 403) return new ImageGenError(`生图服务鉴权失败（${status}）：${text}。请检查 API Key。`, 'auth')
  return new ImageGenError(`生图服务出错（${status}）：${text}`, 'http')
}

interface Ctx { opts: ImageGenOptions; signal: AbortSignal; deadline: number }

async function call(ctx: Ctx, url: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
  let res: Response
  try {
    res = await ctx.opts.fetchFn(url, { ...init, signal: ctx.signal })
  } catch (error) {
    if (ctx.opts.signal?.aborted) throw new ImageGenError('已取消', 'aborted')
    if (Date.now() >= ctx.deadline || (error as { name?: string })?.name === 'AbortError') throw new ImageGenError('生图超时（约 2 分钟），请稍后重试', 'timeout')
    throw new ImageGenError(`无法连接生图服务：${error instanceof Error ? error.message : String(error)}。请检查网络。`, 'network')
  }
  const text = await res.text()
  let body: unknown = text
  try { body = text ? JSON.parse(text) : {} } catch { /* 非 JSON */ }
  return { status: res.status, body }
}

async function download(ctx: Ctx, url: string): Promise<GeneratedImage> {
  let res: Response
  try {
    res = await ctx.opts.fetchFn(url, { signal: ctx.signal })
  } catch (error) {
    if (ctx.opts.signal?.aborted) throw new ImageGenError('已取消', 'aborted')
    throw new ImageGenError(`图片已生成但下载失败：${error instanceof Error ? error.message : String(error)}`, 'network')
  }
  if (!res.ok) throw new ImageGenError(`图片已生成但下载失败（HTTP ${res.status}）`, 'network')
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > (ctx.opts.maxImageBytes ?? 30 * 1024 * 1024)) throw new ImageGenError('生成的图片过大', 'bad_response')
  const ct = res.headers.get('content-type') ?? ''
  return { data: buf, mimeType: ct.startsWith('image/') ? (ct.split(';')[0] ?? 'image/png') : sniffMime(buf) }
}

export function sniffMime(buf: Buffer): string {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png'
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg'
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp'
  if (buf.slice(0, 3).toString() === 'GIF') return 'image/gif'
  return 'image/png'
}

/** 从各家响应里取出图片（b64 或 URL） */
export function collectImageRefs(body: unknown): Array<{ b64?: string; url?: string }> {
  const b = (body ?? {}) as Record<string, unknown>
  const out: Array<{ b64?: string; url?: string }> = []
  const push = (x: unknown): void => {
    if (!x || typeof x !== 'object') return
    const o = x as Record<string, unknown>
    if (typeof o.b64_json === 'string' && o.b64_json) out.push({ b64: o.b64_json })
    else if (typeof o.url === 'string' && o.url) out.push({ url: o.url })
    else if (typeof o.image === 'string' && o.image) out.push(o.image.startsWith('http') ? { url: o.image } : { b64: o.image })
  }
  for (const key of ['data', 'images']) if (Array.isArray(b[key])) (b[key] as unknown[]).forEach(push)
  const output = (b.output ?? {}) as Record<string, unknown>
  if (Array.isArray(output.results)) (output.results as unknown[]).forEach(push)
  if (Array.isArray(output.choices)) {
    for (const c of output.choices as Array<Record<string, unknown>>) {
      const content = ((c.message ?? {}) as Record<string, unknown>).content
      if (Array.isArray(content)) content.forEach(push)
    }
  }
  return out
}

async function materialize(ctx: Ctx, refs: Array<{ b64?: string; url?: string }>): Promise<GeneratedImage[]> {
  const images: GeneratedImage[] = []
  for (const r of refs) {
    if (r.b64) {
      const data = Buffer.from(r.b64.replace(/^data:[^,]+,/, ''), 'base64')
      images.push({ data, mimeType: sniffMime(data) })
    } else if (r.url) {
      images.push(await download(ctx, r.url))
    }
  }
  return images
}

async function generateDashScope(ctx: Ctx, req: ImageGenRequest): Promise<GeneratedImage[]> {
  const base = trimBase(req.baseUrl).replace(/\/(api\/v1|compatible-mode\/v1)$/, '')
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${req.apiKey}`, 'X-DashScope-Async': 'enable' }
  const size = (req.size ?? '1024x1024').replace('x', '*')
  const attempts = [
    { url: `${base}/api/v1/services/aigc/text2image/image-synthesis`, body: { model: req.model, input: { prompt: req.prompt }, parameters: { size, n: 1 } } },
    { url: `${base}/api/v1/services/aigc/image-generation/generation`, body: { model: req.model, input: { messages: [{ role: 'user', content: [{ text: req.prompt }] }] }, parameters: { size, n: 1 } } },
  ]
  let taskId = ''
  let last: { status: number; body: unknown } | null = null
  for (const a of attempts) {
    last = await call(ctx, a.url, { method: 'POST', headers, body: JSON.stringify(a.body) })
    if (last.status >= 200 && last.status < 300) {
      const output = ((last.body as Record<string, unknown>)?.output ?? {}) as Record<string, unknown>
      taskId = String(output.task_id ?? '')
      if (!taskId) {
        const refs = collectImageRefs(last.body)
        if (refs.length) return materialize(ctx, refs)
        throw new ImageGenError('百炼没有返回任务 ID', 'bad_response')
      }
      break
    }
    // 模型与接口不匹配时（400/404 且非审核拒绝）再试下一个接口
    const err = toError(last.status, last.body)
    if (err.code === 'refused' || err.code === 'auth' || !(last.status === 400 || last.status === 404)) throw err
  }
  if (!taskId) throw toError(last?.status ?? 0, last?.body)

  const delays = ctx.opts.pollDelaysMs ?? DEFAULT_POLL
  const sleep = ctx.opts.sleep ?? defaultSleep
  for (let i = 0; ; i++) {
    if (Date.now() >= ctx.deadline) throw new ImageGenError('生图超时（约 2 分钟），请稍后重试', 'timeout')
    await sleep(delays[Math.min(i, delays.length - 1)] ?? 5000, ctx.signal)
    const r = await call(ctx, `${base}/api/v1/tasks/${encodeURIComponent(taskId)}`, { method: 'GET', headers: { Authorization: `Bearer ${req.apiKey}` } })
    if (r.status < 200 || r.status >= 300) throw toError(r.status, r.body)
    const output = ((r.body as Record<string, unknown>)?.output ?? {}) as Record<string, unknown>
    const status = String(output.task_status ?? '')
    if (status === 'SUCCEEDED') {
      const refs = collectImageRefs(r.body)
      if (!refs.length) {
        const sub = Array.isArray(output.results) ? (output.results as Array<Record<string, unknown>>).find((x) => x.code || x.message) : undefined
        throw sub ? toError(400, sub) : new ImageGenError('任务完成但没有图片', 'bad_response')
      }
      return materialize(ctx, refs)
    }
    if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') throw toError(400, r.body)
  }
}

async function generateImagesEndpoint(ctx: Ctx, req: ImageGenRequest): Promise<GeneratedImage[]> {
  const url = `${trimBase(req.baseUrl)}/images/generations`
  let body: Record<string, unknown>
  switch (req.provider) {
    case 'ark':
      body = { model: req.model, prompt: req.prompt, size: req.size ?? '2K', response_format: 'b64_json', watermark: false }
      break
    case 'siliconflow':
      body = { model: req.model, prompt: req.prompt, image_size: req.size ?? '1024x1024', batch_size: 1 }
      break
    case 'zhipu':
      body = { model: req.model, prompt: req.prompt, size: req.size ?? '1024x1024' }
      break
    default:
      body = { model: req.model, prompt: req.prompt, size: req.size ?? '1024x1024', n: 1, ...(/^dall-e/.test(req.model) ? { response_format: 'b64_json' } : {}) }
  }
  const r = await call(ctx, url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${req.apiKey}` }, body: JSON.stringify(body) })
  if (r.status < 200 || r.status >= 300) throw toError(r.status, r.body)
  const refs = collectImageRefs(r.body)
  if (!refs.length) {
    const { message } = extractError(r.body, '')
    if (message && REFUSAL_RE.test(message)) throw new ImageGenError(`生图请求被服务方拒绝（内容安全审核）：${message}`, 'refused')
    throw new ImageGenError('生图服务没有返回图片', 'bad_response')
  }
  return materialize(ctx, refs)
}

export async function generateImages(req: ImageGenRequest, opts: ImageGenOptions): Promise<GeneratedImage[]> {
  if (!req.apiKey) throw new ImageGenError('生图模型没有可用的 API Key，请到「设置 → 生图模型」配置', 'config')
  if (!req.model) throw new ImageGenError('生图模型未选择模型', 'config')
  const prompt = req.prompt.trim()
  if (!prompt) throw new ImageGenError('缺少图片描述', 'config')
  const timeoutMs = opts.timeoutMs ?? IMAGE_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = (): void => controller.abort()
  opts.signal?.addEventListener('abort', onAbort, { once: true })
  const ctx: Ctx = { opts, signal: controller.signal, deadline: Date.now() + timeoutMs }
  try {
    const r = { ...req, prompt: prompt.slice(0, 2000) }
    return req.provider === 'dashscope' ? await generateDashScope(ctx, r) : await generateImagesEndpoint(ctx, r)
  } catch (error) {
    if (error instanceof ImageGenError && error.code === 'aborted' && !opts.signal?.aborted) throw new ImageGenError('生图超时（约 2 分钟），请稍后重试', 'timeout')
    throw error
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', onAbort)
  }
}
