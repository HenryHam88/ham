/**
 * AttachMenuButton — 输入栏 📎
 *
 * 安卓本地版：点按打开底部弹层「相册 / 拍照 / 文件」。
 *   - 相册：系统照片选择器（图片 + 视频，多选，无需存储权限）
 *   - 拍照：系统相机，拍完自动附上
 *   - 文件：原有文件选择器（Agent 为「文件或文件夹」）
 *   图片在宿主侧做 EXIF 校正、长边 2048、JPEG 85；视频原样作为文件附件。
 * 其它平台：保持原来的单按钮（直接打开文件选择器）。
 */
import * as React from 'react'
import { Camera, FileText, Images, Paperclip } from 'lucide-react'
import { toast } from 'sonner'
import type { FileDialogResult } from '@proma/shared'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { detectIsAndroidLocal } from '@/lib/platform'
import { androidInvoke, cleanIpcError } from '@/lib/android-invoke'
import { inputToolbarButtonClass } from './input-toolbar-styles'

const IS_ANDROID_LOCAL = detectIsAndroidLocal()

/** 拍照时进程被回收的恢复只做一次（整个界面生命周期） */
let recoverChecked = false

interface AttachMenuButtonProps {
  /** 相册 / 拍照得到的附件（与文件对话框同形，交给原有附件流程） */
  onMediaResult: (result: FileDialogResult) => void | Promise<void>
  /** 打开原有文件选择器 */
  onPickFile: () => void | Promise<void>
  /** 「文件」一项的文案（Agent：文件或文件夹） */
  fileLabel?: string
  tooltip?: string
  iconClassName?: string
  disabled?: boolean
}

export function AttachMenuButton({
  onMediaResult,
  onPickFile,
  fileLabel = '文件',
  tooltip = '添加附件',
  iconClassName = 'size-5',
  disabled,
}: AttachMenuButtonProps): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [busy, setBusy] = React.useState<null | 'gallery' | 'camera'>(null)

  React.useEffect(() => {
    if (!IS_ANDROID_LOCAL || recoverChecked) return
    recoverChecked = true
    androidInvoke<FileDialogResult & { recovered?: boolean }>('android:pick-media', { kind: 'recover' })
      .then((r) => {
        if (r.files.length > 0) {
          void onMediaResult(r)
          toast.success('已恢复刚才拍的照片')
        }
      })
      .catch(() => { /* 没有可恢复的照片 */ })
  }, [onMediaResult])

  const pick = React.useCallback(async (kind: 'gallery' | 'camera'): Promise<void> => {
    setOpen(false)
    setBusy(kind)
    try {
      const result = await androidInvoke<FileDialogResult>('android:pick-media', { kind })
      if (result.files.length === 0 && !(result.largeFiles?.length) && !(result.skippedFiles?.length)) return
      await onMediaResult(result)
    } catch (error) {
      toast.error(cleanIpcError(error))
    } finally {
      setBusy(null)
    }
  }, [onMediaResult])

  const trigger = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={inputToolbarButtonClass}
      data-testid="pm-attach"
      aria-label={tooltip}
      aria-haspopup={IS_ANDROID_LOCAL ? 'dialog' : undefined}
      disabled={disabled || busy !== null}
      onClick={() => { if (IS_ANDROID_LOCAL) setOpen(true); else void onPickFile() }}
    >
      <Paperclip className={iconClassName} />
    </Button>
  )

  if (!IS_ANDROID_LOCAL) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{trigger}</TooltipTrigger>
        <TooltipContent side="top"><p>{tooltip}</p></TooltipContent>
      </Tooltip>
    )
  }

  const items = [
    { key: 'gallery' as const, icon: Images, label: '相册', desc: '从相册选择图片或视频，可多选', action: () => void pick('gallery') },
    { key: 'camera' as const, icon: Camera, label: '拍照', desc: '用相机拍一张照片', action: () => void pick('camera') },
    { key: 'file' as const, icon: FileText, label: fileLabel, desc: '从文件管理器选择', action: () => { setOpen(false); void onPickFile() } },
  ]

  return (
    <>
      {trigger}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" hideClose className="pm-action-sheet rounded-t-2xl px-2 pt-2 pb-4" onOpenAutoFocus={(e) => e.preventDefault()}>
          <div className="mx-auto mb-2 mt-1 h-1 w-10 rounded-full bg-muted-foreground/30" aria-hidden="true" />
          <SheetTitle className="px-3 pb-1 text-base font-medium">添加附件</SheetTitle>
          <SheetDescription className="sr-only">选择附件来源</SheetDescription>
          <div className="flex flex-col" data-testid="pm-attach-sheet">
            {items.map((it) => (
              <button
                key={it.key}
                type="button"
                data-testid={`pm-attach-${it.key}`}
                className="flex min-h-[56px] items-center gap-3 rounded-xl px-3 text-left active:bg-muted"
                onClick={it.action}
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted">
                  <it.icon className="size-[18px] text-foreground/70" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-medium">{it.label}</span>
                  <span className="block text-xs text-muted-foreground">{it.desc}</span>
                </span>
              </button>
            ))}
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}
