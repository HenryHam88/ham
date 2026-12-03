/**
 * 工具栏里的 🧠：打开同一个「模型 · 深度」面板并定位到思考部分。
 * 在「更多」菜单里点击时，菜单先收起（InputToolbarOverflow 的 onClickCapture），再打开面板。
 */
import * as React from 'react'
import { Brain } from 'lucide-react'
import { formatThinkingShortLabel, isThinkingActive, type ThinkingControl, type ThinkingSelection } from '@proma/shared'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { inputToolbarActiveButtonClass, inputToolbarButtonClass } from '@/components/ai-elements/input-toolbar-styles'
import { cn } from '@/lib/utils'

interface ThinkingToolbarButtonProps {
  control: ThinkingControl
  selection: ThinkingSelection | undefined
  onOpen: () => void
}

export function ThinkingToolbarButton({ control, selection, onOpen }: ThinkingToolbarButtonProps): React.ReactElement {
  const active = isThinkingActive(control, selection?.level)
  const label = formatThinkingShortLabel(control, selection) ?? '思考'
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn(inputToolbarButtonClass, active && inputToolbarActiveButtonClass)}
          aria-label={`思考深度：${label}`}
          aria-pressed={active}
          data-pm-thinking-button=""
          onClick={() => {
            // 先让「更多」菜单收起，再在下一帧打开面板，避免两个弹层叠在一起
            window.dispatchEvent(new Event('pm-toolbar-overflow-close'))
            requestAnimationFrame(onOpen)
          }}
        >
          <Brain className="size-5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top"><p>思考深度：{label}</p></TooltipContent>
    </Tooltip>
  )
}
