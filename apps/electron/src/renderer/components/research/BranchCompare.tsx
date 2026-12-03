/**
 * 分支对比：选中的 2–3 个研究方向各自的方案，并排比较（手机上横向滑动卡片），可切换写作所用分支
 */
import * as React from 'react'
import { toast } from 'sonner'
import { Check, GitBranch } from 'lucide-react'
import type { ResearchBranch, ResearchPlan } from '@proma/shared'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { errText, rx, type ResearchDetail } from './research-api'
import { EmptyState } from './research-ui'

const DIMS: { k: 'novelty' | 'feasibility' | 'evidence' | 'risk'; label: string; invert?: boolean }[] = [
  { k: 'novelty', label: '新颖性' }, { k: 'feasibility', label: '可行性' }, { k: 'evidence', label: '证据基础' }, { k: 'risk', label: '风险', invert: true },
]

export function BranchCompare({ d, reload }: { d: ResearchDetail; reload: () => Promise<void> }): React.ReactElement {
  const p = d.project
  if (!p.branches.length) return <EmptyState icon={<GitBranch className="size-8" />} title="还没有分支" hint="在「综述与空白」阶段选 2–3 个研究想法，每个想法会成为一个分支，各自做方案后在这里并排比较" />
  const gatePlan = p.gate?.kind === 'plan'
  const pick = async (b: ResearchBranch): Promise<void> => {
    try { await rx('gate', p.id, { action: 'approve', branchId: b.id }); await reload(); toast.success(`用「${b.name}」继续写作`) } catch (e) { toast.error(errText(e)) }
  }
  const best = Math.max(...p.branches.map((b) => score(b)))
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-6" data-testid="research-branches">
      <div className="px-3 pb-1 pt-2.5 text-[12px] text-foreground/50">{p.branches.length} 个方向 · {gatePlan ? '选一个继续写作' : p.activeBranchId ? '当前写作所用分支已标出' : ''}</div>
      <div className="flex snap-x snap-mandatory gap-2.5 overflow-x-auto px-3 pb-2 [scrollbar-width:none]">
        {p.branches.map((b) => {
          const plan: ResearchPlan | undefined = d.plans[b.id]?.data
          const active = p.activeBranchId === b.id
          return (
            <div key={b.id} className={cn('flex w-[84%] max-w-[340px] shrink-0 snap-center flex-col rounded-2xl border bg-background p-3', active ? 'border-primary/60' : 'border-border/70')} data-testid="branch-card">
              <div className="flex items-start gap-2">
                <span className="min-w-0 flex-1 text-[14px] font-semibold leading-snug">{b.name}</span>
                {active && <span className="flex shrink-0 items-center gap-0.5 rounded bg-primary/10 px-1.5 py-0.5 text-[10.5px] text-primary"><Check className="size-3" />写作所用</span>}
                {!active && score(b) === best && b.review && <span className="shrink-0 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10.5px] text-emerald-700 dark:text-emerald-300">评分最高</span>}
              </div>
              {b.status !== 'done' && <div className={cn('mt-1 text-[12px]', b.status === 'failed' ? 'text-red-500' : 'text-foreground/50')}>{b.status === 'failed' ? b.error ?? '失败' : b.status === 'running' ? '正在做方案…' : '等待中'}</div>}
              {b.review && (
                <div className="mt-2.5 space-y-1.5">
                  {DIMS.map((x) => (
                    <div key={x.k} className="flex items-center gap-2 text-[11.5px]">
                      <span className="w-14 shrink-0 text-foreground/55">{x.label}</span>
                      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-foreground/[0.07]"><span className={cn('block h-full rounded-full', x.invert ? 'bg-amber-500' : 'bg-primary')} style={{ width: `${(b.review![x.k] / 5) * 100}%` }} /></span>
                      <span className="w-6 text-right tabular-nums text-foreground/65">{b.review![x.k]}</span>
                    </div>
                  ))}
                  {b.review.comment && <div className="pt-1 text-[12px] leading-relaxed text-foreground/60">“{b.review.comment}”</div>}
                </div>
              )}
              {plan && (
                <div className="mt-3 space-y-2 border-t border-border/50 pt-2.5 text-[12.5px] leading-relaxed">
                  <Block k="假设">{plan.hypotheses.map((h, i) => <div key={i}>H{i + 1}. {h}</div>)}</Block>
                  <Block k="方法">{plan.methods}</Block>
                  <Block k="数据">{plan.data}</Block>
                  {plan.risks.length > 0 && <Block k="风险">{plan.risks.join('；')}</Block>}
                  {plan.analysis && <Block k="数据分析">{plan.analysis.tests.slice(0, 3).map((t) => <div key={t.id}>{t.label}：{t.statisticName} = {t.statistic.toFixed(2)}，p {t.p < 0.001 ? '< 0.001' : `= ${t.p.toFixed(3)}`}</div>)}</Block>}
                  <Block k="预期成果">{plan.expectedOutcomes}</Block>
                </div>
              )}
              {gatePlan && b.status === 'done' && <Button className="mt-3 h-9 rounded-lg" variant={active ? 'default' : 'outline'} onClick={() => void pick(b)}>用这个方案写作</Button>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function score(b: ResearchBranch): number { return b.review ? b.review.novelty + b.review.feasibility + b.review.evidence - b.review.risk : -99 }
function Block({ k, children }: { k: string; children: React.ReactNode }): React.ReactElement {
  return <div><div className="text-[11px] font-medium text-foreground/45">{k}</div><div className="text-foreground/80">{children}</div></div>
}
