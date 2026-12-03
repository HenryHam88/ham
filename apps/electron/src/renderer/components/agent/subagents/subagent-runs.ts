/**
 * 从一轮 Agent 消息里找出 dispatch_subagents 调用（纯函数，便于回归测试）。
 *
 * 返回每次调用的 tool_use id；若已有工具结果，再从结果文本里解析运行 id（「子代理运行 sa-xxx」），
 * 面板优先按 tool_use id 查运行，查不到时用运行 id 兜底（重开旧会话 / id 不一致都能找回）。
 */

export interface SubagentDispatchRef { toolUseId: string; runId?: string }

interface LooseBlock { type?: string; id?: string; name?: string; tool_use_id?: string; content?: unknown; text?: string }
interface LooseMessage { type?: string; message?: { content?: unknown } }

const DISPATCH_RE = /(^|[_:.-])dispatch_subagents$/
const RUN_ID_RE = /\bsa-[0-9a-z]+-[0-9a-f]{6}\b/

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : (c as LooseBlock)?.text ?? '')).join('\n')
  return ''
}

export function extractRunId(text: string): string | undefined {
  return text.match(RUN_ID_RE)?.[0]
}

export function collectSubagentDispatches(turnMessages: ReadonlyArray<unknown>): SubagentDispatchRef[] {
  const refs: SubagentDispatchRef[] = []
  const byId = new Map<string, SubagentDispatchRef>()
  for (const m of turnMessages as LooseMessage[]) {
    if (m?.type !== 'assistant' || !Array.isArray(m.message?.content)) continue
    for (const b of m.message!.content as LooseBlock[]) {
      if (b?.type === 'tool_use' && b.id && b.name && DISPATCH_RE.test(b.name) && !byId.has(b.id)) {
        const ref: SubagentDispatchRef = { toolUseId: b.id }
        byId.set(b.id, ref)
        refs.push(ref)
      }
    }
  }
  if (refs.length === 0) return refs
  for (const m of turnMessages as LooseMessage[]) {
    if (m?.type !== 'user' || !Array.isArray(m.message?.content)) continue
    for (const b of m.message!.content as LooseBlock[]) {
      if (b?.type !== 'tool_result' || !b.tool_use_id) continue
      const ref = byId.get(b.tool_use_id)
      if (ref && !ref.runId) ref.runId = extractRunId(textOf(b.content))
    }
  }
  return refs
}
