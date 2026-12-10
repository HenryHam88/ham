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

/** 有内核传输层（安卓本地版 / 桌面版）时才显示联网开关 */
function webAvailable(): boolean {
  return detectIsAndroidLocal() || !!(window as unknown as { __promaTransport?: unknown }).__promaTransport
}

interface WebStatus {
  toolsUnsupported: boolean
  native: 'deepseek' | 'bailian' | null
  searchProvider: string | null
  searchProviderLabel: string | null
}

const NATIVE_LABEL: Record<string, string> = { deepseek: 'DeepSeek 官方联网（被拒时自动改用搜索服务）', bailian: '阿里百炼联网搜索' }
const UNSUPPORTED_MESSAGE = '当前模型不支持工具调用，无法联网。换用支持工具调用的模型（如 DeepSeek、通义千问、GPT-4o）后再开启。'

export { webAvailable as webToggleAvailable }

export function WebToggleButton({ id, mode, channelId, modelId }: { id: string; mode: 'chat' | 'agent'; channelId?: string | null; modelId?: string | null }): React.ReactElement | null {
  const [enabled, setEnabled] = React.useState(false)
  const [unsupported, setUnsupported] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const narrow = useIsNarrowUi()
  const setSettingsOpen = useSetAtom(settingsOpenAtom)
  const setSettingsTab = useSetAtom(settingsTabAtom)

  React.useEffect(() => {
    if (!webAvailable() || !id) return
    let alive = true
    androidInvoke<boolean>('web-services:get-toggle', id).then((v) => { if (alive) setEnabled(!!v) }).catch(() => {})
    return () => { alive = false }
  }, [id])

  React.useEffect(() => {
    if (!webAvailable()) return
    let alive = true
    androidInvoke<WebStatus>('web-services:status', { channelId: channelId ?? undefined, mode, modelId: modelId ?? undefined })
      .then((st) => { if (alive) setUnsupported(!!st.toolsUnsupported) })
      .catch(() => { if (alive) setUnsupported(false) })
    return () => { alive = false }
  }, [channelId, mode, modelId])

  React.useEffect(() => {
    (window as unknown as { __promaWebEnabled?: boolean }).__promaWebEnabled = enabled && !unsupported
  }, [enabled, unsupported])

  const openSettings = React.useCallback(() => {
    setSettingsTab('web-search')
    setSettingsOpen(true)
  }, [setSettingsOpen, setSettingsTab])

  const toggle = React.useCallback(async () => {
    if (unsupported) {
      toast.info(UNSUPPORTED_MESSAGE)
      return
    }
    const next = !enabled
    setBusy(true)
    try {
      await androidInvoke('web-services:set-toggle', { id, enabled: next })
      setEnabled(next)
      if (!next) return
      const status = await androidInvoke<WebStatus>('web-services:status', { channelId: channelId ?? undefined, mode, modelId: modelId ?? undefined })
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
  }, [channelId, enabled, id, mode, modelId, openSettings, unsupported])

  if (!webAvailable()) return null

  const on = enabled && !unsupported
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-testid="pm-web-toggle"
      data-enabled={on ? 'true' : 'false'}
      data-unsupported={unsupported ? 'true' : undefined}
      aria-pressed={on}
      aria-disabled={unsupported || undefined}
      aria-label={unsupported ? '当前模型不支持联网' : on ? '联网已开启' : '联网已关闭'}
      disabled={busy || !id}
      onClick={() => { window.dispatchEvent(new Event('pm-toolbar-overflow-close')); void toggle() }}
      className={cn(inputToolbarButtonClass, 'relative', on && inputToolbarActiveButtonClass, unsupported && 'opacity-40')}
    >
      <Globe className="size-[18px] shrink-0" />
      {on && <span aria-hidden className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" />}
    </Button>
  )
  if (narrow) return button
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="top"><p>{unsupported ? '当前模型不支持工具调用，无法联网' : on ? '联网：已开启' : '联网：已关闭'}</p></TooltipContent>
    </Tooltip>
  )
}
