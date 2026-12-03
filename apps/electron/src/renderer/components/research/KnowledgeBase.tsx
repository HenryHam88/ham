/**
 * 项目知识库：文献 / 发现 / 问题 / 决策 / 笔记 / 草稿 六类条目，增删改；流程中的关键决策会自动记入
 */
import * as React from 'react'
import { toast } from 'sonner'
import { Library, Loader2, Plus, Trash2 } from 'lucide-react'
import type { KbCategory, KbEntry } from '@proma/shared'
import { KB_CATEGORY_LABEL, RESEARCH_STAGE_LABEL } from '@proma/shared'
import { useMobileBackHandler } from '@/lib/mobile-back'
import { Button } from '../ui/button'
import { errText, relTime, rx, type ResearchDetail } from './research-api'
import { Chip, EmptyState } from './research-ui'

const CATS = Object.keys(KB_CATEGORY_LABEL) as KbCategory[]

export function KnowledgeBase({ d, reload }: { d: ResearchDetail; reload: () => Promise<void> }): React.ReactElement {
  const [cat, setCat] = React.useState<KbCategory | 'all'>('all')
  const [edit, setEdit] = React.useState<Partial<KbEntry> | null>(null)
  const list = [...d.kb].filter((e) => cat === 'all' || e.category === cat).sort((a, b) => b.updatedAt - a.updatedAt)
  if (edit) return <KbEditor d={d} entry={edit} onDone={() => setEdit(null)} reload={reload} />
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-testid="research-kb">
      <div className="flex flex-shrink-0 items-center gap-1.5 overflow-x-auto px-3 py-2 [scrollbar-width:none]">
        <Chip active={cat === 'all'} onClick={() => setCat('all')}>全部 {d.kb.length}</Chip>
        {CATS.map((c) => { const n = d.kb.filter((e) => e.category === c).length; return <Chip key={c} active={cat === c} onClick={() => setCat(c)}>{KB_CATEGORY_LABEL[c]}{n ? ` ${n}` : ''}</Chip> })}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-20">
        {list.length === 0 ? <EmptyState icon={<Library className="size-8" />} title="知识库是空的" hint="文献卡片、关键决策和你的笔记都会放在这里，写作时会参考" /> : list.map((e) => (
          <button key={e.id} type="button" onClick={() => setEdit(e)} className="mb-2 block w-full rounded-xl border border-border/70 bg-background/60 px-3 py-2.5 text-left" data-testid="kb-entry">
            <div className="flex items-center gap-1.5">
              <span className="shrink-0 rounded bg-foreground/[0.06] px-1.5 py-px text-[10.5px] text-foreground/60">{KB_CATEGORY_LABEL[e.category]}</span>
              <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{e.title}</span>
            </div>
            <div className="mt-1 line-clamp-3 whitespace-pre-wrap text-[12.5px] leading-relaxed text-foreground/60">{e.body}</div>
            <div className="mt-1 text-[11px] text-foreground/40">{e.stage ? `${RESEARCH_STAGE_LABEL[e.stage]} · ` : ''}{relTime(e.updatedAt)}</div>
          </button>
        ))}
      </div>
      <div className="pointer-events-none absolute bottom-4 right-4">
        <button type="button" aria-label="新建条目" onClick={() => setEdit({ category: cat === 'all' ? 'notes' : cat, title: '', body: '' })} className="pointer-events-auto flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg" data-testid="kb-add"><Plus className="size-5" /></button>
      </div>
    </div>
  )
}

function KbEditor({ d, entry, onDone, reload }: { d: ResearchDetail; entry: Partial<KbEntry>; onDone: () => void; reload: () => Promise<void> }): React.ReactElement {
  const [category, setCategory] = React.useState<KbCategory>(entry.category ?? 'notes')
  const [title, setTitle] = React.useState(entry.title ?? '')
  const [body, setBody] = React.useState(entry.body ?? '')
  const [busy, setBusy] = React.useState(false)
  useMobileBackHandler(true, () => { onDone(); return true })
  const save = async (): Promise<void> => {
    if (!title.trim() && !body.trim()) { onDone(); return }
    setBusy(true)
    try {
      if (entry.id) await rx('kb-update', d.project.id, entry.id, { title, body, category })
      else await rx('kb-add', d.project.id, { category, title, body })
      await reload(); onDone()
    } catch (e) { toast.error(errText(e)) } finally { setBusy(false) }
  }
  const del = async (): Promise<void> => {
    if (!entry.id || !window.confirm('删除这条记录？')) return
    try { await rx('kb-delete', d.project.id, entry.id); await reload(); onDone() } catch (e) { toast.error(errText(e)) }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col px-3 pb-3 pt-2" data-testid="kb-editor">
      <div className="mb-2 flex gap-1.5 overflow-x-auto [scrollbar-width:none]">{CATS.map((c) => <Chip key={c} active={category === c} onClick={() => setCategory(c)}>{KB_CATEGORY_LABEL[c]}</Chip>)}</div>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="标题" maxLength={200} className="mb-2 h-10 rounded-lg border border-border/80 bg-transparent px-3 text-[14.5px] font-medium outline-none focus:border-primary/60" />
      <textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="内容" maxLength={20000} className="min-h-0 flex-1 resize-none rounded-xl border border-border/80 bg-transparent px-3 py-2.5 text-[14px] leading-relaxed outline-none focus:border-primary/60" />
      <div className="mt-2 flex gap-2">
        {entry.id && <Button variant="outline" className="h-10 rounded-lg px-3 text-red-600" onClick={() => void del()} aria-label="删除"><Trash2 className="size-4" /></Button>}
        <Button variant="outline" className="h-10 flex-1 rounded-lg" onClick={onDone}>取消</Button>
        <Button className="h-10 flex-1 rounded-lg" disabled={busy} onClick={() => void save()}>{busy ? <Loader2 className="size-4 animate-spin" /> : '保存'}</Button>
      </div>
    </div>
  )
}
