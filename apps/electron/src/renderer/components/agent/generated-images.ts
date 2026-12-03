/**
 * 从一轮 Agent 消息里找出 generate_image 工具生成的图片文件（纯函数，便于回归测试）。
 *
 * 配对 assistant 消息里的 tool_use(generate_image) 与 user 消息里同 id 的 tool_result，解析结果文本里的「文件：…」。
 * 数据来自持久化的 SDK 消息，所以重启应用 / 重新打开旧会话后同样可用。
 */

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i

export function extractGeneratedImagePaths(result: string): string[] {
  const seg = result.match(/文件：([\s\S]+?)。?\s*$/)
  const parts = seg?.[1] ? seg[1].split('、') : (result.match(/(?:\/|[A-Za-z]:\\)[^\s、，。]+\.(?:png|jpe?g|webp|gif)/gi) ?? [])
  return parts.map((p) => p.trim().replace(/。$/, '')).filter((p) => IMAGE_EXT_RE.test(p))
}

interface LooseBlock { type?: string; id?: string; name?: string; tool_use_id?: string; is_error?: boolean; content?: unknown; text?: string }
interface LooseMessage { type?: string; message?: { content?: unknown } }

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : (c as LooseBlock)?.text ?? '')).join('\n')
  return ''
}

export function collectGeneratedImagePaths(turnMessages: ReadonlyArray<unknown>): string[] {
  const toolIds = new Set<string>()
  for (const m of turnMessages as LooseMessage[]) {
    if (m?.type !== 'assistant' || !Array.isArray(m.message?.content)) continue
    for (const b of m.message!.content as LooseBlock[]) if (b?.type === 'tool_use' && b.name && /(^|[_:.-])generate_image$/.test(b.name) && b.id) toolIds.add(b.id)
  }
  if (toolIds.size === 0) return []
  const out: string[] = []
  for (const m of turnMessages as LooseMessage[]) {
    if (m?.type !== 'user' || !Array.isArray(m.message?.content)) continue
    for (const b of m.message!.content as LooseBlock[]) {
      if (b?.type !== 'tool_result' || !b.tool_use_id || !toolIds.has(b.tool_use_id) || b.is_error) continue
      for (const p of extractGeneratedImagePaths(textOf(b.content))) if (!out.includes(p)) out.push(p)
    }
  }
  return out
}
