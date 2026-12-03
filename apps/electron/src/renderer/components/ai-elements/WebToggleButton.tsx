/**
 * WebToggleButton — 输入栏「联网」开关（仅安卓本地版）
 *
 * 按 Chat 对话 / Agent 会话分别保存在内核（~/.proma/web-services.json），切换对话后各自记住。
 * 打开时检查：渠道自带联网（官方 DeepSeek / 阿里百炼，仅 Chat）或已配置搜索服务；
 * 都没有时仍可读取网页链接，但提示去「设置 → 联网搜索」配置，不会静默失效。
 */
import * as React from 'react'
import { useSetAtom } from 'jotai'
import { Globe } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { detectIsAndroidLocal } from '@/lib/platform'
import { androidInvoke, cleanIpcError } from '@/lib/android-invoke'
import { settingsOpenAtom, settingsTabAtom } from '@/atoms/settings-tab'
import { useIsNarrowUi } from '@/hooks/useIsNarrowUi'
import { inputToolbarActiveButtonClass, inputToolbarButtonClass } from './input-toolbar-styles'

const IS_ANDROID_LOCAL = detectIsAndroidLocal()

interface WebStatus {
  native: 'deepseek' | 'bailian' | null
  searchProvider: string | null
  searchProviderLabel: string | null
}

const NATIVE_LABEL: Record<string, string> = { deepseek: 'DeepSeek 官方联网', bailian: '阿里百炼联网搜索' }

export function WebToggleButton({ id, mode, channelId }: { id: string; mode: 'chat' | 'agent'; channelId?: string | null }): React.ReactElement | null {
  const [enabled, setEnabled] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const narrow = useIsNarrowUi()
  const setSettingsOpen = useSetAtom(settingsOpenAtom)
  const setSettingsTab = useSetAtom(settingsTabAtom)

  React.useEffect(() => {
    if (!IS_ANDROID_LOCAL || !id) return
    let alive = true
    androidInvoke<boolean>('web-services:get-toggle', id).then((v) => { if (alive) setEnabled(!!v) }).catch(() => {})
    return () => { alive = false }
  }, [id])

  React.useEffect(() => {
    (window as unknown as { __promaWebEnabled?: boolean }).__promaWebEnabled = enabled
  }, [enabled])

  const openSettings = React.useCallback(() => {
    setSettingsTab('web-search')
    setSettingsOpen(true)
  }, [setSettingsOpen, setSettingsTab])

  const toggle = React.useCallback(async () => {
    const next = !enabled
    setBusy(true)
    try {
      await androidInvoke('web-services:set-toggle', { id, enabled: next })
      setEnabled(next)
      if (!next) return
      const status = await androidInvoke<WebStatus>('web-services:status', { channelId: channelId ?? undefined, mode })
      if (status.native) {
        toast.success(`已开启联网：使用${NATIVE_LABEL[status.native]}`)
      } else if (status.searchProviderLabel) {
        toast.success(`已开启联网：搜索使用${status.searchProviderLabel}，可读取网页`)
      } else {
        toast.warning('已开启联网，但还没有配置搜索服务：目前只能读取你发的网页链接', {
          action: { label: '去设置', onClick: openSettings },
          duration: 8000,
        })
      }
    } catch (error) {
      toast.error(cleanIpcError(error))
    } finally {
      setBusy(false)
    }
  }, [channelId, enabled, id, mode, openSettings])

  if (!IS_ANDROID_LOCAL) return null

  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-testid="pm-web-toggle"
      data-enabled={enabled ? 'true' : 'false'}
      aria-pressed={enabled}
      aria-label={enabled ? '联网已开启' : '联网已关闭'}
      disabled={busy || !id}
      onClick={() => void toggle()}
      className={cn(inputToolbarButtonClass, enabled && inputToolbarActiveButtonClass, narrow && enabled && 'w-auto min-w-8 gap-1 px-2')}
    >
      <Globe className="size-[18px] shrink-0" />
      {narrow && enabled && <span className="text-[11px] leading-none">联网</span>}
    </Button>
  )
  if (narrow) return button
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="top"><p>{enabled ? '联网：已开启' : '联网：已关闭'}</p></TooltipContent>
    </Tooltip>
  )
}
