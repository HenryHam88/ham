/**
 * ContextSettingsPopover - 上下文长度设置
 *
 * 桌面：Popover + Slider（0/5/10/15/20/∞ 轮）。
 * 手机：输入栏可见按钮（显示当前值），点按打开底部弹层调节；按对话持久化，与桌面相同。
 */
import * as React from 'react'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Sheet, SheetContent, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { Slider } from '@/components/ui/slider'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { Settings2 } from 'lucide-react'
import { inputToolbarButtonClass } from '@/components/ai-elements/input-toolbar-styles'
import {
  CONTEXT_LENGTH_OPTIONS,
  type ContextLengthValue,
} from '@/atoms/chat-atoms'
import { useConversationContextLength } from '@/hooks/useConversationSettings'
import { useIsNarrowUi } from '@/hooks/useIsNarrowUi'

/** 上下文长度滑块标签 */
export function getContextLengthLabel(value: ContextLengthValue): string {
  if (value === 'infinite') return '无限'
  if (value === 0) return '0 轮'
  return `${value} 轮`
}

function sliderPositionToValue(position: number): ContextLengthValue {
  return CONTEXT_LENGTH_OPTIONS[position]!
}

function valueToSliderPosition(value: ContextLengthValue): number {
  const index = CONTEXT_LENGTH_OPTIONS.indexOf(value)
  return index >= 0 ? index : CONTEXT_LENGTH_OPTIONS.length - 2 // 默认 20
}

function ContextLengthSlider({ contextLength, onChange }: {
  contextLength: ContextLengthValue
  onChange: (v: ContextLengthValue) => void
}): React.ReactElement {
  const sliderPosition = valueToSliderPosition(contextLength)
  const maxSliderPosition = CONTEXT_LENGTH_OPTIONS.length - 1
  return (
    <div className="space-y-3">
      <Slider
        value={[sliderPosition]}
        onValueChange={(values) => onChange(sliderPositionToValue(values[0]!))}
        max={maxSliderPosition}
        step={1}
        className="w-full"
        aria-label="记忆上下文轮数"
      />
      <div className="flex justify-between text-[10px] text-muted-foreground">
        <span>0</span>
        <span>5</span>
        <span>10</span>
        <span>15</span>
        <span>20</span>
        <span className={cn(contextLength === 'infinite' ? '' : 'opacity-50')}>∞</span>
      </div>
    </div>
  )
}

export function ContextSettingsPopover(): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [contextLength, setContextLength] = useConversationContextLength()
  const narrow = useIsNarrowUi()
  const label = getContextLengthLabel(contextLength)

  React.useEffect(() => {
    (window as unknown as { __promaContextLength?: ContextLengthValue }).__promaContextLength = contextLength
  }, [contextLength])

  const trigger = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-testid="pm-context"
      data-value={String(contextLength)}
      aria-label={`记忆上下文 ${label}`}
      className={cn(inputToolbarButtonClass, narrow && 'h-8 w-auto min-w-8 gap-1 px-2')}
    >
      <Settings2 className="size-4 shrink-0" />
      {narrow && <span className="max-w-[3.5rem] truncate text-[11px] leading-none">{label}</span>}
    </Button>
  )

  if (narrow) {
    return (
      <>
        {React.cloneElement(trigger, { onClick: () => setOpen(true) })}
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent side="bottom" hideClose className="pm-action-sheet rounded-t-2xl px-4 pt-2 pb-6" onOpenAutoFocus={(e) => e.preventDefault()}>
            <div className="mx-auto mb-2 mt-1 h-1 w-10 rounded-full bg-muted-foreground/30" aria-hidden="true" />
            <SheetTitle className="px-1 text-base font-medium" data-testid="pm-context-sheet-title">记忆上下文 {label}</SheetTitle>
            <SheetDescription className="px-1 pb-4 pt-1 text-xs text-muted-foreground">发送时携带最近多少轮对话。按当前对话保存。</SheetDescription>
            <div data-testid="pm-context-sheet">
              <ContextLengthSlider contextLength={contextLength} onChange={setContextLength} />
            </div>
          </SheetContent>
        </Sheet>
      </>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip open={open ? false : undefined}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">
          <p>上下文设置</p>
        </TooltipContent>
      </Tooltip>
      <PopoverContent className="w-72" side="top" align="center">
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium">上下文长度</span>
            <span className="text-xs text-muted-foreground">{label}</span>
          </div>
          <ContextLengthSlider contextLength={contextLength} onChange={setContextLength} />
        </div>
      </PopoverContent>
    </Popover>
  )
}
