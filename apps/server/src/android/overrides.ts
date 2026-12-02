/**
 * 安卓模式：把 electron 兼容层中依赖“远程客户端”的能力改为调用本机宿主（Kotlin）。
 * 对话框 → SAF / AlertDialog；外链 → Custom Tabs；剪贴板 → 系统剪贴板；通知 → 系统通知；
 * safeStorage → Android Keystore；系统代理 → ConnectivityManager。
 */
import { existsSync, statSync, mkdirSync } from 'node:fs'
import { basename } from 'node:path'
import { host, isAndroid } from './host-client'

interface OverrideTargets {
  dialog: Record<string, unknown>
  shell: Record<string, unknown>
  clipboard: Record<string, unknown>
  Notification: { prototype: { show: () => void } }
  safeStorage: Record<string, unknown>
  nativeTheme: { shouldUseDarkColors: boolean; emit: (e: string) => boolean }
}

let clipboardCache = ''

/** 保存到 SAF Uri 的文件：等内核写完（大小稳定）后由宿主回写目标位置 */
function watchAndCopyToUri(filePath: string, uri: string): void {
  const started = Date.now()
  let last = -1
  let stable = 0
  const timer = setInterval(() => {
    let size = -1
    try { size = statSync(filePath).size } catch { size = -1 }
    stable = size >= 0 && size === last ? stable + 1 : 0
    last = size
    if (size >= 0 && stable >= 2) {
      clearInterval(timer)
      host.call('saf.copyToUri', { path: filePath, uri }).catch((e) => console.error('[android] 回写保存位置失败', e))
    } else if (Date.now() - started > 10 * 60_000) clearInterval(timer)
  }, 500)
  timer.unref?.()
}

function pick<T>(a: unknown, b: unknown): T {
  return ((a && typeof a === 'object' && !('webContents' in (a as object))) ? a : b) as T
}

export function installAndroidOverrides(t: OverrideTargets): void {
  if (!isAndroid) return
  host.start()

  t.dialog.showOpenDialog = async (a: unknown, b?: unknown) => {
    const o = pick<Record<string, unknown>>(a, b) ?? {}
    const r = await host.call<{ canceled: boolean; filePaths: string[] }>('dialog.open', { properties: o.properties ?? ['openFile'], filters: o.filters ?? [], title: o.title ?? '' })
    return { canceled: !!r?.canceled, filePaths: r?.filePaths ?? [] }
  }
  t.dialog.showSaveDialog = async (a: unknown, b?: unknown) => {
    const o = pick<Record<string, unknown>>(a, b) ?? {}
    const r = await host.call<{ canceled: boolean; filePath?: string; targetUri?: string }>('dialog.save', { defaultPath: o.defaultPath ?? '', filters: o.filters ?? [] })
    if (!r || r.canceled || !r.filePath) return { canceled: true }
    if (r.targetUri) watchAndCopyToUri(r.filePath, r.targetUri)
    return { canceled: false, filePath: r.filePath }
  }
  t.dialog.showMessageBox = async (a: unknown, b?: unknown) => {
    const o = pick<Record<string, unknown>>(a, b) ?? {}
    const r = await host.call<{ response: number; checkboxChecked: boolean }>('dialog.message', o)
    return { response: r?.response ?? 0, checkboxChecked: !!r?.checkboxChecked }
  }
  t.dialog.showErrorBox = (title: string, content: string) => {
    void host.call('dialog.message', { type: 'error', title, message: content, buttons: ['确定'] }).catch(() => {})
  }

  t.shell.openExternal = async (url: string) => { await host.call('shell.openExternal', { url }) }
  t.shell.openPath = async (p: string) => {
    try { return await host.call<string>('shell.openPath', { path: p }) ?? '' } catch (e) { return e instanceof Error ? e.message : String(e) }
  }
  t.shell.showItemInFolder = (p: string) => {
    let dir = p
    try { if (!statSync(p).isDirectory()) dir = p.slice(0, p.length - basename(p).length) } catch { /* 忽略 */ }
    void host.call('shell.openPath', { path: dir }).catch(() => {})
  }

  t.clipboard.writeText = (text: string) => {
    clipboardCache = String(text ?? '')
    void host.call('clipboard.writeText', { text: clipboardCache }).catch(() => {})
  }
  t.clipboard.readText = () => {
    void host.call<string>('clipboard.readText').then((v) => { if (typeof v === 'string') clipboardCache = v }).catch(() => {})
    return clipboardCache
  }
  t.clipboard.writeImage = (image: { toPNG?: () => Buffer }) => {
    const png = image?.toPNG?.()
    if (png?.length) void host.call('clipboard.writeImage', { pngBase64: png.toString('base64') }).catch(() => {})
  }

  t.Notification.prototype.show = function show(this: { options?: { title?: string; body?: string; silent?: boolean }; emit: (e: string) => void }) {
    const o = this.options ?? {}
    void host.call('notification.show', { title: o.title ?? 'Proma', body: o.body ?? '', silent: !!o.silent, channel: 'agent' }).catch(() => {})
    this.emit('show')
  }

  // safeStorage：Keystore 加密是异步的，Electron API 是同步的。
  // 采用“同步接口 + 预热密钥”：加密结果以 PKA1: 前缀标记，解密时同步等待不可行，
  // 因此在 safeStorage 上保留原有的本地密钥实现（密钥文件本身由 Keystore 加密保存，见 keystore-key.ts）。
  t.safeStorage.isEncryptionAvailable = () => true

  // 宿主事件：系统深色模式切换
  host.on('event:theme.changed', (d: { dark?: boolean }) => {
    t.nativeTheme.shouldUseDarkColors = !!d?.dark
    t.nativeTheme.emit('updated')
  })
}

export function ensureDir(p: string): void { if (!existsSync(p)) mkdirSync(p, { recursive: true }) }
