/**
 * 文献库：排序（相关度 / 年份 / 被引）、筛选、详情卡片、纳入 / 排除、内置 PDF 阅读器
 */
import * as React from 'react'
import { toast } from 'sonner'
import { ArrowLeft, BookmarkPlus, BookOpenText, CheckCircle2, ExternalLink, FileText, Loader2, Search, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react'
import type { CitationStatus, Paper } from '@proma/shared'
import { LITERATURE_SOURCE_LABEL } from '@proma/shared'
import { PdfViewer } from '@/components/diff/PdfViewer'
import { useMobileBackHandler } from '@/lib/mobile-back'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { errText, rx, type ResearchDetail } from './research-api'
import { Chip, EmptyState } from './research-ui'

type Sort = 'relevance' | 'year' | 'citations'
type Filter = 'included' | 'all' | 'excluded'

export const VERIFY_BADGE: Record<CitationStatus, { label: string; cls: string }> = {
  verified: { label: '已核验', cls: 'text-emerald-600 bg-emerald-500/10 dark:text-emerald-400' },
  suspicious: { label: '存疑', cls: 'text-amber-700 bg-amber-500/10 dark:text-amber-300' },
  hallucinated: { label: '查无此文', cls: 'text-red-600 bg-red-500/10 dark:text-red-400' },
  skipped: { label: '未核验', cls: 'text-foreground/50 bg-foreground/[0.06]' },
}

function openExternal(url: string): void {
  const a = (window as unknown as { PromaAndroid?: { openExternal(u: string): void }; electronAPI?: { openExternal?(u: string): void } })
  if (a.PromaAndroid?.openExternal) a.PromaAndroid.openExternal(url)
  else if (a.electronAPI?.openExternal) a.electronAPI.openExternal(url)
  else window.open(url, '_blank', 'noopener')
}

export function paperLink(p: Paper): string | undefined {
  return p.doi ? `https://doi.org/${p.doi}` : p.arxivId ? `https://arxiv.org/abs/${p.arxivId}` : p.url
}

export function LiteratureLibrary({ d, reload }: { d: ResearchDetail; reload: () => Promise<void> }): React.ReactElement {
  const [sort, setSort] = React.useState<Sort>('relevance')
  const [filter, setFilter] = React.useState<Filter>('included')
  const [q, setQ] = React.useState('')
  const [openId, setOpenId] = React.useState<string | null>(null)
  const counts = { included: d.papers.filter((p) => p.screen === 'included').length, excluded: d.papers.filter((p) => p.screen === 'excluded').length, all: d.papers.length }
  const list = React.useMemo(() => {
    const k = q.trim().toLowerCase()
    const xs = d.papers.filter((p) => (filter === 'all' || p.screen === filter || (filter === 'excluded' && p.screen === 'pending' && false)) && (!k || p.title.toLowerCase().includes(k) || p.authors.join(' ').toLowerCase().includes(k) || (p.venue ?? '').toLowerCase().includes(k)))
    return [...xs].sort((a, b) => sort === 'year' ? (b.year ?? 0) - (a.year ?? 0) : sort === 'citations' ? (b.citationCount ?? -1) - (a.citationCount ?? -1) : (b.relevance ?? 0) - (a.relevance ?? 0))
  }, [d.papers, sort, filter, q])
  const open = d.papers.find((p) => p.id === openId)
  if (open) return <PaperDetail d={d} paper={open} onBack={() => setOpenId(null)} reload={reload} />
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="research-library">
      <div className="flex-shrink-0 space-y-2 px-3 pb-2 pt-2.5">
        <div className="flex h-9 items-center gap-2 rounded-xl bg-foreground/[0.05] px-3">
          <Search className="size-4 shrink-0 text-foreground/40" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索标题、作者、期刊" className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-foreground/35" />
        </div>
        <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none]">
          <Chip active={filter === 'included'} onClick={() => setFilter('included')}>已纳入 {counts.included}</Chip>
          <Chip active={filter === 'all'} onClick={() => setFilter('all')}>全部 {counts.all}</Chip>
          <Chip active={filter === 'excluded'} onClick={() => setFilter('excluded')}>已排除 {counts.excluded}</Chip>
          <span className="mx-0.5 h-4 w-px shrink-0 bg-border" />
          {(['relevance', 'year', 'citations'] as Sort[]).map((s) => <Chip key={s} data-testid={`sort-${s}`} active={sort === s} onClick={() => setSort(s)}>{{ relevance: '相关度', year: '年份', citations: '被引' }[s]}</Chip>)}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {list.length === 0 ? (
          <EmptyState icon={<BookOpenText className="size-8" />} title={d.papers.length ? '没有符合条件的文献' : '还没有文献'} hint={d.papers.length ? '换个筛选条件试试' : '「文献检索」阶段会从 OpenAlex、Semantic Scholar、arXiv、Crossref 找文献'} />
        ) : list.map((p) => (
          <button key={p.id} type="button" onClick={() => setOpenId(p.id)} data-testid="paper-row"
            className={cn('mb-2 flex w-full flex-col gap-1 rounded-xl border border-border/70 bg-background/60 px-3 py-2.5 text-left active:bg-foreground/[0.04]', p.screen === 'excluded' && 'opacity-60')}>
            <div className="line-clamp-2 text-[13.5px] font-medium leading-snug">{p.title}</div>
            <div className="truncate text-[11.5px] text-foreground/55">{p.authors.slice(0, 3).join(', ')}{p.authors.length > 3 ? ' 等' : ''}{p.venue ? ` · ${p.venue}` : ''}</div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-foreground/45">
              {p.year && <span className="tabular-nums">{p.year}</span>}
              {p.citationCount != null && <span>被引 {p.citationCount}</span>}
              {p.relevance != null && <span>相关 {Math.round(p.relevance * 100)}%</span>}
              {p.verification && <span className={cn('rounded px-1 py-px text-[10.5px]', VERIFY_BADGE[p.verification].cls)}>{VERIFY_BADGE[p.verification].label}</span>}
              {p.userAdded && <span className="rounded bg-primary/10 px-1 py-px text-[10.5px] text-primary">我的附件</span>}
              {p.suggestedBy === 'writer' && <span className="rounded bg-foreground/[0.06] px-1 py-px text-[10.5px]">写作时补充</span>}
              {(p.pdfUrl || p.localPath) && <FileText className="size-3" />}
              <span className="ml-auto font-mono text-[10.5px] text-foreground/35">@{p.citeKey}</span>
            </div>
          </button>
        ))}
      </div>
    </div>
  )
}

function PaperDetail({ d, paper: p, onBack, reload }: { d: ResearchDetail; paper: Paper; onBack: () => void; reload: () => Promise<void> }): React.ReactElement {
  const [pdf, setPdf] = React.useState<{ url: string; name: string } | null>(null)
  const [loadingPdf, setLoadingPdf] = React.useState(false)
  useMobileBackHandler(true, () => { if (pdf) setPdf(null); else onBack(); return true })
  const check = d.verification?.data.checks.find((c) => c.paperId === p.id || c.citeKey === p.citeKey)
  const setScreen = async (screen: 'included' | 'excluded'): Promise<void> => { try { await rx('paper-update', d.project.id, p.id, { screen }); await reload(); toast.success(screen === 'included' ? '已纳入' : '已排除') } catch (e) { toast.error(errText(e)) } }
  const openPdf = async (): Promise<void> => {
    setLoadingPdf(true)
    try { const r = await rx<{ url: string; path: string }>('paper-pdf', d.project.id, p.id); setPdf({ url: r.url, name: `${p.citeKey}.pdf` }) } catch (e) { toast.error(errText(e)) } finally { setLoadingPdf(false) }
  }
  const toKb = async (): Promise<void> => {
    try {
      const body = [p.authors.join(', '), p.venue, p.year, p.doi && `DOI: ${p.doi}`].filter(Boolean).join(' · ') + '\n\n' + (p.card ? `${p.card.keyPoints.map((k) => `- ${k}`).join('\n')}\n\n方法：${p.card.method}\n发现：${p.card.findings}` : (p.abstract ?? ''))
      await rx('kb-add', d.project.id, { category: 'literature', title: p.title, body }); await reload(); toast.success('已加入知识库')
    } catch (e) { toast.error(errText(e)) }
  }
  if (pdf) {
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-testid="paper-pdf">
        <div className="flex h-11 flex-shrink-0 items-center gap-1 border-b border-border/60 px-1.5">
          <button type="button" aria-label="返回" className="pm-icon-btn flex size-9 items-center justify-center" onClick={() => setPdf(null)}><ArrowLeft className="size-5" /></button>
          <div className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{p.title}</div>
        </div>
        <div className="min-h-0 flex-1"><PdfViewer url={pdf.url} fileName={pdf.name} /></div>
      </div>
    )
  }
  const link = paperLink(p)
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="paper-detail">
      <div className="flex h-11 flex-shrink-0 items-center gap-1 border-b border-border/60 px-1.5">
        <button type="button" aria-label="返回文献列表" className="flex size-9 items-center justify-center" onClick={onBack}><ArrowLeft className="size-5" /></button>
        <div className="min-w-0 flex-1 truncate text-[13px] text-foreground/60">文献详情</div>
        <span className="mr-2 font-mono text-[11px] text-foreground/40">@{p.citeKey}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-3">
        <h2 className="text-[16px] font-semibold leading-snug">{p.title}</h2>
        <div className="mt-1.5 text-[12.5px] leading-relaxed text-foreground/60">{p.authors.join(', ') || '作者不详'}</div>
        <div className="mt-0.5 text-[12.5px] text-foreground/50">{[p.venue, p.year, p.citationCount != null ? `被引 ${p.citationCount}` : null].filter(Boolean).join(' · ')}</div>
        <div className="mt-2 flex flex-wrap gap-1">{p.sources.map((s) => <span key={s} className="rounded-md bg-foreground/[0.05] px-1.5 py-0.5 text-[11px] text-foreground/55">{LITERATURE_SOURCE_LABEL[s]}</span>)}</div>
        <div className="mt-3 flex flex-wrap gap-2">
          {(p.pdfUrl || p.localPath) && <Button size="sm" className="h-8 gap-1.5 rounded-lg" onClick={openPdf} disabled={loadingPdf} data-testid="paper-open-pdf">{loadingPdf ? <Loader2 className="size-3.5 animate-spin" /> : <FileText className="size-3.5" />}读 PDF</Button>}
          {link && <Button size="sm" variant="outline" className="h-8 gap-1.5 rounded-lg" onClick={() => openExternal(link)}><ExternalLink className="size-3.5" />{p.doi ? 'DOI' : '原文'}</Button>}
          {p.screen === 'included'
            ? <Button size="sm" variant="outline" className="h-8 gap-1.5 rounded-lg" onClick={() => void setScreen('excluded')}><XCircle className="size-3.5" />排除</Button>
            : <Button size="sm" variant="outline" className="h-8 gap-1.5 rounded-lg" onClick={() => void setScreen('included')}><CheckCircle2 className="size-3.5" />纳入</Button>}
          <Button size="sm" variant="outline" className="h-8 gap-1.5 rounded-lg" onClick={() => void toKb()}><BookmarkPlus className="size-3.5" />知识库</Button>
        </div>
        {p.screenReason && <div className={cn('mt-3 rounded-lg px-3 py-2 text-[12px]', p.screen === 'included' ? 'bg-emerald-500/[0.07] text-foreground/70' : 'bg-foreground/[0.04] text-foreground/55')}>{p.screen === 'included' ? '纳入' : p.screen === 'excluded' ? '排除' : '待筛选'}：{p.screenReason}</div>}
        {check && (
          <div className="mt-3 rounded-xl border border-border/70 px-3 py-2.5" data-testid="paper-verification">
            <div className="flex items-center gap-1.5 text-[12.5px] font-medium">{check.status === 'verified' ? <ShieldCheck className="size-4 text-emerald-500" /> : <ShieldAlert className="size-4 text-amber-500" />}引用核验：{VERIFY_BADGE[check.status].label}</div>
            <div className="mt-1.5 grid grid-cols-4 gap-1 text-center text-[10.5px]">
              {(['id', 'doi', 'title', 'support'] as const).map((l) => (
                <div key={l} className={cn('rounded-md py-1', check.layers[l] === 'pass' ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : check.layers[l] === 'fail' ? 'bg-red-500/10 text-red-600' : 'bg-foreground/[0.05] text-foreground/45')}>
                  {{ id: '编号', doi: 'DOI', title: '标题', support: '支撑' }[l]}<br />{{ pass: '通过', fail: '不符', skip: '跳过', error: '出错' }[check.layers[l]]}
                </div>
              ))}
            </div>
            {check.detail && <div className="mt-1.5 text-[11.5px] leading-relaxed text-foreground/55">{check.detail}</div>}
          </div>
        )}
        {p.card && (
          <div className="mt-4 space-y-2.5 text-[13px] leading-relaxed">
            <div className="text-[12px] font-medium text-foreground/45">文献卡片 {p.card.basis === 'fulltext' ? '（据全文）' : p.card.basis === 'abstract' ? '（据摘要）' : '（仅标题）'}</div>
            <ul className="list-disc space-y-1 pl-5">{p.card.keyPoints.map((k, i) => <li key={i}>{k}</li>)}</ul>
            {p.card.method && <Field k="方法" v={p.card.method} />}
            {p.card.findings && <Field k="发现" v={p.card.findings} />}
            {p.card.limitations && <Field k="局限" v={p.card.limitations} />}
            {p.card.relevanceNote && <Field k="与本研究" v={p.card.relevanceNote} />}
          </div>
        )}
        {p.abstract && <div className="mt-4"><div className="mb-1 text-[12px] font-medium text-foreground/45">摘要</div><p className="text-[13px] leading-relaxed text-foreground/75">{p.abstract}</p></div>}
      </div>
    </div>
  )
}

function Field({ k, v }: { k: string; v: string }): React.ReactElement {
  return <div><span className="mr-1.5 text-[12px] font-medium text-foreground/50">{k}</span><span className="text-foreground/80">{v}</span></div>
}
