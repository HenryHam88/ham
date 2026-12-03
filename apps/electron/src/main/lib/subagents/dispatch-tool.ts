/**
 * Agent 模式工具：dispatch_subagents（派出并等待子代理）与 subagent_results（按需读取完整结果）。
 * 由 pi-builtin-tools 注入；子代理自身拿不到这两个工具（不能再派子代理）。
 */
import { Type } from 'typebox'
import type { PromaPermissionMode } from '@proma/shared'
import { DISPATCH_TOOL_DESCRIPTION } from './prompts'
import { parseDispatchInput } from './run-spec'
import { getSubagentManager } from './service'
import { readSubagentSettings } from './settings'

export const DISPATCH_TOOL_NAME = 'dispatch_subagents'
export const RESULTS_TOOL_NAME = 'subagent_results'

export interface SubagentToolContext {
  sessionId: string
  channelId: string
  modelId?: string
  agentCwd?: string
  allowedRoots?: string[]
  permissionMode?: PromaPermissionMode
}

interface PiSdkLike { defineTool(def: unknown): unknown }

function text(t: string): { content: Array<{ type: 'text'; text: string }>; details: undefined } {
  return { content: [{ type: 'text', text: t }], details: undefined }
}

export function buildSubagentTools(sdk: PiSdkLike, ctx: SubagentToolContext): unknown[] {
  if (!readSubagentSettings().enabled || !ctx.modelId) return []
  const taskSchema = Type.Object({
    id: Type.Optional(Type.String({ description: 'Short unique id like "T1" (optional).' })),
    title: Type.String({ description: 'Short title shown to the user (max ~60 chars).' }),
    brief: Type.String({ description: 'Complete standalone instruction: objective, exact scope, what to return, output format.' }),
    kind: Type.Optional(Type.Union([Type.Literal('light'), Type.Literal('full')], { description: '"light" (default): model + web + blackboard. "full": also workspace files and shell.' })),
    important: Type.Optional(Type.Boolean({ description: 'Always fully QA-review this result.' })),
    votes: Type.Optional(Type.Number({ minimum: 3, maximum: 5, description: 'Answer-type tasks: run 3-5 independent subagents and take the majority answer.' })),
    files: Type.Optional(Type.Array(Type.String(), { description: 'full kind: files this subagent may create or modify.' })),
  })
  return [
    sdk.defineTool({
      name: 'dispatch_subagents',
      label: '派出子代理',
      description: DISPATCH_TOOL_DESCRIPTION,
      promptSnippet: 'dispatch_subagents: run many independent subagents in parallel (size the number to the task; none for simple tasks).',
      promptGuidelines: [
        'Use dispatch_subagents only when the work splits into independent parts; size it: 1 for an isolated task, a few for comparisons, many only for broad research or bulk work.',
        'Never give two subagents overlapping briefs. Put shared background in "context"; subagents cannot see the conversation.',
      ],
      parameters: Type.Object({
        goal: Type.String({ description: 'The overall goal of this run in one or two sentences (shared with every subagent).' }),
        context: Type.Optional(Type.String({ description: 'Shared background every subagent needs (facts from the conversation, constraints, output conventions).' })),
        tasks: Type.Array(taskSchema, { description: 'One entry per subagent (max 500 including votes).' }),
        resume_run_id: Type.Optional(Type.String({ description: 'Continue an interrupted run (from an earlier report).' })),
        rerun_failed: Type.Optional(Type.Boolean({ description: 'With resume_run_id: retry failed/stopped subagents.' })),
      }),
      async execute(toolCallId: string, params: unknown, signal?: AbortSignal) {
        const parsed = parseDispatchInput(params)
        if ('error' in parsed) return text(`参数错误：${parsed.error}`)
        const p = (params ?? {}) as { goal?: string }
        if (ctx.permissionMode === 'plan' && parsed.tasks.some((t) => t.kind === 'full')) {
          return text('计划模式下不能派出「完整」子代理（会修改文件或运行命令）。请改用轻量子代理调研，或在计划获批后再派。')
        }
        const m = getSubagentManager()
        try {
          const outcome = await m.startRun({
            sessionId: ctx.sessionId,
            goal: parsed.goal || p.goal || '',
            context: parsed.context,
            tasks: parsed.tasks,
            conversationModel: { channelId: ctx.channelId, modelId: ctx.modelId! },
            agentCwd: ctx.agentCwd,
            allowedRoots: ctx.allowedRoots,
            permissionMode: ctx.permissionMode,
          }, { toolUseId: toolCallId, signal, resumeRunId: parsed.resumeRunId, rerunFailed: parsed.rerunFailed })
          return text(outcome.report)
        } catch (error) {
          if (signal?.aborted) throw error
          return text(`子代理运行失败：${(error as Error)?.message ?? error}`)
        }
      },
    }),
    sdk.defineTool({
      name: 'subagent_results',
      label: '查看子代理结果',
      description: 'Read full structured results of individual subagents from an earlier dispatch_subagents run (by task ids or status). Paged: max 50 per call.',
      parameters: Type.Object({
        run_id: Type.String(),
        task_ids: Type.Optional(Type.Array(Type.String())),
        status: Type.Optional(Type.String({ description: 'Filter: done | failed | stopped' })),
        offset: Type.Optional(Type.Number()),
        limit: Type.Optional(Type.Number()),
      }),
      async execute(_id: string, params: unknown) {
        const q = (params ?? {}) as { run_id?: string; task_ids?: string[]; status?: string; offset?: number; limit?: number }
        return text(getSubagentManager().formatResults(String(q.run_id ?? ''), { taskIds: q.task_ids, status: q.status, offset: q.offset, limit: q.limit }))
      },
    }),
  ]
}
