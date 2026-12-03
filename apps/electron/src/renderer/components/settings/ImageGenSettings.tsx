/**
 * ImageGenSettings —「生图模型」设置（安卓本地版）
 *
 * 仿照 ChannelForm：服务商（预设 + 自定义 OpenAI 兼容）→ 地址 / Key（可复用聊天渠道 Key）→
 * 「拉取模型」→ 模型列表（逐个启用开关、手动添加、删除、设为默认）→ 「测试连接」。
 * 已保存的配置修改后自动保存；新配置点「添加」保存。每个配置有自己的启用开关，默认模型可精确到某个模型。
 * 只有「配置已启用 + 模型已启用」的模型才会被 Chat / Agent 的 generate_image 工具使用。
 */
import * as React from 'react'
import { ArrowLeft, CheckCircle2, ChevronRight, Download, ImagePlus, Loader2, Plus, Search, Star, Trash2, X, XCircle, Zap } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Switch } from '../ui/switch'
import { cn } from '@/lib/utils'
import { SettingsCard, SettingsInput, SettingsSecretInput, SettingsSection, SettingsSelect, SettingsToggle } from './primitives'
import { androidInvoke, cleanIpcError } from '@/lib/android-invoke'
import { isImageModelId, mergeFetchedModels, sortImageFirst, type ImageModelStored, type ImageProviderId } from '../../../main/lib/image-gen/config-core'

interface Preset { id: ImageProviderId; label: string; baseUrl: string; models: string[]; keyHint: string }
interface ModelView extends ImageModelStored { isImage: boolean }
interface ChannelView { id: string; name: string; provider: ImageProviderId; baseUrl: string; hasKey: boolean; reuseChannelId?: string; reuseChannelName?: string; enabled: boolean; models: ModelView[] }
interface SettingsView { channels: ChannelView[]; defaultModel?: { channelId: string; modelId: string }; effectiveDefault: { channelId: string; modelId: string; label: string } | null }
interface ChatChannel { id: string; name: string; provider: string; match: boolean }
interface FetchResult { success: boolean; fallback: boolean; message: string; models: Array<{ id: string; name: string; isImage: boolean }> }
interface TestResult { ok: boolean; ms?: number; bytes?: number; error?: string }
interface Draft {
  id?: string
  name: string
  provider: ImageProviderId
  baseUrl: string
  apiKey: string
  hasKey: boolean
  reuseChannelId: string
  enabled: boolean
  models: ImageModelStored[]
}

const NO_REUSE = '__none__'
const AUTOSAVE_MS = 800

const presetModels = (p: Preset | undefined): ImageModelStored[] => (p?.models ?? []).map((id, i) => ({ id, name: id, enabled: i === 0, source: 'preset' as const }))
const sec = (ms?: number): string => { const n = Math.max(0, ms ?? 0); return n < 1000 ? `${Math.round(n)} 毫秒` : `${Math.round(n / 100) / 10} 秒` }

export function ImageGenSettings(): React.ReactElement {
  const [presets, setPresets] = React.useState<Preset[]>([])
  const [settings, setSettings] = React.useState<SettingsView | null>(null)
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [chatChannels, setChatChannels] = React.useState<ChatChannel[]>([])
  const [busy, setBusy] = React.useState<'save' | 'fetch' | 'test' | 'delete' | null>(null)
  const [fetchResult, setFetchResult] = React.useState<FetchResult | null>(null)
  const [testModel, setTestModel] = React.useState('')
  const [testResult, setTestResult] = React.useState<TestResult | null>(null)
  const [newModelId, setNewModelId] = React.useState('')
  const [filter, setFilter] = React.useState('')
  const [saveState, setSaveState] = React.useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [confirmDelete, setConfirmDelete] = React.useState(false)
  const dirty = React.useRef(false)
  const [pending, setPending] = React.useState(false)
  const saveSeq = React.useRef(0)

  React.useEffect(() => {
    void Promise.all([androidInvoke<Preset[]>('image-gen:presets'), androidInvoke<SettingsView>('image-gen:list')])
      .then(([p, s]) => { setPresets(p); setSettings(s) })
      .catch((e) => toast.error(cleanIpcError(e)))
  }, [])

  React.useEffect(() => {
    if (!draft) return
    androidInvoke<ChatChannel[]>('image-gen:chat-channels', draft.provider).then(setChatChannels).catch(() => setChatChannels([]))
  }, [draft?.provider]) // eslint-disable-line react-hooks/exhaustive-deps

  const preset = draft ? presets.find((p) => p.id === draft.provider) : undefined
  const update = (patch: Partial<Draft>): void => { dirty.current = true; setPending(true); setSaveState('idle'); setDraft((d) => d && ({ ...d, ...patch })) }

  const toInput = (d: Draft): Record<string, unknown> => ({
    id: d.id, name: d.name, provider: d.provider, baseUrl: d.baseUrl, enabled: d.enabled, models: d.models,
    // 复用聊天渠道的 Key 时清掉独立 Key；填写了新 Key 就取消复用；都没动则不改
    apiKey: d.reuseChannelId !== NO_REUSE ? '' : d.apiKey.trim() ? d.apiKey : undefined,
    reuseChannelId: d.reuseChannelId === NO_REUSE ? null : d.reuseChannelId,
  })

  const persist = React.useCallback(async (d: Draft, quiet: boolean): Promise<SettingsView | null> => {
    const seq = ++saveSeq.current
    setSaveState('saving')
    try {
      const next = await androidInvoke<SettingsView>('image-gen:save', toInput(d))
      if (seq === saveSeq.current) { setSettings(next); setSaveState('saved'); dirty.current = false; setPending(false) }
      if (!quiet) toast.success('已保存生图配置')
      return next
    } catch (e) {
      if (seq === saveSeq.current) setSaveState('error')
      toast.error(cleanIpcError(e), { id: 'image-save-error' })
      return null
    }
  }, [])

  // 自动保存（仅已有配置；与 ChannelForm 一致，防抖后写盘）
  React.useEffect(() => {
    if (!draft?.id || !dirty.current) return
    if (!draft.name.trim() || !draft.baseUrl.trim() || (draft.reuseChannelId === NO_REUSE && !draft.hasKey && !draft.apiKey.trim())) return
    const t = setTimeout(() => {
      void persist(draft, true).then((next) => {
        if (next && draft.apiKey.trim()) setDraft((cur) => cur && ({ ...cur, apiKey: '', hasKey: true }))
      })
    }, AUTOSAVE_MS)
    return () => clearTimeout(t)
  }, [draft, persist])

  const openEdit = (c: ChannelView): void => {
    dirty.current = false; setPending(false)
    setDraft({ id: c.id, name: c.name, provider: c.provider, baseUrl: c.baseUrl, apiKey: '', hasKey: c.hasKey, reuseChannelId: c.reuseChannelId ?? NO_REUSE, enabled: c.enabled, models: c.models.map(({ isImage: _i, ...m }) => m) })
    setFetchResult(null); setTestResult(null); setNewModelId(''); setFilter(''); setSaveState('idle'); setConfirmDelete(false)
    setTestModel(c.models.find((m) => m.enabled)?.id ?? c.models[0]?.id ?? '')
  }
  const startNew = (provider: ImageProviderId = 'dashscope'): void => {
    const p = presets.find((x) => x.id === provider)
    dirty.current = false; setPending(false)
    const models = presetModels(p)
    setDraft({ name: p?.label ?? '生图模型', provider, baseUrl: p?.baseUrl ?? '', apiKey: '', hasKey: false, reuseChannelId: NO_REUSE, enabled: true, models })
    setFetchResult(null); setTestResult(null); setNewModelId(''); setFilter(''); setSaveState('idle'); setConfirmDelete(false)
    setTestModel(models[0]?.id ?? '')
  }
  const back = (): void => { setDraft(null); dirty.current = false; setPending(false) }

  const changeProvider = (provider: ImageProviderId): void => {
    const p = presets.find((x) => x.id === provider)
    setFetchResult(null); setTestResult(null)
    if (!draft?.id) {
      const models = presetModels(p)
      dirty.current = true; setPending(true)
      setDraft((d) => d && ({ ...d, provider, name: p?.label ?? d.name, baseUrl: p?.baseUrl ?? '', models, reuseChannelId: NO_REUSE }))
      setTestModel(models[0]?.id ?? '')
    } else {
      update({ provider, baseUrl: p?.baseUrl || draft.baseUrl, reuseChannelId: NO_REUSE })
    }
  }

  const connection = (d: Draft): Record<string, unknown> => ({
    channelId: d.id, provider: d.provider, baseUrl: d.baseUrl,
    apiKey: d.apiKey.trim() || undefined,
    reuseChannelId: d.reuseChannelId === NO_REUSE ? (d.apiKey.trim() ? null : undefined) : d.reuseChannelId,
  })
  const hasKey = !!draft && (draft.reuseChannelId !== NO_REUSE || draft.hasKey || !!draft.apiKey.trim())

  const fetchModels = async (): Promise<void> => {
    if (!draft) return
    setBusy('fetch'); setFetchResult(null)
    try {
      const r = await androidInvoke<FetchResult>('image-gen:fetch-models', connection(draft))
      setFetchResult(r)
      // 失败且没有可用列表时保留现有模型（与 ChannelForm 一致，避免自动保存把列表清空）
      if (r.models.length > 0) {
        const merged = mergeFetchedModels(draft.models, r.models)
        update({ models: merged })
        if (!merged.some((m) => m.id === testModel)) setTestModel(merged.find((m) => m.enabled)?.id ?? merged[0]?.id ?? '')
      }
    } catch (e) {
      setFetchResult({ success: false, fallback: false, message: cleanIpcError(e), models: [] })
    } finally { setBusy(null) }
  }

  const runTest = async (): Promise<void> => {
    if (!draft) return
    setBusy('test'); setTestResult(null)
    try { setTestResult(await androidInvoke<TestResult>('image-gen:test', { ...connection(draft), modelId: testModel })) }
    catch (e) { setTestResult({ ok: false, error: cleanIpcError(e) }) }
    finally { setBusy(null) }
  }

  const saveNew = async (): Promise<void> => {
    if (!draft) return
    setBusy('save')
    const next = await persist(draft, false)
    setBusy(null)
    if (next) {
      // 新增的那个配置：名称 + 地址相同、id 最新
      const created = [...next.channels].reverse().find((c) => c.name === draft.name.trim() && c.baseUrl === draft.baseUrl.trim()) ?? next.channels[next.channels.length - 1]
      if (created) openEdit(created)
    }
  }

  const remove = async (): Promise<void> => {
    if (!draft?.id) return
    if (!confirmDelete) { setConfirmDelete(true); return }
    setBusy('delete')
    try { setSettings(await androidInvoke<SettingsView>('image-gen:delete', draft.id)); toast.success('已删除'); back() }
    catch (e) { toast.error(cleanIpcError(e)) }
    finally { setBusy(null) }
  }

  const toggleChannel = async (c: ChannelView, enabled: boolean): Promise<void> => {
    try {
      setSettings(await androidInvoke<SettingsView>('image-gen:save', {
        id: c.id, name: c.name, provider: c.provider, baseUrl: c.baseUrl, enabled,
        models: c.models.map(({ isImage: _i, ...m }) => m),
      }))
    } catch (e) { toast.error(cleanIpcError(e)) }
  }

  const pickDefault = async (value: string): Promise<void> => {
    const [channelId, ...rest] = value.split('\u0000')
    try { setSettings(await androidInvoke<SettingsView>('image-gen:set-default', channelId, rest.join('\u0000'))) }
    catch (e) { toast.error(cleanIpcError(e)) }
  }

  const addModel = (): void => {
    const id = newModelId.trim()
    if (!draft || !id) return
    if (draft.models.some((m) => m.id === id)) { toast.info('这个模型已经在列表里了'); return }
    update({ models: [{ id, name: id, enabled: true, source: 'manual' }, ...draft.models] })
    setNewModelId('')
    if (!testModel) setTestModel(id)
  }
  const toggleModel = (id: string): void => { if (draft) update({ models: draft.models.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m)) }) }
  const removeModel = (id: string): void => {
    if (!draft) return
    const models = draft.models.filter((m) => m.id !== id)
    update({ models })
    if (testModel === id) setTestModel(models.find((m) => m.enabled)?.id ?? models[0]?.id ?? '')
  }

  if (!settings) return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />正在读取…</div>

  // ===== 列表页 =====
  if (!draft) {
    const options = settings.channels.filter((c) => c.enabled).flatMap((c) => c.models.filter((m) => m.enabled).map((m) => ({ value: `${c.id}\u0000${m.id}`, label: `${m.id} · ${c.name}` })))
    const eff = settings.effectiveDefault
    return (
      <div className="space-y-8" data-testid="pm-image-settings">
        <SettingsSection title="生图模型" description="配置后，Chat 和 Agent 里的模型可以调用「生成图片」工具画图；只把图片描述发给生图服务，不发聊天记录。你也可以对模型说「用某某模型画」。"
          action={<Button size="sm" onClick={() => startNew()} data-testid="pm-image-add"><Plus className="mr-1 size-3.5" />添加</Button>}>
          {settings.channels.length === 0 ? (
            <SettingsCard divided={false}>
              <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-sm text-muted-foreground">
                <ImagePlus className="size-6 text-violet-500" />
                <div>还没有生图配置</div>
                <div className="text-xs">推荐阿里百炼（可复用通义千问渠道的 Key）或火山方舟 Seedream；也可添加任意 OpenAI 兼容服务。</div>
              </div>
            </SettingsCard>
          ) : (
            <SettingsCard divided={false}>
              <div className="divide-y divide-border/50">
                {settings.channels.map((c) => {
                  const on = c.models.filter((m) => m.enabled).length
                  return (
                    <div key={c.id} className="flex items-center gap-3 px-4 py-3" data-testid="pm-image-row">
                      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => openEdit(c)}>
                        <div className="min-w-0 flex-1">
                          <div className={cn('truncate text-sm font-medium', !c.enabled && 'text-muted-foreground')}>{c.name}</div>
                          <div className="mt-0.5 truncate text-xs text-muted-foreground">
                            {c.models.length === 0 ? '还没有模型' : `${c.models.length} 个模型，已启用 ${on} 个`}
                            {' · '}{c.reuseChannelName ? `复用「${c.reuseChannelName}」` : c.hasKey ? '独立 Key' : '缺少 Key'}
                          </div>
                        </div>
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                      </button>
                      <Switch checked={c.enabled} onCheckedChange={(v) => void toggleChannel(c, v)} aria-label={`启用 ${c.name}`} />
                    </div>
                  )
                })}
              </div>
            </SettingsCard>
          )}
        </SettingsSection>

        {settings.channels.length > 0 && (
          <SettingsSection title="默认生图模型" description="Chat / Agent 不指定模型时使用；关闭的配置或模型不会被使用。">
            <SettingsCard>
              {options.length === 0 ? (
                <div className="px-4 py-4 text-sm text-muted-foreground" data-testid="pm-image-none-enabled">没有已启用的生图模型：打开一个配置，并启用其中至少一个模型。</div>
              ) : (
                <SettingsSelect label="默认模型" value={eff ? `${eff.channelId}\u0000${eff.modelId}` : ''} options={options} placeholder="选择默认模型" onValueChange={(v) => void pickDefault(v)} />
              )}
            </SettingsCard>
          </SettingsSection>
        )}
      </div>
    )
  }

  // ===== 编辑页 =====
  const keyword = filter.trim().toLowerCase()
  const sorted = sortImageFirst(draft.models.map((m) => ({ ...m, isImage: isImageModelId(m.id) })))
  const shown = keyword ? sorted.filter((m) => m.id.toLowerCase().includes(keyword) || m.name.toLowerCase().includes(keyword)) : sorted
  const enabledCount = draft.models.filter((m) => m.enabled).length
  const effective = settings.effectiveDefault
  const canAdd = !!draft.name.trim() && !!draft.baseUrl.trim() && hasKey

  return (
    <div className="space-y-8" data-testid="pm-image-settings">
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" className="-ml-2 h-8 px-2" onClick={back} data-testid="pm-image-back"><ArrowLeft className="mr-1 size-4" />返回</Button>
        <div className="min-w-0 flex-1 truncate text-sm font-medium">{draft.id ? '编辑生图配置' : '添加生图配置'}</div>
        {draft.id && (
          <span className="shrink-0 text-xs text-muted-foreground" data-testid="pm-image-savestate">
            {saveState === 'saving' ? '保存中…' : saveState === 'saved' ? '已自动保存' : saveState === 'error' ? '保存失败' : ''}
          </span>
        )}
      </div>

      <SettingsSection title="连接">
        <SettingsCard>
          <SettingsSelect label="服务商" value={draft.provider} options={presets.map((p) => ({ value: p.id, label: p.label }))} onValueChange={(v) => changeProvider(v as ImageProviderId)} />
          <SettingsInput label="名称" value={draft.name} onChange={(v) => update({ name: v })} placeholder="例如 我的生图服务" />
          <SettingsInput label="API 地址" value={draft.baseUrl} onChange={(v) => update({ baseUrl: v.trim() })} placeholder={preset?.baseUrl || 'https://api.example.com/v1'}
            description={draft.provider === 'custom' ? '填到 /v1 为止，会请求 {地址}/images/generations 和 {地址}/models' : undefined} />
          <SettingsSelect label="复用聊天渠道的 Key" value={draft.reuseChannelId}
            options={[{ value: NO_REUSE, label: '不复用，单独填写' }, ...chatChannels.map((c) => ({ value: c.id, label: `${c.name}${c.match ? '（同服务商）' : ''}` }))]}
            onValueChange={(v) => update({ reuseChannelId: v })} description="同一家服务商的 Key 通常同时能用于聊天和生图。" />
          {draft.reuseChannelId === NO_REUSE && (
            <SettingsSecretInput label={`API Key${draft.hasKey ? '（已保存）' : ''}`} description={preset?.keyHint} value={draft.apiKey}
              placeholder={draft.hasKey ? '已保存，输入新 Key 可替换' : '粘贴 API Key'} onChange={(v) => update({ apiKey: v })} />
          )}
          <SettingsToggle label="启用此配置" description="关闭后，这个配置下的所有模型都不会被使用" checked={draft.enabled} onCheckedChange={(v) => update({ enabled: v })} />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="模型" description={draft.models.length > 0 ? `${draft.models.length} 个模型，已启用 ${enabledCount} 个；生图模型排在前面` : '从供应商拉取，或在下方手动添加模型 ID'}
        action={
          <Button variant="outline" size="sm" type="button" className="h-7 text-xs" onClick={() => void fetchModels()} disabled={busy === 'fetch' || !hasKey || !draft.baseUrl.trim()} data-testid="pm-image-fetch">
            {busy === 'fetch' ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}<span className="ml-1">拉取模型</span>
          </Button>
        }>
        {fetchResult && (
          <div className={cn('flex items-start gap-1.5 px-1 text-xs', fetchResult.success && !fetchResult.fallback ? 'text-emerald-600' : fetchResult.fallback ? 'text-amber-600' : 'text-destructive')} data-testid="pm-image-fetch-result">
            {fetchResult.success && !fetchResult.fallback ? <CheckCircle2 size={12} className="mt-0.5 shrink-0" /> : <XCircle size={12} className="mt-0.5 shrink-0" />}
            <span className="min-w-0 break-words">{fetchResult.message}</span>
          </div>
        )}
        <SettingsCard divided={false}>
          {draft.models.length > 8 && (
            <div className="px-4 pb-1 pt-3">
              <div className="relative">
                <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="搜索模型…" className="h-8 pl-8 text-sm" />
              </div>
            </div>
          )}
          <div className={cn('divide-y divide-border/50', shown.length > 8 && 'max-h-[360px] overflow-y-auto')} data-testid="pm-image-models">
            {draft.models.length === 0 && <div className="px-4 py-8 text-center text-sm text-muted-foreground">还没有模型，点「拉取模型」或手动添加</div>}
            {draft.models.length > 0 && shown.length === 0 && <div className="px-4 py-6 text-center text-sm text-muted-foreground">未找到匹配的模型</div>}
            {shown.map((m) => {
              const isDefault = !!draft.id && effective?.channelId === draft.id && effective.modelId === m.id
              const canDefault = !!draft.id && draft.enabled && m.enabled && !pending
              return (
                <div key={m.id} className="flex items-center gap-2 px-4 py-2.5" data-testid="pm-image-model-row">
                  <div className="min-w-0 flex-1">
                    <div className={cn('break-all text-sm', !m.enabled && 'text-muted-foreground')}>
                      {m.name}{m.name !== m.id && <span className="ml-1 text-muted-foreground">({m.id})</span>}
                      {m.isImage && <span className="ml-1.5 whitespace-nowrap rounded bg-violet-500/10 px-1.5 py-0.5 align-middle text-[10px] text-violet-600 dark:text-violet-300">生图</span>}
                      {isDefault && <span className="ml-1.5 whitespace-nowrap rounded bg-primary/10 px-1.5 py-0.5 align-middle text-[10px] text-primary">默认</span>}
                    </div>
                  </div>
                  {canDefault && !isDefault && (
                    <button type="button" className="shrink-0 p-1 text-muted-foreground" title="设为默认模型" aria-label={`把 ${m.id} 设为默认`} onClick={() => void androidInvoke<SettingsView>('image-gen:set-default', draft.id, m.id).then(setSettings).catch((e) => toast.error(cleanIpcError(e)))}>
                      <Star className="size-4" />
                    </button>
                  )}
                  <Switch checked={m.enabled} onCheckedChange={() => toggleModel(m.id)} aria-label={`启用 ${m.id}`} />
                  <button type="button" className="shrink-0 p-1 text-muted-foreground hover:text-destructive" title="删除" aria-label={`删除 ${m.id}`} onClick={() => removeModel(m.id)}><X size={14} /></button>
                </div>
              )
            })}
          </div>
          <div className="flex items-center gap-2 border-t border-border/50 px-4 py-2.5">
            <Input value={newModelId} onChange={(e) => setNewModelId(e.target.value)} placeholder="手动添加模型 ID" className="h-8 min-w-0 flex-1 text-sm"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addModel() } }} data-testid="pm-image-newmodel" />
            <Button variant="ghost" size="icon" type="button" onClick={addModel} disabled={!newModelId.trim()} className="h-8 w-8 shrink-0" aria-label="添加模型"><Plus size={18} /></Button>
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="测试连接" description="选一个模型，生成一张测试图（会消耗一次生图额度）">
        <SettingsCard>
          <SettingsSelect label="测试模型" value={testModel} placeholder="先添加模型" disabled={draft.models.length === 0}
            options={sorted.map((m) => ({ value: m.id, label: m.id }))} onValueChange={setTestModel} />
          <div className="flex flex-col gap-2 px-4 py-3">
            <Button size="sm" variant="outline" className="w-fit" disabled={busy === 'test' || !testModel || !hasKey || !draft.baseUrl.trim()} onClick={() => void runTest()} data-testid="pm-image-test">
              {busy === 'test' ? <><Loader2 className="mr-1 size-3.5 animate-spin" />生成中…</> : <><Zap className="mr-1 size-3.5" />测试连接</>}
            </Button>
            {testResult && (testResult.ok
              ? <div className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400" data-testid="pm-image-test-result"><CheckCircle2 className="size-3.5 shrink-0" />可用，生成一张测试图用时 {sec(testResult.ms)}</div>
              : <div className="flex items-start gap-1.5 text-xs text-destructive" data-testid="pm-image-test-result"><XCircle className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 break-all">{testResult.error}</span></div>)}
          </div>
        </SettingsCard>
      </SettingsSection>

      <div className="flex flex-wrap items-center gap-2">
        {!draft.id && (
          <Button size="sm" disabled={busy !== null || !canAdd} onClick={() => void saveNew()} data-testid="pm-image-save">
            {busy === 'save' ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : null}添加
          </Button>
        )}
        {!draft.id && !canAdd && <span className="text-xs text-muted-foreground">填写名称、地址和 Key 后可添加</span>}
        {draft.id && (
          <Button size="sm" variant="ghost" className="text-destructive" disabled={busy !== null} onClick={() => void remove()} data-testid="pm-image-delete">
            <Trash2 className="mr-1 size-3.5" />{confirmDelete ? '再点一次确认删除' : '删除此配置'}
          </Button>
        )}
      </div>
    </div>
  )
}
