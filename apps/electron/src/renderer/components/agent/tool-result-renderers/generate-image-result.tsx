/**
 * generate_image 结果（展开执行过程时）：同样显示内联缩略图，而不只是文件路径
 */
import * as React from 'react'
import { InlineImage } from '@/components/ai-elements/inline-image'
import { extractGeneratedImagePaths } from '../generated-images'
import { DefaultResultRenderer } from './default-result'

export { extractGeneratedImagePaths }

export function GenerateImageResultRenderer({ result, isError, basePath }: { result: string; isError: boolean; basePath?: string }): React.ReactElement {
  const paths = React.useMemo(() => (isError ? [] : extractGeneratedImagePaths(result)), [result, isError])
  if (isError || paths.length === 0) return <DefaultResultRenderer result={result} isError={isError} />
  return (
    <div className="flex flex-wrap gap-2">
      {paths.map((p) => <InlineImage key={p} filePath={p} basePaths={basePath ? [basePath] : undefined} />)}
    </div>
  )
}
