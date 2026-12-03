/**
 * generate_image 结果：内联缩略图（点击看大图，可保存到相册），而不只是文件路径
 *
 * Agent 侧工具结果文本形如「已用 X（model）生成 N 张图片，已显示给用户，文件：/a.png、/b.png。」
 */
import * as React from 'react'
import { Download } from 'lucide-react'
import { ImageLightbox, type LightboxImage } from '@/components/ui/image-lightbox'
import { saveImage, SAVE_IMAGE_LABEL } from '@/lib/save-image'
import { DefaultResultRenderer } from './default-result'

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }

export function extractGeneratedImagePaths(result: string): string[] {
  const seg = result.match(/文件：([\s\S]+?)。?\s*$/)
  const parts = seg?.[1] ? seg[1].split('、') : (result.match(/(?:\/|[A-Za-z]:\\)[^\s、，。]+\.(?:png|jpe?g|webp|gif)/gi) ?? [])
  return parts.map((p) => p.trim().replace(/。$/, '')).filter((p) => /\.(png|jpe?g|webp|gif)$/i.test(p))
}

function basename(p: string): string { return p.split(/[\\/]/).pop() || p }
function mimeOf(p: string): string { return MIME[p.split('.').pop()?.toLowerCase() ?? ''] ?? 'image/png' }

export function GenerateImageResultRenderer({ result, isError }: { result: string; isError: boolean }): React.ReactElement {
  const paths = React.useMemo(() => (isError ? [] : extractGeneratedImagePaths(result)), [result, isError])
  const [srcs, setSrcs] = React.useState<Record<string, string>>({})
  const [failed, setFailed] = React.useState<Record<string, boolean>>({})
  const [open, setOpen] = React.useState(false)
  const [index, setIndex] = React.useState(0)

  React.useEffect(() => {
    let alive = true
    for (const p of paths) {
      window.electronAPI.readAttachment(p)
        .then((b64) => { if (alive) setSrcs((s) => ({ ...s, [p]: `data:${mimeOf(p)};base64,${b64}` })) })
        .catch(() => { if (alive) setFailed((f) => ({ ...f, [p]: true })) })
    }
    return () => { alive = false }
  }, [paths])

  if (isError || paths.length === 0) return <DefaultResultRenderer result={result} isError={isError} />

  const images: LightboxImage[] = paths.map((p) => ({ src: srcs[p] ?? '', alt: basename(p), onSave: () => saveImage(p, basename(p), mimeOf(p)) }))
  return (
    <div className="space-y-2" data-testid="pm-generated-images">
      <div className="flex flex-wrap gap-2">
        {paths.map((p, i) => failed[p]
          ? <div key={p} className="rounded-md bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground break-all">图片读取失败：{p}</div>
          : srcs[p]
            ? (
              <div key={p} className="relative">
                <img src={srcs[p]} alt={basename(p)} data-testid="pm-generated-image"
                  className="max-h-[220px] max-w-full cursor-pointer rounded-lg object-contain"
                  onClick={() => { setIndex(i); setOpen(true) }} />
                <button type="button" aria-label={SAVE_IMAGE_LABEL} title={SAVE_IMAGE_LABEL}
                  className="absolute right-1.5 top-1.5 rounded-full bg-black/55 p-1.5 text-white"
                  onClick={() => saveImage(p, basename(p), mimeOf(p))}>
                  <Download className="size-3.5" />
                </button>
              </div>
            )
            : <div key={p} className="h-[140px] w-[200px] animate-pulse rounded-lg bg-muted/30" />)}
      </div>
      <div className="text-xs text-muted-foreground break-all">{paths.map(basename).join('、')}</div>
      <ImageLightbox open={open} onOpenChange={setOpen} images={images} index={index} onIndexChange={setIndex} />
    </div>
  )
}
