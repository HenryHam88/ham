/**
 * 设置 →「科研」：默认运行方式、文稿类型、引用格式、各阶段模型、审稿模型、文献源、预算、修改轮数，
 * 以及可选的 Python 数据分析包（应用内下载 / 卸载）。
 */
import * as React from 'react'
import { toast } from 'sonner'
import { Download, Loader2, Trash2, X } from 'lucide-react'
import type { LiteratureSourceId, ResearchModelRef, ResearchSettings, ResearchStageId } from '@proma/shared'
import { CITATION_STYLE_LABEL, LITERATURE_SOURCE_LABEL, MANUSCRIPT_TYPE_LABEL, RESEARCH_STAGES, RESEARCH_STAGE_LABEL } from '@proma/shared'
import { ModelSelector } from '../chat/ModelSelector'
import { Button } from '../ui/button'
import { SettingsCard, SettingsInput, SettingsRow, SettingsSecretInput, SettingsSection, SettingsSegmentedControl, SettingsSelect, SettingsToggle } from './primitives'
import { errText, fmtSize, rx, useResearchEventsChannel } from '../research/research-api'

interface PyStatus { state: string; supported: boolean; version?: string; downloadBytes: number; installBytes: number; diskBytes?: number; done: number; total: number; current?: string; packagesDone: number; packagesTotal: number; error?: string; cachedBytes: number }
const SOURCES = Object.keys(LITERATURE_SOURCE_LABEL) as LiteratureSourceId[]

export function ResearchSettingsPanel(): React.ReactElement {
  const [s, setS] = React.useState<ResearchSettings | null>(null)
  const [s2, setS2] = React.useState('')
  const [email, setEmail] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  React.useEffect(() => { rx<ResearchSettings>('get-settings').then((v) => { setS(v); setEmail(v.contactEmail ?? '') }).catch((e) => setError(errText(e))) }, [])
  const save = async (patch: Record<string, unknown>): Promise<void> => {
    try { setS(await rx<ResearchSettings>('set-settings', patch)) } catch (e) { toast.error(errText(e)) }
  }
  if (error) return <div className="text-sm text-destructive">{error}</div>
  if (!s) return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />正在读取…</div>
  const modelPicker = (value: ResearchModelRef | undefined, onPick: (m: ResearchModelRef | null) => void, placeholder: string): React.ReactElement => (
    <div className="flex min-w-0 items-center gap-1">
      <div className="min-w-0 max-w-[180px]"><ModelSelector externalSelectedModel={value ?? null} onModelSelect={(o) => onPick({ channelId: o.channelId, modelId: o.modelId })} /></div>
      {value ? <button type="button" aria-label="恢复默认" className="-my-1 inline-flex size-9 items-center justify-center rounded-md text-foreground/40 active:bg-foreground/[0.06]" onClick={() => onPick(null)}><X className="size-3.5" /></button> : <span className="text-[11px] text-foreground/40">{placeholder}</span>}
    </div>
  )
  return (
    <div className="space-y-8" data-testid="research-settings">
      <SettingsSection title="默认方式" description="新建研究时的默认选项，每个项目可以单独改">
        <SettingsCard>
          <SettingsSegmentedControl label="运行方式" description="共同研究会在界定问题、选想法、选方案、核查文稿四处等你确认" value={s.defaultRunMode} onValueChange={(v) => void save({ defaultRunMode: v })} options={[{ value: 'copilot', label: '共同研究' }, { value: 'auto', label: '全自动' }]} />
          <SettingsSelect label="文稿类型" value={s.defaultManuscriptType} onValueChange={(v) => void save({ defaultManuscriptType: v })} options={(Object.keys(MANUSCRIPT_TYPE_LABEL) as (keyof typeof MANUSCRIPT_TYPE_LABEL)[]).map((k) => ({ value: k, label: MANUSCRIPT_TYPE_LABEL[k] }))} />
          <SettingsSelect label="引用格式" value={s.citationStyle} onValueChange={(v) => void save({ citationStyle: v })} options={(Object.keys(CITATION_STYLE_LABEL) as (keyof typeof CITATION_STYLE_LABEL)[]).map((k) => ({ value: k, label: CITATION_STYLE_LABEL[k] }))} />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="模型" description="未设置的阶段用默认模型；默认模型也没设时用第一个可用渠道">
        <SettingsCard>
          <SettingsRow label="默认模型">{modelPicker(s.defaultModel, (m) => void save({ defaultModel: m }), '自动')}</SettingsRow>
          <SettingsRow label="审稿 / 质检模型" description="逐句核对引用是否支撑结论；建议用和写作不同的模型">{modelPicker(s.reviewerModel, (m) => void save({ reviewerModel: m }), '同默认')}</SettingsRow>
          {RESEARCH_STAGES.map((st: ResearchStageId) => (
            <SettingsRow key={st} label={RESEARCH_STAGE_LABEL[st]}>{modelPicker(s.stageModels[st], (m) => { const next = { ...s.stageModels }; if (m) next[st] = m; else delete next[st]; void save({ stageModels: next }) }, '同默认')}</SettingsRow>
          ))}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="文献来源" description="开放学术接口直接从本机访问，按各家要求限速；某个源出错时自动跳过">
        <SettingsCard>
          {SOURCES.map((k) => <SettingsToggle key={k} label={LITERATURE_SOURCE_LABEL[k]} description={k === 'web' ? '用「联网搜索」里配置的搜索服务补充灰色文献' : k === 'semanticscholar' ? '无 Key 时共享限额，较慢' : undefined} checked={s.sources[k]} onCheckedChange={(v) => void save({ sources: { [k]: v } })} />)}
          <SettingsSecretInput label="Semantic Scholar API Key（可选）" description={s.hasSemanticScholarKey ? '已保存（加密存储）。留空并失焦不会清除' : 'semanticscholar.org/product/api 免费申请，可提高速度'} value={s2} onChange={setS2} placeholder={s.hasSemanticScholarKey ? '••••••••' : ''} />
          {s2 && <div className="px-4 pb-3"><Button size="sm" onClick={() => { void save({ semanticScholarKey: s2 }); setS2('') }}>保存 Key</Button></div>}
          <SettingsInput label="联系邮箱（可选）" description="填写后 OpenAlex / Crossref 走「礼貌通道」，更稳定；只发给这两个接口" value={email} onChange={setEmail} onBlur={() => void save({ contactEmail: email.trim() })} placeholder="you@example.com" />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="预算与安全" description="超过预算时暂停并询问，不会悄悄继续花钱">
        <SettingsCard>
          <SettingsSelect label="每个项目的 token 上限" value={String(s.budget.maxTokens)} onValueChange={(v) => void save({ budget: { maxTokens: Number(v) } })} options={withCurrent([0, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000], s.budget.maxTokens).map((n) => ({ value: String(n), label: n ? `${Number((n / 1e6).toFixed(2))} M` : '不限' }))} />
          <SettingsSelect label="最多纳入文献" value={String(s.budget.maxPapers)} onValueChange={(v) => void save({ budget: { maxPapers: Number(v) } })} options={withCurrent([20, 40, 60, 100, 200], s.budget.maxPapers).map((n) => ({ value: String(n), label: `${n} 篇` }))} />
          <SettingsSelect label="同时运行的子代理" value={String(s.budget.maxSubagents)} onValueChange={(v) => void save({ budget: { maxSubagents: Number(v) } })} options={withCurrent([4, 8, 16, 32], s.budget.maxSubagents).map((n) => ({ value: String(n), label: `${n} 个` }))} />
          <SettingsSelect label="每阶段自动修改轮数" description="质检不通过（REFINE）时最多重做几次" value={String(s.maxRefineRounds)} onValueChange={(v) => void save({ maxRefineRounds: Number(v) })} options={withCurrent([0, 1, 2, 3], s.maxRefineRounds).map((n) => ({ value: String(n), label: n ? `${n} 轮` : '不自动重做' }))} />
        </SettingsCard>
      </SettingsSection>
      <PythonSection />
    </div>
  )
}

/** 选项里补上当前值（例如手改过配置文件），否则下拉框会显示空白 */
function withCurrent(opts: number[], cur: number): number[] {
  return opts.includes(cur) ? opts : [...opts, cur].sort((a, b) => a - b)
}

function PythonSection(): React.ReactElement {
  const [st, setSt] = React.useState<PyStatus | null>(null)
  React.useEffect(() => { rx<PyStatus>('python-status').then(setSt).catch(() => {}) }, [])
  useResearchEventsChannel('research:python', (v) => setSt(v as PyStatus))
  const call = async (c: string): Promise<void> => { try { setSt(await rx<PyStatus>(c)) } catch (e) { toast.error(errText(e)) } }
  if (!st) return <></>
  const busy = ['checking', 'downloading', 'verifying', 'extracting', 'testing', 'uninstalling'].includes(st.state)
  const pct = st.total ? Math.round((st.done / st.total) * 100) : 0
  return (
    <SettingsSection title="Python 数据分析（可选）" description="装上后，数据分析用 pandas / SciPy / matplotlib；不装时用内置统计引擎（相关、t 检验、方差分析、卡方、回归）">
      <SettingsCard>
        <div className="space-y-3 px-4 py-3" data-testid="python-section">
          {!st.supported ? (
            <div className="text-[13px] text-muted-foreground">{st.state === 'installed' ? '已使用外部 Python（PROMA_RESEARCH_PYTHON）' : '应用内安装仅支持安卓版；当前使用内置统计引擎'}</div>
          ) : st.state === 'installed' ? (
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1 text-[13px]"><div className="font-medium">已安装 Python {st.version}</div><div className="text-muted-foreground">numpy · pandas · SciPy · matplotlib，占用 {fmtSize(st.diskBytes ?? 0)}</div></div>
              <Button variant="outline" size="sm" className="gap-1.5" onClick={() => { if (window.confirm('卸载 Python 数据分析包？之后数据分析改用内置引擎')) void call('python-uninstall') }}><Trash2 className="size-3.5" />卸载</Button>
            </div>
          ) : (
            <>
              <div className="text-[13px] text-muted-foreground">下载约 {fmtSize(st.downloadBytes)}，安装后占用约 {fmtSize(st.installBytes)}。来源：Termux 官方软件源，逐个校验 SHA256；可随时取消，下次接着下载。</div>
              {busy && (
                <div>
                  <div className="mb-1 flex justify-between text-[12px] text-muted-foreground">
                    <span>{{ checking: '检查空间…', downloading: `下载 ${st.current ?? ''}`, verifying: `校验 ${st.current ?? ''}`, extracting: `解压 ${st.current ?? ''}`, testing: '自检…', uninstalling: '卸载中…' }[st.state]}</span>
                    <span className="tabular-nums">{st.state === 'extracting' ? `${st.packagesDone}/${st.packagesTotal}` : `${fmtSize(st.done)} / ${fmtSize(st.total)}`}</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-foreground/10"><div className="h-full bg-primary transition-[width]" style={{ width: `${st.state === 'extracting' ? Math.round((st.packagesDone / Math.max(1, st.packagesTotal)) * 100) : pct}%` }} /></div>
                </div>
              )}
              {st.state === 'error' && st.error && <div className="rounded-lg bg-red-500/10 px-3 py-2 text-[12.5px] text-red-600">{st.error}</div>}
              {st.state === 'cancelled' && <div className="text-[12.5px] text-muted-foreground">已取消，已下载 {fmtSize(st.cachedBytes)}，可以继续。</div>}
              <div className="flex gap-2">
                {busy ? <Button variant="outline" size="sm" onClick={() => void call('python-cancel')} disabled={st.state === 'testing' || st.state === 'uninstalling'}>取消</Button>
                  : <Button size="sm" className="gap-1.5" onClick={() => void call('python-install')} data-testid="python-install"><Download className="size-3.5" />{st.cachedBytes > 0 ? '继续下载' : st.state === 'error' ? '重试' : '下载并安装'}</Button>}
                {!busy && st.cachedBytes > 0 && <Button variant="ghost" size="sm" onClick={() => void call('python-clear-cache')}>清除已下载 {fmtSize(st.cachedBytes)}</Button>}
              </div>
            </>
          )}
        </div>
      </SettingsCard>
    </SettingsSection>
  )
}
