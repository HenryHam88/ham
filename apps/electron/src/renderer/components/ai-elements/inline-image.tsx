/**
 * InlineImage — 回复正文里的内联图片预览（缩略图 + 点击放大 + 保存到相册）
 *
 * 路径经主进程 resolveFilePath 解析（受会话授权范围约束，工作区 / generated-images 都能读），
 * 因此重启应用、重新打开旧对话后仍然可用。解析失败时退回普通文件芯片，不显示坏图。
 */
import * as React from 'react'
import { useStore } from 'jotai'
import { Download } from 'lucide-react'
import { currentAgentSessionIdAtom } from '@/atoms/agent-atoms'
import { ImageLightbox } from '@/components/ui/image-lightbox'
import { saveImageFromUrl, SAVE_IMAGE_LABEL } from '@/lib/save-image'
import { cn } from '@/lib/utils'

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' }
export function imageMimeOf(path: string): string { return MIME[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'image/png' }
/** 本轮已在正文下方以图片画廊展示的生成图（按文件名）；正文里指向同一文件的芯片保持紧凑，避免同一张图重复出现 */
export const GeneratedImageNamesContext = React.createContext<ReadonlySet<string>>(new Set())

export function baseNameOf(path: string): string { return path.split(/[\\/]/).pop() || path }

interface InlineImageProps {
  filePath: string
  basePaths?: string[]
  sessionId?: string
  className?: string
  /** 解析失败时渲染（默认：一行文字说明） */
  fallback?: React.ReactNode
  /** 解析完成回调（true = 能显示） */
  onResolved?: (ok: boolean) => void
}

export function InlineImage({ filePath, basePaths, sessionId, className, fallback, onResolved }: InlineImageProps): React.ReactElement {
  const store = useStore()
  const sid = sessionId ?? store.get(currentAgentSessionIdAtom) ?? undefined
  const [src, setSrc] = React.useState<string | null>(null)
  const [failed, setFailed] = React.useState(false)
  const [open, setOpen] = React.useState(false)
  const name = baseNameOf(filePath)
  const basesKey = (basePaths ?? []).join('\0')

  React.useEffect(() => {
    let cancelled = false
    setSrc(null); setFailed(false)
    window.electronAPI.resolveFilePath(filePath, { sessionId: sid, candidateBasePaths: basePaths && basePaths.length > 0 ? basePaths : undefined })
      .then((r) => { if (cancelled) return; if (r?.url) { setSrc(r.url); onResolved?.(true) } else { setFailed(true); onResolved?.(false) } })
      .catch(() => { if (!cancelled) { setFailed(true); onResolved?.(false) } })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, sid, basesKey])

  const save = (): void => { if (src) saveImageFromUrl(src, name, imageMimeOf(filePath), filePath) }

  if (failed) return <>{fallback ?? <span className="inline-flex max-w-full rounded bg-muted px-2 py-1 text-xs text-muted-foreground break-all">图片无法读取：{name}</span>}</>
  if (!src) return <span className="inline-block h-[120px] w-[160px] animate-pulse rounded-lg bg-muted/30 align-top" role="img" aria-label={`正在加载 ${name}`} />
  return (
    <span className={cn('relative inline-block max-w-full align-top', className)} data-testid="pm-inline-image">
      <img src={src} alt={name} loading="lazy" onClick={() => setOpen(true)} onError={() => setFailed(true)}
        className="block max-h-[240px] max-w-full cursor-pointer rounded-lg object-contain" />
      <button type="button" aria-label={SAVE_IMAGE_LABEL} title={SAVE_IMAGE_LABEL} data-testid="pm-inline-image-save"
        className="absolute right-1.5 top-1.5 rounded-full bg-black/55 p-1.5 text-white"
        onClick={save}>
        <Download className="size-3.5" />
      </button>
      <ImageLightbox open={open} onOpenChange={setOpen} src={src} alt={name} onSave={save} />
    </span>
  )
}
