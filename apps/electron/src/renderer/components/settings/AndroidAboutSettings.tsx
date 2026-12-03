/**
 * 安卓本地版「关于/更新」：显示 APK 版本、上游 Proma 版本与设备信息；
 * 检查 GitHub Releases（HenryHam88/proma-android，含预发布版）并引导下载新 APK。
 * 侧载版不能静默安装更新，下载后由系统安装器完成升级。
 */
import * as React from 'react'
import { ExternalLink, Loader2, RefreshCw, Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SettingsCard, SettingsRow, SettingsSection } from './primitives'

const REPO = 'HenryHam88/proma-android'
const RELEASES_URL = `https://github.com/${REPO}/releases`
const API_URL = `https://api.github.com/repos/${REPO}/releases?per_page=10`

interface AndroidInfo { version?: string; promaVersion?: string; sdk?: number; device?: string; abi?: string }
interface ReleaseAsset { name: string; browser_download_url: string; size: number }
interface Release { tag_name: string; name?: string; html_url: string; body?: string; prerelease: boolean; draft: boolean; published_at?: string; assets: ReleaseAsset[] }

function readInfo(): AndroidInfo {
  try {
    const bridge = (window as unknown as { PromaAndroid?: { getInfo?: () => string } }).PromaAndroid
    return bridge?.getInfo ? (JSON.parse(bridge.getInfo()) as AndroidInfo) : {}
  } catch { return {} }
}

/** 0.19.58-android.2 → [0,19,58,2]；无法解析的部分按 0 处理 */
export function parseAndroidVersion(v: string): number[] {
  const m = v.replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-android\.(\d+))?/)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] ?? 0)] : [0, 0, 0, 0]
}

export function isNewerVersion(remote: string, local: string): boolean {
  const a = parseAndroidVersion(remote), b = parseAndroidVersion(local)
  for (let i = 0; i < 4; i++) { if (a[i]! !== b[i]!) return a[i]! > b[i]! }
  return false
}

function openExternal(url: string): void {
  void window.electronAPI.openExternal(url)
}

export function AndroidAboutSettings(): React.ReactElement {
  const info = React.useMemo(readInfo, [])
  const current = info.version ?? '未知'
  const [state, setState] = React.useState<'idle' | 'checking' | 'latest' | 'available' | 'error'>('idle')
  const [latest, setLatest] = React.useState<Release | null>(null)
  const [error, setError] = React.useState('')

  const check = React.useCallback(async () => {
    setState('checking'); setError('')
    try {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 15000)
      const res = await fetch(API_URL, { headers: { Accept: 'application/vnd.github+json' }, signal: ctrl.signal })
      clearTimeout(timer)
      if (!res.ok) throw new Error(res.status === 403 ? 'GitHub 接口请求过于频繁，请稍后再试' : `GitHub 返回 ${res.status}`)
      const list = (await res.json()) as Release[]
      const usable = list.filter((r) => !r.draft && r.assets.some((a) => a.name.endsWith('.apk')))
      const newest = usable.sort((x, y) => (isNewerVersion(x.tag_name, y.tag_name) ? -1 : isNewerVersion(y.tag_name, x.tag_name) ? 1 : 0))[0] ?? null
      setLatest(newest)
      setState(newest && isNewerVersion(newest.tag_name, current) ? 'available' : 'latest')
    } catch (e) {
      setError(e instanceof Error ? (e.name === 'AbortError' ? '连接 GitHub 超时，请检查网络' : e.message) : String(e))
      setState('error')
    }
  }, [current])

  React.useEffect(() => { void check() }, [check])

  const apk = latest?.assets.find((a) => /arm64/.test(a.name) && a.name.endsWith('.apk')) ?? latest?.assets.find((a) => a.name.endsWith('.apk'))

  return (
    <SettingsSection title="关于 Proma 安卓版" description="在手机本机运行的 Proma（内置 Node.js 与命令行工具）">
      <SettingsCard>
        <SettingsRow label="安卓版版本"><span className="font-mono text-sm text-muted-foreground">{current}</span></SettingsRow>
        <SettingsRow label="Proma 版本"><span className="font-mono text-sm text-muted-foreground">{info.promaVersion ?? '未知'}</span></SettingsRow>
        <SettingsRow label="设备"><span className="text-sm text-muted-foreground">{info.device ?? '未知'}{info.sdk ? ` · Android API ${info.sdk}` : ''}</span></SettingsRow>
        <SettingsRow label="运行时"><span className="text-sm text-muted-foreground">Node.js + 系统 WebView</span></SettingsRow>
        <SettingsRow label="开源协议" description="基于 Proma 社区版移植，AGPL-3.0 开源">
          <button type="button" className="min-h-11 text-sm text-primary" onClick={() => openExternal('https://www.gnu.org/licenses/agpl-3.0.html')}>AGPL-3.0</button>
        </SettingsRow>
        <SettingsRow label="项目地址">
          <button type="button" className="min-h-11 break-all text-left text-sm text-primary" onClick={() => openExternal(`https://github.com/${REPO}`)}>github.com/{REPO}</button>
        </SettingsRow>
      </SettingsCard>

      <SettingsCard>
        <div className="space-y-3 p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-medium">检查更新</div>
              <div className="mt-0.5 text-sm text-muted-foreground" role="status">
                {state === 'checking' && '正在检查 GitHub Releases…'}
                {state === 'latest' && (latest ? `已是最新版本（最新 ${latest.tag_name}）` : '暂时没有可用的发布版本')}
                {state === 'available' && latest && `发现新版本 ${latest.tag_name}${latest.prerelease ? '（预发布）' : ''}`}
                {state === 'error' && `检查失败：${error}`}
                {state === 'idle' && '从 GitHub 获取最新版本'}
              </div>
            </div>
            <Button variant="outline" className="h-11 shrink-0" onClick={() => void check()} disabled={state === 'checking'} aria-label="重新检查更新">
              {state === 'checking' ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            </Button>
          </div>
          {state === 'available' && apk && (
            <Button className="h-11 w-full" onClick={() => openExternal(apk.browser_download_url)}>
              <Download /> 下载 {apk.name}（{(apk.size / 1048576).toFixed(0)} MB）
            </Button>
          )}
          {state === 'available' && latest?.body && (
            <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-3 font-sans text-xs leading-5 text-muted-foreground">{latest.body}</pre>
          )}
          <Button variant="ghost" className="h-11 w-full" onClick={() => openExternal(RELEASES_URL)}>
            <ExternalLink /> 打开发布页
          </Button>
          <p className="text-xs leading-5 text-muted-foreground">下载完成后点通知或在文件管理器里打开 APK，按系统提示安装即可覆盖升级，数据会保留。</p>
        </div>
      </SettingsCard>
    </SettingsSection>
  )
}
