/**
 * ThinkingDepthPanel —— 「模型 · 深度」面板下半部分（Agent / Chat 共用）。
 *
 * 只展示当前模型真正支持的控制方式：档位（每档一句说明）、仅开关、Token 预算滑杆；
 * 总是思考的模型显示「此模型总是思考」，不隐藏控件。
 */
import * as React from 'react'
import { Brain, Check } from 'lucide-react'
import {
  formatTokens,
  isThinkingActive,
  isThinkingAdjustable,
  normalizeThinkingBudget,
  normalizeThinkingLevel,
  THINKING_LEVEL_DESCRIPTIONS,
  THINKING_LEVEL_LABELS,
  type AgentThinkingLevel,
  type ThinkingControl,
  type ThinkingSelection,
} from '@proma/shared'
import { Slider } from '@/components/ui/slider'
import { cn } from '@/lib/utils'

export interface ThinkingDepthPanelProps {
  control: ThinkingControl
  selection: ThinkingSelection | undefined
  onChange: (selection: ThinkingSelection) => void
  /** 新会话默认档位的说明（如「高」），显示在底部 */
  defaultHint?: string
  /** 正在运行：选择在本轮结束后生效 */
  deferred?: boolean
  /** 有显式选择时显示「恢复默认」 */
  onReset?: () => void
  className?: string
}

interface OptionRowProps {
  label: string
  description: string
  selected: boolean
  onSelect: () => void
  testId: string
  children?: React.ReactNode
}

function OptionRow({ label, description, selected, onSelect, testId, children }: OptionRowProps): React.ReactElement {
  return (
    <div className={cn('rounded-lg transition-colors', selected ? 'bg-accent' : 'hover:bg-accent/60')}>
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        data-pm-thinking-option={testId}
        onClick={onSelect}
        className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left focus:outline-none focus-visible:bg-accent/70"
      >
        <span className="min-w-0 flex-1">
          <span className={cn('block text-sm', selected ? 'font-medium text-foreground' : 'text-foreground/85')}>{label}</span>
          <span className="block text-xs leading-snug text-muted-foreground">{description}</span>
        </span>
        <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
          {selected ? <Check className="size-4 text-primary" strokeWidth={2.5} /> : null}
        </span>
      </button>
      {children}
    </div>
  )
}

export function ThinkingDepthPanel({ control, selection, onChange, defaultHint, deferred, onReset, className }: ThinkingDepthPanelProps): React.ReactElement | null {
  if (control.kind === 'none') return null
  const adjustable = isThinkingAdjustable(control)
  const level = adjustable ? normalizeThinkingLevel(control, selection?.level) : undefined
  const active = isThinkingActive(control, level)
  const alwaysThinks = control.kind === 'always' || !control.canDisable

  const select = (next: AgentThinkingLevel, budgetTokens?: number): void => {
    onChange({ level: next, ...(budgetTokens !== undefined && { budgetTokens }) })
  }

  let options: React.ReactNode = null
  if (control.kind === 'levels') {
    options = control.levels.map((item) => (
      <OptionRow
        key={item}
        testId={item}
        label={THINKING_LEVEL_LABELS[item] === '关闭' ? '不思考' : THINKING_LEVEL_LABELS[item]}
        description={THINKING_LEVEL_DESCRIPTIONS[item]}
        selected={level === item}
        onSelect={() => select(item)}
      />
    ))
  } else if (control.kind === 'toggle') {
    options = (
      <>
        {control.canDisable && (
          <OptionRow testId="off" label="不思考" description={THINKING_LEVEL_DESCRIPTIONS.off} selected={level === 'off'} onSelect={() => select('off')} />
        )}
        <OptionRow testId="high" label="思考" description="先思考再回答；更慢，用更多 token" selected={level !== 'off'} onSelect={() => select('high')} />
      </>
    )
  } else if (control.kind === 'budget' && control.budget) {
    const tokens = normalizeThinkingBudget(control, selection?.budgetTokens) ?? control.budget.defaultTokens
    const on = level !== 'off'
    options = (
      <>
        {control.canDisable && (
          <OptionRow testId="off" label="不思考" description={THINKING_LEVEL_DESCRIPTIONS.off} selected={!on} onSelect={() => select('off')} />
        )}
        <OptionRow
          testId="budget"
          label={`思考 · 预算 ${formatTokens(tokens)} tokens`}
          description="预算越大，越能处理难题；更慢，用更多 token"
          selected={on}
          onSelect={() => select('high', tokens)}
        >
          <div className="px-3 pb-3 pt-1">
            <Slider
              value={[tokens]}
              min={control.budget.min}
              max={control.budget.max}
              step={control.budget.step}
              onValueChange={([value]) => select('high', value)}
              aria-label="思考预算"
              data-pm-thinking-budget=""
            />
            <div className="mt-1.5 flex justify-between text-[11px] tabular-nums text-muted-foreground">
              <span>{formatTokens(control.budget.min)}</span>
              <span>{formatTokens(control.budget.max)}</span>
            </div>
          </div>
        </OptionRow>
      </>
    )
  }

  return (
    <section className={cn('flex flex-col gap-1', className)} aria-label="思考深度" data-pm-thinking-panel="">
      <div className="flex items-center gap-2 px-3 pb-1 pt-2">
        <Brain className={cn('size-4', active ? 'text-primary' : 'text-muted-foreground')} />
        <span className="text-xs font-medium text-muted-foreground">思考深度</span>
      </div>
      {alwaysThinks && (
        <p className="mx-3 mb-1 rounded-md bg-primary/10 px-2.5 py-1.5 text-xs text-foreground/80" data-pm-thinking-always="">
          此模型总是思考{adjustable && control.levels.length > 1 ? '，可以调整深度' : ''}
        </p>
      )}
      {adjustable && <div role="radiogroup" aria-label="思考深度" className="flex flex-col gap-0.5 px-1">{options}</div>}
      {(defaultHint || deferred || onReset) && (
        <div className="flex items-start justify-between gap-2 px-3 pb-1 pt-1">
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {deferred ? '本轮结束后生效。' : ''}
            {defaultHint ? `新对话默认：${defaultHint}（设置 › 渠道 › 编辑模型 可改）` : ''}
          </p>
          {onReset && (
            <button
              type="button"
              onClick={onReset}
              data-pm-thinking-reset=""
              className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-accent"
            >
              恢复默认
            </button>
          )}
        </div>
      )}
    </section>
  )
}
