/**
 * 科研项目页：阶段进度条 + 子页（对话 / 文献 / 文稿 / 知识库 / 分支）
 */
import * as React from 'react'
import { useAtom, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import { AlertTriangle, ArrowUp, Bot, ChevronDown, ChevronRight, CircleStop, Loader2, Play, RotateCcw, Signal } from 'lucide-react'
import type { ResearchMessage, SourceHealth, SubagentRunView } from '@proma/shared'
import { LITERATURE_SOURCE_LABEL, RESEARCH_STAGE_LABEL } from '@proma/shared'
import { researchTabAtom, researchTitleAtom, type ResearchTab } from '@/atoms/research-atoms'
import { MessageResponse } from '@/components/ai-elements/message'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { errText, fmtTokens, rx, useProjectDetail, type ResearchDetail } from './research-api'
import { StageProgress, STATUS_LABEL } from './research-ui'
import { GateCard } from './GateCard'
import { LiteratureLibrary } from './LiteratureLibrary'
import { ManuscriptPage } from './ManuscriptPage'
import { KnowledgeBase } from './KnowledgeBase'
import { BranchCompare } from './BranchCompare'

const TABS: { id: ResearchTab; label: string }[] = [
  { id: 'chat', label: '对话' }, { id: 'library', label: '文献' }, { id: 'manuscript', label: '文稿' }, { id: 'kb', label: '知识库' }, { id: 'branches', label: '分支' },
]

export function ResearchProjectPage({ id }: { id: string }): React.ReactElement {
  const { d, error, reload, progress } = useProjectDetail(id)
  const [tab, setTab] = useAtom(researchTabAtom)
  const setTitle = useSetAtom(researchTitleAtom)
  React.useEffect(() => { if (d) setTitle(d.project.title) }, [d?.project.title, setTitle])
  if (error && !d) return <div className="p-6 text-sm text-destructive">{error}</div>
  if (!d) return <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />正在打开…</div>
  const p = d.project
  const included = d.papers.filter((x) => x.screen === 'included').length
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="research-project">
      <div className="flex-shrink-0 border-b border-border/60 bg-background/70">
        <StageProgress stages={p.stages} current={p.currentStage} status={p.status} />
        <div className="flex items-center gap-0.5 overflow-x-auto px-2 [scrollbar-width:none]" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} data-testid={`research-tab-${t.id}`} onClick={() => setTab(t.id)}
              className={cn('relative flex h-9 shrink-0 items-center gap-1 px-3 text-[13px] transition-colors', tab === t.id ? 'font-medium text-foreground' : 'text-foreground/50')}>
              {t.label}
              {t.id === 'library' && included > 0 && <span className="text-[11px] text-foreground/40">{included}</span>}
              {t.id === 'manuscript' && d.verification && (d.verification.data.summary.suspicious + d.verification.data.summary.flaggedClaims) > 0 && <span className="size-1.5 rounded-full bg-red-500" />}
              {t.id === 'chat' && p.gate && <span className="size-1.5 rounded-full bg-amber-500" />}
              {tab === t.id && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-primary" />}
            </button>
          ))}
        </div>
      </div>
      {tab === 'chat' && <ChatPane d={d} reload={reload} progress={progress} />}
      {tab === 'library' && <LiteratureLibrary d={d} reload={reload} />}
      {tab === 'manuscript' && <ManuscriptPage d={d} reload={reload} />}
      {tab === 'kb' && <KnowledgeBase d={d} reload={reload} />}
      {tab === 'branches' && <BranchCompare d={d} reload={reload} />}
    </div>
  )
}

function ChatPane({ d, reload, progress }: { d: ResearchDetail; reload: () => Promise<void>; progress: string | null }): React.ReactElement {
  const p = d.project
  const [text, setText] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const scroller = React.useRef<HTMLDivElement>(null)
  const stick = React.useRef(true)
  React.useLayoutEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight }, [d.messages.length, p.gate, progress])
  const act = async (fn: () => Promise<unknown>): Promise<void> => { setBusy(true); try { await fn(); await reload() } catch (e) { toast.error(errText(e)) } finally { setBusy(false) } }
  const send = (): void => { const t = text.trim(); if (!t) return; setText(''); void act(() => rx('message', p.id, t)) }
  const running = p.status === 'running'
  const canContinue = !running && !p.gate && (p.status === 'stopped' || p.status === 'failed' || p.status === 'idle')
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scroller} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }} className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-2" data-testid="research-chat">
        <SummaryStrip d={d} />
        {d.messages.map((m) => <MessageRow key={m.id} m={m} />)}
        {p.gate && <GateCard d={d} busy={busy} act={act} />}
        {running && (
          <div className="mt-2 flex items-center gap-2 rounded-xl bg-blue-500/[0.07] px-3 py-2 text-[12.5px] text-foreground/70" data-testid="research-running">
            <Loader2 className="size-3.5 shrink-0 animate-spin text-blue-500" />
            <span className="min-w-0 flex-1 truncate">{progress || `正在${RESEARCH_STAGE_LABEL[p.currentStage]}…`}</span>
          </div>
        )}
        {p.status === 'failed' && p.error && (
          <div className="mt-2 flex items-start gap-2 rounded-xl bg-red-500/[0.07] px-3 py-2 text-[12.5px] text-red-600 dark:text-red-400"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" /><span>{p.error}</span></div>
        )}
        {!d.hasModel && <div className="mt-2 rounded-xl bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-700 dark:text-amber-300">还没有可用的模型：请先在「设置 → 模型配置」添加渠道，或在「设置 → 科研」选择模型。</div>}
      </div>
      <SubagentPanel runs={d.runs} health={d.health} />
      <div className="flex-shrink-0 border-t border-border/60 bg-background px-2.5 pb-2.5 pt-2">
        <div className="mb-2 flex items-center gap-1.5">
          {running ? (
            <Button variant="outline" size="sm" className="h-8 gap-1.5 rounded-lg" disabled={busy} onClick={() => void act(() => rx('stop', p.id))} data-testid="research-stop"><CircleStop className="size-3.5" />停止</Button>
          ) : canContinue ? (
            <Button size="sm" className="h-8 gap-1.5 rounded-lg" disabled={busy} onClick={() => void act(() => rx('start', p.id))} data-testid="research-continue">{p.status === 'failed' ? <RotateCcw className="size-3.5" /> : <Play className="size-3.5" />}{p.status === 'idle' ? '开始' : p.status === 'failed' ? '重试' : '继续'}</Button>
          ) : null}
          <span className="min-w-0 flex-1 truncate text-right text-[11px] text-foreground/40" data-testid="research-usage">
            {STATUS_LABEL[p.status]} · {fmtTokens(p.usage.tokens)}{p.budgetTokens > 0 ? ` / ${fmtTokens(p.budgetTokens)}` : ''} tokens · {p.usage.subagents} 子代理
          </span>
        </div>
        <div className="flex items-end gap-1.5 rounded-2xl border border-border/80 bg-background px-2 py-1.5">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} placeholder={p.gate ? '写下修改意见（发送即按意见重做这一步）' : '补充要求、提问或纠正方向…'}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.innerWidth > 700) { e.preventDefault(); send() } }}
            className="max-h-32 min-h-[36px] flex-1 resize-none bg-transparent px-1.5 py-2 text-[14px] leading-snug outline-none placeholder:text-foreground/35" data-testid="research-input" />
          <button type="button" aria-label="发送" onClick={send} disabled={!text.trim() || busy} className="mb-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-30"><ArrowUp className="size-4" /></button>
        </div>
      </div>
    </div>
  )
}

function SummaryStrip({ d }: { d: ResearchDetail }): React.ReactElement | null {
  const p = d.project
  const items = [
    { k: '文献', v: `${d.papers.filter((x) => x.screen === 'included').length}/${d.papers.length}` },
    { k: '想法', v: String(d.synthesis?.data.ideas.length ?? 0) },
    { k: '引用核验', v: d.verification ? `${d.verification.data.summary.verified}/${d.verification.data.summary.citations}` : '—' },
  ]
  return (
    <div className="mb-2 flex gap-1.5">
      <div className="min-w-0 flex-1 rounded-xl bg-foreground/[0.035] px-3 py-2">
        <div className="line-clamp-2 text-[12.5px] leading-snug text-foreground/70">{p.topic}</div>
      </div>
      {items.map((i) => <div key={i.k} className="flex w-14 shrink-0 flex-col items-center justify-center rounded-xl bg-foreground/[0.035] py-1.5"><span className="text-[13px] font-semibold tabular-nums">{i.v}</span><span className="text-[10px] text-foreground/45">{i.k}</span></div>)}
    </div>
  )
}

function MessageRow({ m }: { m: ResearchMessage }): React.ReactElement {
  if (m.role === 'user') return <div className="my-2 flex justify-end"><div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-primary/10 px-3 py-2 text-[14px] leading-relaxed">{m.text}</div></div>
  if (m.role === 'decision') {
    const c = m.decision === 'PROCEED' ? 'text-emerald-600 bg-emerald-500/10 dark:text-emerald-400' : m.decision === 'REFINE' ? 'text-amber-700 bg-amber-500/10 dark:text-amber-300' : 'text-violet-600 bg-violet-500/10 dark:text-violet-300'
    return (
      <div className="my-2 flex items-start gap-2 text-[12.5px]" data-testid="research-decision">
        <span className={cn('mt-px shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] font-bold tracking-wide', c)}>{m.decision}</span>
        <span className="min-w-0 flex-1 leading-relaxed text-foreground/65">{m.stage ? `${RESEARCH_STAGE_LABEL[m.stage]}：` : ''}{m.text}</span>
      </div>
    )
  }
  if (m.role === 'system') return <div className="my-1.5 text-center text-[11.5px] leading-relaxed text-foreground/45">{m.text}</div>
  if (m.role === 'error') return <div className="my-2 flex items-start gap-2 rounded-xl bg-red-500/[0.07] px-3 py-2 text-[12.5px] text-red-600 dark:text-red-400"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" /><span>{m.text}</span></div>
  if (m.role === 'gate') return <div className="my-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.05] px-3 py-2 text-[12.5px] text-foreground/70">{m.text}</div>
  return (
    <div className="my-2 flex gap-2">
      <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"><Bot className="size-3.5" /></div>
      <div className="min-w-0 flex-1 text-[14px] leading-relaxed [&_p]:my-1"><MessageResponse>{m.text}</MessageResponse></div>
    </div>
  )
}

/** 可展开的子代理面板：当前 / 最近的批次与每个子任务状态，外加文献源健康 */
function SubagentPanel({ runs, health }: { runs: SubagentRunView[]; health: SourceHealth[] }): React.ReactElement | null {
  const [open, setOpen] = React.useState(false)
  const [runOpen, setRunOpen] = React.useState<string | null>(null)
  if (!runs.length && !health.some((h) => h.state !== 'ok' && h.state !== 'disabled')) return null
  const active = runs.filter((r) => !r.finishedAt)
  const latest = active[active.length - 1] ?? runs[runs.length - 1]
  const bad = health.filter((h) => h.state === 'down' || h.state === 'degraded')
  return (
    <div className="flex-shrink-0 border-t border-border/60 bg-foreground/[0.02]" data-testid="research-subagents">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex h-10 w-full items-center gap-2 px-3 text-left text-[12.5px]">
        {active.length ? <Loader2 className="size-3.5 shrink-0 animate-spin text-blue-500" /> : <Bot className="size-3.5 shrink-0 text-foreground/50" />}
        <span className="min-w-0 flex-1 truncate text-foreground/70">
          {latest ? `${latest.label} · ${latest.done}/${latest.total}${latest.running ? ` · ${latest.running} 个在跑` : ''}${latest.failed ? ` · ${latest.failed} 失败` : ''}` : '子代理'}
        </span>
        {bad.length > 0 && <span className="flex shrink-0 items-center gap-1 text-[11px] text-amber-600"><Signal className="size-3" />{bad.length} 个源异常</span>}
        {open ? <ChevronDown className="size-4 shrink-0 text-foreground/40" /> : <ChevronRight className="size-4 shrink-0 text-foreground/40" />}
      </button>
      {open && (
        <div className="max-h-[42vh] overflow-y-auto px-3 pb-3">
          <div className="mb-2 flex flex-wrap gap-1.5">
            {health.map((h) => (
              <span key={h.source} title={h.lastError} className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]', h.state === 'ok' ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : h.state === 'disabled' ? 'bg-foreground/[0.05] text-foreground/40' : h.state === 'degraded' ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300' : 'bg-red-500/10 text-red-600 dark:text-red-400')}>
                <span className="size-1.5 rounded-full bg-current" />{LITERATURE_SOURCE_LABEL[h.source]}{h.state === 'down' ? ' 暂停' : h.state === 'degraded' ? ' 降级' : h.state === 'disabled' ? ' 关' : ''}
              </span>
            ))}
          </div>
          {[...runs].reverse().map((r) => (
            <div key={r.runId} className="mb-1.5 rounded-lg border border-border/60 bg-background">
              <button type="button" onClick={() => setRunOpen(runOpen === r.runId ? null : r.runId)} className="flex w-full items-center gap-2 px-2.5 py-2 text-left">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-medium">{r.label}</span>
                  <span className="block truncate text-[11px] text-foreground/45">{RESEARCH_STAGE_LABEL[r.stage]} · {r.engine} · {fmtTokens(r.tokens)} tokens</span>
                </span>
                <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-foreground/[0.08]"><span className="block h-full bg-emerald-500" style={{ width: `${r.total ? Math.round(((r.done + r.failed) / r.total) * 100) : 0}%` }} /></span>
                <span className="w-10 shrink-0 text-right text-[11px] tabular-nums text-foreground/50">{r.done}/{r.total}</span>
              </button>
              {runOpen === r.runId && (
                <div className="border-t border-border/50 px-2.5 py-1.5">
                  {r.tasks.map((t) => (
                    <div key={t.id} className="flex items-start gap-2 py-1 text-[11.5px]">
                      <span className={cn('mt-1 size-1.5 shrink-0 rounded-full', t.status === 'done' ? 'bg-emerald-500' : t.status === 'running' ? 'animate-pulse bg-blue-500' : t.status === 'failed' ? 'bg-red-500' : t.status === 'cancelled' ? 'bg-foreground/30' : 'bg-foreground/15')} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-foreground/75">{t.title}</span>
                        {(t.error || t.preview) && <span className={cn('line-clamp-2 block', t.error ? 'text-red-500' : 'text-foreground/45')}>{t.error || t.preview}</span>}
                      </span>
                      {!!t.retries && <span className="shrink-0 text-foreground/40">重试 {t.retries}</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
