/**
 * 设置页「本机（安卓）」的内核侧 IPC（仅安卓本地版注册；界面在 AndroidLocalSettings.tsx）：
 *  - Ubuntu（proot）安装 / 删除（可选镜像：官方 / 清华 / 中科大）、OfficeCLI 安装 / 删除 —— 后台任务，日志可轮询
 *  - 宿主状态：电池优化、精确闹钟、所有文件访问、通知、Agent 浏览器（WebView 调试）开关、用户类型
 *  - 导出诊断日志
 * 通道一律 `android:` 前缀，不与上游 385 个通道冲突（ipc-parity 中计为安卓新增）。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import { host, isAndroid } from './host-client'

type JobKind = 'ubuntu-install' | 'ubuntu-remove' | 'officecli-install' | 'officecli-remove'
interface JobState { id: number; kind: JobKind; running: boolean; startedAt: number; endedAt?: number; exitCode?: number | null; log: string[]; cancelled?: boolean }

const MIRRORS = new Set(['official', 'tuna', 'ustc'])
const MAX_LOG_LINES = 300
let job: JobState | null = null
let child: ChildProcess | null = null
let seq = 0

function scriptPath(): string {
  const coreDir = process.env.PROMA_CORE_DIR || join(__dirname)
  return join(coreDir, 'bin', 'proma-ubuntu')
}
function bashPath(): string { return join(process.env.PREFIX || '/data/data/ai.proma.android/usr', 'bin', 'bash') }

function pushLog(text: string): void {
  if (!job) return
  for (const raw of text.split(/\r?\n|\r/)) {
    const line = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trimEnd()
    if (!line) continue
    // curl 进度条刷屏：同类行只保留最新一条
    const last = job.log[job.log.length - 1]
    if (last && /^\s*[\d.]+\s*%|^#+\s*[\d.]+%/.test(line) && /^\s*[\d.]+\s*%|^#+\s*[\d.]+%/.test(last)) job.log[job.log.length - 1] = line
    else job.log.push(line)
  }
  if (job.log.length > MAX_LOG_LINES) job.log.splice(0, job.log.length - MAX_LOG_LINES)
}

function runScript(args: string[], timeoutMs: number): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let out = ''
    const p = spawn(bashPath(), [scriptPath(), ...args], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    const timer = setTimeout(() => { try { p.kill('SIGKILL') } catch { /* 已退出 */ } }, timeoutMs)
    p.stdout?.on('data', (d) => { out += String(d) })
    p.stderr?.on('data', (d) => { out += String(d) })
    p.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: out + String(e) }) })
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, out }) })
  })
}

function startJob(kind: JobKind, args: string[]): JobState {
  if (job?.running) throw new Error(`已有任务在进行：${job.kind}，请等待完成或取消`)
  job = { id: ++seq, kind, running: true, startedAt: Date.now(), log: [] }
  const current = job
  pushLog(`$ proma-ubuntu ${args.join(' ')}`)
  const p = spawn(bashPath(), [scriptPath(), ...args], { env: { ...process.env, TERM: 'dumb' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  child = p
  p.stdout?.on('data', (d) => { if (job === current) pushLog(String(d)) })
  p.stderr?.on('data', (d) => { if (job === current) pushLog(String(d)) })
  p.on('error', (e) => { current.running = false; current.exitCode = -1; current.endedAt = Date.now(); if (job === current) pushLog(`启动失败：${e.message}`) })
  p.on('close', (code) => {
    current.running = false; current.exitCode = code; current.endedAt = Date.now()
    if (job === current) pushLog(current.cancelled ? '已取消' : code === 0 ? '✓ 完成' : `✗ 失败（退出码 ${code}）`)
    if (child === p) child = null
  })
  return current
}

function cancelJob(): boolean {
  if (!job?.running || !child?.pid) return false
  job.cancelled = true
  try { process.kill(-child.pid, 'SIGTERM') } catch { try { child.kill('SIGTERM') } catch { /* 已退出 */ } }
  const pid = child.pid
  setTimeout(() => { try { process.kill(-pid, 'SIGKILL') } catch { /* 已退出 */ } }, 3000).unref()
  return true
}

async function ubuntuStatus(withSize: boolean): Promise<Record<string, unknown>> {
  const r = await runScript(['status', '--json', ...(withSize ? ['--size'] : [])], 60_000)
  const line = r.out.split('\n').find((l) => l.trim().startsWith('{'))
  if (!line) return { installed: false, error: r.out.trim().slice(-300) || `退出码 ${r.code}` }
  try { return JSON.parse(line) as Record<string, unknown> } catch { return { installed: false, error: line.slice(0, 300) } }
}

const REQUESTS: Record<string, string> = {
  battery: 'android.requestIgnoreBatteryOptimizations',
  exactAlarm: 'android.requestExactAlarm',
  allFiles: 'storage.requestAllFilesAccess',
  notifications: 'android.requestNotifications',
  appSettings: 'device.openAppSettings',
}

export function registerAndroidSettingsIpc(): void {
  if (!isAndroid) return
  ipcMain.handle('android:local-status', async (_e, opts?: { size?: boolean }) => {
    const [hostState, ubuntu] = await Promise.all([
      host.call<Record<string, unknown>>('android.settings.get', {}, 10_000).catch((e: Error) => ({ error: e.message })),
      job?.running ? Promise.resolve({ busy: true }) : ubuntuStatus(!!opts?.size),
    ])
    return { host: hostState, ubuntu, job }
  })
  ipcMain.handle('android:job', () => job)
  ipcMain.handle('android:job-cancel', () => cancelJob())
  ipcMain.handle('android:ubuntu-install', (_e, opts?: { mirror?: string }) => {
    const mirror = opts?.mirror && (MIRRORS.has(opts.mirror) || /^https:\/\/[\w.-]+(\/[\w./-]*)?$/.test(opts.mirror)) ? opts.mirror : 'official'
    return startJob('ubuntu-install', ['install', '--mirror', mirror])
  })
  ipcMain.handle('android:ubuntu-remove', () => startJob('ubuntu-remove', ['remove']))
  ipcMain.handle('android:officecli-install', () => startJob('officecli-install', ['officecli-install']))
  ipcMain.handle('android:officecli-remove', () => startJob('officecli-remove', ['officecli-remove']))
  ipcMain.handle('android:set-webview-debug', (_e, mode: string) => host.call('android.settings.setWebviewDebugMode', { mode }))
  ipcMain.handle('android:request', async (_e, kind: string) => {
    const method = REQUESTS[kind]
    if (!method) throw new Error(`未知的权限请求 ${kind}`)
    // 系统设置页需要用户操作：最长等 3 分钟
    return host.call(method, {}, 180_000)
  })
  ipcMain.handle('android:share-logs', () => host.call('android.shareLogs', {}, 30_000))
}
