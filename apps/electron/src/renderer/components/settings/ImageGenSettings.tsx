/**
 * ImageGenSettings —「生图模型」设置（安卓本地版）
 *
 * 仿照渠道配置：服务商预设 → 地址 / Key（可复用聊天渠道 Key）/ 模型 → 测试 → 设为默认。
 * 配置了默认生图模型后，Chat 与 Agent 中的模型可以调用 generate_image 工具画图。
 */
import * as React from 'react'
import { CheckCircle2, ImagePlus, Loader2, Plus, Star, Trash2, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../ui/button'
import { SettingsCard, SettingsInput, SettingsRow, SettingsSecretInput, SettingsSection, SettingsSelect } from './primitives'
import { androidInvoke, cleanIpcError } from '@/lib/android-invoke'

type ProviderId = 'ark' | 'dashscope' | 'siliconflow' | 'zhipu' | 'openai'
interface Preset { id: ProviderId; label: string; baseUrl: string; models: string[]; keyHint: string }
interface ChannelView { id: string; name: string; provider: ProviderId; baseUrl: string; model: string; hasKey: boolean; reuseChannelId?: string; reuseChannelName?: string; isDefault: boolean }
interface ChatChannel { id: string; name: string; provider: string; match: boolean }
interface Draft { id?: string; name: string; provider: ProviderId; baseUrl: string; model: string; apiKey: string; reuseChannelId: string; hasKey: boolean }

const NO_REUSE = '__none__'

export function ImageGenSettings(): React.ReactElement {
  const [presets, setPresets] = React.useState<Preset[]>([])
  const [channels, setChannels] = React.useState<ChannelView[] | null>(null)
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [chatChannels, setChatChannels] = React.useState<ChatChannel[]>([])
  const [busy, setBusy] = React.useState<string | null>(null)
  const [tests, setTests] = React.useState<Record<string, { ok: boolean; ms?: number; error?: string }>>({})

  React.useEffect(() => {
    void Promise.all([androidInvoke<Preset[]>('image-gen:presets'), androidInvoke<ChannelView[]>('image-gen:list')])
      .then(([p, c]) => { setPresets(p); setChannels(c) })
      .catch((e) => toast.error(cleanIpcError(e)))
  }, [])

  React.useEffect(() => {
    if (!draft) return
    androidInvoke<ChatChannel[]>('image-gen:chat-channels', draft.provider).then(setChatChannels).catch(() => setChatChannels([]))
  }, [draft?.provider]) // eslint-disable-line react-hooks/exhaustive-deps

  const startNew = (provider: ProviderId = 'dashscope'): void => {
    const p = presets.find((x) => x.id === provider)
    setDraft({ name: p?.label ?? '生图模型', provider, baseUrl: p?.baseUrl ?? '', model: p?.models[0] ?? '', apiKey: '', reuseChannelId: NO_REUSE, hasKey: false })
  }
  const edit = (c: ChannelView): void => setDraft({ id: c.id, name: c.name, provider: c.provider, baseUrl: c.baseUrl, model: c.model, apiKey: '', reuseChannelId: c.reuseChannelId ?? NO_REUSE, hasKey: c.hasKey })

  const changeProvider = (provider: ProviderId): void => {
    const p = presets.find((x) => x.id === provider)
    setDraft((d) => d && ({ ...d, provider, name: d.id ? d.name : (p?.label ?? d.name), baseUrl: p?.baseUrl ?? d.baseUrl, model: p?.models[0] ?? d.model, reuseChannelId: NO_REUSE }))
  }

  const save = async (): Promise<void> => {
    if (!draft) return
    setBusy('save')
    try {
      const next = await androidInvoke<ChannelView[]>('image-gen:save', {
        id: draft.id, name: draft.name, provider: draft.provider, baseUrl: draft.baseUrl, model: draft.model,
        apiKey: draft.apiKey.trim() ? draft.apiKey : undefined,
        reuseChannelId: draft.reuseChannelId === NO_REUSE ? null : draft.reuseChannelId,
      })
      setChannels(next)
      setDraft(null)
      toast.success('已保存生图模型')
    } catch (e) {
      toast.error(cleanIpcError(e))
    } finally {
      setBusy(null)
    }
  }

  const run = async (kind: 'test' | 'delete' | 'default', id: string): Promise<void> => {
    setBusy(`${kind}:${id}`)
    try {
      if (kind === 'test') {
        const r = await androidInvoke<{ ok: boolean; ms?: number; error?: string }>('image-gen:test', id)
        setTests((t) => ({ ...t, [id]: r }))
      } else {
        setChannels(await androidInvoke<ChannelView[]>(kind === 'delete' ? 'image-gen:delete' : 'image-gen:set-default', id))
      }
    } catch (e) {
      toast.error(cleanIpcError(e))
    } finally {
      setBusy(null)
    }
  }

  if (!channels) return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />正在读取…</div>
  const preset = draft ? presets.find((p) => p.id === draft.provider) : undefined

  return (
    <div className="space-y-8" data-testid="pm-image-settings">
      <SettingsSection title="生图模型" description="配置后，Chat 和 Agent 里的模型可以调用「生成图片」工具画图；只把图片描述发给生图服务，不发聊天记录。生成的图片可在大图里保存到相册。"
        action={!draft ? <Button size="sm" onClick={() => startNew()} data-testid="pm-image-add"><Plus className="mr-1 size-3.5" />添加</Button> : undefined}>
        {channels.length === 0 && !draft && (
          <SettingsCard>
            <SettingsRow label="还没有生图模型" icon={<ImagePlus className="size-4 text-violet-500" />} description="推荐阿里百炼（可复用通义千问渠道的 Key）或火山方舟 Seedream。" />
          </SettingsCard>
        )}
        {channels.length > 0 && (
          <SettingsCard>
            {channels.map((c) => {
              const t = tests[c.id]
              return (
                <div key={c.id} className="border-b border-border/50 px-4 py-3 last:border-b-0">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-sm font-medium">{c.name}{c.isDefault && <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">默认</span>}</div>
                      <div className="mt-0.5 break-all text-xs text-muted-foreground">{c.model} · {c.reuseChannelName ? `复用「${c.reuseChannelName}」的 Key` : c.hasKey ? '独立 Key' : '缺少 Key'}</div>
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void run('test', c.id)}>{busy === `test:${c.id}` ? <><Loader2 className="mr-1 size-3.5 animate-spin" />生成中…</> : '测试'}</Button>
                    {!c.isDefault && <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void run('default', c.id)}><Star className="mr-1 size-3.5" />设为默认</Button>}
                    <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => edit(c)}>编辑</Button>
                    <Button size="sm" variant="ghost" className="text-destructive" disabled={busy !== null} onClick={() => void run('delete', c.id)}><Trash2 className="size-3.5" /></Button>
                  </div>
                  {t && (t.ok
                    ? <div className="mt-2 flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="size-3.5" />可用，生成一张测试图用时 {Math.round((t.ms ?? 0) / 100) / 10} 秒</div>
                    : <div className="mt-2 flex items-start gap-1.5 text-xs text-destructive"><XCircle className="mt-0.5 size-3.5 shrink-0" /><span className="break-all">{t.error}</span></div>)}
                </div>
              )
            })}
          </SettingsCard>
        )}
      </SettingsSection>

      {draft && (
        <SettingsSection title={draft.id ? '编辑生图模型' : '添加生图模型'}>
          <SettingsCard>
            <SettingsSelect label="服务商" value={draft.provider} options={presets.map((p) => ({ value: p.id, label: p.label }))} onValueChange={(v) => changeProvider(v as ProviderId)} />
            <SettingsInput label="名称" value={draft.name} onChange={(v) => setDraft({ ...draft, name: v })} />
            <SettingsInput label="API 地址" value={draft.baseUrl} onChange={(v) => setDraft({ ...draft, baseUrl: v })} placeholder={preset?.baseUrl} />
            <SettingsSelect label="模型" value={preset?.models.includes(draft.model) ? draft.model : '__custom__'}
              options={[...(preset?.models ?? []).map((m) => ({ value: m, label: m })), { value: '__custom__', label: '自定义…' }]}
              onValueChange={(v) => setDraft({ ...draft, model: v === '__custom__' ? '' : v })} />
            {!preset?.models.includes(draft.model) && <SettingsInput label="自定义模型 ID" value={draft.model} onChange={(v) => setDraft({ ...draft, model: v })} placeholder="例如 doubao-seedream-4-0-250828" />}
            <SettingsSelect label="复用聊天渠道的 Key" value={draft.reuseChannelId}
              options={[{ value: NO_REUSE, label: '不复用，单独填写' }, ...chatChannels.map((c) => ({ value: c.id, label: `${c.name}${c.match ? '（同服务商）' : ''}` }))]}
              onValueChange={(v) => setDraft({ ...draft, reuseChannelId: v })}
              description="同一家服务商的 Key 通常同时能用于聊天和生图。" />
            {draft.reuseChannelId === NO_REUSE && (
              <SettingsSecretInput label={`API Key${draft.hasKey ? '（已保存）' : ''}`} description={preset?.keyHint} value={draft.apiKey}
                placeholder={draft.hasKey ? '已保存，输入新 Key 可替换' : '粘贴 API Key'} onChange={(v) => setDraft({ ...draft, apiKey: v })} />
            )}
            <div className="flex gap-2 px-4 py-3">
              <Button size="sm" disabled={busy !== null} onClick={() => void save()} data-testid="pm-image-save">{busy === 'save' ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : null}保存</Button>
              <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>取消</Button>
            </div>
          </SettingsCard>
        </SettingsSection>
      )}
    </div>
  )
}
