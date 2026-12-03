/** 回复正文下方的生成图片：始终显示在可见区域（不折叠在「执行过程」里），点击放大并可保存到相册 */
import * as React from 'react'
import { InlineImage } from '@/components/ai-elements/inline-image'

export function GeneratedImages({ paths, basePath, sessionId }: { paths: string[]; basePath?: string; sessionId?: string }): React.ReactElement | null {
  if (paths.length === 0) return null
  const bases = basePath ? [basePath] : undefined
  return (
    <div className="mt-2 flex flex-wrap gap-2" data-testid="pm-generated-images">
      {paths.map((p) => <InlineImage key={p} filePath={p} basePaths={bases} sessionId={sessionId} />)}
    </div>
  )
}
