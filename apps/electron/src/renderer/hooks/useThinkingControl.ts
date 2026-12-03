/**
 * 思考深度 hooks（Agent / Chat 共用）。
 */
import * as React from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import {
  formatThinkingShortLabel,
  isThinkingAdjustable,
  NO_THINKING_CONTROL,
  resolveEffectiveThinking,
  stepDownOnModelSwitch,
  type AgentThinkingLevel,
  type Channel,
  type ThinkingControl,
  type ThinkingSelection,
} from '@proma/shared'
import { channelsAtom, conversationsAtom } from '@/atoms/chat-atoms'
import { chatDefaultThinkingLevelAtom, conversationThinkingSelectionAtom } from '@/atoms/thinking-atoms'
import { useConversationId } from '@/contexts/session-context'
import { useConversationModel } from '@/hooks/useConversationSettings'
import {
  fetchAgentThinkingControl,
  findChannelModel,
  getModelThinkingConfig,
  resolveChatThinkingControl,
  saveConversationThinking,
} from '@/lib/thinking-api'

export interface KeyedThinkingControl {
  /** `${channelId}:${modelId}`，用于判断控件是否属于当前模型 */
  key: string
  control: ThinkingControl | undefined
}

/** Agent：异步读取（主进程合并 Pi catalog）。渠道列表变化（例如改了模型声明）时重新读取。 */
export function useAgentThinkingControl(
  channels: readonly Channel[],
  channelId: string | null | undefined,
  modelId: string | null | undefined,
  enabled: boolean,
): KeyedThinkingControl {
  const key = `${channelId ?? ''}:${modelId ?? ''}`
  const [state, setState] = React.useState<KeyedThinkingControl>({ key: '', control: undefined })
  const channel = channelId ? channels.find((c) => c.id === channelId) : undefined
  // 渠道（含模型思考声明）变化时触发重新读取
  const channelSignature = channel ? `${channel.provider}:${JSON.stringify(channel.models.find((m) => m.id === modelId)?.thinking ?? null)}` : ''

  React.useEffect(() => {
    if (!enabled || !channelId || !modelId) {
      setState({ key, control: undefined })
      return
    }
    let cancelled = false
    fetchAgentThinkingControl(channelId, modelId)
      .then((control) => { if (!cancelled) setState({ key, control }) })
      .catch((error) => {
        console.warn('[thinking] 读取思考控件失败:', error)
        if (!cancelled) setState({ key, control: NO_THINKING_CONTROL })
      })
    return () => { cancelled = true }
  }, [channelId, modelId, enabled, key, channelSignature])

  return state.key === key ? state : { key, control: undefined }
}

/**
 * 切换模型后：显式选择的档位在新模型上不可用 → 向下取最近档，保存并提示。
 * 首次加载（打开已有会话）不触发，只在本组件生命周期内发生的模型切换时触发。
 */
export function useThinkingStepDownOnModelSwitch(input: {
  keyed: KeyedThinkingControl
  modelName: string | undefined
  explicitLevel: AgentThinkingLevel | undefined
  onStepDown: (level: AgentThinkingLevel) => void
}): void {
  const { keyed, modelName, explicitLevel, onStepDown } = input
  const lastKeyRef = React.useRef<string | null>(null)
  const onStepDownRef = React.useRef(onStepDown)
  onStepDownRef.current = onStepDown

  React.useEffect(() => {
    if (!keyed.control) return
    const previous = lastKeyRef.current
    lastKeyRef.current = keyed.key
    if (previous === null || previous === keyed.key || !explicitLevel) return
    const result = stepDownOnModelSwitch(keyed.control, explicitLevel, modelName ?? '当前模型')
    // notice 为空 = 开关 / 预算类模型上的等价表示（如「中」≈「开」），不改写显式档位，
    // 这样经过一个开关类模型再切回档位模型时，原来的「中」还在；请求时由后端按新模型归一化。
    if (!result || !result.notice) return
    onStepDownRef.current(result.level)
    toast.info(result.notice, { id: 'thinking-step-down' })
  }, [keyed.key, keyed.control, explicitLevel, modelName])
}

// ===== Chat：按对话保存的思考选择 =====

export interface ChatThinkingState {
  control: ThinkingControl | undefined
  selection: ThinkingSelection | undefined
  setSelection: (selection: ThinkingSelection | null) => void
  defaultHint: string | undefined
  /** 是否有本对话的显式选择 */
  hasExplicit: boolean
}

/**
 * Chat 对话的思考深度：对话显式选择 > 模型默认 > Chat 全局默认 > 模型内置默认。
 * 显式选择写入 ConversationMeta（后端 updateConversationThinking），设置刷新不会把它弹回默认值。
 */
export function useChatThinking(): ChatThinkingState {
  const conversationId = useConversationId()
  const [selectedModel] = useConversationModel()
  const channels = useAtomValue(channelsAtom)
  const conversations = useAtomValue(conversationsAtom)
  const setConversations = useSetAtom(conversationsAtom)
  const chatDefault = useAtomValue(chatDefaultThinkingLevelAtom)
  const [selectionMap, setSelectionMap] = useAtom(conversationThinkingSelectionAtom)

  const channelId = selectedModel?.channelId
  const modelId = selectedModel?.modelId
  const { model } = findChannelModel(channels, channelId, modelId)
  const modelConfig = getModelThinkingConfig(model)
  const configSignature = JSON.stringify(modelConfig ?? null)
  const control = React.useMemo(
    () => resolveChatThinkingControl(channels, channelId, modelId),
    // 声明签名变化即重算；channels 引用变化也会触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [channels, channelId, modelId, configSignature],
  )
  const key = `${channelId ?? ''}:${modelId ?? ''}`
  const keyed = React.useMemo<KeyedThinkingControl>(() => ({ key, control }), [key, control])

  const meta = conversations.find((c) => c.id === conversationId)
  const pending = selectionMap.get(conversationId)
  const explicit: ThinkingSelection | undefined = pending !== undefined
    ? (pending ?? undefined)
    : (meta?.thinkingLevel
      ? { level: meta.thinkingLevel, ...(meta.thinkingBudget !== undefined && { budgetTokens: meta.thinkingBudget }) }
      : undefined)

  const selection = React.useMemo(() => control
    ? resolveEffectiveThinking(control, { explicit, modelDefault: modelConfig?.defaultLevel, globalDefault: chatDefault })
    : undefined,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [control, explicit?.level, explicit?.budgetTokens, modelConfig?.defaultLevel, chatDefault])

  const defaultHint = React.useMemo(() => {
    if (!control || !isThinkingAdjustable(control)) return undefined
    return formatThinkingShortLabel(control, resolveEffectiveThinking(control, { modelDefault: modelConfig?.defaultLevel, globalDefault: chatDefault }))
  }, [control, modelConfig?.defaultLevel, chatDefault])

  const saveSeqRef = React.useRef(0)
  const setSelection = React.useCallback((next: ThinkingSelection | null) => {
    setSelectionMap((prev) => {
      const map = new Map(prev)
      map.set(conversationId, next)
      return map
    })
    const seq = ++saveSeqRef.current
    saveConversationThinking(conversationId, next)
      .then((updated) => {
        if (seq !== saveSeqRef.current) return
        setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
        // 已持久化：以 ConversationMeta 为准
        setSelectionMap((prev) => {
          if (!prev.has(conversationId)) return prev
          const map = new Map(prev)
          map.delete(conversationId)
          return map
        })
      })
      .catch((error) => {
        console.error('[thinking] 保存对话思考深度失败:', error)
        toast.error('思考深度保存失败', { description: error instanceof Error ? error.message : String(error) })
      })
  }, [conversationId, setConversations, setSelectionMap])

  useThinkingStepDownOnModelSwitch({
    keyed,
    modelName: model?.name ?? modelId,
    explicitLevel: explicit?.level,
    onStepDown: (level) => setSelection({ level }),
  })

  return { control, selection, setSelection, defaultHint, hasExplicit: explicit !== undefined }
}
