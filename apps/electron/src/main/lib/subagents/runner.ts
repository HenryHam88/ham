/**
 * 单个子代理的执行循环：调用模型 → 执行工具 → 续接，直到调用 submit_result 交付结构化结果。
 *
 * - 模型请求失败：429 / 网络 / 5xx 指数退避 + 抖动重试（尊重 Retry-After），其余错误直接失败；
 * - 官方 DeepSeek 服务端联网被拒（400）：改用客户端 WebSearch / WebFetch 再试（并通知运行级降级）；
 * - 看门狗的提醒（原地打转、跑偏）附加在下一次工具结果后面交给模型；
 * - 模型只回了文字没交结果：先尝试解析；不行再用一次无工具的「整理成 JSON」请求；仍不行按原文兜底。
 */
import type { SubagentResult } from '@proma/shared'
import type { ContinuationMessage, ToolCall, ToolResult } from '@proma/core'
import type { LlmCaller, LlmTarget, LlmTurnOutput, LlmUsage } from './llm'
import { backoffDelay, classifyError, isRetriable, RateLimitedError, sleep } from './retry'
import { resultFromText, validateResult, RESULT_JSON_SCHEMA } from './result-schema'
import { buildSubmitResultDef, SUBMIT_RESULT_TOOL, type SubagentTool, type ToolExecContext } from './tools'

export interface RunnerHooks {
  setActivity(text: string): void
  /** 任何进展（看门狗心跳） */
  progress(): void
  onTool(sig: { name: string; key: string; text?: string }): void
  onUsage(u: LlmUsage): void
  /** 退避等待中（状态切到 retrying） */
  onRetryWait(info: { attempt: number; delayMs: number; reason: string }): void
  onRetryDone(): void
  takeNudges(): string[]
  /** DeepSeek 服务端联网被拒，后续子代理也不再使用 */
  onNativeWebRejected?(): void
}

export interface RunnerInput {
  taskId: string
  target: LlmTarget
  call: LlmCaller
  system: string
  userMessage: string
  tools: SubagentTool[]
  /** 官方 DeepSeek：服务端联网工具（与客户端 WebSearch/WebFetch 二选一） */
  serverTools?: Array<Record<string, unknown>>
  /** 服务端联网被拒时改用的客户端联网工具 */
  fallbackWebTools?: SubagentTool[]
  maxTurns: number
  requireAnswer?: boolean
  requireSources?: boolean
  maxAttempts?: number
  /** 模型调用退避（测试可缩短） */
  retryBackoff?: { baseMs: number; maxMs: number }
  signal: AbortSignal
  hooks: RunnerHooks
}

export interface RunnerOutput {
  result: SubagentResult
  formatOk: boolean
  rawText?: string
  usedWeb: boolean
  toolCalls: number
}

const BAD_REQUEST_RE = /\(400\)|invalid|unsupported|unknown.*tool/i

async function callWithRetry(input: RunnerInput, req: Parameters<LlmCaller>[1]): Promise<LlmTurnOutput> {
  const maxAttempts = input.maxAttempts ?? 7
  for (let attempt = 1; ; attempt++) {
    try {
      const out = await input.call(input.target, { ...req, signal: input.signal, onActivity: () => input.hooks.progress() })
      if (attempt > 1) input.hooks.onRetryDone()
      input.hooks.onUsage(out.usage)
      return out
    } catch (error) {
      if (input.signal.aborted) throw error
      const cls = classifyError(error)
      if (!isRetriable(cls) || attempt >= maxAttempts) throw error
      const delay = backoffDelay(attempt, input.retryBackoff ?? { baseMs: 1500, maxMs: 45_000 }, error instanceof RateLimitedError ? error.retryAfterMs : undefined)
      const reason = cls === 'rate_limit' ? '限流（429）' : cls === 'server' ? '服务端错误' : '网络错误'
      input.hooks.onRetryWait({ attempt, delayMs: delay, reason })
      await sleep(delay, input.signal)
    }
  }
}

function sig(tool: SubagentTool | undefined, call: ToolCall): { name: string; key: string; text?: string } {
  if (tool?.signature) return { name: call.name, ...tool.signature(call.arguments ?? {}) }
  return { name: call.name, key: JSON.stringify(call.arguments ?? {}).slice(0, 300) }
}

export async function runSubagent(input: RunnerInput): Promise<RunnerOutput> {
  const { hooks } = input
  let tools = input.tools
  let serverTools = input.serverTools
  const submitDef = buildSubmitResultDef({ requireAnswer: input.requireAnswer })
  const toolDefs = (): Parameters<LlmCaller>[1]['tools'] => [...tools.map((t) => t.def), submitDef]
  let continuation: ContinuationMessage[] = []
  let usedWeb = false
  let toolCalls = 0
  let lastText = ''
  const ctx: ToolExecContext = { taskId: input.taskId, signal: input.signal, setActivity: hooks.setActivity }

  for (let turn = 1; turn <= input.maxTurns; turn++) {
    hooks.setActivity(turn === 1 ? '思考中…' : `第 ${turn} 轮`)
    let out: LlmTurnOutput
    try {
      out = await callWithRetry(input, { system: input.system, userMessage: input.userMessage, tools: toolDefs(), serverTools, continuation })
    } catch (error) {
      // 服务端联网被拒：换客户端联网工具重试本轮
      if (serverTools && !input.signal.aborted && BAD_REQUEST_RE.test(String((error as Error)?.message))) {
        serverTools = undefined
        tools = [...tools, ...(input.fallbackWebTools ?? [])]
        continuation = continuation.map((m) => (m.role === 'assistant' ? { ...m, serverBlocks: undefined } : m))
        hooks.onNativeWebRejected?.()
        turn--
        continue
      }
      throw error
    }
    hooks.progress()
    if (out.serverBlocks.length > 0) usedWeb = true
    if (out.content.trim()) lastText = out.content

    if (out.stopReason === 'pause_turn' && out.serverBlocks.length > 0) {
      continuation = [...continuation, { role: 'assistant', content: out.content, reasoning: out.reasoning, thinkingBlocks: out.thinkingBlocks, toolCalls: [], serverBlocks: out.serverBlocks }]
      continue
    }

    if (out.toolCalls.length === 0) break

    // 先处理 submit_result
    const submit = out.toolCalls.find((c) => c.name === SUBMIT_RESULT_TOOL)
    const results: ToolResult[] = []
    if (submit) {
      toolCalls++
      hooks.onTool({ name: SUBMIT_RESULT_TOOL, key: 'submit' })
      const v = validateResult(submit.arguments, { requireAnswer: input.requireAnswer, requireSources: input.requireSources })
      if (v.ok && v.result) return { result: v.result, formatOk: true, usedWeb, toolCalls }
      results.push({ toolCallId: submit.id, content: `结果格式有误，请修正后重新调用 submit_result：\n- ${v.errors.join('\n- ')}`, isError: true })
    }
    const others = out.toolCalls.filter((c) => c !== submit)
    const executed = await Promise.all(others.map(async (call) => {
      const tool = tools.find((t) => t.def.name === call.name)
      toolCalls++
      hooks.onTool(sig(tool, call))
      if (call.name === 'WebSearch' || call.name === 'WebFetch') usedWeb = true
      if (!tool) return { toolCallId: call.id, content: `没有名为 ${call.name} 的工具。可用：${tools.map((t) => t.def.name).join('、')}、submit_result`, isError: true }
      const r = await tool.execute(call.arguments ?? {}, ctx)
      hooks.progress()
      return { toolCallId: call.id, content: r.content, isError: r.isError }
    }))
    results.push(...executed)
    // 看门狗提醒附在最后一个工具结果后
    const nudges = hooks.takeNudges()
    const appendToLast = (text: string): void => {
      const last = results[results.length - 1]
      if (last) results[results.length - 1] = { ...last, content: `${last.content}\n\n${text}` }
    }
    if (nudges.length > 0) appendToLast(nudges.join('\n'))
    if (turn === input.maxTurns - 1) appendToLast('[系统] 只剩最后一轮：现在必须调用 submit_result 交付结果（信息不全就如实写明并降低置信度）。')
    continuation = [
      ...continuation,
      { role: 'assistant', content: out.content, reasoning: out.reasoning, thinkingBlocks: out.thinkingBlocks, toolCalls: out.toolCalls, serverBlocks: out.serverBlocks.length > 0 ? out.serverBlocks : undefined },
      { role: 'tool', results },
    ]
  }

  // 没有通过 submit_result 交付：从文本解析，不行再请模型整理一次
  hooks.setActivity('整理结果…')
  const parsed = resultFromText(lastText, { requireAnswer: input.requireAnswer })
  if (parsed.formatOk) return { result: parsed.result, formatOk: true, usedWeb, toolCalls }
  const source = lastText || continuation.map((m) => (m.role === 'assistant' ? m.content : m.results.map((r) => r.content.slice(0, 1500)).join('\n'))).join('\n').slice(-12_000)
  if (source.trim()) {
    try {
      const out = await callWithRetry(input, {
        system: `Convert the worker notes into a JSON object matching this schema. Use only facts in the notes; keep URLs exact. Reply with ONLY the JSON.\n${JSON.stringify(RESULT_JSON_SCHEMA)}`,
        userMessage: `<brief>\n${input.userMessage.slice(0, 4000)}\n</brief>\n\n<notes>\n${source}\n</notes>`,
      })
      const again = resultFromText(out.content, { requireAnswer: input.requireAnswer })
      if (again.formatOk) return { result: again.result, formatOk: true, rawText: lastText || undefined, usedWeb, toolCalls }
    } catch (error) {
      if (input.signal.aborted) throw error
    }
  }
  return { result: resultFromText(source).result, formatOk: false, rawText: lastText || undefined, usedWeb, toolCalls }
}
