/**
 * PermissionModeSelector — Agent 权限模式切换器
 *
 * 集成在 AgentHeader 中，紧凑的双模式切换按钮。
 * 支持循环切换和工作区级别的持久化。
 * 每个会话独立维护自己的权限模式。
 */

import * as React from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Zap, Map as MapIcon } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { agentPermissionModeMapAtom, agentDefaultPermissionModeAtom, sessionPersistedPermissionModeAtom, sessionExistsAtom, agentPlanModeSessionsAtom } from '@/atoms/agent-atoms'
import type { PromaPermissionMode } from '@proma/shared'
import { PROMA_PERMISSION_MODE_CONFIG, PROMA_PERMISSION_MODE_ORDER } from '@proma/shared'
import { getDisplayedPermissionMode, updatePlanModeSessionSet } from '@/lib/agent-plan-mode'
import { inputToolbarButtonClass } from '@/components/ai-elements/input-toolbar-styles'
import { Sheet, SheetContent, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { useIsNarrowUi } from '@/hooks/useIsNarrowUi'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'

/** 工具栏上的短标签，保证 360px 宽仍能和模型选择器并排 */
const MODE_CHIP: Record<PromaPermissionMode, string> = {
  bypassPermissions: '自动',
  plan: '计划',
}

const MODE_ICONS: Record<PromaPermissionMode, React.ComponentType<{ className?: string }>> = {
  bypassPermissions: Zap,
  plan: MapIcon,
}

interface PermissionModeSelectorProps {
  sessionId: string
}

export function PermissionModeSelector({ sessionId }: PermissionModeSelectorProps): React.ReactElement | null {
  const [modeMap, setModeMap] = useAtom(agentPermissionModeMapAtom)
  const setPlanModeSessions = useSetAtom(agentPlanModeSessionsAtom)
  const planModeSessions = useAtomValue(agentPlanModeSessionsAtom)
  const defaultMode = useAtomValue(agentDefaultPermissionModeAtom)
  const persistedSessionMode = useAtomValue(sessionPersistedPermissionModeAtom(sessionId))
  const mode = modeMap.get(sessionId) ?? persistedSessionMode ?? defaultMode
  const planModeActive = planModeSessions.has(sessionId)
  const displayMode = getDisplayedPermissionMode(mode, planModeActive)
  const sessionExistsInList = useAtomValue(sessionExistsAtom(sessionId))

  // 初始化：如果当前 session 不在 Map 中，按以下优先级读回：
  // 1. session meta.permissionMode（每个 tab 独立持久化，重启恢复各自的值）
  // 2. 默认完全自动模式
  // 注意：只写入当前 session，不回写到 agentDefaultPermissionModeAtom，避免跨会话污染。
  React.useEffect(() => {
    if (!sessionExistsInList) return

    setModeMap((prev: Map<string, PromaPermissionMode>) => {
      if (prev.has(sessionId)) return prev
      const next = new Map(prev)
      next.set(sessionId, persistedSessionMode ?? defaultMode)
      return next
    })
  }, [sessionId, persistedSessionMode, sessionExistsInList, defaultMode, setModeMap])

  const applyMode = React.useCallback(async (nextMode: PromaPermissionMode) => {
    if (nextMode === displayMode) return
    const prevMode = mode
    const prevPlanModeActive = planModeActive
    setModeMap((prev: Map<string, PromaPermissionMode>) => {
      const next = new Map(prev)
      next.set(sessionId, nextMode)
      return next
    })
    setPlanModeSessions((prev: Set<string>) =>
      updatePlanModeSessionSet(prev, sessionId, nextMode === 'plan')
    )
    try {
      await window.electronAPI.updateSessionPermissionMode(sessionId, nextMode)
    } catch (error) {
      console.error('[PermissionModeSelector] 运行中切换权限模式失败，回滚 UI:', error)
      setModeMap((prev: Map<string, PromaPermissionMode>) => {
        const next = new Map(prev)
        next.set(sessionId, prevMode)
        return next
      })
      setPlanModeSessions((prev: Set<string>) =>
        updatePlanModeSessionSet(prev, sessionId, prevPlanModeActive || prevMode === 'plan')
      )
    }
  }, [displayMode, mode, planModeActive, sessionId, setModeMap, setPlanModeSessions])

  /** 桌面：循环切换 */
  const cycleMode = React.useCallback(() => {
    const currentIndex = PROMA_PERMISSION_MODE_ORDER.indexOf(displayMode)
    const nextIndex = (currentIndex + 1) % PROMA_PERMISSION_MODE_ORDER.length
    void applyMode(PROMA_PERMISSION_MODE_ORDER[nextIndex]!)
  }, [displayMode, applyMode])

  const config = PROMA_PERMISSION_MODE_CONFIG[displayMode]
  const Icon = MODE_ICONS[displayMode]
  const narrow = useIsNarrowUi()
  const [sheetOpen, setSheetOpen] = React.useState(false)

  React.useEffect(() => {
    (window as unknown as { __promaPermissionMode?: PromaPermissionMode }).__promaPermissionMode = displayMode
  }, [displayMode])

  if (narrow) {
    return (
      <>
        <Button
          type="button"
          variant="ghost"
          data-testid="pm-permission"
          data-mode={displayMode}
          aria-label={config.label}
          aria-haspopup="dialog"
          onClick={() => setSheetOpen(true)}
          className={cn(inputToolbarButtonClass, 'h-8 w-auto min-w-8 gap-1 px-2')}
        >
          <Icon className="size-4 shrink-0" />
          <span className="max-w-[3.25rem] truncate text-[11px] leading-none">{MODE_CHIP[displayMode]}</span>
        </Button>
        <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
          <SheetContent side="bottom" hideClose className="pm-action-sheet rounded-t-2xl px-2 pt-2 pb-4" onOpenAutoFocus={(e) => e.preventDefault()}>
            <div className="mx-auto mb-2 mt-1 h-1 w-10 rounded-full bg-muted-foreground/30" aria-hidden="true" />
            <SheetTitle className="px-3 pb-1 text-base font-medium">权限模式</SheetTitle>
            <SheetDescription className="sr-only">选择当前会话的权限模式</SheetDescription>
            <div className="flex flex-col" data-testid="pm-permission-sheet">
              {PROMA_PERMISSION_MODE_ORDER.map((m) => {
                const cfg = PROMA_PERMISSION_MODE_CONFIG[m]
                const ModeIcon = MODE_ICONS[m]
                const active = m === displayMode
                return (
                  <button
                    key={m}
                    type="button"
                    data-testid={`pm-permission-${m}`}
                    className={cn('flex min-h-[52px] items-center gap-3 rounded-xl px-3 text-left active:bg-muted', active && 'bg-muted/60')}
                    onClick={() => { void applyMode(m); setSheetOpen(false) }}
                  >
                    <ModeIcon className="size-5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-medium">{cfg.label}</span>
                      <span className="block text-xs text-muted-foreground">{cfg.description}</span>
                    </span>
                    {active && <Check className="size-4 shrink-0 text-primary" />}
                  </button>
                )
              })}
            </div>
          </SheetContent>
        </Sheet>
      </>
    )
  }

  return (
    <TooltipProvider delayDuration={300} disableHoverableContent>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={config.label}
            onClick={() => { cycleMode(); requestAnimationFrame(() => document.querySelector<HTMLElement>('.ProseMirror')?.focus()) }}
            className={inputToolbarButtonClass}
          >
            <Icon className="size-5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-[200px]">
          <p className="font-medium">{config.label}</p>
          <p className="text-xs text-muted-foreground mt-0.5">{config.description}</p>
          <p className="text-xs text-muted-foreground mt-1">点击切换模式</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
