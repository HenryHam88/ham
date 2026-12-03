/**
 * 子代理进度面板：显示在 Agent 回复正文下方（每次 dispatch_subagents 一个）。
 *
 * 头部：状态、总数 / 运行 / 完成 / 失败、分段进度条、token、并发；超过 50 个时的确认卡片；
 * 操作：全部停止、重跑失败、继续；质检与看门狗摘要；分层汇总进度与最终汇总；
 * 子代理列表（筛选 + 每页 50 个），展开可看任务说明、实时状态、结果与来源、质检结论，并可单独停止 / 重跑。
 * 仅安卓本地版有实时数据；桌面版不渲染。
 */
import * as React from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, CircleDashed, Loader2, Play, RotateCcw, ShieldCheck, Square, Users, XCircle } from 'lucide-react'
import type { SubagentRunSummary, SubagentStatus, SubagentTaskView } from '@proma/shared'
import { cn } from '@/lib/utils'
import { loadTask, subagentActions, subagentsAvailable, useActiveSessionRuns, useSubagentRun, useSubagentRunById, type RunState } from './subagent-store'

const PAGE = 50

const RUN_STATUS: Record<SubagentRunSummary['status'], { label: string; cls: string }> = {
  awaiting_confirmation: { label: '待确认', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' },
  running: { label: '运行中', cls: 'bg-sky-500/15 text-sky-600 dark:text-sky-400' },
  aggregating: { label: '汇总中', cls: 'bg-violet-500/15 text-violet-600 dark:text-violet-400' },
  done: { label: '已完成', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' },
  partial: { label: '部分完成', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' },
  failed: { label: '失败', cls: 'bg-red-500/15 text-red-600 dark:text-red-400' },
  stopped: { label: '已停止', cls: 'bg-muted text-muted-foreground' },
  cancelled: { label: '已取消', cls: 'bg-muted text-muted-foreground' },
  interrupted: { label: '已中断', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' },
}

const TASK_STATUS: Record<SubagentStatus, string> = {
  queued: '排队中', running: '运行中', retrying: '重试中', reviewing: '质检中', redo: '重做中', done: '完成', failed: '失败', stopped: '已停止',
}

type Filter = 'all' | 'active' | 'done' | 'failed'
const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: '全部' }, { id: 'active', label: '进行中' }, { id: 'done', label: '完成' }, { id: 'failed', label: '失败/停止' },
]

const ACTIVE = new Set<SubagentStatus>(['running', 'retrying', 'reviewing', 'redo'])

/** 汇总是给主 Agent 的 Markdown：面板里去掉标题 / 加粗标记，按纯文本显示 */
export function plainSummary(text: string): string {
  return text.replace(/^#{1,6}\s+/gm, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/\n{3,}/g, '\n\n').trim()
}

export function formatTokens(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}亿`
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`
  return String(n)
}

function matches(t: SubagentTaskView, f: Filter): boolean {
  if (f === 'all') return true
  if (f === 'active') return ACTIVE.has(t.status) || t.status === 'queued'
  if (f === 'done') return t.status === 'done'
  return t.status === 'failed' || t.status === 'stopped'
}

function StatusIcon({ status }: { status: SubagentStatus }): React.ReactElement {
  if (status === 'done') return <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
  if (status === 'failed') return <XCircle className="size-3.5 shrink-0 text-red-500" />
  if (status === 'stopped') return <Square className="size-3 shrink-0 text-muted-foreground" />
  if (status === 'queued') return <CircleDashed className="size-3.5 shrink-0 text-muted-foreground/70" />
  if (status === 'retrying') return <RotateCcw className="size-3.5 shrink-0 animate-spin text-amber-500 [animation-duration:2s]" />
  return <Loader2 className={cn('size-3.5 shrink-0 animate-spin', status === 'reviewing' ? 'text-violet-500' : 'text-sky-500')} />
}

function SmallButton({ onClick, children, tone = 'default', disabled, testId }: { onClick: () => void; children: React.ReactNode; tone?: 'default' | 'danger' | 'primary'; disabled?: boolean; testId?: string }): React.ReactElement {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={(e) => { e.stopPropagation(); onClick() }}
      className={cn(
        'inline-flex h-8 min-w-0 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors disabled:opacity-50',
        tone === 'danger' && 'border-red-500/30 text-red-600 hover:bg-red-500/10 dark:text-red-400',
        tone === 'primary' && 'border-transparent bg-primary text-primary-foreground hover:bg-primary/90',
        tone === 'default' && 'border-border/70 bg-background/60 text-foreground hover:bg-accent',
      )}
    >
      {children}
    </button>
  )
}

function ProgressBar({ s }: { s: SubagentRunSummary }): React.ReactElement {
  const total = Math.max(1, s.counts.total)
  const seg = (n: number) => `${(n / total) * 100}%`
  return (
    <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={s.counts.total} aria-valuenow={s.counts.done + s.counts.failed + s.counts.stopped}>
      <div className="h-full bg-emerald-500 transition-[width] duration-500" style={{ width: seg(s.counts.done) }} />
      <div className="h-full bg-red-500 transition-[width] duration-500" style={{ width: seg(s.counts.failed) }} />
      <div className="h-full bg-muted-foreground/40 transition-[width] duration-500" style={{ width: seg(s.counts.stopped) }} />
      <div className="h-full animate-pulse bg-sky-500/70 transition-[width] duration-500" style={{ width: seg(s.counts.running) }} />
    </div>
  )
}

function Stat({ label, value, cls }: { label: string; value: number | string; cls?: string }): React.ReactElement {
  return (
    <div className="flex min-w-0 flex-col items-center rounded-md bg-muted/50 px-1 py-1">
      <span className={cn('text-sm font-semibold tabular-nums leading-tight', cls)}>{value}</span>
      <span className="text-[10px] leading-tight text-muted-foreground">{label}</span>
    </div>
  )
}

function TaskRow({ runId, t, canAct }: { runId: string; t: SubagentTaskView; canAct: boolean }): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [loading, setLoading] = React.useState(false)
  const toggle = (): void => {
    const next = !open
    setOpen(next)
    if (next && t.light !== false && (t.light || !t.brief)) {
      setLoading(true)
      void loadTask(runId, t.id).finally(() => setLoading(false))
    }
  }
  // 展开中且有新进展（完成 / 质检）时刷新完整视图
  const statusKey = `${t.status}:${t.attempts}:${t.qa?.verdict ?? ''}`
  const prevKey = React.useRef(statusKey)
  React.useEffect(() => {
    if (open && prevKey.current !== statusKey && t.light) void loadTask(runId, t.id)
    prevKey.current = statusKey
  }, [open, statusKey, runId, t.id, t.light])
  const tokens = t.inputTokens + t.outputTokens
  const confidence = t.result?.confidence ?? t.confidence
  const active = ACTIVE.has(t.status) || t.status === 'queued'
  return (
    <div className="border-b border-border/40 last:border-b-0" data-testid="pm-subagent-row">
      <button type="button" onClick={toggle} className="flex w-full min-w-0 items-center gap-2 px-2.5 py-2 text-left hover:bg-accent/40">
        <StatusIcon status={t.status} />
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{t.id}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] leading-snug">{t.title}</span>
          {(t.activity || t.error) && active && <span className="block truncate text-[11px] leading-snug text-muted-foreground">{t.activity ?? t.error}</span>}
          {t.status === 'failed' && t.error && <span className="block truncate text-[11px] leading-snug text-red-500/90">{t.error}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {t.kind === 'full' && <span className="rounded bg-violet-500/15 px-1 text-[10px] text-violet-600 dark:text-violet-400">完整</span>}
          {t.important && <span className="rounded bg-amber-500/15 px-1 text-[10px] text-amber-600 dark:text-amber-400">重要</span>}
          {t.qa?.verdict === 'fail' && <span className="rounded bg-red-500/15 px-1 text-[10px] text-red-600 dark:text-red-400">打回</span>}
          {typeof confidence === 'number' && t.status === 'done' && <span className="text-[11px] tabular-nums text-muted-foreground">{Math.round(confidence * 100)}%</span>}
          {tokens > 0 && <span className="hidden text-[11px] tabular-nums text-muted-foreground min-[380px]:inline">{formatTokens(tokens)}</span>}
          {open ? <ChevronDown className="size-3.5 text-muted-foreground" /> : <ChevronRight className="size-3.5 text-muted-foreground" />}
        </span>
      </button>
      {open && (
        <div className="space-y-2 px-2.5 pb-3 pl-8 text-[12px] leading-relaxed" data-testid="pm-subagent-detail">
          {loading && !t.brief && <div className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="size-3 animate-spin" />加载中…</div>}
          {t.brief && <Section label="任务"><p className="whitespace-pre-wrap break-words text-foreground/90">{t.brief}</p></Section>}
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
            <span>状态：{TASK_STATUS[t.status]}</span>
            {t.attempts > 1 && <span>第 {t.attempts} 次</span>}
            {t.qaRedos > 0 && <span>重做 {t.qaRedos} 次</span>}
            <span>工具 {t.toolCalls} 次</span>
            <span>token {formatTokens(tokens)}{t.cachedTokens > 0 ? `（缓存 ${formatTokens(t.cachedTokens)}）` : ''}</span>
          </div>
          {t.activity && active && <p className="text-muted-foreground">{t.activity}</p>}
          {t.recentTools && t.recentTools.length > 0 && (
            <Section label="最近步骤"><ul className="space-y-0.5">{t.recentTools.map((x, i) => <li key={i} className="truncate font-mono text-[11px] text-muted-foreground">{x}</li>)}</ul></Section>
          )}
          {t.result && (
            <Section label={`结论 · 置信度 ${Math.round(t.result.confidence * 100)}%`}>
              <p className="whitespace-pre-wrap break-words">{t.result.conclusion}</p>
              {t.result.answer && <p className="mt-1"><span className="text-muted-foreground">答案：</span>{t.result.answer}</p>}
              {t.result.evidence.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-4 text-foreground/85">{t.result.evidence.slice(0, 8).map((e, i) => <li key={i} className="break-words">{e}</li>)}</ul>}
              {t.result.sources.length > 0 && (
                <div className="mt-1 flex flex-col gap-0.5">
                  {t.result.sources.slice(0, 10).map((src) => /^https?:\/\//.test(src)
                    ? <a key={src} href={src} target="_blank" rel="noreferrer" className="truncate text-[11px] text-sky-600 underline-offset-2 hover:underline dark:text-sky-400">{src}</a>
                    : <span key={src} className="truncate font-mono text-[11px] text-muted-foreground">{src}</span>)}
                </div>
              )}
            </Section>
          )}
          {!t.result && t.rawText && <Section label="原始输出"><p className="line-clamp-6 whitespace-pre-wrap break-words text-muted-foreground">{t.rawText}</p></Section>}
          {t.qa && (
            <Section label={`质检：${t.qa.verdict === 'pass' ? '通过' : t.qa.verdict === 'fail' ? '未通过' : '无法判断'}${t.qaUnresolved ? '（已达重做上限）' : ''}`}>
              {t.qa.reasons.length > 0 && <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">{t.qa.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
            </Section>
          )}
          {t.error && !active && <p className="break-words text-red-500/90">{t.error}</p>}
          {canAct && (
            <div className="flex gap-2 pt-0.5">
              {active && <SmallButton tone="danger" testId="pm-subagent-stop-one" onClick={() => { void subagentActions.stopTask(runId, t.id) }}><Square className="size-3" />停止</SmallButton>}
              {(t.status === 'failed' || t.status === 'stopped' || t.status === 'done') && <SmallButton testId="pm-subagent-rerun-one" onClick={() => { void subagentActions.rerunTask(runId, t.id) }}><RotateCcw className="size-3" />重跑</SmallButton>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Section({ label, children }: { label: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div>
      <div className="mb-0.5 text-[11px] font-medium text-muted-foreground">{label}</div>
      {children}
    </div>
  )
}

export function SubagentRunView({ state, defaultOpen = false }: { state: RunState; defaultOpen?: boolean }): React.ReactElement {
  const s = state.summary
  const [listOpen, setListOpen] = React.useState(defaultOpen)
  const [filter, setFilter] = React.useState<Filter>('all')
  const [page, setPage] = React.useState(0)
  const [summaryOpen, setSummaryOpen] = React.useState(false)
  const [warnOpen, setWarnOpen] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const st = RUN_STATUS[s.status]
  const tokens = s.tokens.input + s.tokens.output + s.tokens.qa + s.tokens.aggregate
  const live = s.status === 'running' || s.status === 'aggregating'
  const canAct = s.status !== 'awaiting_confirmation' && s.status !== 'cancelled'
  const tasks = React.useMemo(() => state.order.map((id) => state.tasks.get(id)).filter((t): t is SubagentTaskView => !!t), [state])
  const filtered = React.useMemo(() => tasks.filter((t) => matches(t, filter)), [tasks, filter])
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE))
  const curPage = Math.min(page, pages - 1)
  const shown = filtered.slice(curPage * PAGE, curPage * PAGE + PAGE)
  const act = (fn: () => Promise<unknown>): void => { setBusy(true); void fn().finally(() => setBusy(false)) }
  const warnings = s.warnings.slice(-20).reverse()
  const finished = s.counts.done + s.counts.failed + s.counts.stopped

  return (
    <div className="mt-2 w-full min-w-0 overflow-hidden rounded-xl border border-border/60 bg-card/60 shadow-sm" data-testid="pm-subagent-panel">
      <div className="space-y-2 p-3">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Users className="size-4" /></div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[13px] font-semibold">子代理 · {s.counts.total} 个</span>
              <span className={cn('shrink-0 rounded-full px-1.5 py-px text-[10px] font-medium', st.cls)}>{st.label}</span>
            </div>
            <div className="truncate text-[11px] text-muted-foreground" title={s.goal}>{s.goal}</div>
          </div>
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{finished}/{s.counts.total}</span>
        </div>

        <ProgressBar s={s} />

        <div className="grid grid-cols-4 gap-1.5">
          <Stat label="运行" value={s.counts.running} cls="text-sky-600 dark:text-sky-400" />
          <Stat label="完成" value={s.counts.done} cls="text-emerald-600 dark:text-emerald-400" />
          <Stat label="失败" value={s.counts.failed} cls={s.counts.failed ? 'text-red-600 dark:text-red-400' : ''} />
          <Stat label="排队" value={s.counts.queued} />
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
          <span data-testid="pm-subagent-tokens">token {formatTokens(tokens)}{s.tokens.cached > 0 ? ` · 缓存 ${formatTokens(s.tokens.cached)}` : ''}</span>
          {live && <span>并发 {s.concurrency.effective}{s.concurrency.fullPower ? ' · 全力' : s.concurrency.adaptive ? ' · 自适应' : ''}</span>}
          <span className="max-w-full truncate">{s.model}</span>
        </div>

        {s.status === 'awaiting_confirmation' && s.confirmation && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5" data-testid="pm-subagent-confirm">
            <div className="flex items-start gap-1.5 text-[12px]">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-500" />
              <span>Agent 要派出 <b>{s.confirmation.count}</b> 个子代理（轻量 {s.confirmation.light}，完整 {s.confirmation.full}），超过 {s.confirmation.threshold} 个，会消耗较多 token。是否开始？</span>
            </div>
            <div className="mt-2 flex justify-end gap-2">
              <SmallButton testId="pm-subagent-cancel" disabled={busy} onClick={() => act(() => subagentActions.confirm(s.runId, false))}>取消</SmallButton>
              <SmallButton tone="primary" testId="pm-subagent-accept" disabled={busy} onClick={() => act(() => subagentActions.confirm(s.runId, true))}><Play className="size-3" />开始</SmallButton>
            </div>
          </div>
        )}

        {(s.qaStats.reviewed > 0 || warnings.length > 0) && (
          <div className="space-y-1 text-[11px]">
            {s.qaStats.reviewed > 0 && (
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <ShieldCheck className="size-3.5 shrink-0 text-violet-500" />
                <span>质检 审核 {s.qaStats.reviewed} · 通过 {s.qaStats.passed}{s.qaStats.redos > 0 ? ` · 打回重做 ${s.qaStats.redos}` : ''}{s.qaModel ? ` · ${s.qaModel}` : ''}</span>
              </div>
            )}
            {warnings.length > 0 && (
              <button type="button" onClick={() => setWarnOpen(!warnOpen)} className="flex w-full min-w-0 items-center gap-1.5 text-left text-amber-600 dark:text-amber-400">
                <AlertTriangle className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">看门狗：{warnings[0]!.message}</span>
                {warnings.length > 1 && <span className="shrink-0 text-muted-foreground">{warnOpen ? '收起' : `全部 ${warnings.length}`}</span>}
              </button>
            )}
            {warnOpen && <ul className="max-h-40 space-y-0.5 overflow-y-auto pl-5 text-muted-foreground">{warnings.map((w, i) => <li key={i} className="break-words">{w.taskId ? `${w.taskId}：` : ''}{w.message}</li>)}</ul>}
          </div>
        )}

        {s.status === 'aggregating' && (
          <div className="flex items-center gap-1.5 text-[12px] text-violet-600 dark:text-violet-400"><Loader2 className="size-3.5 animate-spin" />{s.aggregateProgress ?? '正在汇总结果…'}</div>
        )}
        {s.error && <p className="break-words text-[12px] text-red-500">{s.error}</p>}

        {s.finalSummary && (
          <div className="rounded-lg bg-muted/40 p-2.5">
            <button type="button" onClick={() => setSummaryOpen(!summaryOpen)} className="flex w-full items-center gap-1 text-[11px] font-medium text-muted-foreground">
              {summaryOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}汇总结果
            </button>
            <p className={cn('mt-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed', !summaryOpen && 'line-clamp-3')}>{plainSummary(s.finalSummary)}</p>
          </div>
        )}

        {canAct && (
          <div className="flex flex-wrap gap-2">
            {live && <SmallButton tone="danger" testId="pm-subagent-stop-all" disabled={busy} onClick={() => act(() => subagentActions.stopRun(s.runId))}><Square className="size-3" />全部停止</SmallButton>}
            {!live && s.counts.failed + s.counts.stopped > 0 && <SmallButton testId="pm-subagent-rerun-failed" disabled={busy} onClick={() => act(() => subagentActions.rerunFailed(s.runId))}><RotateCcw className="size-3" />重跑失败（{s.counts.failed + s.counts.stopped}）</SmallButton>}
            {(s.status === 'interrupted' || s.status === 'stopped') && <SmallButton tone="primary" testId="pm-subagent-resume" disabled={busy} onClick={() => act(() => subagentActions.resume(s.runId))}><Play className="size-3" />继续</SmallButton>}
          </div>
        )}
      </div>

      <button type="button" onClick={() => setListOpen(!listOpen)} className="flex w-full items-center gap-1.5 border-t border-border/50 px-3 py-2 text-[12px] font-medium text-muted-foreground hover:bg-accent/40" data-testid="pm-subagent-toggle">
        {listOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        {listOpen ? '收起子代理' : `查看子代理（${s.counts.total}）`}
      </button>
      {listOpen && (
        <div className="border-t border-border/50">
          <div className="flex gap-1 overflow-x-auto px-2.5 py-2">
            {FILTERS.map((f) => {
              const n = f.id === 'all' ? tasks.length : tasks.filter((t) => matches(t, f.id)).length
              return (
                <button key={f.id} type="button" onClick={() => { setFilter(f.id); setPage(0) }}
                  className={cn('shrink-0 rounded-full px-2.5 py-1 text-[11px] transition-colors', filter === f.id ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-accent')}>
                  {f.label} {n}
                </button>
              )
            })}
          </div>
          <div>
            {shown.map((t) => <TaskRow key={t.id} runId={s.runId} t={t} canAct={canAct} />)}
            {shown.length === 0 && <p className="px-3 py-4 text-center text-[12px] text-muted-foreground">没有符合条件的子代理</p>}
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-between border-t border-border/40 px-3 py-1.5 text-[11px] text-muted-foreground">
              <button type="button" disabled={curPage === 0} onClick={() => setPage(curPage - 1)} className="rounded px-2 py-1 hover:bg-accent disabled:opacity-40">上一页</button>
              <span className="tabular-nums">{curPage + 1} / {pages}</span>
              <button type="button" disabled={curPage >= pages - 1} onClick={() => setPage(curPage + 1)} className="rounded px-2 py-1 hover:bg-accent disabled:opacity-40">下一页</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** 按 dispatch_subagents 调用渲染面板（运行还没创建时显示占位） */
export function SubagentRunPanel({ toolUseId, runIdHint, pending }: { toolUseId: string; runIdHint?: string; pending?: boolean }): React.ReactElement | null {
  const available = subagentsAvailable()
  const state = useSubagentRun(toolUseId, runIdHint)
  if (!available) return null
  if (!state) {
    if (!pending) return null
    return (
      <div className="mt-2 flex items-center gap-2 rounded-xl border border-border/60 bg-card/60 px-3 py-2.5 text-[12px] text-muted-foreground" data-testid="pm-subagent-pending">
        <Loader2 className="size-3.5 animate-spin" />正在派出子代理…
      </div>
    )
  }
  return <SubagentRunView state={state} />
}

/**
 * 会话里正在进行、但当前轮消息里还看不到 dispatch_subagents 的运行（运行中途重开应用 / 刷新页面时，
 * 实时消息还没回放到 tool_use）：显示在「Agent Running」下方，保证随时能看到进度并停止。
 */
export function ActiveSubagentRuns({ sessionId, shownToolUseIds }: { sessionId: string; shownToolUseIds: ReadonlySet<string> }): React.ReactElement | null {
  const available = subagentsAvailable()
  const ids = useActiveSessionRuns(sessionId)
  if (!available || ids.length === 0) return null
  return <ActiveList ids={ids} shown={shownToolUseIds} />
}

function ActiveList({ ids, shown }: { ids: string[]; shown: ReadonlySet<string> }): React.ReactElement {
  return (
    <div data-testid="pm-subagent-active">
      {ids.map((id) => <HiddenIfShown key={id} runId={id} shown={shown} />)}
    </div>
  )
}

function HiddenIfShown({ runId, shown }: { runId: string; shown: ReadonlySet<string> }): React.ReactElement | null {
  const state = useSubagentRunById(runId)
  if (!state) return null
  if (state.summary.toolUseIds.some((t) => shown.has(t))) return null
  return <SubagentRunView state={state} />
}
