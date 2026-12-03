/**
 * DeepSeek 官方联网（服务端工具）：deepseek_web_search / deepseek_read_url
 *
 * 只在 Chat 模式、官方 DeepSeek 渠道使用（Agent 模式统一用我们自己的 WebSearch / WebFetch）。
 * 服务端工具块完整出现在 content_block_start；这里把它们映射成界面已有的 WebSearch / WebFetch 工具卡片，
 * 并提供 400 降级判断。纯函数，便于单测。
 */

export const DEEPSEEK_SERVER_TOOLS: Array<Record<string, unknown>> = [
  { type: 'deepseek_web_search', name: 'deepseek_web_search' },
  { type: 'deepseek_read_url', name: 'deepseek_read_url' },
]

export interface ServerToolActivity {
  type: 'start' | 'result'
  toolCallId: string
  toolName: string
  input?: Record<string, unknown>
  result?: string
  isError?: boolean
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/** 服务端工具名 → 界面工具名 */
export function mapServerToolName(name: string): string {
  if (/search/i.test(name)) return 'WebSearch'
  if (/read|fetch|url/i.test(name)) return 'WebFetch'
  return name
}

/** 结果块 → 界面可渲染的文本（WebSearch：{title,url,snippet} JSON 数组；WebFetch：正文） */
export function formatServerToolResult(block: Record<string, unknown>): { text: string; isError: boolean; kind: 'search' | 'fetch' } {
  const type = str(block.type)
  const kind: 'search' | 'fetch' = /search/.test(type) ? 'search' : 'fetch'
  const content = block.content
  // 错误形态：{ type: 'web_search_tool_result_error', error_code } 或 content 内 error_code
  const errObj = (content && typeof content === 'object' && !Array.isArray(content) ? content : block) as Record<string, unknown>
  if (str(errObj.type).endsWith('_error') || errObj.error_code) {
    return { text: `联网工具出错：${str(errObj.error_code) || str(errObj.message) || '未知错误'}`, isError: true, kind }
  }
  if (kind === 'search') {
    const items = Array.isArray(content) ? content : Array.isArray((content as Record<string, unknown>)?.results) ? (content as { results: unknown[] }).results : []
    const results = items
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
      .map((x) => ({
        title: str(x.title) || str(x.url),
        url: str(x.url),
        snippet: (str(x.snippet) || str(x.summary) || str(x.page_age) || str(x.date)).slice(0, 300),
      }))
      .filter((r) => r.url)
    return { text: JSON.stringify(results), isError: false, kind }
  }
  // fetch：Anthropic 风格 { type:'web_fetch_result', url, content:{ type:'document', title, source:{ data } } } 或扁平 { url, title, content }
  const c = (content && typeof content === 'object' ? content : {}) as Record<string, unknown>
  const doc = (c.content && typeof c.content === 'object' ? c.content : c) as Record<string, unknown>
  const source = (doc.source && typeof doc.source === 'object' ? doc.source : {}) as Record<string, unknown>
  const url = str(c.url) || str(block.url)
  const title = str(doc.title) || str(c.title)
  const body = str(source.data) || str(doc.text) || (typeof c.content === 'string' ? c.content : '') || (typeof content === 'string' ? content : '')
  const text = [title && `# ${title}`, url && `URL: ${url}`, body.slice(0, 20000) || '（服务端已读取该网页，正文未返回给客户端）'].filter(Boolean).join('\n\n')
  return { text, isError: false, kind }
}

/** 单个服务端块 → 工具活动（server_tool_use → start；*_tool_result → result） */
export function serverBlockToActivity(block: Record<string, unknown>, inputs: Map<string, { name: string; input: Record<string, unknown> }>): ServerToolActivity | null {
  const type = str(block.type)
  if (type === 'server_tool_use') {
    const id = str(block.id)
    const name = mapServerToolName(str(block.name))
    const input = (block.input && typeof block.input === 'object' ? block.input : {}) as Record<string, unknown>
    inputs.set(id, { name, input })
    return { type: 'start', toolCallId: id, toolName: name, input }
  }
  if (type.endsWith('_tool_result')) {
    const id = str(block.tool_use_id)
    const prev = inputs.get(id)
    const formatted = formatServerToolResult(block)
    return {
      type: 'result',
      toolCallId: id,
      toolName: prev?.name ?? (formatted.kind === 'search' ? 'WebSearch' : 'WebFetch'),
      input: prev?.input,
      result: formatted.text,
      isError: formatted.isError,
    }
  }
  return null
}

/** HTTP 400：服务端工具或回传块被拒（「other tools cannot be used together」等），用于降级 */
export function isBadRequest(error: unknown): boolean {
  const status = (error as { status?: unknown })?.status
  if (status === 400) return true
  const msg = error instanceof Error ? error.message : String(error)
  return /\(400\)|\b400\b.*(invalid|bad request|tool)/i.test(msg)
}
