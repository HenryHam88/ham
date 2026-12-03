/**
 * 思考深度相关的全局默认值（从设置加载，见 main.tsx）。
 * 会话 / 对话的显式选择分别保存在 AgentSessionMeta.reasoningLevel 与 ConversationMeta.thinkingLevel。
 */
import { atom } from 'jotai'
import type { AgentThinkingLevel, ThinkingSelection } from '@proma/shared'

/** Agent 新会话的全局默认档位（迁移自 agentThinking / agentEffort / defaultOpenAIThinkingLevel）；undefined = 用模型自己的默认档。 */
export const agentDefaultThinkingLevelAtom = atom<AgentThinkingLevel | undefined>(undefined)

/** Chat 新对话的全局默认档位（迁移自 localStorage 的思考开关与 Gemini 深度）；undefined = 用模型自己的默认档。 */
export const chatDefaultThinkingLevelAtom = atom<AgentThinkingLevel | undefined>('off')

/**
 * Chat 对话的显式选择（当前窗口内的即时值）。持久化值在 ConversationMeta.thinkingLevel，
 * 这里用于 IPC 往返期间和后端接口缺失时保持选择。
 */
export const conversationThinkingSelectionAtom = atom<Map<string, ThinkingSelection | null>>(new Map())
