/**
 * 科研模式主视图：首页（新建研究 + 最近项目）或某个项目页
 */
import * as React from 'react'
import { useAtom, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import { BookOpenText, FileText, FlaskConical, Loader2, Paperclip, Sparkles, Users, X, Zap } from 'lucide-react'
import type { CitationStyle, ManuscriptType, ResearchProject, ResearchRunMode, ResearchSettings } from '@proma/shared'
import { CITATION_STYLE_LABEL, MANUSCRIPT_TYPE_LABEL, RESEARCH_STAGE_LABEL } from '@proma/shared'
import { researchNewOpenAtom, researchProjectIdAtom, researchTabAtom, researchTitleAtom } from '@/atoms/research-atoms'
import { activeViewAtom } from '@/atoms/active-view'
import { useMobileBackHandler } from '@/lib/mobile-back'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { errText, fmtSize, relTime, rx, useProjectList } from './research-api'
import { Segmented, StatusDot, STATUS_LABEL } from './research-ui'
import { ResearchProjectPage } from './ResearchProjectPage'

export function ResearchView(): React.ReactElement {
  const [projectId, setProjectId] = useAtom(researchProjectIdAtom)
  const setTitle = useSetAtom(researchTitleAtom)
  useMobileBackHandler(!!projectId, () => { setProjectId(null); return true })
  React.useEffect(() => { if (!projectId) setTitle('科研') }, [projectId, setTitle])
  return (
    <div className="flex h-full min-h-0 flex-col bg-content-area" data-testid="research-view">
      {projectId ? <ResearchProjectPage key={projectId} id={projectId} /> : <ResearchHome />}
    </div>
  )
}

const EXAMPLES = ['深度学习在作物估产中的应用', '大语言模型幻觉的检测方法', '城市绿地对居民心理健康的影响']

function ResearchHome(): React.ReactElement {
  const { list } = useProjectList()
  const [newOpen, setNewOpen] = useAtom(researchNewOpenAtom)
  const setProjectId = useSetAtom(researchProjectIdAtom)
  const setTab = useSetAtom(researchTabAtom)
  const setView = useSetAtom(activeViewAtom)
  void setView
  const open = (id: string): void => { setProjectId(id); setTab('chat'); setNewOpen(false) }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="research-home">
      <div className="mx-auto w-full max-w-2xl px-4 pb-10 pt-5">
        <div className="mb-4 flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary"><FlaskConical className="size-5" /></div>
          <div className="min-w-0">
            <div className="text-[17px] font-semibold">科研助手</div>
            <div className="text-[12.5px] leading-snug text-foreground/55">从一个题目到带真实引用的综述、计划书或论文初稿</div>
          </div>
        </div>
        <NewProjectForm onCreated={(p) => open(p.id)} autoFocus={newOpen || (list?.length ?? 0) === 0} />
        <div className="mt-6 grid grid-cols-3 gap-2 text-center text-[11.5px] text-foreground/55">
          <Feature icon={<BookOpenText className="size-4" />} text="四大学术库并行检索" />
          <Feature icon={<Sparkles className="size-4" />} text="每条引用四层核验" />
          <Feature icon={<FileText className="size-4" />} text="Word / PDF / LaTeX" />
        </div>
        {!!list?.length && (
          <div className="mt-7">
            <div className="mb-2 px-1 text-[12px] font-medium text-foreground/45">最近的研究</div>
            <div className="space-y-2">
              {list.slice(0, 20).map((p) => (
                <button key={p.id} type="button" onClick={() => open(p.id)} data-testid="research-card"
                  className="flex w-full items-center gap-3 rounded-xl border border-border/70 bg-background/60 px-3.5 py-3 text-left transition-colors active:bg-foreground/[0.04]">
                  <StatusDot status={p.status} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-medium">{p.title}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-foreground/45">
                      <span>{p.status === 'running' || p.status === 'waiting' ? `${STATUS_LABEL[p.status]} · ${RESEARCH_STAGE_LABEL[p.currentStage]}` : STATUS_LABEL[p.status]}</span>
                      <span>·</span><span>{p.papers} 篇文献</span><span>·</span><span>{p.runMode === 'auto' ? '全自动' : '共同研究'}</span>
                    </div>
                  </div>
                  <span className="shrink-0 text-[11px] text-foreground/40">{relTime(p.updatedAt)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function Feature({ icon, text }: { icon: React.ReactNode; text: string }): React.ReactElement {
  return <div className="flex flex-col items-center gap-1.5 rounded-xl bg-foreground/[0.035] px-2 py-3"><span className="text-primary/80">{icon}</span><span className="leading-tight">{text}</span></div>
}

interface PickedFile { filename: string; mediaType: string; data: string; size: number }

export function NewProjectForm({ onCreated, autoFocus }: { onCreated: (p: ResearchProject) => void; autoFocus?: boolean }): React.ReactElement {
  const [topic, setTopic] = React.useState('')
  const [files, setFiles] = React.useState<PickedFile[]>([])
  const [runMode, setRunMode] = React.useState<ResearchRunMode>('copilot')
  const [type, setType] = React.useState<ManuscriptType>('review')
  const [style, setStyle] = React.useState<CitationStyle>('gbt7714')
  const [busy, setBusy] = React.useState(false)
  const [more, setMore] = React.useState(false)
  React.useEffect(() => {
    rx<ResearchSettings>('get-settings').then((s) => { setRunMode(s.defaultRunMode); setType(s.defaultManuscriptType); setStyle(s.citationStyle) }).catch(() => {})
  }, [])

  const pick = async (): Promise<void> => {
    try {
      const api = (window as unknown as { electronAPI?: { openFileDialog?: () => Promise<{ files: PickedFile[]; largeFiles?: { filename: string }[]; skippedFiles?: { filename: string }[] }> } }).electronAPI
      if (!api?.openFileDialog) { toast.error('当前环境不能选择文件'); return }
      const r = await api.openFileDialog()
      if (r.largeFiles?.length) toast.warning(`${r.largeFiles.map((f) => f.filename).join('、')} 太大，没有加入（单个文件请小于 50 MB）`)
      setFiles((cur) => [...cur, ...r.files.filter((f) => !cur.some((c) => c.filename === f.filename))].slice(0, 20))
    } catch (e) { toast.error(errText(e)) }
  }

  const submit = async (): Promise<void> => {
    const t = topic.trim()
    if (t.length < 2) { toast.error('请先写下研究题目或想法'); return }
    setBusy(true)
    try {
      const p = await rx<ResearchProject>('create', { topic: t, runMode, manuscriptType: type, citationStyle: style, attachments: files.map(({ filename, mediaType, data }) => ({ filename, mediaType, data })) })
      setTopic(''); setFiles([])
      onCreated(p)
    } catch (e) { toast.error(errText(e)) } finally { setBusy(false) }
  }

  return (
    <div className="rounded-2xl border border-border/80 bg-background p-3 shadow-sm" data-testid="research-new-form">
      <textarea value={topic} onChange={(e) => setTopic(e.target.value)} autoFocus={autoFocus} rows={3} maxLength={4000}
        placeholder="写下研究题目、问题或想法，例如：深度学习在作物估产中的应用"
        className="block w-full resize-none bg-transparent px-1 text-[15px] leading-relaxed outline-none placeholder:text-foreground/35" data-testid="research-topic" />
      {!topic && (
        <div className="flex gap-1.5 overflow-x-auto pb-1 pt-1 [scrollbar-width:none]">
          {EXAMPLES.map((e) => <button key={e} type="button" onClick={() => setTopic(e)} className="inline-flex h-8 shrink-0 items-center rounded-full bg-foreground/[0.05] px-3 text-[11.5px] text-foreground/60">{e}</button>)}
        </div>
      )}
      {files.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {files.map((f) => (
            <span key={f.filename} className="inline-flex max-w-full items-center gap-1 rounded-lg bg-foreground/[0.05] py-1 pl-2 pr-1 text-[12px]">
              <FileText className="size-3.5 shrink-0 text-foreground/50" /><span className="truncate">{f.filename}</span><span className="shrink-0 text-foreground/40">{fmtSize(f.size)}</span>
              <button type="button" aria-label="移除" onClick={() => setFiles((c) => c.filter((x) => x !== f))} className="rounded p-0.5 text-foreground/40"><X className="size-3.5" /></button>
            </span>
          ))}
        </div>
      )}
      <div className="mt-3 space-y-2.5">
        <Segmented value={runMode} onChange={setRunMode} options={[{ value: 'copilot', label: '共同研究', hint: '关键节点等你确认' }, { value: 'auto', label: '全自动', hint: '一口气跑完' }]} />
        {more && (
          <>
            <Segmented value={type} onChange={setType} options={(['review', 'proposal', 'paper'] as ManuscriptType[]).map((v) => ({ value: v, label: MANUSCRIPT_TYPE_LABEL[v] }))} />
            <Segmented value={style} onChange={setStyle} options={(['gbt7714', 'apa', 'ieee'] as CitationStyle[]).map((v) => ({ value: v, label: v === 'gbt7714' ? 'GB/T 7714' : CITATION_STYLE_LABEL[v].replace(' 第 7 版', '') }))} />
          </>
        )}
      </div>
      <div className="mt-3 flex items-center gap-1.5">
        <button type="button" onClick={pick} className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] text-foreground/65 hover:bg-foreground/[0.05]" data-testid="research-attach">
          <Paperclip className="size-4" />论文 / 数据
        </button>
        <button type="button" onClick={() => setMore((v) => !v)} className={cn('inline-flex h-9 items-center rounded-lg px-2.5 text-[12.5px] hover:bg-foreground/[0.05]', more ? 'text-foreground' : 'text-foreground/55')}>
          {more ? '收起' : `${MANUSCRIPT_TYPE_LABEL[type]} · ${style === 'gbt7714' ? 'GB/T' : style.toUpperCase()}`}
        </button>
        <Button className="ml-auto h-9 gap-1.5 rounded-lg px-4" onClick={submit} disabled={busy || topic.trim().length < 2} data-testid="research-start">
          {busy ? <Loader2 className="size-4 animate-spin" /> : runMode === 'auto' ? <Zap className="size-4" /> : <Users className="size-4" />}开始研究
        </Button>
      </div>
    </div>
  )
}
