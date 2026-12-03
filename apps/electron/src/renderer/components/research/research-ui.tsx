/** 科研页面共用的小组件 */
import * as React from 'react'
import type { ResearchProjectStatus, ResearchStageId, StageState } from '@proma/shared'
import { RESEARCH_STAGES, RESEARCH_STAGE_LABEL } from '@proma/shared'
import { Check, Loader2, Pause, X } from 'lucide-react'
import { cn } from '@/lib/utils'

export const STATUS_LABEL: Record<ResearchProjectStatus, string> = { idle: '未开始', running: '进行中', waiting: '等你确认', done: '已完成', failed: '出错', stopped: '已暂停' }

export function StatusDot({ status, className }: { status: ResearchProjectStatus; className?: string }): React.ReactElement {
  const color = { idle: 'bg-foreground/25', running: 'bg-blue-500 animate-pulse', waiting: 'bg-amber-500', done: 'bg-emerald-500', failed: 'bg-red-500', stopped: 'bg-foreground/35' }[status]
  return <span className={cn('inline-block size-2 shrink-0 rounded-full', color, className)} aria-label={STATUS_LABEL[status]} />
}

/** 六阶段进度条：手机上 6 段等宽，当前阶段名显示在下方 */
export function StageProgress({ stages, current, status, onPick }: { stages: Record<ResearchStageId, StageState>; current: ResearchStageId; status: ResearchProjectStatus; onPick?: (s: ResearchStageId) => void }): React.ReactElement {
  const idx = RESEARCH_STAGES.indexOf(current)
  return (
    <div className="px-3 pt-2.5 pb-2" data-testid="research-progress">
      <div className="flex items-center gap-1">
        {RESEARCH_STAGES.map((s, i) => {
          const st = stages[s].status
          return (
            <button key={s} type="button" onClick={() => onPick?.(s)} title={RESEARCH_STAGE_LABEL[s]} aria-label={`${i + 1}. ${RESEARCH_STAGE_LABEL[s]}`}
              className="group flex min-w-0 flex-1 flex-col items-center gap-1">
              <span className={cn('flex size-5 items-center justify-center rounded-full text-[10px] font-semibold transition-colors',
                st === 'done' ? 'bg-emerald-500 text-white' : st === 'running' ? 'bg-blue-500 text-white' : st === 'gate' ? 'bg-amber-500 text-white' : st === 'failed' ? 'bg-red-500 text-white' : st === 'skipped' ? 'bg-foreground/15 text-foreground/50' : 'bg-foreground/[0.08] text-foreground/45')}>
                {st === 'done' ? <Check className="size-3" strokeWidth={3} /> : st === 'running' ? <Loader2 className="size-3 animate-spin" /> : st === 'gate' ? <Pause className="size-2.5" /> : st === 'failed' ? <X className="size-3" /> : i + 1}
              </span>
              <span className={cn('h-1 w-full rounded-full', st === 'done' ? 'bg-emerald-500/70' : i === idx && status !== 'done' ? 'bg-blue-500/60' : 'bg-foreground/[0.08]')} />
              <span className={cn('w-full truncate text-center text-[10px] leading-tight', i === idx ? 'font-medium text-foreground/85' : 'text-foreground/45')}>{RESEARCH_STAGE_LABEL[s]}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function Chip({ children, active, onClick, className, ...rest }: { children: React.ReactNode; active?: boolean; onClick?: () => void; className?: string } & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'>): React.ReactElement {
  return (
    <button type="button" onClick={onClick} {...rest}
      className={cn('inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[12px] transition-colors', active ? 'border-primary/60 bg-primary/10 text-foreground' : 'border-border/80 text-foreground/65 hover:bg-foreground/[0.04]', className)}>
      {children}
    </button>
  )
}

export function Segmented<T extends string>({ value, options, onChange, className }: { value: T; options: { value: T; label: string; hint?: string }[]; onChange: (v: T) => void; className?: string }): React.ReactElement {
  return (
    <div className={cn('flex rounded-lg bg-foreground/[0.05] p-0.5', className)} role="radiogroup">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}
          className={cn('flex min-w-0 flex-1 flex-col items-center rounded-md px-2 py-1.5 text-[12.5px] transition-colors', value === o.value ? 'bg-background font-medium text-foreground shadow-sm' : 'text-foreground/60')}>
          <span className="truncate">{o.label}</span>
          {o.hint && <span className="truncate text-[10.5px] font-normal text-foreground/45">{o.hint}</span>}
        </button>
      ))}
    </div>
  )
}

export function EmptyState({ icon, title, hint, action }: { icon: React.ReactNode; title: string; hint?: string; action?: React.ReactNode }): React.ReactElement {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      <div className="text-foreground/30">{icon}</div>
      <div className="text-[14px] font-medium text-foreground/75">{title}</div>
      {hint && <div className="max-w-xs text-[12.5px] leading-relaxed text-foreground/45">{hint}</div>}
      {action}
    </div>
  )
}
