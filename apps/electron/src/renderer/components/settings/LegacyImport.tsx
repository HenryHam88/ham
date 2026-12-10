/**
 * 从旧版 Proma 导入配置
 *
 * - LegacyImportPrompt：桌面版首次启动检测到 ~/.proma 时弹出（导入 / 不再提示）；
 * - LegacyImportSection：「数据迁移」页里随时可再次导入。
 * 只复制旧配置，不会删除或修改 ~/.proma。解不开的 Key 会列出来，提示重新填写。
 */
import * as React from 'react'
import { toast } from 'sonner'
import { AlertTriangle, CheckCircle2, Download, Loader2, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { detectIsAndroidLocal } from '@/lib/platform'
import { SettingsSection } from './primitives'

type Status = Awaited<ReturnType<typeof window.electronAPI.legacyImportStatus>>
type Result = Awaited<ReturnType<typeof window.electronAPI.legacyImportRun>>

const FILE_LABELS: Record<string, string> = {
  'channels.json': '模型渠道与 Key',
  'web-services.json': '联网搜索 / 生图模型',
  'subagents.json': '子代理设置',
  'system-prompts.json': '提示词',
  'proxy-settings.json': '代理设置',
  'chat-tools.json': '聊天工具',
  'user-profile.json': '用户档案',
  'default-apps.json': '默认打开方式',
  'settings.json': '通用设置',
  'research/settings.json': '科研设置',
}

function available(): boolean {
  return !detectIsAndroidLocal() && typeof window.electronAPI?.legacyImportStatus === 'function'
}

function useLegacyImport(): {
  status: Status | null
  result: Result | null
  running: boolean
  run: () => Promise<void>
  dismiss: () => Promise<void>
} {
  const [status, setStatus] = React.useState<Status | null>(null)
  const [result, setResult] = React.useState<Result | null>(null)
  const [running, setRunning] = React.useState(false)
  React.useEffect(() => {
    if (!available()) return
    let alive = true
    window.electronAPI.legacyImportStatus().then((s) => { if (alive) setStatus(s) }).catch(() => {})
    return () => { alive = false }
  }, [])
  const run = React.useCallback(async () => {
    setRunning(true)
    try {
      const r = await window.electronAPI.legacyImportRun()
      setResult(r)
      setStatus(await window.electronAPI.legacyImportStatus())
    } catch (error) {
      toast.error(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '') : '导入失败')
    } finally {
      setRunning(false)
    }
  }, [])
  const dismiss = React.useCallback(async () => {
    try { setStatus(await window.electronAPI.legacyImportDismiss()) } catch { /* 忽略 */ }
  }, [])
  return { status, result, running, run, dismiss }
}

function FileList({ files }: { files: string[] }): React.ReactElement {
  return (
    <ul className="grid grid-cols-1 gap-1.5 text-sm text-muted-foreground sm:grid-cols-2">
      {files.map((f) => (
        <li key={f} className="flex items-center gap-2">
          <CheckCircle2 size={14} className="shrink-0 text-emerald-500" />
          <span>{FILE_LABELS[f] ?? f}</span>
        </li>
      ))}
    </ul>
  )
}

function ResultView({ result }: { result: Result }): React.ReactElement {
  return (
    <div className="space-y-3 text-sm" data-testid="ham-import-result">
      <p className="text-foreground">
        已导入 {result.copied.length} 项配置{result.keysReencrypted > 0 ? `，${result.keysReencrypted} 个 Key 已转存到 HAM` : ''}。重启 HAM 后生效。
      </p>
      {result.keysFailed > 0 && (
        <div className="rounded-md border border-amber-300/60 bg-amber-50/60 p-3 text-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
          <div className="flex items-center gap-2 font-medium"><AlertTriangle size={14} />有 {result.keysFailed} 个 Key 需要重新填写</div>
          <p className="mt-1 text-xs leading-relaxed opacity-90">{result.keyNote}</p>
          <ul className="mt-2 max-h-28 overflow-auto font-mono text-[11px] leading-relaxed opacity-80">
            {result.failedKeys.map((k) => <li key={k}>{k}</li>)}
          </ul>
          <p className="mt-2 text-xs opacity-90">重启后到「设置 → 模型配置 / 联网搜索」里打开对应条目，重新粘贴 Key 并保存即可。</p>
        </div>
      )}
      {result.backedUp.length > 0 && (
        <p className="text-xs text-muted-foreground">HAM 原有的 {result.backedUp.length} 个同名文件已备份（文件名带 before-proma-import）。</p>
      )}
    </div>
  )
}

/** 首次启动弹窗 */
export function LegacyImportPrompt(): React.ReactElement | null {
  const { status, result, running, run, dismiss } = useLegacyImport()
  const [open, setOpen] = React.useState(true)
  if (!status || !open) return null
  if (!result && (!status.available || status.handled)) return null
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !running) { if (!result) void dismiss(); setOpen(false) } }}>
      <DialogContent className="sm:max-w-[520px]" data-testid="ham-import-dialog">
        <DialogHeader>
          <DialogTitle>{result ? '导入完成' : '发现旧版 Proma 的配置'}</DialogTitle>
          <DialogDescription>
            {result
              ? '旧配置已复制到 HAM，原来的 Proma 配置保持不变。'
              : `在 ${status.legacyDir} 找到了下面这些配置。要一键导入到 HAM 吗？只会复制，不会删除或改动旧文件。`}
          </DialogDescription>
        </DialogHeader>
        {result ? <ResultView result={result} /> : <FileList files={status.files} />}
        <DialogFooter className="gap-2">
          {result ? (
            <>
              <Button variant="outline" onClick={() => setOpen(false)}>稍后重启</Button>
              <Button onClick={() => void window.electronAPI.legacyImportRelaunch()}><RotateCw size={14} className="mr-1.5" />立即重启 HAM</Button>
            </>
          ) : (
            <>
              <Button variant="outline" disabled={running} onClick={() => { void dismiss(); setOpen(false) }}>不导入</Button>
              <Button disabled={running} onClick={() => void run()} data-testid="ham-import-run">
                {running ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <Download size={14} className="mr-1.5" />}
                一键导入
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** 「数据迁移」页里的入口 */
export function LegacyImportSection(): React.ReactElement | null {
  const { status, result, running, run } = useLegacyImport()
  if (!available()) return null
  return (
    <SettingsSection
      title="从 Proma 导入"
      description="把旧版 Proma（~/.proma）的模型渠道、Key、联网搜索等设置复制到 HAM。只复制，不会删除或改动旧文件。"
    >
      <div className="space-y-4 rounded-lg border bg-background/60 p-4" data-testid="ham-import-section">
        {!status ? (
          <p className="text-sm text-muted-foreground">正在检测…</p>
        ) : !status.available ? (
          <p className="text-sm text-muted-foreground">没有在 {status.legacyDir} 找到旧版 Proma 的配置。</p>
        ) : (
          <>
            <FileList files={status.files} />
            {status.state === 'imported' && !result && <p className="text-xs text-muted-foreground">之前已经导入过一次；再次导入会用旧配置覆盖（HAM 现有文件会先备份）。</p>}
          </>
        )}
        {result && <ResultView result={result} />}
        <div className="flex flex-wrap gap-3">
          <Button disabled={!status?.available || running} onClick={() => void run()}>
            {running ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <Download size={14} className="mr-1.5" />}
            {status?.state === 'imported' ? '重新导入' : '一键导入'}
          </Button>
          {result && <Button variant="outline" onClick={() => void window.electronAPI.legacyImportRelaunch()}><RotateCw size={14} className="mr-1.5" />重启 HAM 使其生效</Button>}
        </div>
      </div>
    </SettingsSection>
  )
}
