/**
 * 科研模式的侧栏内容：新建研究 + 项目列表（替换 Agent / Chat 的会话列表）
 */
import * as React from 'react'
import { useAtom, useSetAtom } from 'jotai'
import { CirclePlus, FlaskConical, Loader2 } from 'lucide-react'
import { RESEARCH_STAGE_LABEL } from '@proma/shared'
import { researchNewOpenAtom, researchProjectIdAtom, researchTabAtom } from '@/atoms/research-atoms'
import { cn } from '@/lib/utils'
import { relTime, useProjectList } from './research-api'
import { StatusDot } from './research-ui'

export function ResearchSidebar(): React.ReactElement {
  const { list, error } = useProjectList()
  const [projectId, setProjectId] = useAtom(researchProjectIdAtom)
  const setNew = useSetAtom(researchNewOpenAtom)
  const setTab = useSetAtom(researchTabAtom)
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="research-sidebar">
      <div className="px-3 pt-2">
        <button type="button" data-testid="research-new" onClick={() => { setProjectId(null); setNew(true) }}
          className="group flex h-9 w-full items-center gap-3 rounded-lg px-3 text-[13px] text-[hsl(var(--sidebar-primary-foreground))] transition-[background-color,transform] hover:bg-foreground/[0.055] active:scale-[0.96] titlebar-no-drag">
          <CirclePlus size={16} className="shrink-0" /><span>新建研究</span>
        </button>
      </div>
      <div className="px-5 pb-1 pt-3 text-[11px] font-medium text-foreground/40">研究项目</div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-2">
        {error && <div className="px-3 py-2 text-[12px] text-destructive">{error}</div>}
        {!list && !error && <div className="flex items-center gap-2 px-3 py-2 text-[12px] text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />读取中…</div>}
        {list?.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-[12px] text-foreground/45">
            <FlaskConical className="size-6 opacity-50" />还没有研究项目
          </div>
        )}
        {list?.map((p) => (
          <button key={p.id} type="button" data-testid="research-item" onClick={() => { setProjectId(p.id); setTab('chat'); setNew(false) }}
            className={cn('mb-0.5 flex w-full flex-col items-start gap-0.5 rounded-[10px] px-3 py-2 text-left transition-colors titlebar-no-drag', projectId === p.id ? 'bg-foreground/[0.07]' : 'hover:bg-foreground/[0.04]')}>
            <div className="flex w-full items-center gap-2">
              <StatusDot status={p.status} />
              <span className="min-w-0 flex-1 truncate text-[13px] text-foreground/90">{p.title}</span>
            </div>
            <div className="flex w-full items-center gap-1.5 pl-4 text-[11px] text-foreground/40">
              <span className="truncate">{p.status === 'done' ? '已完成' : RESEARCH_STAGE_LABEL[p.currentStage]}</span>
              <span>·</span><span>{p.papers} 篇</span>
              <span className="ml-auto shrink-0">{relTime(p.updatedAt)}</span>
            </div>
          </button>
        ))}
      </div>
    </div>
  )
}
