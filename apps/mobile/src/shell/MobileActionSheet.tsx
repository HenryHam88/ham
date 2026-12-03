/**
 * 手机顶栏「⋯」底部操作菜单：替代桌面版标签栏右上角的图标按钮（常见问题、受管浏览器、文件面板等）。
 * 分屏 / 多窗格布局在手机上没有意义，这里不提供。
 */
import * as React from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Sheet, SheetContent, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { faqDialogOpenAtom } from '@/atoms/faq-dialog'
import { onboardingReplayRequestedAtom } from '@/atoms/onboarding'
import { browserPanelMinimizedMapAtom, browserPanelOpenMapAtom, browserStateMapAtom } from '@/atoms/browser-atoms'
import { agentDiffPanelTabAtom, currentSessionSidePanelOpenAtom, getBrowserSidePanelTab } from '@/atoms/agent-atoms'
import { cn } from '@/lib/utils'
import { FolderOpen, Globe, GraduationCap, HelpCircle, MessageSquarePlus, Bot, Pin, Columns2, BookOpen, Check } from 'lucide-react'
import { conversationsAtom, currentConversationIdAtom, conversationParallelModeAtom } from '@/atoms/chat-atoms'
import { promptConfigAtom, conversationPromptIdAtom, selectedPromptIdAtom } from '@/atoms/system-prompt-atoms'

interface Action { key: string; label: string; hint?: string; icon: React.ComponentType<{ className?: string }>; run: () => void | Promise<void> }

export function MobileActionSheet({ open, onOpenChange, agentSessionId, appMode, onNewSession }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 当前打开的 Agent 会话（Chat 模式为 null） */
  agentSessionId: string | null
  appMode: 'agent' | 'chat'
  onNewSession: () => void
}): React.ReactElement {
  const setFaqOpen = useSetAtom(faqDialogOpenAtom)
  const setReplay = useSetAtom(onboardingReplayRequestedAtom)
  const setPanelOpen = useSetAtom(currentSessionSidePanelOpenAtom)
  const setBrowserStateMap = useSetAtom(browserStateMapAtom)
  const setBrowserMinimizedMap = useSetAtom(browserPanelMinimizedMapAtom)
  const setBrowserOpenMap = useSetAtom(browserPanelOpenMapAtom)
  const setSidePanelTabMap = useSetAtom(agentDiffPanelTabAtom)
  const browserStateMap = useAtomValue(browserStateMapAtom)
  const hasBrowser = !!agentSessionId && browserStateMap.has(agentSessionId)
  // Chat：置顶 / 并排模式（手机顶栏只保留系统提示词图标，其余收进这里）
  const [conversations, setConversations] = useAtom(conversationsAtom)
  const conversationId = useAtomValue(currentConversationIdAtom)
  const conversation = appMode === 'chat' ? conversations.find((c) => c.id === conversationId) : undefined
  // 本菜单在 ConversationProvider 之外，直接读写按对话保存的并排模式 Map
  const [parallelMap, setParallelMap] = useAtom(conversationParallelModeAtom)
  const parallelMode = !!(conversationId && parallelMap.get(conversationId))
  const setParallelMode = (v: boolean): void => { if (conversationId) setParallelMap((m) => { const n = new Map(m); n.set(conversationId, v); return n }) }

  const [promptConfig, setPromptConfig] = useAtom(promptConfigAtom)
  const defaultPromptId = useAtomValue(selectedPromptIdAtom)
  const [promptMap, setPromptMap] = useAtom(conversationPromptIdAtom)
  const promptId = (conversationId && promptMap.get(conversationId)) || defaultPromptId
  const promptName = promptConfig.prompts.find((x) => x.id === promptId)?.name
  const [promptSheetOpen, setPromptSheetOpen] = React.useState(false)
  React.useEffect(() => {
    if (!open || appMode !== 'chat') return
    window.electronAPI.getSystemPromptConfig().then(setPromptConfig).catch((e) => console.error('[移动端] 加载提示词失败', e))
  }, [open, appMode, setPromptConfig])
  const setPromptId = (id: string): void => {
    if (!conversationId) return
    setPromptMap((m) => { const n = new Map(m); n.set(conversationId, id); return n })
  }

  const openBrowser = async (): Promise<void> => {
    if (!agentSessionId) return
    const api = window.electronAPI as Partial<typeof window.electronAPI>
    if (typeof api.openAgentBrowser !== 'function') return
    const state = await api.openAgentBrowser(agentSessionId)
    setBrowserStateMap((p) => { const n = new Map(p); n.set(agentSessionId, state); return n })
    setBrowserMinimizedMap((p) => { const n = new Map(p); n.delete(agentSessionId); return n })
    setBrowserOpenMap((p) => { const n = new Map(p); n.set(agentSessionId, true); return n })
    setSidePanelTabMap((p) => { const n = new Map(p); n.set(agentSessionId, getBrowserSidePanelTab(state.activeTabId)); return n })
    setPanelOpen(true)
  }

  const actions: Action[] = [
    ...(agentSessionId ? [
      { key: 'panel', label: '工作区面板', hint: '会话文件、项目文件、终端', icon: FolderOpen, run: () => setPanelOpen(true) },
      { key: 'browser', label: hasBrowser ? '回到 Agent 浏览器' : '打开 Agent 浏览器', hint: 'Agent 可以操作的内置浏览器', icon: Globe, run: openBrowser },
    ] : []),
    ...(conversation ? [
      { key: 'prompt', label: '系统提示词', hint: promptName || '默认', icon: BookOpen, run: () => setPromptSheetOpen(true) },
      { key: 'pin', label: conversation.pinned ? '取消置顶' : '置顶对话', icon: Pin, run: async () => {
        const updated = await window.electronAPI.togglePinConversation(conversation.id)
        setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
      } },
      { key: 'parallel', label: parallelMode ? '关闭并排模式' : '并排模式', hint: '用户消息与助手回复分栏对照', icon: Columns2, run: () => setParallelMode(!parallelMode) },
    ] : []),
    { key: 'new', label: appMode === 'agent' ? '新建 Agent 会话' : '新建对话', icon: appMode === 'agent' ? Bot : MessageSquarePlus, run: onNewSession },
    { key: 'faq', label: '常见问题', icon: HelpCircle, run: () => setFaqOpen(true) },
    { key: 'guide', label: 'Proma 新手引导', icon: GraduationCap, run: () => setReplay(true) },
  ]

  return (
    <>
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" hideClose className="pm-action-sheet rounded-t-2xl px-2 pt-2" aria-describedby={undefined} onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="mx-auto mb-2 mt-1 h-1 w-10 rounded-full bg-muted-foreground/30" aria-hidden="true" />
        <SheetTitle className="sr-only">更多操作</SheetTitle>
        <SheetDescription className="sr-only">当前会话的更多操作</SheetDescription>
        <div className="flex flex-col pb-2">
          {actions.map((a) => {
            const Icon = a.icon
            return (
              <button key={a.key} type="button" data-testid={`pm-action-${a.key}`}
                className={cn('flex min-h-[52px] items-center gap-3 rounded-xl px-3 text-left active:bg-muted')}
                onClick={() => { onOpenChange(false); void Promise.resolve(a.run()).catch((e) => console.error('[移动端] 操作失败', e)) }}>
                <Icon className="size-5 shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-col">
                  <span className="text-[15px]">{a.label}</span>
                  {a.hint && <span className="truncate text-xs text-muted-foreground">{a.hint}</span>}
                </span>
              </button>
            )
          })}
        </div>
      </SheetContent>
    </Sheet>
    <Sheet open={promptSheetOpen} onOpenChange={setPromptSheetOpen}>
      <SheetContent side="bottom" hideClose className="pm-action-sheet rounded-t-2xl px-2 pt-2" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="mx-auto mb-2 mt-1 h-1 w-10 rounded-full bg-muted-foreground/30" aria-hidden="true" />
        <SheetTitle className="px-3 pb-1 text-base font-medium">系统提示词</SheetTitle>
        <SheetDescription className="sr-only">为当前对话选择系统提示词</SheetDescription>
        <div className="flex flex-col pb-2" data-testid="pm-prompt-sheet">
          {promptConfig.prompts.map((prompt) => {
            const active = prompt.id === promptId
            return (
              <button key={prompt.id} type="button" data-testid={`pm-prompt-${prompt.id}`}
                className={cn('flex min-h-[52px] items-center gap-3 rounded-xl px-3 text-left active:bg-muted', active && 'bg-muted/60')}
                onClick={() => { setPromptId(prompt.id); setPromptSheetOpen(false) }}>
                <Check className={cn('size-4 shrink-0', active ? 'opacity-100 text-primary' : 'opacity-0')} />
                <span className="min-w-0 flex-1 truncate text-[15px]">{prompt.name}</span>
                {prompt.isBuiltin && <span className="shrink-0 text-xs text-muted-foreground">内置</span>}
              </button>
            )
          })}
        </div>
      </SheetContent>
    </Sheet>
    </>

  )
}
