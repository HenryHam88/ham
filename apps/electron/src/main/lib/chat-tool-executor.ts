/**
 * Chat 工具统一执行器
 *
 * 统一分发工具调用到对应的执行模块。
 * 替代 chat-service.ts 中硬编码的 if/else 分支。
 */

import type { ToolCall, ToolResult } from '@proma/core'
import type { WebContents } from 'electron'
import { CHAT_IPC_CHANNELS } from '@proma/shared'
import { isCustomHttpToolCall, executeHttpTool } from './chat-tools/http-tool-executor'
import { isAgentRecommendToolCall, executeAgentRecommendTool } from './chat-tools/agent-recommend-tool'
import { getChatToolsConfig } from './chat-tool-config'
import { runWebFetch, runWebSearch } from './web-tools/service'
import { WebToolError } from './web-tools/search-core'
import { runGenerateImageForChat } from './image-gen/service'

/** 工具执行上下文 */
export interface ToolExecutionContext {
  /** webContents 用于推送工具活动事件 */
  webContents: WebContents
  /** 对话 ID */
  conversationId: string
  /** 用户点停止时中断进行中的网络请求 */
  signal?: AbortSignal
}

async function runSafely(tc: ToolCall, fn: () => Promise<string>): Promise<ToolResult> {
  try {
    return { toolCallId: tc.id, content: await fn() }
  } catch (error) {
    const message = error instanceof WebToolError ? error.message : error instanceof Error ? error.message : String(error)
    return { toolCallId: tc.id, content: message, isError: true }
  }
}

/**
 * 执行工具调用列表
 *
 * 依次执行每个工具调用，推送活动事件给前端，返回所有结果。
 *
 * @param toolCalls 模型返回的工具调用列表
 * @param context 执行上下文
 * @returns 工具执行结果列表
 */
export async function executeToolCalls(
  toolCalls: ToolCall[],
  context: ToolExecutionContext,
): Promise<ToolResult[]> {
  const results: ToolResult[] = []

  for (const tc of toolCalls) {
    let result: ToolResult

    if (tc.name === 'WebSearch') {
      result = await runSafely(tc, () => runWebSearch(String(tc.arguments.query ?? ''), typeof tc.arguments.count === 'number' ? tc.arguments.count : undefined, context.signal))
    } else if (tc.name === 'WebFetch') {
      result = await runSafely(tc, () => runWebFetch(String(tc.arguments.url ?? ''), context.signal))
    } else if (tc.name === 'generate_image') {
      try {
        const r = await runGenerateImageForChat(context.conversationId, String(tc.arguments.prompt ?? ''), typeof tc.arguments.size === 'string' ? tc.arguments.size : undefined, context.signal, typeof tc.arguments.model === 'string' ? tc.arguments.model : undefined)
        result = { toolCallId: tc.id, content: r.text, generatedAttachments: r.attachments }
      } catch (error) {
        result = { toolCallId: tc.id, content: `生图失败：${error instanceof Error ? error.message : String(error)}`, isError: true }
      }
    } else if (isAgentRecommendToolCall(tc.name)) {
      result = await executeAgentRecommendTool(tc)
    } else if (isCustomHttpToolCall(tc.name)) {
      const config = getChatToolsConfig()
      const meta = config.customTools.find((t) => t.id === tc.name)
      result = meta
        ? await executeHttpTool(tc, meta)
        : { toolCallId: tc.id, content: `自定义工具未找到: ${tc.name}`, isError: true }
    } else {
      // 未知工具
      console.warn(`[Chat 工具执行器] 未知工具: ${tc.name}`)
      result = {
        toolCallId: tc.id,
        content: `未知工具: ${tc.name}`,
        isError: true,
      }
    }

    results.push(result)

    // 推送工具结果事件给前端
    context.webContents.send(CHAT_IPC_CHANNELS.STREAM_TOOL_ACTIVITY, {
      conversationId: context.conversationId,
      activity: {
        type: 'result',
        toolName: tc.name,
        toolCallId: tc.id,
        result: result.content,
        isError: result.isError,
        input: tc.arguments,
      },
    })
  }

  return results
}
