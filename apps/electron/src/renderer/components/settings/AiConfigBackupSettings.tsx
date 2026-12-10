/**
 * 设置 → 配置备份：导出 / 导入全部 AI 配置
 *
 * 桌面版、安卓版、网页版共用：经 window.__promaTransport 调用主进程 / 内核的 ai-config:* IPC。
 * - 导出：默认用密码加密 API Key（AES-256-GCM），也可以选择「不导出 API Key」；
 * - 导入：先预览要导入的渠道与设置，再选「合并」或「全部替换」；导入前自动备份现有配置。
 */
import * as React from 'react'
import { useAtom } from 'jotai'
import { toast } from 'sonner'
import { AlertTriangle, CheckCircle2, FileDown, FileUp, KeyRound, Loader2, RotateCw, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { androidInvoke, cleanIpcError } from '@/lib/android-invoke'
import { selectedModelAtom } from '@/atoms/chat-atoms'
import { SettingsCard, SettingsRow, SettingsSecretInput, SettingsSection, SettingsSegmentedControl } from './primitives'

interface ExportSummary { sections: Array<{ file: string; label: string }>; channels: number; keys: number }
interface ExportResult { canceled: boolean; filePath?: string; fileName?: string; keyCount?: number; failedKeys?: string[] }
interface ChannelPreview { name: string; provider: string; baseUrl: string; models: number; enabled: boolean; hasKey: boolean; action: 'new' | 'overwrite' }
interface BackupPreview {
  appVersion: string; platform: string; createdAt: string; keysMode: 'encrypted' | 'omitted'; keyCount: number; needsPassword: boolean
  sections: Array<{ file: string; label: string; detail?: string }>; channels: ChannelPreview[]
}
interface ImportPickResult { canceled: boolean; token?: string; fileName?: string; preview?: BackupPreview }
interface ImportApplyResult { files: string[]; backups: string[]; channels: number; keysImported: number; keysKept: number; failedKeys: string[]; selectedModel?: unknown }

const PLATFORM_LABELS: Record<string, string> = { windows: 'Windows', macos: 'macOS', linux: 'Linux', android: '安卓', server: '自托管服务器' }
const MIN_PASSWORD = 6

function formatTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false })
}

function ErrorNote({ message, testId }: { message: string; testId?: string }): React.ReactElement {
  return (
    <div role="alert" data-testid={testId} className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      <AlertTriangle size={15} className="mt-0.5 shrink-0" />
      <span className="leading-relaxed">{message}</span>
    </div>
  )
}

function FailedKeys({ keys, title }: { keys: string[]; title: string }): React.ReactElement | null {
  if (keys.length === 0) return null
  return (
    <div className="rounded-md border border-amber-300/60 bg-amber-50/60 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
      <div className="flex items-center gap-2 font-medium"><AlertTriangle size={14} />{title}</div>
      <ul className="mt-2 max-h-28 overflow-auto break-all font-mono text-[11px] leading-relaxed opacity-80">
        {keys.map((k) => <li key={k}>{k}</li>)}
      </ul>
    </div>
  )
}

// ───────────────────────────── 导出 ─────────────────────────────

function ExportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }): React.ReactElement {
  const [selectedModel] = useAtom(selectedModelAtom)
  const [summary, setSummary] = React.useState<ExportSummary | null>(null)
  const [skipKeys, setSkipKeys] = React.useState(false)
  const [password, setPassword] = React.useState('')
  const [confirm, setConfirm] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [result, setResult] = React.useState<ExportResult | null>(null)

  React.useEffect(() => {
    if (!open) return
    setSkipKeys(false); setPassword(''); setConfirm(''); setError(null); setResult(null); setSummary(null)
    androidInvoke<ExportSummary>('ai-config:export-summary').then(setSummary).catch((e) => setError(cleanIpcError(e)))
  }, [open])

  const mismatch = !skipKeys && confirm.length > 0 && password !== confirm
  const tooShort = !skipKeys && password.length > 0 && password.length < MIN_PASSWORD
  const canExport = !busy && (skipKeys || (password.length >= MIN_PASSWORD && password === confirm))

  const run = async (): Promise<void> => {
    setError(null)
    if (!skipKeys && password.length < MIN_PASSWORD) { setError(`请设置至少 ${MIN_PASSWORD} 位的密码，用来加密 API Key`); return }
    if (!skipKeys && password !== confirm) { setError('两次输入的密码不一致'); return }
    setBusy(true)
    try {
      const r = await androidInvoke<ExportResult>('ai-config:export', { includeKeys: !skipKeys, password: skipKeys ? undefined : password, selectedModel: selectedModel ?? undefined })
      if (r.canceled) { toast.message('已取消导出'); return }
      setResult(r)
      toast.success('AI 配置已导出')
    } catch (e) {
      setError(cleanIpcError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
      <DialogContent className="max-h-[90vh] w-[calc(100vw-1.5rem)] overflow-y-auto overflow-x-hidden sm:max-w-[520px]" data-testid="ham-backup-export-dialog">
        <DialogHeader>
          <DialogTitle>{result ? '导出完成' : '导出全部 AI 配置'}</DialogTitle>
          <DialogDescription>
            {result ? '备份文件已保存。请妥善保管，换设备时在「配置备份 → 导入配置」里选择它即可。' : '把模型渠道、默认模型、联网搜索、生图、子代理与科研设置导出为一个 .json 文件。不包含聊天记录。'}
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="min-w-0 space-y-3 text-sm" data-testid="ham-backup-export-result">
            <div className="flex items-start gap-2 text-foreground">
              <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-500" />
              <div className="min-w-0">
                <div className="break-all font-medium">{result.fileName}</div>
                <div className="break-all text-xs text-muted-foreground">{result.filePath}</div>
              </div>
            </div>
            <p className="text-muted-foreground">{(result.keyCount ?? 0) > 0 ? `${result.keyCount} 个 API Key 已用你设置的密码加密保存。` : '文件里没有 API Key。'}</p>
            <FailedKeys keys={result.failedKeys ?? []} title={`有 ${result.failedKeys?.length ?? 0} 个 Key 在本机无法读取，未导出`} />
          </div>
        ) : (
          <div className="min-w-0 space-y-4">
            <div className="rounded-lg border bg-muted/30 p-3 text-sm">
              {!summary ? (
                <span className="flex items-center gap-2 text-muted-foreground"><Loader2 size={14} className="animate-spin" />正在统计…</span>
              ) : (
                <>
                  <div className="mb-2 text-foreground">将导出 {summary.channels} 个模型渠道{summary.keys > 0 ? `、${summary.keys} 个 API Key` : ''}：</div>
                  <ul className="grid grid-cols-1 gap-1.5 text-muted-foreground sm:grid-cols-2" data-testid="ham-backup-export-sections">
                    {summary.sections.map((s) => (
                      <li key={s.file} className="flex items-center gap-2"><CheckCircle2 size={14} className="shrink-0 text-emerald-500" /><span>{s.label}</span></li>
                    ))}
                  </ul>
                </>
              )}
            </div>
            <label className="flex cursor-pointer items-start gap-2.5 text-sm">
              <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-primary" checked={skipKeys} onChange={(e) => setSkipKeys(e.target.checked)} data-testid="ham-backup-skip-keys" />
              <span>
                <span className="font-medium text-foreground">不导出 API Key</span>
                <span className="block text-xs text-muted-foreground">只导出地址、模型和设置；导入后需要重新填写 Key，不需要密码。</span>
              </span>
            </label>
            {!skipKeys && (
              <div className="space-y-3" data-testid="ham-backup-password-fields">
                <SettingsSecretInput label="设置密码" description={`至少 ${MIN_PASSWORD} 位。导入时需要输入这个密码，忘记后无法找回 Key。`} value={password} onChange={setPassword} placeholder="用于加密 API Key" required />
                <SettingsSecretInput label="再次输入密码" value={confirm} onChange={setConfirm} placeholder="确认密码" required />
                {(mismatch || tooShort) && <p className="text-xs text-destructive">{mismatch ? '两次输入的密码不一致' : `密码至少 ${MIN_PASSWORD} 位`}</p>}
                <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><ShieldCheck size={13} className="mt-0.5 shrink-0" />API Key 用 AES-256-GCM 加密后写入文件，文件里不会出现明文 Key。</p>
              </div>
            )}
            {error && <ErrorNote message={error} testId="ham-backup-export-error" />}
          </div>
        )}
        <DialogFooter className="gap-2">
          {result ? (
            <Button onClick={() => onOpenChange(false)}>完成</Button>
          ) : (
            <>
              <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>取消</Button>
              <Button disabled={!canExport} onClick={() => void run()} data-testid="ham-backup-export-run">
                {busy ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <FileDown size={14} className="mr-1.5" />}
                {busy ? '正在导出…' : '选择保存位置并导出'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ───────────────────────────── 导入 ─────────────────────────────

function ImportDialog({ picked, onClose }: { picked: ImportPickResult | null; onClose: () => void }): React.ReactElement | null {
  const [selectedModel, setSelectedModel] = useAtom(selectedModelAtom)
  const [mode, setMode] = React.useState<'merge' | 'replace'>('merge')
  const [password, setPassword] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [result, setResult] = React.useState<ImportApplyResult | null>(null)

  React.useEffect(() => { setMode('merge'); setPassword(''); setError(null); setResult(null) }, [picked?.token])
  if (!picked?.preview || !picked.token) return null
  const p = picked.preview
  const newCount = p.channels.filter((c) => c.action === 'new').length
  const overwriteCount = p.channels.length - newCount

  const run = async (): Promise<void> => {
    setError(null)
    if (p.needsPassword && !password) { setError('请输入导出时设置的密码'); return }
    setBusy(true)
    try {
      const r = await androidInvoke<ImportApplyResult>('ai-config:import-apply', { token: picked.token, mode, password: p.needsPassword ? password : undefined, selectedModel: selectedModel ?? undefined })
      if (r.selectedModel && typeof r.selectedModel === 'object') setSelectedModel(r.selectedModel as typeof selectedModel)
      setResult(r)
      toast.success('AI 配置已导入')
    } catch (e) {
      setError(cleanIpcError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="max-h-[90vh] w-[calc(100vw-1.5rem)] overflow-y-auto overflow-x-hidden sm:max-w-[560px]" data-testid="ham-backup-import-dialog">
        <DialogHeader>
          <DialogTitle>{result ? '导入完成' : '导入 AI 配置'}</DialogTitle>
          <DialogDescription className="break-all">
            {result
              ? '配置已写入，原来的配置已自动备份。刷新界面后生效。'
              : `${picked.fileName ?? '备份文件'} · 来自 ${PLATFORM_LABELS[p.platform] ?? (p.platform || '未知设备')} · HAM ${p.appVersion || '未知版本'} · ${formatTime(p.createdAt)}`}
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="min-w-0 space-y-3 text-sm" data-testid="ham-backup-import-result">
            <p className="flex items-start gap-2 text-foreground">
              <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-500" />
              <span>已导入 {result.files.length} 项配置，现在共有 {result.channels} 个模型渠道{result.keysImported > 0 ? `；${result.keysImported} 个 API Key 已用本机安全存储重新加密` : ''}{result.keysKept > 0 ? `；${result.keysKept} 个 Key 沿用本机原有的` : ''}。</span>
            </p>
            <FailedKeys keys={result.failedKeys} title={`有 ${result.failedKeys.length} 个 Key 没能导入，请到对应设置里重新填写`} />
            {result.backups.length > 0 && <p className="text-xs text-muted-foreground">原有的 {result.backups.length} 个配置文件已备份（文件名带 before-ai-config-import 和时间）。</p>}
          </div>
        ) : (
          <div className="min-w-0 space-y-4">
            <div className="rounded-lg border bg-muted/30 p-3 text-sm" data-testid="ham-backup-import-preview">
              <div className="mb-2 font-medium text-foreground">将导入的内容</div>
              <ul className="space-y-1.5 text-muted-foreground">
                {p.sections.map((s) => (
                  <li key={s.file} className="flex items-start gap-2">
                    <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-500" />
                    <span>{s.label}{s.detail ? <span className="text-xs opacity-80">（{s.detail}）</span> : null}</span>
                  </li>
                ))}
                <li className="flex items-start gap-2">
                  <KeyRound size={14} className="mt-0.5 shrink-0" />
                  <span>{p.keysMode === 'omitted' ? '备份里没有 API Key（导入后沿用本机已有的 Key，没有的需要重新填写）' : `${p.keyCount} 个 API Key（已加密，需要密码）`}</span>
                </li>
              </ul>
            </div>
            {p.channels.length > 0 && (
              <div className="space-y-2">
                <div className="text-sm font-medium text-foreground">模型渠道 <span className="text-xs font-normal text-muted-foreground">新增 {newCount} 个 · 覆盖同名 {overwriteCount} 个</span></div>
                <ul className="max-h-48 divide-y overflow-auto rounded-lg border text-sm" data-testid="ham-backup-import-channels">
                  {p.channels.map((c, i) => (
                    <li key={`${c.name}-${i}`} className="flex items-center gap-3 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-foreground">{c.name}{!c.enabled && <span className="ml-1.5 text-xs text-muted-foreground">（已停用）</span>}</div>
                        <div className="truncate text-xs text-muted-foreground">{c.provider}{c.baseUrl ? ` · ${c.baseUrl}` : ''} · {c.models} 个模型{c.hasKey ? ' · 含 Key' : ''}</div>
                      </div>
                      <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px]', c.action === 'new' ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300')}>
                        {c.action === 'new' ? '新增' : (mode === 'merge' ? '覆盖' : '替换')}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <SettingsSegmentedControl
              label="导入方式"
              description={mode === 'merge' ? '同名（或同 ID）的渠道会被覆盖，本机其他渠道和设置都保留。' : '用备份完全替换本机的 AI 配置：不在备份里的渠道、搜索服务等会被移除。'}
              value={mode}
              onValueChange={(v) => setMode(v === 'replace' ? 'replace' : 'merge')}
              options={[{ value: 'merge', label: '合并' }, { value: 'replace', label: '全部替换' }]}
            />
            {p.needsPassword && (
              <SettingsSecretInput label="备份密码" description="导出时设置的密码，用来解开备份里的 API Key。" value={password} onChange={setPassword} placeholder="输入密码" required />
            )}
            <p className="text-xs text-muted-foreground">导入前会自动备份本机现有配置；导入失败时现有配置不会有任何改动。</p>
            {error && <ErrorNote message={error} testId="ham-backup-import-error" />}
          </div>
        )}
        <DialogFooter className="gap-2">
          {result ? (
            <>
              <Button variant="outline" onClick={onClose}>稍后刷新</Button>
              <Button onClick={() => window.location.reload()} data-testid="ham-backup-reload"><RotateCw size={14} className="mr-1.5" />立即刷新界面</Button>
            </>
          ) : (
            <>
              <Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
              <Button disabled={busy || (p.needsPassword && !password)} onClick={() => void run()} data-testid="ham-backup-import-run" variant={mode === 'replace' ? 'destructive' : 'default'}>
                {busy ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <FileUp size={14} className="mr-1.5" />}
                {busy ? '正在导入…' : mode === 'merge' ? '合并导入' : '全部替换'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ───────────────────────────── 页面 ─────────────────────────────

export function AiConfigBackupSettings(): React.ReactElement {
  const [exportOpen, setExportOpen] = React.useState(false)
  const [picking, setPicking] = React.useState(false)
  const [picked, setPicked] = React.useState<ImportPickResult | null>(null)
  const [pickError, setPickError] = React.useState<string | null>(null)

  const pick = async (): Promise<void> => {
    setPickError(null)
    setPicking(true)
    try {
      const r = await androidInvoke<ImportPickResult>('ai-config:import-pick')
      if (r.canceled) { toast.message('已取消导入'); return }
      setPicked(r)
    } catch (e) {
      setPickError(cleanIpcError(e))
    } finally {
      setPicking(false)
    }
  }

  return (
    <div className="space-y-8" data-testid="ham-backup-settings">
      <SettingsSection title="配置备份" description="把全部 AI 配置（模型渠道与 Key、默认模型、联网搜索、生图、子代理、科研）导出成一个文件，换电脑或在手机和电脑之间同步时一键导入。不包含聊天记录和界面偏好。">
        <SettingsCard>
          <SettingsRow label="导出全部 AI 配置" icon={<FileDown size={16} />} description="生成 HAM-AI配置-日期.json；API Key 默认用密码加密。">
            <Button size="sm" onClick={() => setExportOpen(true)} data-testid="ham-backup-export">导出全部 AI 配置</Button>
          </SettingsRow>
          <SettingsRow label="导入配置" icon={<FileUp size={16} />} description="选择备份文件，预览后选择合并或全部替换；导入前自动备份现有配置。">
            <Button size="sm" variant="outline" disabled={picking} onClick={() => void pick()} data-testid="ham-backup-import">
              {picking && <Loader2 size={14} className="mr-1.5 animate-spin" />}导入配置
            </Button>
          </SettingsRow>
        </SettingsCard>
        {pickError && <div className="mt-3"><ErrorNote message={pickError} testId="ham-backup-pick-error" /></div>}
      </SettingsSection>
      <ExportDialog open={exportOpen} onOpenChange={setExportOpen} />
      <ImportDialog picked={picked} onClose={() => setPicked(null)} />
    </div>
  )
}
