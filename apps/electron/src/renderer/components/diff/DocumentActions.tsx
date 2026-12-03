/**
 * DocumentActions — 安卓预览页的「用其它应用打开 / 分享 / 保存到手机」
 * 由 Kotlin 宿主实现（FileProvider ACTION_VIEW / ACTION_SEND，MediaStore 下载/Proma）。
 */
import * as React from 'react'
import { Download, ExternalLink, Loader2, Share2 } from 'lucide-react'
import { toast } from 'sonner'
import type { FileAccessOptions } from '@proma/shared'
import { cn } from '@/lib/utils'

type Action = 'open' | 'share' | 'save'
const LABEL: Record<Action, string> = { open: '用其它应用打开', share: '分享', save: '保存到手机' }

export function DocumentActions({ filePath, access, className }: { filePath: string; access?: FileAccessOptions; className?: string }): React.ReactElement {
  const [busy, setBusy] = React.useState<Action | null>(null)
  const run = async (action: Action): Promise<void> => {
    if (busy) return
    setBusy(action)
    try {
      const r = await window.electronAPI.docAction(action, filePath, access)
      if (!r.ok) toast.error(r.message || `${LABEL[action]}失败`)
      else if (action === 'save') toast.success(r.message || '已保存到手机')
    } catch (e) {
      toast.error(`${LABEL[action]}失败：${e instanceof Error ? e.message : String(e)}`)
    } finally { setBusy(null) }
  }
  const btn = (action: Action, Icon: typeof Download): React.ReactElement => (
    <button key={action} type="button" aria-label={LABEL[action]} title={LABEL[action]} data-testid={`pm-doc-${action}`}
      onClick={() => void run(action)} disabled={busy !== null}
      className="flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors active:bg-muted disabled:opacity-50">
      {busy === action ? <Loader2 className="size-4 animate-spin" /> : <Icon className="size-4" />}
    </button>
  )
  return <div className={cn('flex shrink-0 items-center', className)} data-testid="pm-doc-actions">{btn('open', ExternalLink)}{btn('share', Share2)}{btn('save', Download)}</div>
}
