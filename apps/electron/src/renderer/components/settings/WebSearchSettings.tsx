/**
 * WebSearchSettings —「联网搜索」设置（安卓本地版）
 *
 * 搜索服务列表（有顺序，从上到下依次尝试，失败 / 限流自动换下一个；每个服务单独开关）：
 *   预置：DeepSeek / 博查 / Tavily / Brave / Exa / Serper / Jina / Google 自定义搜索 / SearXNG（自建）
 *   自定义 HTTP 接口（请求方式、Key 位置、请求头、JSON 路径映射 + 解析预览）
 *   联网模型（OpenAI 兼容，如 Perplexity sonar、通义 enable_search；可「拉取」模型列表）
 * 编辑页：「检测」真实搜一次（条数 / 耗时 / 首条标题 / 失败原因）；SearXNG「拉取」引擎与分类后勾选。
 * Agent、子代理、科研模式都使用这条搜索链。Key 用系统密钥加密保存在本机。
 */
import * as React from 'react'
import { ArrowLeft, CheckCircle2, ChevronDown, ChevronRight, ChevronUp, Download, Globe, Loader2, Plus, Trash2, XCircle, Zap } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../ui/button'
import { Switch } from '../ui/switch'
import { cn } from '@/lib/utils'
import { SettingsCard, SettingsInput, SettingsRow, SettingsSecretInput, SettingsSection, SettingsSegmentedControl, SettingsSelect, SettingsTextarea } from './primitives'
import { androidInvoke, cleanIpcError } from '@/lib/android-invoke'
import { useMobileBackHandler } from '@/lib/mobile-back'

type Kind = 'deepseek' | 'bocha' | 'tavily' | 'brave' | 'exa' | 'serper' | 'jina' | 'google' | 'searxng' | 'custom' | 'model'

interface CustomCfg {
  method: 'GET' | 'POST'
  queryParam?: string
  countParam?: string
  bodyTemplate?: string
  keyIn: 'none' | 'header' | 'query' | 'bearer'
  keyName?: string
  headers?: Array<{ name: string; value: string }>
  map: { results: string; title: string; url: string; snippet?: string; content?: string }
}
interface Available { engines?: Array<{ name: string; categories: string[]; enabled: boolean }>; categories?: string[]; models?: string[] }
interface ServiceView {
  id: string; kind: Kind; name: string; kindLabel: string; enabled: boolean; hasKey: boolean; keyFromChannel: boolean; ready: boolean
  baseUrl?: string; cx?: string; engines?: string[]; categories?: string[]; available?: Available; custom?: CustomCfg; model?: { modelId: string; extraBody?: string }
}
interface ListView { services: ServiceView[]; chain: Array<{ id: string; label: string }> }
interface TestPart { ok: boolean; count?: number; ms?: number; sample?: string; title?: string; error?: string; code?: string; reason?: string }
interface TestResult { ok: boolean; count?: number; ms?: number; sample?: string; results?: Array<{ title: string; url: string; snippet: string }>; error?: string; code?: string; reason?: string; search?: TestPart; fetch?: TestPart }

interface Draft {
  id?: string; kind: Kind; name: string; enabled: boolean
  key: string; hasKey: boolean; keyFromChannel: boolean
  baseUrl: string; cx: string
  engines: string[]; categories: string[]
  custom: CustomCfg
  model: { modelId: string; extraBody: string }
  headersText: string
  available: Available
}

interface KindMeta { label: string; desc: string; keyLabel?: string; keyHint?: string; needKey: boolean; url?: boolean; urlHint?: string }
const META: Record<Kind, KindMeta> = {
  deepseek: { label: 'DeepSeek 搜索', desc: '约 5 元 / 千次。可用官方接口或兼容的中转站；官方接口在未单独填 Key 时会复用官方 DeepSeek 模型渠道的 Key。中转站必须填写它自己的 Key。', keyLabel: 'DeepSeek API Key', keyHint: 'platform.deepseek.com 或你的中转站获取', needKey: true, url: true, urlHint: 'https://api.deepseek.com/v1' },
  bocha: { label: '博查搜索', desc: '国内结果好，新用户有免费额度。', keyLabel: '博查 API Key', keyHint: 'open.bochaai.com 获取', needKey: true },
  tavily: { label: 'Tavily', desc: '面向 AI 的搜索，海外。', keyLabel: 'Tavily API Key', keyHint: 'tavily.com 获取', needKey: true },
  brave: { label: 'Brave Search', desc: '独立索引，隐私友好，有免费档。', keyLabel: 'Brave API Key', keyHint: 'brave.com/search/api 获取（X-Subscription-Token）', needKey: true },
  exa: { label: 'Exa', desc: '语义搜索，结果带正文片段。', keyLabel: 'Exa API Key', keyHint: 'exa.ai 获取', needKey: true },
  serper: { label: 'Serper（Google）', desc: 'Google 搜索结果的 API，按次计费，有免费额度。', keyLabel: 'Serper API Key', keyHint: 'serper.dev 获取', needKey: true },
  jina: { label: 'Jina 搜索', desc: 's.jina.ai，有免费额度。', keyLabel: 'Jina API Key', keyHint: 'jina.ai 获取', needKey: true },
  google: { label: 'Google 自定义搜索', desc: 'Programmable Search Engine：需要 API Key 和搜索引擎 ID（cx）。每天 100 次免费。', keyLabel: 'Google API Key', keyHint: 'console.cloud.google.com 启用 Custom Search API 获取', needKey: true },
  searxng: { label: 'SearXNG（自建）', desc: '自己部署的 SearXNG，需开启 JSON 格式（settings.yml 的 search.formats 含 json）。Key 可选。', keyLabel: 'Key / Token（可选）', needKey: false, url: true, urlHint: '例如 https://searx.example.com' },
  custom: { label: '自定义搜索接口', desc: '任意 HTTP 搜索 API：自己填地址、Key 放哪里、结果字段怎么对应。', keyLabel: 'API Key', needKey: false, url: true, urlHint: '例如 https://api.example.com/v1/search' },
  model: { label: '联网模型', desc: 'OpenAI 兼容的联网模型（Perplexity sonar、通义千问 enable_search 等）：搜索时把问题发给模型，用它的回答和引用来源当作结果。', keyLabel: 'API Key', needKey: false, url: true, urlHint: '例如 https://api.perplexity.ai' },
}
const ORDER_ADD: Kind[] = ['brave', 'exa', 'serper', 'jina', 'google', 'searxng', 'custom', 'model', 'deepseek', 'bocha', 'tavily']
const REASON_TIP: Record<string, string> = { auth: '检查 Key 是否正确、是否已启用该服务', quota: '稍后重试，或充值 / 换一个服务', offline: '检查网络、代理或接口地址', bad_mapping: '核对「结果映射」里的路径', not_configured: '补全必填项', bad_request: '检查请求参数' }

function looksOfficialDeepSeekBase(u: string): boolean {
  if (!u.trim()) return true
  try { return new URL(u.trim()).hostname.toLowerCase().endsWith('deepseek.com') } catch { return false }
}

const emptyCustom = (): CustomCfg => ({ method: 'GET', queryParam: 'q', countParam: '', keyIn: 'bearer', keyName: '', headers: [], map: { results: 'results', title: 'title', url: 'url', snippet: 'snippet', content: '' } })
const sec = (ms?: number): string => (ms == null ? '' : ms < 1000 ? `${Math.round(ms)} 毫秒` : `${Math.round(ms / 100) / 10} 秒`)

function headersToText(h?: Array<{ name: string; value: string }>): string { return (h ?? []).map((x) => `${x.name}: ${x.value}`).join('\n') }
function textToHeaders(t: string): Array<{ name: string; value: string }> {
  return t.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const i = l.indexOf(':'); return i > 0 ? { name: l.slice(0, i).trim(), value: l.slice(i + 1).trim() } : null }).filter((x): x is { name: string; value: string } => !!x)
}

function toDraft(s: ServiceView): Draft {
  return {
    id: s.id, kind: s.kind, name: s.name === META[s.kind].label ? '' : s.name, enabled: s.enabled, key: '', hasKey: s.hasKey, keyFromChannel: s.keyFromChannel,
    baseUrl: s.baseUrl ?? '', cx: s.cx ?? '', engines: s.engines ?? [], categories: s.categories ?? [],
    custom: s.custom ?? emptyCustom(), model: { modelId: s.model?.modelId ?? '', extraBody: s.model?.extraBody ?? '' },
    headersText: headersToText(s.custom?.headers), available: s.available ?? {},
  }
}
function newDraft(kind: Kind): Draft {
  return { kind, name: '', enabled: true, key: '', hasKey: false, keyFromChannel: false, baseUrl: '', cx: '', engines: [], categories: [], custom: emptyCustom(), model: { modelId: '', extraBody: '' }, headersText: '', available: {} }
}
function payload(d: Draft): Record<string, unknown> {
  const p: Record<string, unknown> = { id: d.id, kind: d.kind, name: d.name, enabled: d.enabled }
  if (d.key.trim()) p.key = d.key
  if (META[d.kind].url) p.baseUrl = d.baseUrl
  if (d.kind === 'google') p.cx = d.cx
  if (d.kind === 'searxng') { p.engines = d.engines; p.categories = d.categories }
  if (d.kind === 'custom') p.custom = { ...d.custom, headers: textToHeaders(d.headersText) }
  if (d.kind === 'model') p.model = d.model
  return p
}

export function WebSearchSettings(): React.ReactElement {
  const [list, setList] = React.useState<ListView | null>(null)
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [picking, setPicking] = React.useState(false)
  const [busy, setBusy] = React.useState<'save' | 'test' | 'pull' | 'delete' | null>(null)
  const [test, setTest] = React.useState<TestResult | null>(null)
  const [pullMsg, setPullMsg] = React.useState<{ ok: boolean; text: string } | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = React.useState(false)

  React.useEffect(() => { androidInvoke<ListView>('web-services:search-list').then(setList).catch((e) => setError(cleanIpcError(e))) }, [])

  const closeEditor = React.useCallback((): void => { setDraft(null); setPicking(false); setTest(null); setPullMsg(null); setConfirmDelete(false) }, [])
  useMobileBackHandler(!!draft || picking, () => { closeEditor(); return true })

  const call = async <T,>(channel: string, arg: unknown): Promise<T | null> => {
    try { return await androidInvoke<T>(channel, arg) } catch (e) { toast.error(cleanIpcError(e)); return null }
  }
  const toggle = async (s: ServiceView, enabled: boolean): Promise<void> => { const n = await call<ListView>('web-services:search-toggle', { id: s.id, enabled }); if (n) setList(n) }
  const move = async (i: number, dir: -1 | 1): Promise<void> => {
    if (!list) return
    const ids = list.services.map((s) => s.id)
    const j = i + dir
    if (j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j]!, ids[i]!]
    const n = await call<ListView>('web-services:search-order', { ids }); if (n) setList(n)
  }

  const save = async (): Promise<void> => {
    if (!draft) return
    setBusy('save')
    const n = await call<ListView>('web-services:search-save', payload(draft))
    setBusy(null)
    if (n) { setList(n); toast.success('已保存'); closeEditor() }
  }
  const runTest = async (): Promise<void> => {
    if (!draft) return
    setBusy('test'); setTest(null)
    try { setTest(await androidInvoke<TestResult>('web-services:search-test', payload(draft))) } catch (e) { setTest({ ok: false, error: cleanIpcError(e) }) }
    setBusy(null)
  }
  const runPull = async (): Promise<void> => {
    if (!draft) return
    setBusy('pull'); setPullMsg(null)
    try {
      const r = await androidInvoke<{ ok: boolean; available?: Available; error?: string }>('web-services:search-pull', payload(draft))
      if (r.ok && r.available) {
        setDraft((d) => d && ({ ...d, available: { ...d.available, ...r.available } }))
        const n = r.available.models?.length ?? r.available.engines?.length ?? 0
        setPullMsg({ ok: true, text: draft.kind === 'model' ? `拉取到 ${n} 个模型` : `拉取到 ${n} 个引擎、${r.available.categories?.length ?? 0} 个分类` })
      } else setPullMsg({ ok: false, text: r.error ?? '拉取失败' })
    } catch (e) { setPullMsg({ ok: false, text: cleanIpcError(e) }) }
    setBusy(null)
  }
  const remove = async (): Promise<void> => {
    if (!draft?.id) return
    setBusy('delete')
    const n = await call<ListView>('web-services:search-delete', { id: draft.id })
    setBusy(null)
    if (n) { setList(n); toast.success('已删除'); closeEditor() }
  }

  if (error) return <div className="text-sm text-destructive">{error}</div>
  if (!list) return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />正在读取…</div>

  // ===== 选择要添加的类型 =====
  if (picking && !draft) {
    return (
      <div className="space-y-6" data-testid="pm-web-picker">
        <BackBar title="添加搜索服务" onBack={closeEditor} />
        <SettingsCard divided={false}>
          <div className="divide-y divide-border/50">
            {ORDER_ADD.map((k) => (
              <button key={k} type="button" className="flex min-h-[56px] w-full items-center gap-2 px-4 py-3 text-left active:bg-foreground/[0.04]" data-testid={`pm-web-add-${k}`}
                onClick={() => { setDraft(newDraft(k)); setPicking(false); setTest(null); setPullMsg(null) }}>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{META[k].label}</div>
                  <div className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{META[k].desc}</div>
                </div>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            ))}
          </div>
        </SettingsCard>
      </div>
    )
  }

  // ===== 编辑页 =====
  if (draft) {
    const m = META[draft.kind]
    const upd = (patch: Partial<Draft>): void => { setDraft((d) => d && ({ ...d, ...patch })); setTest(null) }
    const updCustom = (patch: Partial<CustomCfg>): void => upd({ custom: { ...draft.custom, ...patch } })
    const updMap = (patch: Partial<CustomCfg['map']>): void => upd({ custom: { ...draft.custom, map: { ...draft.custom.map, ...patch } } })
    const toggleIn = (arr: string[], v: string): string[] => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v])
    const engines = draft.available.engines ?? []
    const cats = draft.available.categories ?? []
    const models = draft.available.models ?? []
    return (
      <div className="space-y-6" data-testid="pm-web-editor">
        <BackBar title={draft.id ? `编辑：${draft.name || m.label}` : `添加：${m.label}`} onBack={closeEditor} />
        <SettingsSection title={m.label} description={m.desc}>
          <SettingsCard>
            <SettingsInput label="名称（可选）" value={draft.name} placeholder={m.label} onChange={(v) => upd({ name: v })} description="多个同类服务时用来区分。" />
            {m.url && <SettingsInput label={draft.kind === 'searxng' ? '站点地址' : '接口地址'} value={draft.baseUrl} placeholder={m.urlHint} onChange={(v) => upd({ baseUrl: v })}
              description={draft.kind === 'deepseek' ? '用中转站时填它的地址，如 https://xxx.com/v1，搜索和网页抓取都会走这里。留空则使用官方接口。' : draft.kind === 'model' ? '到 /v1 为止即可（会自动拼上 /chat/completions；也可直接粘贴完整地址）。' : draft.kind === 'custom' ? '完整的搜索接口地址（不含查询参数；可带固定参数）。' : undefined} />}
            {draft.kind === 'google' && <SettingsInput label="搜索引擎 ID（cx）" value={draft.cx} placeholder="例如 0123456789abcdef0" onChange={(v) => upd({ cx: v })} description="programmablesearchengine.google.com 创建搜索引擎后获得。" />}
            {(m.needKey || draft.kind === 'searxng' || draft.kind === 'model' || (draft.kind === 'custom' && draft.custom.keyIn !== 'none')) && (
              <SettingsSecretInput label={(m.keyLabel ?? 'API Key') + (draft.hasKey ? '（已保存）' : '')} value={draft.key}
                placeholder={draft.hasKey ? '已保存，输入新 Key 可替换' : (draft.kind === 'deepseek' && !looksOfficialDeepSeekBase(draft.baseUrl)) ? '中转站需填写它自己的 Key' : draft.keyFromChannel ? '留空：复用官方 DeepSeek 渠道的 Key' : '粘贴 Key'}
                description={(draft.kind === 'deepseek' && !looksOfficialDeepSeekBase(draft.baseUrl)) ? '填写了中转地址后必须用该中转站的 Key，不会使用官方 DeepSeek 渠道的 Key。' : m.keyHint} onChange={(v) => upd({ key: v })} />
            )}
            {draft.hasKey && (
              <div className="px-4 pb-3"><Button size="sm" variant="ghost" onClick={() => void call<ListView>('web-services:search-save', { ...payload(draft), key: '' }).then((n) => { if (n) { setList(n); setDraft((d) => d && ({ ...d, hasKey: false })); toast.success('已清除 Key') } })}>清除已保存的 Key</Button></div>
            )}
          </SettingsCard>
        </SettingsSection>

        {draft.kind === 'searxng' && (
          <SettingsSection title="引擎与分类" description="点「拉取」从站点读取可用的引擎与分类，勾选要使用的；都不勾选时使用站点默认。">
            <SettingsCard>
              <div className="flex flex-wrap items-center gap-2 px-4 py-3">
                <Button size="sm" variant="outline" disabled={busy !== null || !draft.baseUrl.trim()} onClick={() => void runPull()} data-testid="pm-web-pull">
                  {busy === 'pull' ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : <Download className="mr-1 size-3.5" />}拉取
                </Button>
                <PullLine r={pullMsg} />
              </div>
              {cats.length > 0 && <ChipGroup title="分类" items={cats.map((c) => ({ id: c, label: c }))} picked={draft.categories} onToggle={(id) => upd({ categories: toggleIn(draft.categories, id) })} />}
              {engines.length > 0 && <ChipGroup title="引擎" items={engines.map((e) => ({ id: e.name, label: e.name, dim: !e.enabled }))} picked={draft.engines} onToggle={(id) => upd({ engines: toggleIn(draft.engines, id) })} hint="灰色的是站点里已停用的引擎" />}
              {(draft.engines.length > 0 || draft.categories.length > 0) && !engines.length && !cats.length && (
                <div className="px-4 pb-3 text-xs text-muted-foreground">已选：{[...draft.categories, ...draft.engines].join('、')}（点「拉取」可重新选择）</div>
              )}
            </SettingsCard>
          </SettingsSection>
        )}

        {draft.kind === 'model' && (
          <SettingsSection title="模型" description="点「拉取」读取 /models 模型列表后选择，也可以直接填写模型名。">
            <SettingsCard>
              <SettingsInput label="模型" value={draft.model.modelId} placeholder="例如 sonar / qwen-plus" onChange={(v) => upd({ model: { ...draft.model, modelId: v } })} />
              <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
                <Button size="sm" variant="outline" disabled={busy !== null || !draft.baseUrl.trim()} onClick={() => void runPull()} data-testid="pm-web-pull">
                  {busy === 'pull' ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : <Download className="mr-1 size-3.5" />}拉取模型
                </Button>
                <PullLine r={pullMsg} />
              </div>
              {models.length > 0 && <ChipGroup title="可选模型" single items={models.map((x) => ({ id: x, label: x }))} picked={[draft.model.modelId]} onToggle={(id) => upd({ model: { ...draft.model, modelId: id } })} />}
              <SettingsTextarea label="额外请求参数（JSON，可选）" value={draft.model.extraBody} minHeight={72} placeholder='{"enable_search": true}' onChange={(v) => upd({ model: { ...draft.model, extraBody: v } })}
                description="合并进请求体。通义千问：{&quot;enable_search&quot;:true}；Perplexity 不需要。" />
              <div className="flex flex-wrap gap-2 px-4 pb-3">
                <Button size="sm" variant="ghost" onClick={() => upd({ baseUrl: 'https://api.perplexity.ai', model: { modelId: 'sonar', extraBody: '' } })}>填入 Perplexity</Button>
                <Button size="sm" variant="ghost" onClick={() => upd({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: { modelId: 'qwen-plus', extraBody: '{"enable_search":true,"search_options":{"forced_search":true}}' } })}>填入通义千问</Button>
              </div>
            </SettingsCard>
          </SettingsSection>
        )}

        {draft.kind === 'custom' && (
          <>
            <SettingsSection title="请求" description="查询词用 {query}，数量用 {count}，Key 用 {key}（只能出现在请求头值里）。">
              <SettingsCard>
                <SettingsSegmentedControl label="请求方式" value={draft.custom.method} options={[{ value: 'GET', label: 'GET' }, { value: 'POST', label: 'POST' }]} onValueChange={(v) => updCustom({ method: v as 'GET' | 'POST' })} />
                {draft.custom.method === 'GET' ? (
                  <>
                    <SettingsInput label="查询词参数名" value={draft.custom.queryParam ?? ''} placeholder="q" onChange={(v) => updCustom({ queryParam: v })} />
                    <SettingsInput label="数量参数名（可选）" value={draft.custom.countParam ?? ''} placeholder="例如 count / num" onChange={(v) => updCustom({ countParam: v })} />
                  </>
                ) : (
                  <SettingsTextarea label="请求体模板（JSON）" value={draft.custom.bodyTemplate ?? ''} minHeight={90} placeholder='{"q":"{query}","num":{count}}' onChange={(v) => updCustom({ bodyTemplate: v })} description="{query} 放在引号里（会自动转义），{count} 是数字不加引号。" />
                )}
                <SettingsSelect label="Key 放在" value={draft.custom.keyIn} options={[{ value: 'bearer', label: '请求头 Authorization: Bearer' }, { value: 'header', label: '自定义请求头' }, { value: 'query', label: '查询参数' }, { value: 'none', label: '不需要 Key' }]} onValueChange={(v) => updCustom({ keyIn: v as CustomCfg['keyIn'] })} />
                {(draft.custom.keyIn === 'header' || draft.custom.keyIn === 'query') && <SettingsInput label={draft.custom.keyIn === 'header' ? '请求头名称' : '参数名'} value={draft.custom.keyName ?? ''} placeholder={draft.custom.keyIn === 'header' ? 'X-API-KEY' : 'api_key'} onChange={(v) => updCustom({ keyName: v })} />}
                <SettingsTextarea label="额外请求头（可选）" value={draft.headersText} minHeight={64} placeholder={'Name: value\nX-Source: proma'} onChange={(v) => upd({ headersText: v })} description="每行一个，格式「名称: 值」。" />
              </SettingsCard>
            </SettingsSection>
            <SettingsSection title="结果映射" description="用 JSON 路径指出返回内容里各字段的位置，如 data.items[0].title。根本身是数组时「结果数组」填 $。字段可用 | 写备选，如 snippet|description。">
              <SettingsCard>
                <SettingsInput label="结果数组" value={draft.custom.map.results} placeholder="results" onChange={(v) => updMap({ results: v })} />
                <SettingsInput label="标题" value={draft.custom.map.title} placeholder="title" onChange={(v) => updMap({ title: v })} />
                <SettingsInput label="网址" value={draft.custom.map.url} placeholder="url" onChange={(v) => updMap({ url: v })} />
                <SettingsInput label="摘要（可选）" value={draft.custom.map.snippet ?? ''} placeholder="snippet" onChange={(v) => updMap({ snippet: v })} />
                <SettingsInput label="正文片段（可选）" value={draft.custom.map.content ?? ''} placeholder="content" onChange={(v) => updMap({ content: v })} />
              </SettingsCard>
            </SettingsSection>
          </>
        )}

        <SettingsSection title="检测" description="用「Proma AI」真实搜索一次，当前填写的内容无需先保存。自定义接口会在下方显示解析出的结果预览。">
          <SettingsCard>
            <div className="px-4 py-3">
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void runTest()} data-testid="pm-web-test">
                {busy === 'test' ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : <Zap className="mr-1 size-3.5" />}检测
              </Button>
              <TestPanel r={test} />
            </div>
          </SettingsCard>
        </SettingsSection>

        <div className="flex flex-wrap items-center gap-2">
          <Button className="h-10 flex-1" disabled={busy !== null} onClick={() => void save()} data-testid="pm-web-save">
            {busy === 'save' ? <Loader2 className="mr-1 size-4 animate-spin" /> : null}{draft.id ? '保存' : '添加'}
          </Button>
          {draft.id && (confirmDelete
            ? <Button className="h-10" variant="destructive" disabled={busy !== null} onClick={() => void remove()}>确认删除</Button>
            : <Button className="h-10" variant="outline" disabled={busy !== null} onClick={() => setConfirmDelete(true)} aria-label="删除"><Trash2 className="size-4" /></Button>)}
        </div>
      </div>
    )
  }

  // ===== 列表页 =====
  const chainText = list.chain.length ? list.chain.map((c) => c.label).join(' → ') : ''
  return (
    <div className="space-y-8" data-testid="pm-web-settings">
      <SettingsSection title="联网搜索" description="在输入栏点地球图标（联网，窄屏在「⋯」里）后，模型可以搜索网页并读取网页内容。每个对话单独记住开关。">
        <SettingsCard>
          <SettingsRow label="自带联网的渠道" icon={<Globe className="size-4 text-sky-500" />}
            description="Chat 模式下，官方 DeepSeek 渠道使用 DeepSeek 自带的联网搜索与链接阅读；阿里百炼（通义千问）渠道使用百炼联网搜索，都不需要下方的搜索服务。其它模型、Agent、子代理和科研模式使用下方的搜索服务。" />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="搜索服务" description="从上到下依次尝试；某个服务失败、被限流或没有结果时自动换下一个。用开关停用，用箭头调整顺序。"
        action={<Button size="sm" variant="outline" className="h-8" onClick={() => setPicking(true)} data-testid="pm-web-add"><Plus className="mr-1 size-3.5" />添加</Button>}>
        <SettingsCard divided={false}>
          <div className="px-4 py-3 text-xs" data-testid="pm-web-chain">
            {chainText
              ? <span className="text-muted-foreground">当前搜索顺序：<span className="text-foreground">{chainText}</span></span>
              : <span className="text-amber-600 dark:text-amber-400">当前没有可用的搜索服务：联网时只能读取网页链接。请填写 Key 并启用至少一个服务。</span>}
          </div>
          <div className="divide-y divide-border/50 border-t border-border/50">
            {list.services.map((s, i) => (
              <div key={s.id} className="flex items-center gap-1 py-2 pl-2 pr-4" data-testid="pm-web-row">
                <div className="flex shrink-0 flex-col">
                  <button type="button" aria-label="上移" disabled={i === 0} className="flex h-6 w-9 items-center justify-center text-muted-foreground disabled:opacity-25 active:text-foreground" onClick={() => void move(i, -1)}><ChevronUp className="size-4" /></button>
                  <button type="button" aria-label="下移" disabled={i === list.services.length - 1} className="flex h-6 w-9 items-center justify-center text-muted-foreground disabled:opacity-25 active:text-foreground" onClick={() => void move(i, 1)}><ChevronDown className="size-4" /></button>
                </div>
                <button type="button" className="flex min-h-[48px] min-w-0 flex-1 items-center gap-2 text-left" onClick={() => { setDraft(toDraft(s)); setTest(null); setPullMsg(null) }}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="w-4 shrink-0 text-center text-[11px] tabular-nums text-muted-foreground">{i + 1}</span>
                      <span className={cn('truncate text-sm font-medium', !s.enabled && 'text-muted-foreground')}>{s.name}</span>
                    </div>
                    <div className="mt-0.5 truncate pl-[22px] text-xs">
                      <span className="text-muted-foreground">{s.name !== s.kindLabel ? `${s.kindLabel} · ` : ''}</span>
                      {s.ready ? <span className="text-emerald-600 dark:text-emerald-400">{s.keyFromChannel ? '复用模型渠道 Key' : '已配置'}</span> : <span className="text-amber-600 dark:text-amber-400">{s.kind === 'deepseek' && s.baseUrl && !looksOfficialDeepSeekBase(s.baseUrl) && !s.hasKey ? '中转站未填 Key' : s.hasKey || s.kind === 'searxng' || s.kind === 'custom' || s.kind === 'model' ? '配置不完整' : '未填 Key'}</span>}
                    </div>
                  </div>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </button>
                <Switch checked={s.enabled} onCheckedChange={(v) => void toggle(s, v)} aria-label={`启用 ${s.name}`} />
              </div>
            ))}
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="网页读取" description="WebFetch 在手机上直接抓取网页正文，不另外收费；需要 JS 渲染或抓取失败的网页，有已启用的 DeepSeek 搜索服务时会改用它的抓取接口（官方或中转站；多个时按顺序尝试）。出于安全考虑，不会抓取本机或局域网地址。">
        <div />
      </SettingsSection>
    </div>
  )
}

function BackBar({ title, onBack }: { title: string; onBack: () => void }): React.ReactElement {
  return (
    <div className="flex items-center gap-2">
      <Button size="sm" variant="ghost" className="-ml-2 h-9 px-2" onClick={onBack} data-testid="pm-web-back"><ArrowLeft className="mr-1 size-4" />返回</Button>
      <div className="min-w-0 flex-1 truncate text-sm font-medium">{title}</div>
    </div>
  )
}

function PullLine({ r }: { r: { ok: boolean; text: string } | null }): React.ReactElement | null {
  if (!r) return null
  return <div className={cn('flex min-w-0 items-start gap-1 text-xs', r.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive')} data-testid="pm-web-pull-result">{r.ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" /> : <XCircle className="mt-0.5 size-3.5 shrink-0" />}<span className="min-w-0 break-words">{r.text}</span></div>
}

function ChipGroup({ title, items, picked, onToggle, single, hint }: { title: string; items: Array<{ id: string; label: string; dim?: boolean }>; picked: string[]; onToggle: (id: string) => void; single?: boolean; hint?: string }): React.ReactElement {
  return (
    <div className="border-t border-border/50 px-4 py-3">
      <div className="mb-2 text-xs text-muted-foreground">{title}{!single && picked.length > 0 ? `（已选 ${picked.length}）` : ''}</div>
      <div className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto">
        {items.map((it) => {
          const on = picked.includes(it.id)
          return (
            <button key={it.id} type="button" onClick={() => onToggle(it.id)} aria-pressed={on}
              className={cn('inline-flex h-8 items-center rounded-full border px-3 text-xs', on ? 'border-primary bg-primary/10 text-primary' : 'border-border/60 text-foreground/70', it.dim && !on && 'opacity-50')}>{it.label}</button>
          )
        })}
      </div>
      {hint && <div className="mt-2 text-[11px] text-muted-foreground">{hint}</div>}
    </div>
  )
}

function TestPartLine({ label, p }: { label: string; p: TestPart }): React.ReactElement {
  if (p.ok) {
    const detail = label === '抓取'
      ? `可用${p.ms != null ? `，用时 ${sec(p.ms)}` : ''}${p.title ? `；标题：${p.title.slice(0, 40)}` : ''}${p.sample ? ` — ${p.sample}` : ''}`
      : `可用：${p.count ?? ''} 条结果${p.ms != null ? `，用时 ${sec(p.ms)}` : ''}${p.sample ? `；第一条：${p.sample.slice(0, 40)}` : ''}`
    return <div className="flex items-start gap-1.5 text-xs text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="mt-0.5 size-3.5 shrink-0" /><span>{label}{detail}</span></div>
  }
  return (
    <div className="space-y-1">
      <div className="flex items-start gap-1.5 text-xs text-destructive"><XCircle className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 break-words">{label}{p.reason ? `（${p.reason}）` : ''}：{p.error}</span></div>
      {p.code && REASON_TIP[p.code] && <div className="pl-5 text-[11px] text-muted-foreground">{REASON_TIP[p.code]}{p.ms != null ? ` · 用时 ${sec(p.ms)}` : ''}</div>}
    </div>
  )
}

function TestPanel({ r }: { r: TestResult | null }): React.ReactElement | null {
  if (!r) return null
  if (r.search || r.fetch) {
    return (
      <div className="mt-3 space-y-2" data-testid="pm-web-test-result">
        {r.search && <TestPartLine label="搜索" p={r.search} />}
        {r.fetch && <TestPartLine label="抓取" p={r.fetch} />}
        {r.ok && r.results && r.results.length > 0 && (
          <div className="space-y-1.5 rounded-lg bg-foreground/[0.04] p-2.5" data-testid="pm-web-preview">
            <div className="text-[11px] text-muted-foreground">解析预览</div>
            {r.results.slice(0, 3).map((x, i) => (
              <div key={i} className="min-w-0 text-xs">
                <div className="truncate font-medium">{x.title}</div>
                <div className="truncate text-[11px] text-primary/80">{x.url || '（无网址，模型回答）'}</div>
                {x.snippet && <div className="line-clamp-2 text-[11px] text-muted-foreground">{x.snippet}</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }
  if (r.ok) {
    return (
      <div className="mt-3 space-y-2" data-testid="pm-web-test-result">
        <div className="flex items-start gap-1.5 text-xs text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="mt-0.5 size-3.5 shrink-0" /><span>可用：{r.count} 条结果，用时 {sec(r.ms)}{r.sample ? `；第一条：${r.sample.slice(0, 40)}` : ''}</span></div>
        {r.results && r.results.length > 0 && (
          <div className="space-y-1.5 rounded-lg bg-foreground/[0.04] p-2.5" data-testid="pm-web-preview">
            <div className="text-[11px] text-muted-foreground">解析预览</div>
            {r.results.slice(0, 3).map((x, i) => (
              <div key={i} className="min-w-0 text-xs">
                <div className="truncate font-medium">{x.title}</div>
                <div className="truncate text-[11px] text-primary/80">{x.url || '（无网址，模型回答）'}</div>
                {x.snippet && <div className="line-clamp-2 text-[11px] text-muted-foreground">{x.snippet}</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }
  return (
    <div className="mt-3 space-y-1" data-testid="pm-web-test-result">
      <div className="flex items-start gap-1.5 text-xs text-destructive"><XCircle className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 break-words">{r.reason ? `${r.reason}：` : ''}{r.error}</span></div>
      {r.code && REASON_TIP[r.code] && <div className="pl-5 text-[11px] text-muted-foreground">{REASON_TIP[r.code]}{r.ms != null ? ` · 用时 ${sec(r.ms)}` : ''}</div>}
    </div>
  )
}
