/**
 * 部分模型 / 接口不支持原生函数调用时，会把内部工具调用写成普通文本输出，
 * 例如 "suggest_agent_mode: 你想把上面…" 或 "suggest_agent_mode({...})"、<tool_call>…</tool_call>。
 * 上游 Proma 通过工具结果显示「切换到 Agent 模式」横幅；这里把泄漏的文本剥离，并解析出推荐内容交给同一横幅。
 */
export interface LeakedAgentRecommendation { reason: string; suggestedPrompt: string }

const INTERNAL_TOOLS = ['suggest_agent_mode']
const TAG_BLOCK = /<(tool_call|function_call|function_calls|invoke|agent_mode_recommendation)\b[^>]*>[\s\S]*?<\/\1>\s*/gi
const LEAD = new RegExp(`^\\s*(?:\\*\\*|\`)?(${INTERNAL_TOOLS.join('|')})(?:\\*\\*|\`)?\\s*(?:[:：]|\\()`, 'i')

function parseArgs(raw: string): LeakedAgentRecommendation | null {
  const s = raw.trim().replace(/\)\s*$/, '')
  if (s.startsWith('{')) {
    try {
      let j = JSON.parse(s) as { reason?: string; suggestedPrompt?: string; arguments?: unknown; input?: unknown }
      const inner = j.arguments ?? j.input
      if (inner) j = (typeof inner === 'string' ? JSON.parse(inner) : inner) as typeof j
      if (j.reason) return { reason: j.reason, suggestedPrompt: j.suggestedPrompt || j.reason }
    } catch { /* 不是 JSON */ }
  }
  const reason = s.replace(/^["'“]|["'”]$/g, '').trim()
  return reason ? { reason, suggestedPrompt: reason } : null
}

export function stripLeakedToolText(text: string): { text: string; recommendation: LeakedAgentRecommendation | null } {
  if (!text) return { text, recommendation: null }
  let recommendation: LeakedAgentRecommendation | null = null
  let out = text.replace(TAG_BLOCK, (block) => {
    if (/suggest_agent_mode/i.test(block)) {
      const m = block.match(/\{[\s\S]*\}/)
      recommendation = recommendation ?? (m ? parseArgs(m[0]) : null)
    }
    return ''
  })
  const m = out.match(LEAD)
  if (m) {
    const rest = out.slice(m[0].length)
    // 冒号形式参数到行尾；JSON / 括号形式到闭合处
    let end = rest.indexOf('\n')
    if (m[0].trim().endsWith('(')) { const close = rest.indexOf(')'); if (close >= 0) end = close + 1 }
    if (rest.trimStart().startsWith('{')) { const close = rest.lastIndexOf('}'); if (close >= 0) end = close + 1 }
    const args = end >= 0 ? rest.slice(0, end) : rest
    recommendation = recommendation ?? parseArgs(args)
    out = end >= 0 ? rest.slice(end).replace(/^\s*\)?\s*/, '') : ''
  }
  return { text: out, recommendation }
}
