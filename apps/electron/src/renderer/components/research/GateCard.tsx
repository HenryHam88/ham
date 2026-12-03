/**
 * 关口卡片（共同研究模式 / 预算用完）：确认继续、按意见修改、选择想法、选择分支
 */
import * as React from 'react'
import { useSetAtom } from 'jotai'
import { Check, Columns2, FileText, Lightbulb, PencilLine, ShieldCheck, Wallet } from 'lucide-react'
import { researchTabAtom } from '@/atoms/research-atoms'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { fmtTokens, rx, type ResearchDetail } from './research-api'

export function GateCard({ d, busy, act }: { d: ResearchDetail; busy: boolean; act: (fn: () => Promise<unknown>) => Promise<void> }): React.ReactElement | null {
  const p = d.project
  const gate = p.gate
  const setTab = useSetAtom(researchTabAtom)
  const [revising, setRevising] = React.useState(false)
  const [feedback, setFeedback] = React.useState('')
  const ideas = d.synthesis?.data.ideas ?? []
  const [picked, setPicked] = React.useState<string[]>(() => {
    const sorted = [...ideas].sort((a, b) => b.novelty + b.feasibility - a.novelty - a.feasibility)
    return sorted.slice(0, 1).map((i) => i.id)
  })
  const doneBranches = p.branches.filter((b) => b.status === 'done')
  const [branch, setBranch] = React.useState(p.activeBranchId ?? doneBranches[0]?.id)
  if (!gate) return null
  const approve = (extra: Record<string, unknown> = {}): void => void act(() => rx('gate', p.id, { action: 'approve', ...extra }))
  const revise = (): void => { const f = feedback.trim(); if (!f) return; setRevising(false); setFeedback(''); void act(() => rx('gate', p.id, { action: 'revise', feedback: f })) }
  const icon = { scope: <FileText className="size-4" />, idea: <Lightbulb className="size-4" />, plan: <Columns2 className="size-4" />, manuscript: <ShieldCheck className="size-4" />, budget: <Wallet className="size-4" /> }[gate.kind]

  let body: React.ReactNode = null
  let approveLabel = '确认，继续'
  let approveArgs: Record<string, unknown> = {}
  let approveDisabled = false
  if (gate.kind === 'scope' && d.scope) {
    const s = d.scope.data
    approveLabel = '确认范围，开始检索'
    body = (
      <div className="space-y-2 text-[13px]">
        <div className="font-medium">{s.title}</div>
        <ol className="list-decimal space-y-1 pl-5 text-foreground/80">{s.questions.map((q) => <li key={q.id}>{q.text}</li>)}</ol>
        {s.scope && <div className="text-[12.5px] leading-relaxed text-foreground/60">{s.scope}</div>}
        <div className="flex flex-wrap gap-1">{s.keywords.map((k) => <span key={k} className="rounded-md bg-foreground/[0.06] px-1.5 py-0.5 text-[11.5px] text-foreground/65">{k}</span>)}</div>
        {s.exclusions.length > 0 && <div className="text-[12px] text-foreground/50">排除：{s.exclusions.join('；')}</div>}
      </div>
    )
  } else if (gate.kind === 'idea') {
    approveLabel = picked.length > 1 ? `用这 ${picked.length} 个方向分别做方案` : '用这个方向做方案'
    approveArgs = { ideaIds: picked }
    approveDisabled = picked.length === 0
    body = (
      <div className="space-y-1.5">
        <div className="text-[12px] text-foreground/50">可选 1–3 个；选多个时会并行做方案，之后并排比较</div>
        {ideas.map((i) => {
          const on = picked.includes(i.id)
          return (
            <button key={i.id} type="button" data-testid="research-idea" onClick={() => setPicked((c) => on ? c.filter((x) => x !== i.id) : c.length >= 3 ? c : [...c, i.id])}
              className={cn('flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors', on ? 'border-primary/60 bg-primary/[0.06]' : 'border-border/70')}>
              <span className={cn('mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border', on ? 'border-primary bg-primary text-primary-foreground' : 'border-foreground/25')}>{on && <Check className="size-3" strokeWidth={3} />}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-medium leading-snug">{i.title}</span>
                <span className="mt-0.5 line-clamp-3 block text-[12px] leading-relaxed text-foreground/60">{i.rationale}</span>
                <span className="mt-1 flex gap-3 text-[11px] text-foreground/45"><Score label="新颖" v={i.novelty} /><Score label="可行" v={i.feasibility} /></span>
              </span>
            </button>
          )
        })}
      </div>
    )
  } else if (gate.kind === 'plan') {
    approveLabel = '用这个方案写作'
    approveArgs = { branchId: branch }
    approveDisabled = !branch
    body = (
      <div className="space-y-1.5">
        {p.branches.map((b) => {
          const plan = d.plans[b.id]?.data
          return (
            <button key={b.id} type="button" disabled={b.status !== 'done'} onClick={() => setBranch(b.id)}
              className={cn('flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left', branch === b.id ? 'border-primary/60 bg-primary/[0.06]' : 'border-border/70', b.status !== 'done' && 'opacity-50')}>
              <span className={cn('mt-1 size-3.5 shrink-0 rounded-full border-2', branch === b.id ? 'border-primary bg-primary' : 'border-foreground/25')} />
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-medium">{b.name}</span>
                {plan && <span className="mt-0.5 line-clamp-2 block text-[12px] text-foreground/60">{plan.hypotheses[0] ?? plan.methods}</span>}
                {b.review && <span className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-foreground/45"><Score label="新颖" v={b.review.novelty} /><Score label="可行" v={b.review.feasibility} /><Score label="证据" v={b.review.evidence} /><Score label="风险" v={b.review.risk} invert /></span>}
                {b.status === 'failed' && <span className="block text-[11.5px] text-red-500">{b.error ?? '失败'}</span>}
              </span>
            </button>
          )
        })}
        {p.branches.length > 1 && <button type="button" onClick={() => setTab('branches')} className="-my-1 inline-flex h-9 items-center text-[12px] text-primary">并排比较方案 →</button>}
      </div>
    )
  } else if (gate.kind === 'manuscript' && d.verification) {
    const s = d.verification.data.summary
    approveLabel = '完成'
    body = (
      <div className="space-y-2">
        <div className="grid grid-cols-4 gap-1.5 text-center">
          <Stat v={s.verified} k="引用通过" good /><Stat v={s.suspicious} k="存疑" warn={s.suspicious > 0} /><Stat v={s.removed} k="已删除" warn={s.removed > 0} /><Stat v={s.flaggedClaims} k="待核句子" warn={s.flaggedClaims > 0} />
        </div>
        <button type="button" onClick={() => setTab('manuscript')} className="text-[12px] text-primary">打开文稿，查看标红的地方 →</button>
      </div>
    )
  } else if (gate.kind === 'budget') {
    approveLabel = '追加预算并继续'
    body = <div className="text-[13px] text-foreground/70">已用 {fmtTokens(p.usage.tokens)} tokens，预算 {fmtTokens(p.budgetTokens)}。追加后从「{gate.title}」处接着做。</div>
  }

  return (
    <div className="mt-3 rounded-2xl border border-amber-500/40 bg-background shadow-sm" data-testid="research-gate" data-kind={gate.kind}>
      <div className="flex items-center gap-2 border-b border-border/50 px-3 py-2.5">
        <span className="text-amber-600">{icon}</span>
        <span className="min-w-0 flex-1"><span className="block text-[13.5px] font-semibold">{gate.title}</span><span className="block text-[12px] leading-snug text-foreground/55">{gate.message}</span></span>
      </div>
      {body && <div className="px-3 py-2.5">{body}</div>}
      {revising && (
        <div className="px-3 pb-2">
          <textarea autoFocus value={feedback} onChange={(e) => setFeedback(e.target.value)} rows={3} placeholder="哪里要改？例如：聚焦 2018 年以后、只看水稻…"
            className="w-full resize-none rounded-xl border border-border/80 bg-transparent px-3 py-2 text-[13.5px] outline-none focus:border-primary/60" />
        </div>
      )}
      <div className="flex gap-2 px-3 pb-3">
        {gate.kind !== 'budget' && (revising
          ? <Button variant="outline" className="h-9 flex-1 rounded-lg" disabled={busy || !feedback.trim()} onClick={revise}>按意见重做</Button>
          : <Button variant="outline" className="h-9 flex-1 gap-1.5 rounded-lg" disabled={busy} onClick={() => setRevising(true)} data-testid="research-gate-revise"><PencilLine className="size-3.5" />修改</Button>)}
        {gate.kind === 'budget' && <Button variant="outline" className="h-9 flex-1 rounded-lg" disabled={busy} onClick={() => void act(() => rx('gate', p.id, { action: 'revise' }))}>先停下</Button>}
        <Button className="h-9 flex-[1.6] rounded-lg" disabled={busy || approveDisabled} onClick={() => approve(approveArgs)} data-testid="research-gate-approve">{approveLabel}</Button>
      </div>
    </div>
  )
}

function Score({ label, v, invert }: { label: string; v: number; invert?: boolean }): React.ReactElement {
  const good = invert ? v <= 2 : v >= 4
  return <span>{label} <b className={cn('font-semibold tabular-nums', good ? 'text-emerald-600 dark:text-emerald-400' : 'text-foreground/70')}>{v}</b>/5</span>
}
function Stat({ v, k, good, warn }: { v: number; k: string; good?: boolean; warn?: boolean }): React.ReactElement {
  return <div className="rounded-lg bg-foreground/[0.04] py-1.5"><div className={cn('text-[15px] font-semibold tabular-nums', warn ? 'text-red-500' : good ? 'text-emerald-600 dark:text-emerald-400' : '')}>{v}</div><div className="text-[10.5px] text-foreground/50">{k}</div></div>
}
