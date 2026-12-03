/**
 * AndroidLocalSettings —「本机（安卓）」设置（仅 Proma 安卓本地版显示）
 *
 * Ubuntu（proot）安装 / 删除与镜像选择、OfficeCLI、所有文件访问（Obsidian 仓库等）、
 * 电池优化与精确闹钟（后台 Agent、提醒准时）、通知、Agent 浏览器（WebView 调试）开关、诊断日志导出。
 * 内核 IPC：apps/server/src/android/android-settings.ts（android:* 通道）。
 */
import * as React from 'react'
import { RefreshCw } from 'lucide-react'
import { SettingsSection, SettingsCard, SettingsRow, SettingsSelect } from './primitives'
import { Button } from '../ui/button'

interface JobState { id: number; kind: string; running: boolean; exitCode?: number | null; log: string[]; cancelled?: boolean }
interface HostState {
  error?: string
  webviewDebugMode?: 'on-demand' | 'off'; webviewDebugActive?: boolean
  ignoringBatteryOptimizations?: boolean; exactAlarm?: boolean; exactAlarmNeedsGrant?: boolean
  allFilesAccess?: boolean; notificationsEnabled?: boolean
  sdk?: number; release?: string; device?: string; abi?: string; appVersion?: string
}
interface UbuntuState { installed?: boolean; image?: string; mirror?: string; officecli?: boolean; sizeKB?: number; busy?: boolean; error?: string }
interface LocalStatus { host: HostState; ubuntu: UbuntuState; job: JobState | null }

function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const t = (window as unknown as { __promaTransport?: { invoke(c: string, a: unknown[]): Promise<unknown> } }).__promaTransport
  if (!t) return Promise.reject(new Error('未连接 Proma 内核'))
  return t.invoke(channel, args) as Promise<T>
}

const MIRROR_OPTIONS = [
  { value: 'tuna', label: '清华大学镜像（国内推荐）' },
  { value: 'ustc', label: '中国科学技术大学镜像' },
  { value: 'official', label: 'Ubuntu 官方（海外）' },
]
const JOB_LABEL: Record<string, string> = {
  'ubuntu-install': '安装 Ubuntu', 'ubuntu-remove': '删除 Ubuntu', 'officecli-install': '安装 OfficeCLI', 'officecli-remove': '删除 OfficeCLI',
}

function StatusBadge({ ok, okText = '已开启', badText = '未开启' }: { ok?: boolean; okText?: string; badText?: string }): React.ReactElement {
  return <span className={`rounded-full px-2 py-0.5 text-xs ${ok ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-amber-500/15 text-amber-700 dark:text-amber-400'}`}>{ok ? okText : badText}</span>
}

export function AndroidLocalSettings(): React.ReactElement {
  const [status, setStatus] = React.useState<LocalStatus | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [mirror, setMirror] = React.useState('tuna')
  const [busy, setBusy] = React.useState<string | null>(null)
  const logRef = React.useRef<HTMLPreElement>(null)

  const refresh = React.useCallback(async (size = false) => {
    try { setStatus(await invoke<LocalStatus>('android:local-status', { size })); setError(null) } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [])
  React.useEffect(() => { void refresh(true) }, [refresh])
  // 任务进行中每秒轮询日志
  const running = !!status?.job?.running
  React.useEffect(() => {
    if (!running) return
    const t = setInterval(() => { void invoke<JobState | null>('android:job').then((job) => {
      setStatus((s) => (s ? { ...s, job } : s))
      if (job && !job.running) void refresh(true)
    }).catch(() => undefined) }, 1000)
    return () => clearInterval(t)
  }, [running, refresh])
  React.useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }) }, [status?.job?.log.length])
  // 从系统设置页返回后刷新权限状态
  React.useEffect(() => {
    const on = (): void => { if (document.visibilityState === 'visible') void refresh() }
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [refresh])

  const act = async (key: string, fn: () => Promise<unknown>, confirmText?: string): Promise<void> => {
    if (confirmText && !window.confirm(confirmText)) return
    setBusy(key)
    try { await fn(); setError(null) } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(null); void refresh() }
  }

  const h = status?.host ?? {}
  const u = status?.ubuntu ?? {}
  const job = status?.job
  const request = (kind: string) => act(kind, () => invoke('android:request', kind))

  return (
    <div className="space-y-6">
      {error && <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</div>}

      <SettingsSection title="后台运行与提醒" description="让 Agent 在熄屏 / 切到后台时继续运行，并让提醒、闹钟准时触发" action={<Button size="sm" variant="ghost" onClick={() => void refresh(true)} aria-label="刷新"><RefreshCw size={14} /></Button>}>
        <SettingsCard>
          <SettingsRow label="忽略电池优化" description="未开启时，系统可能在后台冻结 Proma，导致长任务中断、定时任务延迟">
            <div className="flex items-center gap-2"><StatusBadge ok={h.ignoringBatteryOptimizations} />{!h.ignoringBatteryOptimizations && <Button size="sm" disabled={busy === 'battery'} onClick={() => void request('battery')}>去开启</Button>}</div>
          </SettingsRow>
          <SettingsRow label="精确闹钟" description={h.exactAlarmNeedsGrant ? '提醒与定时任务按分钟准时触发（Android 12+ 需授权）' : '本系统版本默认允许'}>
            <div className="flex items-center gap-2"><StatusBadge ok={h.exactAlarm} okText="已允许" badText="未允许" />{!h.exactAlarm && <Button size="sm" disabled={busy === 'exactAlarm'} onClick={() => void request('exactAlarm')}>去允许</Button>}</div>
          </SettingsRow>
          <SettingsRow label="通知" description="Agent 完成、出错、提醒到期时通知你">
            <div className="flex items-center gap-2"><StatusBadge ok={h.notificationsEnabled} okText="已允许" badText="已关闭" />{!h.notificationsEnabled && <Button size="sm" disabled={busy === 'notifications'} onClick={() => void request('notifications')}>去开启</Button>}</div>
          </SettingsRow>
          <SettingsRow label="部分手机还需要" description="小米 / 华为 / OPPO / vivo 等需在系统设置中把 Proma 设为「允许自启动」「后台无限制」">
            <Button size="sm" variant="outline" onClick={() => void request('appSettings')}>打开应用设置</Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="文件访问" description="读写手机存储中的任意目录（如 Obsidian 仓库 /sdcard/Documents/…），可直接作为工作区或附加目录">
        <SettingsCard>
          <SettingsRow label="所有文件访问权限" description="只用于你在 Proma 中选择的目录；Proma 不会上传你的文件">
            <div className="flex items-center gap-2"><StatusBadge ok={h.allFilesAccess} okText="已授权" badText="未授权" />{!h.allFilesAccess && <Button size="sm" disabled={busy === 'allFiles'} onClick={() => void request('allFiles')}>去授权</Button>}</div>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Ubuntu 环境（可选）" description="在手机上运行完整的 Ubuntu 24.04（proot，无需 root），可用 apt 安装 Python 库、编译工具等。约需 500 MB–1 GB 存储">
        <SettingsCard>
          <SettingsRow label="状态" description={u.busy ? '任务进行中…' : u.installed ? `${u.image ?? ''}${u.mirror ? ` · 镜像 ${u.mirror}` : ''}${u.sizeKB ? ` · 占用 ${(u.sizeKB / 1024).toFixed(0)} MB` : ''}` : (u.error ? `读取失败：${u.error}` : '未安装')}>
            <StatusBadge ok={u.installed} okText="已安装" badText="未安装" />
          </SettingsRow>
          {!u.installed && (
            <SettingsSelect label="下载镜像" description="国内网络建议选清华或中科大镜像；apt 源会同步切换" value={mirror} onValueChange={setMirror} options={MIRROR_OPTIONS} />
          )}
          <SettingsRow label={u.installed ? '管理' : '安装'} description={u.installed ? '在终端中运行 proma-ubuntu run 进入 Ubuntu；Agent 也可调用该命令' : '下载后校验 SHA256；网络中断可重试（断点续传）'}>
            {u.installed
              ? <Button size="sm" variant="destructive" disabled={running} onClick={() => void act('ub-rm', () => invoke('android:ubuntu-remove'), '删除 Ubuntu 及其中安装的所有软件？（Proma 的会话和工作区文件不受影响）')}>删除</Button>
              : <Button size="sm" disabled={running} onClick={() => void act('ub-in', () => invoke('android:ubuntu-install', { mirror }))}>安装</Button>}
          </SettingsRow>
          <SettingsRow label="Office 文档预览（OfficeCLI）" description={u.installed ? '高保真预览 docx / xlsx / pptx（约 35 MB，从 GitHub 下载）。未安装或运行失败时自动使用内置解析器' : '需要先安装 Ubuntu；未安装时使用内置解析器预览 Office 文档'}>
            {u.installed && (u.officecli
              ? <Button size="sm" variant="outline" disabled={running} onClick={() => void act('oc-rm', () => invoke('android:officecli-remove'))}>删除</Button>
              : <Button size="sm" disabled={running} onClick={() => void act('oc-in', () => invoke('android:officecli-install'))}>安装</Button>)}
          </SettingsRow>
        </SettingsCard>
        {job && (
          <div className="mt-3 rounded-lg border bg-muted/40">
            <div className="flex items-center justify-between px-3 py-2 text-sm">
              <span>{JOB_LABEL[job.kind] ?? job.kind}：{job.running ? '进行中…' : job.cancelled ? '已取消' : job.exitCode === 0 ? '完成' : `失败（退出码 ${job.exitCode}）`}</span>
              {job.running && <Button size="sm" variant="outline" onClick={() => void act('cancel', () => invoke('android:job-cancel'))}>取消</Button>}
            </div>
            <pre ref={logRef} className="max-h-56 overflow-auto whitespace-pre-wrap break-all border-t px-3 py-2 font-mono text-[11px] leading-relaxed text-muted-foreground">{job.log.join('\n')}</pre>
          </div>
        )}
      </SettingsSection>

      <SettingsSection title="Agent 浏览器" description="Agent 用系统 WebView 打开网页、点击、填表、截图（15 个浏览器工具）">
        <SettingsCard>
          <SettingsSelect
            label="允许 Agent 控制浏览器（WebView 调试）"
            description={'开启后，Agent 首次使用浏览器时会打开 WebView 调试接口：手机上的其他应用无法连接，但用 USB 调试连接这台手机的电脑可以用 chrome://inspect 查看 Proma 的页面。关闭后 Agent 浏览器工具不可用。' + (h.webviewDebugActive ? '（当前已打开）' : '')}
            value={h.webviewDebugMode ?? 'on-demand'}
            onValueChange={(v) => void act('wv', () => invoke('android:set-webview-debug', v))}
            options={[{ value: 'on-demand', label: '首次使用时开启' }, { value: 'off', label: '关闭' }]}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="诊断">
        <SettingsCard>
          <SettingsRow label="本机信息" description={`${h.device ?? ''} · Android ${h.release ?? ''}（SDK ${h.sdk ?? ''}）· ${h.abi ?? ''} · Proma ${h.appVersion ?? ''}`} />
          <SettingsRow label="导出诊断日志" description="遇到问题时导出并发给开发者（包含设备信息与内核日志，不含 API Key）">
            <Button size="sm" variant="outline" disabled={busy === 'logs'} onClick={() => void act('logs', () => invoke('android:share-logs'))}>导出</Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </div>
  )
}
