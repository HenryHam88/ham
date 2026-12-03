/**
 * 文稿页：预览（引用可点开看出处原文、存疑标红）、分节编辑与重写、版本与撤回、重新核查、导出
 */
import * as React from 'react'
import { toast } from 'sonner'
import { AlertTriangle, Download, Eye, FileDown, History, Loader2, PencilLine, RotateCcw, Share2, ShieldCheck, Sparkles, X } from 'lucide-react'
import type { ArtifactVersionMeta, ChartSpec, Manuscript, Paper, ResearchClaim, ResearchExportResult } from '@proma/shared'
import { CITATION_STYLE_LABEL, MANUSCRIPT_TYPE_LABEL } from '@proma/shared'
import { CITE_RE, formatInText, formatReference, orderCitations, parseCiteKeys } from '../../../main/lib/research/citation-style'
import { chartToSvg } from '../../../main/lib/research/chart-svg'
import { useMobileBackHandler } from '@/lib/mobile-back'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { errText, fmtSize, relTime, rx, type ResearchDetail } from './research-api'
import { Chip, EmptyState, Segmented } from './research-ui'
import { VERIFY_BADGE } from './LiteratureLibrary'

type Mode = 'preview' | 'edit' | 'versions'
const strip = (s: string): string => s.replace(CITE_RE, '').replace(/\*\*|\*/g, '').replace(/\s+/g, ' ').trim()

export function ManuscriptPage({ d, reload }: { d: ResearchDetail; reload: () => Promise<void> }): React.ReactElement {
  const [mode, setMode] = React.useState<Mode>('preview')
  const ms = d.manuscript?.data
  if (!ms) return <EmptyState icon={<FileDown className="size-8" />} title="还没有文稿" hint="走到「写作」阶段后，文稿会出现在这里；每一节由一个子代理起草，引用来自你的文献库" />
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="research-manuscript">
      <div className="flex flex-shrink-0 items-center gap-2 px-3 pb-1 pt-2">
        <Segmented className="flex-1" value={mode} onChange={setMode} options={[{ value: 'preview', label: '预览' }, { value: 'edit', label: '编辑' }, { value: 'versions', label: '版本' }]} />
      </div>
      {mode === 'preview' && <Preview d={d} ms={ms} reload={reload} />}
      {mode === 'edit' && <Editor d={d} ms={ms} reload={reload} />}
      {mode === 'versions' && <Versions d={d} reload={reload} />}
    </div>
  )
}

interface Sheet { papers: Paper[]; claim?: ResearchClaim }

function Preview({ d, ms, reload }: { d: ResearchDetail; ms: Manuscript; reload: () => Promise<void> }): React.ReactElement {
  const byKey = React.useMemo(() => new Map(d.papers.map((p) => [p.citeKey, p])), [d.papers])
  const ordered = React.useMemo(() => orderCitations([ms.abstract, ...ms.sections.map((s) => s.content)], byKey), [ms, byKey])
  const numOf = React.useMemo(() => new Map(ordered.map((p, i) => [p.citeKey, i + 1])), [ordered])
  const report = d.verification?.data
  const flagged = React.useMemo(() => new Set((report?.checks ?? []).filter((c) => c.status === 'suspicious').map((c) => c.citeKey)), [report])
  const claims = report?.claims ?? []
  const [sheet, setSheet] = React.useState<Sheet | null>(null)
  const [busy, setBusy] = React.useState(false)
  useMobileBackHandler(!!sheet, () => { setSheet(null); return true })
  const charts: ChartSpec[] = (d.project.activeBranchId ? d.plans[d.project.activeBranchId]?.data.analysis?.charts : undefined) ?? []
  const dark = typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  const stale = report && d.manuscript && report.at < d.manuscript.meta.createdAt

  const renderPara = (para: string, sectionId: string, key: string): React.ReactNode => {
    const sentences = para.split(/(?<=[。！？!?；;]|\.\s)/)
    return (
      <p key={key} className="my-2 text-[14.5px] leading-[1.85] text-foreground/90">
        {sentences.map((sent, si) => {
          const plain = strip(sent)
          const claim = plain.length > 6 ? claims.find((c) => c.sectionId === sectionId && strip(c.text).slice(0, 18) && plain.includes(strip(c.text).slice(0, 18))) ?? claims.find((c) => strip(c.text).slice(0, 18) && plain.includes(strip(c.text).slice(0, 18))) : undefined
          const bad = claim && (claim.support === 'unsupported' || claim.support === 'partial')
          const parts: React.ReactNode[] = []
          let last = 0
          for (const m of sent.matchAll(CITE_RE)) {
            if (m.index! > last) parts.push(fmt(sent.slice(last, m.index)))
            const keys = parseCiteKeys(m[1]!)
            const papers = keys.map((k) => byKey.get(k)).filter((x): x is Paper => !!x)
            const nums = papers.map((p) => numOf.get(p.citeKey)!).filter(Boolean)
            const isFlag = keys.some((k) => flagged.has(k)) || papers.length < keys.length
            parts.push(
              <button key={`c${m.index}`} type="button" data-testid="cite" onClick={() => setSheet({ papers, claim })}
                className={cn("relative mx-px rounded px-0.5 align-baseline after:absolute after:-inset-x-1.5 after:-inset-y-2.5 after:content-['']", ' text-[0.86em] font-medium', isFlag ? 'bg-red-500/10 text-red-600 dark:text-red-400' : 'text-primary active:bg-primary/10')}>
                {papers.length ? formatInText(papers, nums, ms.style) : '[?]'}
              </button>,
            )
            last = m.index! + m[0].length
          }
          if (last < sent.length) parts.push(fmt(sent.slice(last)))
          return bad
            ? <span key={si} role="button" tabIndex={0} data-testid="flagged-claim" onClick={() => setSheet({ papers: claim!.citeKeys.map((k) => byKey.get(k)).filter((x): x is Paper => !!x), claim })} className="rounded-sm bg-red-500/[0.09] text-red-700 underline decoration-red-500/50 decoration-wavy underline-offset-4 dark:text-red-300">{parts}</span>
            : <React.Fragment key={si}>{parts}</React.Fragment>
        })}
      </p>
    )
  }

  const reverify = async (): Promise<void> => { setBusy(true); try { await rx('reverify', d.project.id); await reload(); toast.success('核查完成') } catch (e) { toast.error(errText(e)) } finally { setBusy(false) } }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-8 pt-2" data-testid="manuscript-preview">
        {report && (
          <div className={cn('mb-3 flex items-center gap-2 rounded-xl px-3 py-2 text-[12px]', report.summary.suspicious + report.summary.flaggedClaims ? 'bg-amber-500/[0.08]' : 'bg-emerald-500/[0.07]')}>
            <ShieldCheck className="size-4 shrink-0 text-emerald-600" />
            <span className="min-w-0 flex-1 leading-snug text-foreground/70">引用 {report.summary.verified}/{report.summary.citations} 通过{report.summary.removed ? `，删除 ${report.summary.removed} 条编造` : ''}{report.summary.suspicious ? `，${report.summary.suspicious} 条存疑` : ''}{report.summary.flaggedClaims ? `，${report.summary.flaggedClaims} 句待核` : ''}{stale ? '（文稿已改，建议重新核查）' : ''}</span>
            <button type="button" onClick={reverify} disabled={busy || d.running} className="-my-1.5 inline-flex h-9 shrink-0 items-center rounded-md px-2.5 text-[12px] font-medium text-primary active:bg-primary/10 disabled:opacity-40" data-testid="reverify">{busy ? <Loader2 className="size-3.5 animate-spin" /> : '重新核查'}</button>
          </div>
        )}
        <h1 className="text-center text-[19px] font-semibold leading-snug">{ms.title}</h1>
        <div className="mt-1 text-center text-[11.5px] text-foreground/45">{MANUSCRIPT_TYPE_LABEL[ms.type]} · {CITATION_STYLE_LABEL[ms.style]}</div>
        {ms.abstract && <div className="mt-4 rounded-xl bg-foreground/[0.035] px-3.5 py-2.5 text-[13px] leading-relaxed text-foreground/75"><b className="mr-1">摘要</b>{strip(ms.abstract)}</div>}
        {ms.sections.map((s) => (
          <section key={s.id} className="mt-5">
            <h2 className="mb-1 flex items-center gap-1.5 border-b border-border/60 pb-1 text-[15.5px] font-semibold">{s.heading}{ms.editedSections?.includes(s.id) && <span className="rounded bg-foreground/[0.06] px-1 text-[10px] font-normal text-foreground/45">已手改</span>}</h2>
            {s.content.split(/\n{2,}/).map((para, i) => /^\s*[-*]\s/.test(para)
              ? <ul key={i} className="my-2 list-disc space-y-1 pl-5 text-[14.5px] leading-[1.8]">{para.split('\n').map((l, j) => <li key={j}>{renderPara(l.replace(/^\s*[-*]\s+/, ''), s.id, `${i}-${j}`)}</li>)}</ul>
              : renderPara(para, s.id, String(i)))}
          </section>
        ))}
        {charts.length > 0 && (
          <section className="mt-5">
            <h2 className="mb-2 border-b border-border/60 pb-1 text-[15.5px] font-semibold">图表</h2>
            {charts.map((c, i) => (
              <figure key={c.id} className="my-3">
                <div className="overflow-hidden rounded-lg [&_svg]:h-auto [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: chartToSvg(c, 640, 360, dark ? { fg: '#ddd', grid: '#444', accent: '#60a5fa' } : undefined) }} />
                <figcaption className="mt-1 text-center text-[11.5px] text-foreground/55">图 {i + 1} {c.title}</figcaption>
              </figure>
            ))}
          </section>
        )}
        <section className="mt-5">
          <h2 className="mb-2 border-b border-border/60 pb-1 text-[15.5px] font-semibold">参考文献</h2>
          <ol className="space-y-1.5 text-[12px] leading-relaxed text-foreground/75">
            {ordered.map((p, i) => <li key={p.id} className={cn(flagged.has(p.citeKey) && 'text-red-600 dark:text-red-400')}>{formatReference(p, ms.style, i + 1).replace(/\*/g, '')}{flagged.has(p.citeKey) ? ' ⚠' : ''}</li>)}
          </ol>
        </section>
        <ExportBar d={d} charts={charts} />
      </div>
      {sheet && <CitationSheet d={d} sheet={sheet} onClose={() => setSheet(null)} />}
    </div>
  )
}

function fmt(s: string): React.ReactNode {
  return s.split(/(\*\*[^*]+\*\*)/).map((x, i) => (x.startsWith('**') ? <b key={i}>{x.slice(2, -2)}</b> : x))
}

/** 点开引用 / 存疑句：出处原文片段、核验结果、文献卡片 */
function CitationSheet({ d, sheet, onClose }: { d: ResearchDetail; sheet: Sheet; onClose: () => void }): React.ReactElement {
  const c = sheet.claim
  const checks = d.verification?.data.checks ?? []
  return (
    <div className="absolute inset-0 z-20 flex flex-col justify-end bg-black/30" onClick={onClose} data-testid="citation-sheet">
      <div className="max-h-[75%] overflow-y-auto rounded-t-2xl bg-background px-4 pb-6 pt-2 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-foreground/15" />
        <div className="mb-2 flex items-center"><span className="flex-1 text-[14px] font-semibold">引用出处</span><button type="button" aria-label="关闭" onClick={onClose} className="-m-1.5 inline-flex size-9 items-center justify-center rounded-md text-foreground/50 active:bg-foreground/[0.06]"><X className="size-4" /></button></div>
        {c && (
          <div className={cn('mb-3 rounded-xl px-3 py-2.5', c.support === 'supported' ? 'bg-emerald-500/[0.07]' : c.support === 'unverified' ? 'bg-foreground/[0.04]' : 'bg-red-500/[0.07]')}>
            <div className="mb-1 flex items-center gap-1.5 text-[12px] font-medium">
              {c.support === 'supported' ? <ShieldCheck className="size-3.5 text-emerald-600" /> : <AlertTriangle className="size-3.5 text-red-500" />}
              {{ supported: '有文献支撑', partial: '部分支撑', unsupported: '文献不支持这句话', unverified: '未能核对' }[c.support]}{c.rewritten ? ' · 已自动改写' : ''}
            </div>
            <div className="text-[13px] leading-relaxed text-foreground/80">{strip(c.text)}</div>
            {c.excerpt && <blockquote className="mt-2 border-l-2 border-primary/50 pl-2.5 text-[12.5px] italic leading-relaxed text-foreground/65" data-testid="citation-excerpt">“{c.excerpt}”</blockquote>}
            {c.note && <div className="mt-1.5 text-[11.5px] text-foreground/55">{c.note}</div>}
          </div>
        )}
        {sheet.papers.length === 0 && <div className="text-[13px] text-red-600">这个引用在文献库中不存在，导出时会被删除。</div>}
        {sheet.papers.map((p) => {
          const ck = checks.find((x) => x.citeKey === p.citeKey)
          return (
            <div key={p.id} className="mb-2 rounded-xl border border-border/70 px-3 py-2.5">
              <div className="text-[13.5px] font-medium leading-snug">{p.title}</div>
              <div className="mt-0.5 text-[11.5px] text-foreground/55">{p.authors.slice(0, 3).join(', ')}{p.authors.length > 3 ? ' 等' : ''} · {p.venue ?? ''} {p.year ?? ''}</div>
              {ck && <span className={cn('mt-1 inline-block rounded px-1.5 py-px text-[10.5px]', VERIFY_BADGE[ck.status].cls)}>{VERIFY_BADGE[ck.status].label}</span>}
              {!c?.excerpt && (p.card?.findings || p.abstract) && <div className="mt-1.5 line-clamp-5 text-[12.5px] leading-relaxed text-foreground/65">{p.card?.findings || p.abstract}</div>}
              {p.doi && <div className="mt-1 truncate font-mono text-[11px] text-foreground/40">doi:{p.doi}</div>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

async function rasterize(c: ChartSpec): Promise<string> {
  const svg = chartToSvg(c, 1280, 720, { fg: '#222', grid: '#ddd', accent: '#2563eb', bg: '#ffffff' }).replace('font-size="11"', 'font-size="22"')
  const img = new Image()
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  try {
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error('图表渲染失败')); img.src = url })
    const cv = document.createElement('canvas'); cv.width = 1280; cv.height = 720
    const ctx = cv.getContext('2d')!; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 1280, 720); ctx.drawImage(img, 0, 0, 1280, 720)
    return cv.toDataURL('image/png').split(',')[1] ?? ''
  } finally { URL.revokeObjectURL(url) }
}

function ExportBar({ d, charts }: { d: ResearchDetail; charts: ChartSpec[] }): React.ReactElement {
  const [busy, setBusy] = React.useState<string | null>(null)
  const [result, setResult] = React.useState<ResearchExportResult | null>(null)
  const run = async (format: 'docx' | 'pdf' | 'md' | 'tex'): Promise<void> => {
    setBusy(format)
    try {
      const chartPngs: Record<string, string> = {}
      if (format === 'docx') for (const c of charts) { try { chartPngs[c.id] = await rasterize(c) } catch { /* 用数据表代替 */ } }
      setResult(await rx<ResearchExportResult>('export', d.project.id, format, { chartPngs }))
    } catch (e) { toast.error(errText(e)) } finally { setBusy(null) }
  }
  const doc = async (action: 'open' | 'share' | 'save'): Promise<void> => {
    if (!result) return
    try { const r = await rx<{ ok: boolean; message?: string }>('doc-action', d.project.id, result.path, action); if (r?.message) (r.ok ? toast.success : toast.error)(r.message) } catch (e) { toast.error(errText(e)) }
  }
  return (
    <div className="mt-6 rounded-2xl border border-border/70 p-3" data-testid="export-bar">
      <div className="mb-2 flex items-center gap-1.5 text-[13px] font-medium"><Download className="size-4" />导出</div>
      <div className="grid grid-cols-4 gap-1.5">
        {([['docx', 'Word'], ['pdf', 'PDF'], ['md', 'Markdown'], ['tex', 'LaTeX']] as const).map(([f, l]) => (
          <Button key={f} variant="outline" className="h-10 rounded-lg px-1 text-[12.5px]" disabled={!!busy} onClick={() => void run(f)} data-testid={`export-${f}`}>{busy === f ? <Loader2 className="size-4 animate-spin" /> : l}</Button>
        ))}
      </div>
      <div className="mt-1.5 text-[11px] leading-relaxed text-foreground/45">LaTeX 导出为 .zip（main.tex + references.bib），可直接上传 Overleaf；手机上不编译。核验存疑的内容在导出文件里标红。</div>
      {result && (
        <div className="mt-2.5 flex items-center gap-2 rounded-xl bg-foreground/[0.04] px-3 py-2" data-testid="export-result">
          <FileDown className="size-4 shrink-0 text-primary" />
          <span className="min-w-0 flex-1"><span className="block truncate text-[12.5px]">{result.name}</span><span className="text-[11px] text-foreground/45">{fmtSize(result.size)}</span></span>
          <button type="button" className="inline-flex h-9 items-center rounded-md px-2.5 text-[12px] text-primary active:bg-primary/10" onClick={() => void doc('open')}>打开</button>
          <button type="button" aria-label="分享" className="inline-flex size-9 items-center justify-center rounded-md text-primary active:bg-primary/10" onClick={() => void doc('share')}><Share2 className="size-4" /></button>
          <button type="button" className="inline-flex h-9 items-center rounded-md px-2.5 text-[12px] text-primary active:bg-primary/10" onClick={() => void doc('save')}>保存</button>
        </div>
      )}
    </div>
  )
}

function Editor({ d, ms, reload }: { d: ResearchDetail; ms: Manuscript; reload: () => Promise<void> }): React.ReactElement {
  const [secId, setSecId] = React.useState<string>('__title')
  const sec = ms.sections.find((s) => s.id === secId)
  const original = secId === '__title' ? ms.title : secId === '__abstract' ? ms.abstract : sec?.content ?? ''
  const [draft, setDraft] = React.useState(original)
  const [heading, setHeading] = React.useState(sec?.heading ?? '')
  const [instr, setInstr] = React.useState('')
  const [busy, setBusy] = React.useState<'save' | 'rewrite' | null>(null)
  React.useEffect(() => { setDraft(original); setHeading(sec?.heading ?? '') }, [secId, original, sec?.heading])
  const dirty = draft !== original || (sec && heading !== sec.heading)
  const locked = d.running
  const save = async (): Promise<void> => {
    setBusy('save')
    try {
      const next: Manuscript = secId === '__title' ? { ...ms, title: draft.trim() || ms.title } : secId === '__abstract' ? { ...ms, abstract: draft } : { ...ms, sections: ms.sections.map((s) => (s.id === secId ? { ...s, heading: heading.trim() || s.heading, content: draft } : s)) }
      await rx('save-manuscript', d.project.id, next, sec ? secId : undefined); await reload(); toast.success('已保存为新版本')
    } catch (e) { toast.error(errText(e)) } finally { setBusy(null) }
  }
  const rewrite = async (): Promise<void> => {
    if (!sec) return
    setBusy('rewrite')
    try { await rx('rewrite-section', d.project.id, sec.id, instr.trim()); setInstr(''); await reload(); toast.success('已重写，旧版本可在「版本」里找回') } catch (e) { toast.error(errText(e)) } finally { setBusy(null) }
  }
  const keys = React.useMemo(() => d.papers.filter((p) => p.screen === 'included'), [d.papers])
  const [showKeys, setShowKeys] = React.useState(false)
  const ta = React.useRef<HTMLTextAreaElement>(null)
  const insertKey = (k: string): void => {
    const el = ta.current; const pos = el?.selectionStart ?? draft.length
    setDraft(draft.slice(0, pos) + `[@${k}]` + draft.slice(pos)); setShowKeys(false)
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="manuscript-editor">
      <div className="flex flex-shrink-0 gap-1.5 overflow-x-auto px-3 py-2 [scrollbar-width:none]">
        <Chip active={secId === '__title'} onClick={() => setSecId('__title')}>标题</Chip>
        <Chip active={secId === '__abstract'} onClick={() => setSecId('__abstract')}>摘要</Chip>
        {ms.sections.map((s) => <Chip key={s.id} active={secId === s.id} onClick={() => setSecId(s.id)}>{s.heading}</Chip>)}
      </div>
      {locked && <div className="mx-3 mb-2 rounded-lg bg-amber-500/10 px-3 py-1.5 text-[12px] text-amber-700 dark:text-amber-300">流程正在运行，停下来后才能编辑</div>}
      <div className="flex min-h-0 flex-1 flex-col px-3">
        {sec && <input value={heading} onChange={(e) => setHeading(e.target.value)} disabled={locked} className="mb-2 h-9 rounded-lg border border-border/80 bg-transparent px-3 text-[14px] font-medium outline-none focus:border-primary/60" />}
        <textarea ref={ta} value={draft} onChange={(e) => setDraft(e.target.value)} disabled={locked} data-testid="section-textarea"
          className={cn('min-h-0 flex-1 resize-none rounded-xl border border-border/80 bg-transparent px-3 py-2.5 text-[14px] leading-relaxed outline-none focus:border-primary/60', secId === '__title' && 'max-h-24')} />
        <div className="mt-1 text-[11px] text-foreground/40">引用写成 [@引用键]，多篇用分号：[@a2020; @b2021]</div>
      </div>
      {showKeys && (
        <div className="mx-3 mt-2 max-h-40 overflow-y-auto rounded-xl border border-border/70 bg-background">
          {keys.map((p) => <button key={p.id} type="button" onClick={() => insertKey(p.citeKey)} className="block w-full truncate px-3 py-2 text-left text-[12.5px] active:bg-foreground/[0.05]"><span className="font-mono text-primary">@{p.citeKey}</span> <span className="text-foreground/60">{p.title}</span></button>)}
        </div>
      )}
      <div className="flex-shrink-0 space-y-2 border-t border-border/60 px-3 pb-3 pt-2">
        <div className="flex gap-2">
          {secId !== '__title' && <Button variant="outline" className="h-9 rounded-lg px-3" disabled={locked} onClick={() => setShowKeys((v) => !v)}>插入引用</Button>}
          <Button variant="outline" className="h-9 rounded-lg px-3" disabled={!dirty || locked} onClick={() => { setDraft(original); setHeading(sec?.heading ?? '') }}><RotateCcw className="size-3.5" /></Button>
          <Button className="h-9 flex-1 gap-1.5 rounded-lg" disabled={!dirty || locked || !!busy} onClick={() => void save()} data-testid="section-save">{busy === 'save' ? <Loader2 className="size-4 animate-spin" /> : <PencilLine className="size-4" />}保存</Button>
        </div>
        {sec && (
          <div className="flex gap-2">
            <input value={instr} onChange={(e) => setInstr(e.target.value)} disabled={locked} placeholder="让 AI 重写这一节，例如：更简洁、补充反方观点" className="h-9 min-w-0 flex-1 rounded-lg border border-border/80 bg-transparent px-3 text-[13px] outline-none focus:border-primary/60" />
            <Button variant="outline" className="h-9 gap-1 rounded-lg px-3" disabled={locked || !!busy || dirty} onClick={() => void rewrite()} data-testid="section-rewrite">{busy === 'rewrite' ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}重写</Button>
          </div>
        )}
      </div>
    </div>
  )
}

function Versions({ d, reload }: { d: ResearchDetail; reload: () => Promise<void> }): React.ReactElement {
  const list = [...(d.versions.manuscript ?? [])].sort((a, b) => b.version - a.version)
  const [view, setView] = React.useState<{ meta: ArtifactVersionMeta; data: Manuscript } | null>(null)
  const current = d.manuscript?.meta.version
  useMobileBackHandler(!!view, () => { setView(null); return true })
  const restore = async (v: number): Promise<void> => {
    try { await rx('restore', d.project.id, 'manuscript', v); await reload(); setView(null); toast.success(`已恢复到第 ${v} 版（当前内容另存为新版本，不会丢失）`) } catch (e) { toast.error(errText(e)) }
  }
  if (view) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 px-3 py-2"><Button variant="outline" size="sm" className="h-8 rounded-lg" onClick={() => setView(null)}>返回</Button><span className="min-w-0 flex-1 truncate text-[12.5px] text-foreground/60">第 {view.meta.version} 版 · {view.meta.label}</span>{view.meta.version !== current && <Button size="sm" className="h-8 rounded-lg" disabled={d.running} onClick={() => void restore(view.meta.version)}>恢复这一版</Button>}</div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 text-[13.5px] leading-relaxed">
          <h2 className="text-[16px] font-semibold">{view.data.title}</h2>
          {view.data.sections.map((s) => <div key={s.id} className="mt-3"><div className="font-medium">{s.heading}</div><div className="whitespace-pre-wrap text-foreground/75">{s.content}</div></div>)}
        </div>
      </div>
    )
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-2" data-testid="manuscript-versions">
      {list.map((v) => (
        <div key={v.version} className="mb-1.5 flex items-center gap-2 rounded-xl border border-border/70 px-3 py-2.5">
          <History className="size-4 shrink-0 text-foreground/40" />
          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => void rx<{ meta: ArtifactVersionMeta; data: Manuscript }>('artifact', d.project.id, 'manuscript', v.version).then(setView).catch((e) => toast.error(errText(e)))}>
            <span className="block truncate text-[13px]">第 {v.version} 版 · {v.label}</span>
            <span className="block text-[11px] text-foreground/45">{{ pipeline: '流程生成', user: '手动', restore: '恢复' }[v.origin]} · {relTime(v.createdAt)}</span>
          </button>
          {v.version === current ? <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] text-primary">当前</span>
            : <Button variant="ghost" size="sm" className="h-8 shrink-0 gap-1 rounded-lg px-2 text-[12px]" disabled={d.running} onClick={() => void restore(v.version)}><Eye className="hidden" />恢复</Button>}
        </div>
      ))}
    </div>
  )
}
