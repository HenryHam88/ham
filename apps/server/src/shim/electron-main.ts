/**
 * 服务器端 `electron` 模块替身（Electron API 兼容层）。
 *
 * Proma 的主进程代码（apps/electron/src/main）大量 import 'electron'。
 * 在云服务器上我们不运行 Electron/Chromium，而是用 esbuild 把 'electron'
 * 别名到本文件，让原有 IPC handler、Agent 运行时、定时任务、Bridge 等
 * 代码原封不动地跑在普通 Node.js 里：
 *
 * - ipcMain.handle/on 注册的处理器由 WebSocket 网关调用；
 * - 主窗口 webContents.send 的事件广播给所有已连接客户端（多设备同步）；
 * - dialog.* 变成"远程对话框"，由发起请求的手机/浏览器渲染；
 * - shell/clipboard/Notification 转发给客户端处理；
 * - utilityProcess + MessageChannelMain 用 child_process.fork 模拟；
 * - safeStorage 用服务器本地密钥（AES-256-GCM）实现；
 * - 无法在服务器上实现的能力（WebContentsView 内嵌浏览器、全局快捷键、托盘…）
 *   明确抛错或静默降级，并在 docs/feature-inventory.md 中说明。
 */
import { EventEmitter } from 'node:events'
import { fork, type ChildProcess } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, createReadStream } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { clientContext, currentClientId, getShimHub } from './hub'
import { createAndroidWebContentsViewClass, isAndroidView } from '../android/browser-view'

// ─────────────────────────────── 通用工具 ───────────────────────────────

type AnyFn = (...args: unknown[]) => unknown

/** 服务器数据目录（密钥、上传、导出等服务器自有数据），默认 ~/.proma-server */
export function getServerDataDir(): string {
  const dir = process.env.PROMA_SERVER_DATA_DIR || join(homedir(), '.proma-server')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

function unsupported(feature: string): Error {
  return new Error(`服务器版不支持「${feature}」：该功能依赖桌面系统窗口/硬件，已在云端版本中禁用。`)
}

// ─────────────────────────────── app ───────────────────────────────

const appPaths = new Map<string, string>()
let appName = 'Proma'

function defaultPath(name: string): string {
  const home = homedir()
  const data = getServerDataDir()
  switch (name) {
    case 'home': return home
    case 'appData': return join(data, 'appData')
    case 'userData': return join(data, 'userData')
    case 'sessionData': return join(data, 'userData')
    case 'temp': return tmpdir()
    case 'logs': return join(data, 'logs')
    case 'crashDumps': return join(data, 'crashDumps')
    case 'downloads': return join(data, 'downloads')
    case 'desktop':
    case 'documents':
    case 'music':
    case 'pictures':
    case 'videos':
      return join(data, 'files')
    case 'exe': return process.execPath
    case 'module': return process.execPath
    default: return join(data, name)
  }
}

class ShimApp extends EventEmitter {
  isPackaged = true
  commandLine = { appendSwitch: (): void => {}, hasSwitch: (): boolean => false, getSwitchValue: (): string => '' }
  dock: undefined = undefined

  getPath(name: string): string {
    const p = appPaths.get(name) ?? defaultPath(name)
    if (name !== 'exe' && name !== 'module' && name !== 'temp' && name !== 'home' && !existsSync(p)) {
      try { mkdirSync(p, { recursive: true }) } catch { /* 忽略 */ }
    }
    return p
  }
  setPath(name: string, value: string): void { appPaths.set(name, value) }
  getVersion(): string { return process.env.PROMA_APP_VERSION || '0.0.0' }
  getName(): string { return appName }
  setName(name: string): void { appName = name }
  getLocale(): string { return 'zh-CN' }
  getSystemLocale(): string { return 'zh-CN' }
  getPreferredSystemLanguages(): string[] { return ['zh-CN'] }
  getAppPath(): string { return process.env.PROMA_APP_PATH || process.cwd() }
  isReady(): boolean { return true }
  whenReady(): Promise<void> { return Promise.resolve() }
  requestSingleInstanceLock(): boolean { return true }
  releaseSingleInstanceLock(): void {}
  quit(): void { this.emit('before-quit'); this.emit('will-quit'); this.emit('quit') }
  exit(code = 0): void { process.exit(code) }
  relaunch(): void { console.warn('[shim] app.relaunch() 在服务器上请使用 systemctl restart proma') }
  focus(): void {}
  show(): void {}
  hide(): void {}
  setBadgeCount(): boolean { return true }
  getBadgeCount(): number { return 0 }
  setAppUserModelId(): void {}
  setAboutPanelOptions(): void {}
  setLoginItemSettings(): void {}
  getLoginItemSettings(): { openAtLogin: boolean } { return { openAtLogin: false } }
  async getFileIcon(): Promise<NativeImage> { return NativeImage.createEmpty() }
  setAsDefaultProtocolClient(): boolean { return false }
  isDefaultProtocolClient(): boolean { return false }
  getGPUFeatureStatus(): Record<string, string> { return {} }
  disableHardwareAcceleration(): void {}
}

export const app = new ShimApp()

// ─────────────────────────────── nativeImage ───────────────────────────────

export class NativeImage {
  constructor(private buffer: Buffer = Buffer.alloc(0), private mime = 'image/png') {}
  static createEmpty(): NativeImage { return new NativeImage() }
  static createFromPath(p: string): NativeImage {
    try { return new NativeImage(readFileSync(p), mimeFromExt(p)) } catch { return new NativeImage() }
  }
  static createFromBuffer(buf: Buffer): NativeImage { return new NativeImage(Buffer.from(buf)) }
  static createFromDataURL(url: string): NativeImage {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url)
    if (!m) return new NativeImage()
    const data = m[2] ? Buffer.from(m[3] ?? '', 'base64') : Buffer.from(decodeURIComponent(m[3] ?? ''))
    return new NativeImage(data, m[1] || 'image/png')
  }
  isEmpty(): boolean { return this.buffer.length === 0 }
  toPNG(): Buffer { return this.buffer }
  toJPEG(): Buffer { return this.buffer }
  toBitmap(): Buffer { return this.buffer }
  getBitmap(): Buffer { return this.buffer }
  toDataURL(): string { return `data:${this.mime};base64,${this.buffer.toString('base64')}` }
  getSize(): { width: number; height: number } { return imageSize(this.buffer) }
  getAspectRatio(): number { const s = this.getSize(); return s.height ? s.width / s.height : 1 }
  resize(): NativeImage { return this }
  crop(): NativeImage { return this }
  setTemplateImage(): void {}
  isTemplateImage(): boolean { return false }
  addRepresentation(): void {}
}
export const nativeImage = NativeImage

/** 从 PNG / JPEG 文件头读取尺寸（截图校验需要真实尺寸） */
function imageSize(b: Buffer): { width: number; height: number } {
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue }
      const marker = b[i + 1] ?? 0
      const len = b.readUInt16BE(i + 2)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) }
      }
      i += 2 + len
    }
  }
  return { width: 0, height: 0 }
}

function mimeFromExt(p: string): string {
  const ext = extname(p).toLowerCase()
  return MIME_TYPES[ext] ?? 'application/octet-stream'
}

export const MIME_TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.bmp': 'image/bmp', '.avif': 'image/avif',
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wasm': 'application/wasm', '.xml': 'application/xml', '.zip': 'application/zip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

// ─────────────────────────────── webContents / BrowserWindow ───────────────────────────────

let nextWebContentsId = 1

const fakeDebugger = {
  attach(): void { throw unsupported('内嵌浏览器调试协议') },
  detach(): void {},
  isAttached(): boolean { return false },
  sendCommand(): Promise<never> { return Promise.reject(unsupported('内嵌浏览器调试协议')) },
  on(): void {},
  once(): void {},
  removeListener(): void {},
  removeAllListeners(): void {},
  off(): void {},
}

export class WebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  private destroyed = false
  /** 只有服务器"主窗口"的 webContents 会把事件广播到客户端 */
  broadcast = false
  readonly debugger = fakeDebugger
  readonly session = defaultSessionLazy()
  readonly mainFrame = { url: 'proma-server://app', routingId: 1, processId: process.pid }

  send(channel: string, ...args: unknown[]): void {
    if (this.destroyed || !this.broadcast) return
    getShimHub().broadcast(channel, args)
  }
  postMessage(channel: string, message: unknown): void { this.send(channel, message) }
  isDestroyed(): boolean { return this.destroyed }
  destroy(): void { this.destroyed = true; this.emit('destroyed') }
  close(): void { this.destroy() }
  isLoading(): boolean { return false }
  isLoadingMainFrame(): boolean { return false }
  isCrashed(): boolean { return false }
  isFocused(): boolean { return this.broadcast }
  focus(): void {}
  getURL(): string { return 'proma-server://app' }
  getTitle(): string { return 'Proma' }
  async loadURL(): Promise<void> { setImmediate(() => { this.emit('did-finish-load') }) }
  async loadFile(): Promise<void> { setImmediate(() => { this.emit('did-finish-load') }) }
  async executeJavaScript(): Promise<undefined> { return undefined }
  setWindowOpenHandler(): void {}
  openDevTools(): void {}
  closeDevTools(): void {}
  isDevToolsOpened(): boolean { return false }
  getZoomLevel(): number { return 0 }
  setZoomLevel(): void {}
  getZoomFactor(): number { return 1 }
  setZoomFactor(): void {}
  reload(): void {}
  reloadIgnoringCache(): void {}
  stop(): void {}
  canGoBack(): boolean { return false }
  canGoForward(): boolean { return false }
  goBack(): void {}
  goForward(): void {}
  getProcessId(): number { return process.pid }
  getOSProcessId(): number { return process.pid }
  setUserAgent(): void {}
  getUserAgent(): string { return 'Proma-Server' }
  setBackgroundThrottling(): void {}
  setAudioMuted(): void {}
  insertCSS(): Promise<string> { return Promise.resolve('') }
  async capturePage(): Promise<NativeImage> { throw unsupported('窗口截图') }
  print(): void {}
  async printToPDF(): Promise<Buffer> { throw unsupported('打印为 PDF') }
  invalidate(): void {}
  setIgnoreMenuShortcuts(): void {}
  copy(): void {}
  paste(): void {}
  cut(): void {}
  selectAll(): void {}
  undo(): void {}
  redo(): void {}
  replaceMisspelling(): void {}
}

const allWindows = new Set<BrowserWindow>()
let mainWindowRef: BrowserWindow | null = null

interface Rect { x: number; y: number; width: number; height: number }

export class BrowserWindow extends EventEmitter {
  private static nextId = 1
  readonly id = BrowserWindow.nextId++
  readonly webContents = new WebContents()
  private destroyed = false
  private visible = false
  private bounds: Rect
  readonly contentView = {
    addChildView: (v: unknown): void => {
      if (!this.contentView.children.includes(v)) this.contentView.children.push(v)
      if (isAndroidView(v)) v.setVisible(true)
    },
    removeChildView: (v: unknown): void => {
      this.contentView.children = this.contentView.children.filter((c) => c !== v)
      if (isAndroidView(v)) v.setVisible(false)
    },
    children: [] as unknown[],
  }

  constructor(options: { width?: number; height?: number; x?: number; y?: number } = {}) {
    super()
    this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 1400, height: options.height ?? 900 }
    allWindows.add(this)
  }

  static getAllWindows(): BrowserWindow[] { return [...allWindows].filter((w) => !w.destroyed) }
  static getFocusedWindow(): BrowserWindow | null { return mainWindowRef && !mainWindowRef.destroyed ? mainWindowRef : null }
  static fromWebContents(wc: WebContents | null | undefined): BrowserWindow | null {
    if (!wc) return null
    return [...allWindows].find((w) => w.webContents === wc) ?? null
  }
  static fromId(id: number): BrowserWindow | null { return [...allWindows].find((w) => w.id === id) ?? null }
  static setOverlayIcon(): void {}

  async loadURL(): Promise<void> { return this.webContents.loadURL() }
  async loadFile(): Promise<void> {
    await this.webContents.loadFile()
    setImmediate(() => this.emit('ready-to-show'))
  }
  isDestroyed(): boolean { return this.destroyed }
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    allWindows.delete(this)
    this.webContents.destroy()
    this.emit('closed')
  }
  close(): void {
    const evt = { defaultPrevented: false, preventDefault(): void { this.defaultPrevented = true } }
    this.emit('close', evt)
    if (!evt.defaultPrevented) this.destroy()
  }
  show(): void { this.visible = true; this.emit('show') }
  showInactive(): void { this.show() }
  hide(): void { this.visible = false; this.emit('hide') }
  focus(): void {}
  blur(): void {}
  isVisible(): boolean { return this.visible }
  isFocused(): boolean { return this === mainWindowRef }
  isMinimized(): boolean { return false }
  isMaximized(): boolean { return true }
  isFullScreen(): boolean { return false }
  isAlwaysOnTop(): boolean { return false }
  isNormal(): boolean { return true }
  minimize(): void {}
  maximize(): void {}
  unmaximize(): void {}
  restore(): void {}
  setFullScreen(): void {}
  getBounds(): Rect { return { ...this.bounds } }
  getContentBounds(): Rect { return { ...this.bounds } }
  getNormalBounds(): Rect { return { ...this.bounds } }
  setBounds(b: Partial<Rect>): void { this.bounds = { ...this.bounds, ...b } }
  setContentBounds(b: Partial<Rect>): void { this.setBounds(b) }
  getSize(): [number, number] { return [this.bounds.width, this.bounds.height] }
  setSize(width: number, height: number): void { this.setBounds({ width, height }) }
  getContentSize(): [number, number] { return this.getSize() }
  setContentSize(width: number, height: number): void { this.setBounds({ width, height }) }
  getPosition(): [number, number] { return [this.bounds.x, this.bounds.y] }
  setPosition(x: number, y: number): void { this.setBounds({ x, y }) }
  center(): void {}
  setMinimumSize(): void {}
  setMaximumSize(): void {}
  setResizable(): void {}
  setMovable(): void {}
  setAlwaysOnTop(): void {}
  setVisibleOnAllWorkspaces(): void {}
  setIgnoreMouseEvents(): void {}
  setFocusable(): void {}
  setSkipTaskbar(): void {}
  setMenuBarVisibility(): void {}
  setAutoHideMenuBar(): void {}
  setMenu(): void {}
  removeMenu(): void {}
  setTitle(): void {}
  getTitle(): string { return 'Proma' }
  setIcon(): void {}
  setOpacity(): void {}
  setBackgroundColor(): void {}
  setHasShadow(): void {}
  setVibrancy(): void {}
  setBackgroundMaterial(): void {}
  setWindowButtonVisibility(): void {}
  setTrafficLightPosition(): void {}
  setProgressBar(): void {}
  setOverlayIcon(): void {}
  flashFrame(): void {}
  setThumbarButtons(): boolean { return true }
  getNativeWindowHandle(): Buffer { return Buffer.alloc(8) }
  moveTop(): void {}
  setTitleBarOverlay(): void {}
  addBrowserView(): void {}
  removeBrowserView(): void {}
  setBrowserView(): void {}
  getBrowserViews(): unknown[] { return [] }
}

/** 由服务器启动流程调用：创建承载广播能力的"主窗口" */
export function createServerMainWindow(): BrowserWindow {
  const win = new BrowserWindow({ width: 1400, height: 900 })
  win.webContents.broadcast = true
  win.show()
  mainWindowRef = win
  return win
}

export function getServerMainWindow(): BrowserWindow | null { return mainWindowRef }

/** 内嵌浏览器（WebContentsView）需要 Chromium 渲染进程，服务器版明确不支持；安卓版由系统 WebView 实现 */
class ServerWebContentsView {
  constructor() {
    throw unsupported('内嵌浏览器（需要桌面版 Chromium 渲染）')
  }
}
export const WebContentsView = process.env.PROMA_ANDROID === '1'
  ? createAndroidWebContentsViewClass((partition) => (partition ? session.fromPartition(partition) : session.defaultSession))
  : ServerWebContentsView
export const BrowserView = WebContentsView

// ─────────────────────────────── ipcMain ───────────────────────────────

type IpcHandler = (event: IpcMainEvent, ...args: unknown[]) => unknown

export interface IpcMainEvent {
  sender: WebContents
  senderFrame: { url: string; routingId: number; processId: number }
  processId: number
  frameId: number
  returnValue: unknown
  ports: unknown[]
  reply: (channel: string, ...args: unknown[]) => void
  preventDefault: () => void
}

const ipcHandlers = new Map<string, IpcHandler>()

class ShimIpcMain extends EventEmitter {
  handle(channel: string, handler: IpcHandler): void {
    if (ipcHandlers.has(channel)) {
      throw new Error(`Attempted to register a second handler for '${channel}'`)
    }
    ipcHandlers.set(channel, handler)
  }
  handleOnce(channel: string, handler: IpcHandler): void {
    ipcHandlers.set(channel, (event, ...args) => {
      ipcHandlers.delete(channel)
      return handler(event, ...args)
    })
  }
  removeHandler(channel: string): void { ipcHandlers.delete(channel) }
}

export const ipcMain = new ShimIpcMain()
ipcMain.setMaxListeners(0)

function makeIpcEvent(): IpcMainEvent {
  const sender = mainWindowRef?.webContents ?? new WebContents()
  return {
    sender,
    senderFrame: sender.mainFrame,
    processId: process.pid,
    frameId: 1,
    returnValue: undefined,
    ports: [],
    reply: (channel, ...args) => sender.send(channel, ...args),
    preventDefault: () => {},
  }
}

export function hasIpcHandler(channel: string): boolean {
  return ipcHandlers.has(channel)
}

export function listIpcChannels(): string[] {
  return [...ipcHandlers.keys()]
}

/** 网关调用：执行 ipcMain.handle 注册的处理器（对应 ipcRenderer.invoke） */
export async function invokeIpcHandler(clientId: string, channel: string, args: unknown[]): Promise<unknown> {
  const handler = ipcHandlers.get(channel)
  if (!handler) throw new Error(`No handler registered for '${channel}'`)
  return clientContext.run({ clientId }, async () => handler(makeIpcEvent(), ...args))
}

/** 网关调用：触发 ipcMain.on 监听器（对应 ipcRenderer.send） */
export function emitIpcMessage(clientId: string, channel: string, args: unknown[]): void {
  clientContext.run({ clientId }, () => {
    ipcMain.emit(channel, makeIpcEvent(), ...args)
  })
}

/** 网关调用：同步消息（对应 ipcRenderer.sendSync），返回 event.returnValue */
export function emitIpcSync(clientId: string, channel: string, args: unknown[]): unknown {
  return clientContext.run({ clientId }, () => {
    const event = makeIpcEvent()
    ipcMain.emit(channel, event, ...args)
    return event.returnValue
  })
}

// ─────────────────────────────── dialog（远程对话框） ───────────────────────────────

interface OpenDialogOptions { title?: string; defaultPath?: string; properties?: string[]; filters?: Array<{ name: string; extensions: string[] }>; buttonLabel?: string; message?: string }
interface SaveDialogOptions { title?: string; defaultPath?: string; filters?: Array<{ name: string; extensions: string[] }>; buttonLabel?: string }
interface MessageBoxOptions { type?: string; title?: string; message: string; detail?: string; buttons?: string[]; defaultId?: number; cancelId?: number; checkboxLabel?: string; checkboxChecked?: boolean }

/** Electron 的 dialog API 第一个参数可以是窗口，也可以直接是 options */
function pickOptions<T>(a: unknown, b: unknown): T {
  return (a instanceof BrowserWindow || a == null ? b : a) as T
}

/** 保存对话框产生的"导出到手机"路径：IPC 调用完成后自动推送下载 */
const pendingExports = new Map<string, { clientId: string | undefined; fileName: string; createdAt: number }>()

function watchExportAndOfferDownload(filePath: string): void {
  const startedAt = Date.now()
  let lastSize = -1
  let stableTicks = 0
  const timer = setInterval(() => {
    const entry = pendingExports.get(filePath)
    if (!entry) { clearInterval(timer); return }
    let size = -1
    try { size = statSync(filePath).size } catch { size = -1 }
    if (size >= 0 && size === lastSize) stableTicks++
    else stableTicks = 0
    lastSize = size
    if (size >= 0 && stableTicks >= 2) {
      clearInterval(timer)
      pendingExports.delete(filePath)
      const url = getShimHub().registerDownload(filePath, entry.fileName)
      getShimHub().notifyClient(entry.clientId, 'download', { url, fileName: entry.fileName, path: filePath })
    } else if (Date.now() - startedAt > 10 * 60 * 1000) {
      clearInterval(timer)
      pendingExports.delete(filePath)
    }
  }, 500)
  timer.unref?.()
}

export const dialog = {
  async showOpenDialog(a: unknown, b?: unknown): Promise<{ canceled: boolean; filePaths: string[]; bookmarks?: string[] }> {
    const options = pickOptions<OpenDialogOptions>(a, b) ?? {}
    const res = await getShimHub().requestClient(currentClientId(), 'open-dialog', options) as { canceled?: boolean; filePaths?: string[] } | undefined
    if (!res || res.canceled || !Array.isArray(res.filePaths)) return { canceled: true, filePaths: [] }
    return { canceled: false, filePaths: res.filePaths.filter((p) => typeof p === 'string') }
  },
  showOpenDialogSync(): string[] | undefined {
    console.warn('[shim] dialog.showOpenDialogSync 在服务器上不可用')
    return undefined
  },
  async showSaveDialog(a: unknown, b?: unknown): Promise<{ canceled: boolean; filePath?: string }> {
    const options = pickOptions<SaveDialogOptions>(a, b) ?? {}
    const clientId = currentClientId()
    const res = await getShimHub().requestClient(clientId, 'save-dialog', options) as { canceled?: boolean; filePath?: string; mode?: 'download' | 'server' } | undefined
    if (!res || res.canceled) return { canceled: true }
    if (res.mode === 'server' && typeof res.filePath === 'string' && res.filePath) {
      const fp = res.filePath.startsWith('~/') ? join(homedir(), res.filePath.slice(2)) : res.filePath
      return { canceled: false, filePath: fp }
    }
    // 默认：写到服务器导出目录，写完后推送给手机下载
    const fileName = basename(options.defaultPath || 'export') || 'export'
    const dir = join(getServerDataDir(), 'exports', randomUUID())
    mkdirSync(dir, { recursive: true })
    const filePath = join(dir, fileName)
    pendingExports.set(filePath, { clientId, fileName, createdAt: Date.now() })
    watchExportAndOfferDownload(filePath)
    return { canceled: false, filePath }
  },
  showSaveDialogSync(): string | undefined { return undefined },
  async showMessageBox(a: unknown, b?: unknown): Promise<{ response: number; checkboxChecked: boolean }> {
    const options = pickOptions<MessageBoxOptions>(a, b) ?? { message: '' }
    const res = await getShimHub().requestClient(currentClientId(), 'message-box', options) as { response?: number; checkboxChecked?: boolean } | undefined
    const cancelId = options.cancelId ?? Math.max(0, (options.buttons?.length ?? 1) - 1)
    return { response: typeof res?.response === 'number' ? res.response : cancelId, checkboxChecked: res?.checkboxChecked === true }
  },
  showMessageBoxSync(): number { return 0 },
  showErrorBox(title: string, content: string): void {
    console.error(`[dialog.showErrorBox] ${title}\n${content}`)
    getShimHub().notifyClient(undefined, 'error-box', { title, content })
  },
  async showCertificateTrustDialog(): Promise<void> {},
}

// ─────────────────────────────── shell / clipboard ───────────────────────────────

export const shell = {
  async openExternal(url: string): Promise<void> {
    getShimHub().notifyClient(currentClientId(), 'open-external', { url })
  },
  async openPath(p: string): Promise<string> {
    try {
      const st = statSync(p)
      if (st.isDirectory()) {
        getShimHub().notifyClient(currentClientId(), 'show-item', { path: p, isDirectory: true })
        return ''
      }
      const url = getShimHub().registerDownload(p, basename(p))
      getShimHub().notifyClient(currentClientId(), 'open-file', { url, fileName: basename(p), path: p })
      return ''
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  },
  showItemInFolder(p: string): void {
    let isDirectory = false
    try { isDirectory = statSync(p).isDirectory() } catch { /* 忽略 */ }
    const url = isDirectory ? undefined : getShimHub().registerDownload(p, basename(p))
    getShimHub().notifyClient(currentClientId(), 'show-item', { path: p, isDirectory, url })
  },
  async trashItem(p: string): Promise<void> {
    const { rm } = await import('node:fs/promises')
    await rm(p, { recursive: true, force: true })
  },
  beep(): void {},
  writeShortcutLink(): boolean { return false },
  readShortcutLink(): never { throw unsupported('快捷方式') },
}

let clipboardText = ''
export const clipboard = {
  writeText(text: string): void {
    clipboardText = String(text)
    getShimHub().notifyClient(currentClientId(), 'clipboard-write', { text: clipboardText })
  },
  readText(): string { return clipboardText },
  writeHTML(html: string): void { clipboard.writeText(html) },
  readHTML(): string { return '' },
  writeRTF(): void {},
  readRTF(): string { return '' },
  writeImage(image: NativeImage): void {
    getShimHub().notifyClient(currentClientId(), 'clipboard-write', { imageDataUrl: image?.toDataURL?.() })
  },
  readImage(): NativeImage { return NativeImage.createEmpty() },
  write(data: { text?: string }): void { if (data?.text) clipboard.writeText(data.text) },
  writeBuffer(): void {},
  readBuffer(): Buffer { return Buffer.alloc(0) },
  availableFormats(): string[] { return clipboardText ? ['text/plain'] : [] },
  has(): boolean { return false },
  clear(): void { clipboardText = '' },
}

// ─────────────────────────────── Notification ───────────────────────────────

export class Notification extends EventEmitter {
  static isSupported(): boolean { return true }
  constructor(private options: { title?: string; body?: string; silent?: boolean } = {}) { super() }
  show(): void {
    getShimHub().notifyClient(undefined, 'notification', { title: this.options.title ?? 'Proma', body: this.options.body ?? '' })
    this.emit('show')
  }
  close(): void { this.emit('close') }
}

// ─────────────────────────────── 系统类 API（降级） ───────────────────────────────

const display = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1080 },
  size: { width: 1920, height: 1080 },
  workAreaSize: { width: 1920, height: 1080 },
  scaleFactor: 1,
  rotation: 0,
  internal: true,
  touchSupport: 'unknown',
  label: 'server',
}
export const screen = Object.assign(new EventEmitter(), {
  getPrimaryDisplay: () => display,
  getAllDisplays: () => [display],
  getDisplayNearestPoint: () => display,
  getDisplayMatching: () => display,
  getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  screenToDipPoint: (p: { x: number; y: number }) => p,
  dipToScreenPoint: (p: { x: number; y: number }) => p,
})

export const nativeTheme = Object.assign(new EventEmitter(), {
  shouldUseDarkColors: false,
  shouldUseHighContrastColors: false,
  shouldUseInvertedColorScheme: false,
  themeSource: 'system' as 'system' | 'light' | 'dark',
})

export const Menu = {
  buildFromTemplate: (template: unknown[] = []) => ({ items: template, popup: (): void => {}, closePopup: (): void => {}, append: (): void => {}, insert: (): void => {} }),
  setApplicationMenu: (): void => {},
  getApplicationMenu: (): null => null,
  sendActionToFirstResponder: (): void => {},
}
export class MenuItem { constructor(public options: unknown) {} }

export class Tray extends EventEmitter {
  setToolTip(): void {}
  setImage(): void {}
  setPressedImage(): void {}
  setContextMenu(): void {}
  setTitle(): void {}
  getBounds(): Rect { return { x: 0, y: 0, width: 0, height: 0 } }
  popUpContextMenu(): void {}
  displayBalloon(): void {}
  destroy(): void {}
  isDestroyed(): boolean { return false }
}

export const globalShortcut = {
  register: (): boolean => false,
  registerAll: (): void => {},
  unregister: (): void => {},
  unregisterAll: (): void => {},
  isRegistered: (): boolean => false,
}

export const powerMonitor = Object.assign(new EventEmitter(), {
  getSystemIdleTime: (): number => 0,
  getSystemIdleState: (): string => 'active',
  isOnBatteryPower: (): boolean => false,
  onBatteryPower: false,
})

let blockerId = 0
const blockers = new Set<number>()
export const powerSaveBlocker = {
  start: (): number => { const id = ++blockerId; blockers.add(id); return id },
  stop: (id: number): boolean => blockers.delete(id),
  isStarted: (id: number): boolean => blockers.has(id),
}

export const systemPreferences = Object.assign(new EventEmitter(), {
  isTrustedAccessibilityClient: (): boolean => false,
  getMediaAccessStatus: (): string => 'denied',
  askForMediaAccess: async (): Promise<boolean> => false,
  getAccentColor: (): string => '1b3f2dff',
  isDarkMode: (): boolean => false,
  getUserDefault: (): undefined => undefined,
  subscribeNotification: (): number => 0,
  unsubscribeNotification: (): void => {},
})

export const crashReporter = { start: (): void => {}, addExtraParameter: (): void => {} }
export const autoUpdater = Object.assign(new EventEmitter(), { setFeedURL: (): void => {}, checkForUpdates: (): void => {}, quitAndInstall: (): void => {} })
export const contentTracing = { startRecording: async (): Promise<void> => {}, stopRecording: async (): Promise<string> => '' }
export const desktopCapturer = { getSources: async (): Promise<unknown[]> => [] }
export const inAppPurchase = {}
export const webFrameMain = { fromId: (): null => null }

// ─────────────────────────────── safeStorage（服务器密钥） ───────────────────────────────

let storageKey: Buffer | null = null
/** 安卓：启动时注入由 Keystore 解封的主密钥 */
export function setStorageKey(key: Buffer): void { storageKey = key }
function getStorageKey(): Buffer {
  if (storageKey) return storageKey
  const keyPath = join(getServerDataDir(), 'safe-storage.key')
  if (existsSync(keyPath)) {
    storageKey = Buffer.from(readFileSync(keyPath, 'utf8').trim(), 'base64')
  } else {
    storageKey = randomBytes(32)
    writeFileSync(keyPath, storageKey.toString('base64'), { mode: 0o600 })
  }
  return storageKey
}

export const safeStorage = {
  isEncryptionAvailable: (): boolean => true,
  isAsyncEncryptionAvailable: async (): Promise<boolean> => true,
  getSelectedStorageBackend: (): string => (process.env.PROMA_ANDROID === '1' ? 'android_keystore' : 'proma_server_key'),
  setUsePlainTextEncryption: (): void => {},
  encryptString(plain: string): Buffer {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', getStorageKey(), iv)
    const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return Buffer.concat([Buffer.from('PSv1'), iv, tag, enc])
  },
  decryptString(buf: Buffer): string {
    const data = Buffer.from(buf)
    if (data.subarray(0, 4).toString() !== 'PSv1') throw new Error('无法解密：数据不是由本服务器加密的')
    const iv = data.subarray(4, 16)
    const tag = data.subarray(16, 32)
    const decipher = createDecipheriv('aes-256-gcm', getStorageKey(), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data.subarray(32)), decipher.final()]).toString('utf8')
  },
  async encryptStringAsync(plain: string): Promise<Buffer> { return safeStorage.encryptString(plain) },
  async decryptStringAsync(buf: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> {
    return { result: safeStorage.decryptString(buf), shouldReEncrypt: false }
  },
}

// ─────────────────────────────── protocol / session / net ───────────────────────────────

type ProtocolHandler = (request: Request) => Response | Promise<Response>
const protocolHandlers = new Map<string, ProtocolHandler>()

export const protocol = {
  registerSchemesAsPrivileged: (): void => {},
  handle: (scheme: string, handler: ProtocolHandler): void => { protocolHandlers.set(scheme, handler) },
  unhandle: (scheme: string): void => { protocolHandlers.delete(scheme) },
  isProtocolHandled: (scheme: string): boolean => protocolHandlers.has(scheme),
  registerFileProtocol: (): boolean => true,
  registerBufferProtocol: (): boolean => true,
  registerStringProtocol: (): boolean => true,
  registerHttpProtocol: (): boolean => true,
  registerStreamProtocol: (): boolean => true,
  interceptFileProtocol: (): boolean => true,
}

export function getProtocolHandler(scheme: string): ProtocolHandler | undefined {
  return protocolHandlers.get(scheme)
}

function makeSession(partition = ''): Record<string, unknown> {
  const emitter = new EventEmitter()
  const self: Record<string, unknown> = emitter as unknown as Record<string, unknown>
  return Object.assign(emitter as unknown as Record<string, unknown>, {
    __partition: partition,
    __ua: '',
    protocol,
    webRequest: { onBeforeRequest: (): void => {}, onBeforeSendHeaders: (): void => {}, onHeadersReceived: (): void => {}, onCompleted: (): void => {}, onErrorOccurred: (): void => {} },
    setPermissionRequestHandler: (): void => {},
    setPermissionCheckHandler: (): void => {},
    setDevicePermissionHandler: (): void => {},
    setDisplayMediaRequestHandler: (): void => {},
    setUserAgent: (ua: string): void => { self.__ua = ua },
    getUserAgent: (): string => (process.env.PROMA_ANDROID === '1' ? String(self.__ua ?? '') : 'Proma-Server'),
    setProxy: async (): Promise<void> => {},
    resolveProxy: async (): Promise<string> => 'DIRECT',
    closeAllConnections: async (): Promise<void> => {},
    clearStorageData: async (): Promise<void> => {},
    clearCache: async (): Promise<void> => {},
    clearAuthCache: async (): Promise<void> => {},
    flushStorageData: (): void => {},
    setSpellCheckerEnabled: (): void => {},
    setPreloads: (): void => {},
    getPreloads: (): string[] => [],
    cookies: { get: async (): Promise<unknown[]> => [], set: async (): Promise<void> => {}, remove: async (): Promise<void> => {}, flushStore: async (): Promise<void> => {}, on: (): void => {} },
    fetch: (input: string | Request, init?: RequestInit) => net.fetch(input, init),
    getStoragePath: (): string => join(getServerDataDir(), 'userData'),
    isPersistent: (): boolean => true,
    setDownloadPath: (): void => {},
  })
}

let defaultSessionInstance: Record<string, unknown> | null = null
function defaultSessionLazy(): Record<string, unknown> {
  if (!defaultSessionInstance) defaultSessionInstance = makeSession()
  return defaultSessionInstance
}
const partitionSessions = new Map<string, Record<string, unknown>>()
export const session = {
  get defaultSession() { return defaultSessionLazy() },
  fromPartition(partition: string): Record<string, unknown> {
    let s = partitionSessions.get(partition)
    if (!s) { s = makeSession(partition); partitionSessions.set(partition, s) }
    return s
  },
  fromPath(): Record<string, unknown> { return makeSession() },
}

export const net = {
  async fetch(input: string | Request, init?: RequestInit): Promise<Response> {
    const url = typeof input === 'string' ? input : input.url
    if (url.startsWith('file:')) {
      const filePath = fileURLToPath(url)
      const st = statSync(filePath)
      const body = Readable.toWeb(createReadStream(filePath)) as unknown as ReadableStream
      return new Response(body, { status: 200, headers: { 'content-type': mimeFromExt(filePath), 'content-length': String(st.size) } })
    }
    return fetch(input, init)
  },
  isOnline: (): boolean => true,
  request: (): never => { throw unsupported('net.request') },
  get online() { return true },
}

// ─────────────────────────────── utilityProcess / MessageChannelMain ───────────────────────────────

interface PortMessageEvent { data: unknown; ports: unknown[] }

/** 模拟 Electron MessagePortMain。端口可在本进程内配对，也可被"转移"到子进程 */
export class MessagePortMain extends EventEmitter {
  peer: MessagePortMain | null = null
  /** 若此端口已被转移到子进程，则对端写入会经由子进程 IPC 发送 */
  remote: ChildProcess | null = null
  private started = false
  private queue: PortMessageEvent[] = []
  private closed = false

  postMessage(data: unknown): void {
    if (this.closed) return
    const peer = this.peer
    if (!peer) return
    if (peer.remote) {
      if (peer.remote.connected) peer.remote.send({ __promaPort: true, data })
      return
    }
    peer.deliver({ data, ports: [] })
  }
  deliver(event: PortMessageEvent): void {
    if (this.closed) return
    if (!this.started) { this.queue.push(event); return }
    this.emit('message', event)
  }
  start(): void {
    if (this.started) return
    this.started = true
    const queued = this.queue
    this.queue = []
    for (const e of queued) this.emit('message', e)
  }
  close(): void {
    if (this.closed) return
    this.closed = true
    this.emit('close')
    if (this.peer && !this.peer.closed) {
      if (this.peer.remote?.connected) this.peer.remote.send({ __promaPortClose: true })
      this.peer.close()
    }
  }
}

export class MessageChannelMain {
  readonly port1 = new MessagePortMain()
  readonly port2 = new MessagePortMain()
  constructor() {
    this.port1.peer = this.port2
    this.port2.peer = this.port1
  }
}

const liveUtilityChildren = new Set<ChildProcess>()

/** 给所有运行中的子进程（Agent 运行时等）发控制消息，例如网络切换 */
export function broadcastToUtilityChildren(message: Record<string, unknown>): number {
  let n = 0
  for (const c of liveUtilityChildren) {
    try { if (c.connected) { c.send(message); n++ } } catch { /* 子进程正在退出 */ }
  }
  return n
}

class ShimUtilityProcess extends EventEmitter {
  private child: ChildProcess
  private transferredPort: MessagePortMain | null = null

  constructor(modulePath: string, args: string[] = [], options: { env?: NodeJS.ProcessEnv; serviceName?: string; cwd?: string; stdio?: unknown; execArgv?: string[] } = {}) {
    super()
    const memLimit = process.env.PROMA_CHILD_MAX_OLD_SPACE_MB
    this.child = fork(modulePath, args, {
      env: { ...(options.env ?? process.env), PROMA_UTILITY_SERVICE: options.serviceName ?? '' },
      cwd: options.cwd,
      serialization: 'advanced',
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      execArgv: [...(options.execArgv ?? []), ...(memLimit ? [`--max-old-space-size=${memLimit}`] : [])],
    })
    liveUtilityChildren.add(this.child)
    this.child.on('spawn', () => this.emit('spawn'))
    this.child.on('exit', (code, signal) => {
      liveUtilityChildren.delete(this.child)
      this.transferredPort?.peer?.close()
      // 被信号结束（系统清理后台 / OOM / 幻影进程限制）时按 shell 约定报告 128+信号值，便于上层给出准确提示
      const sigNum = signal ? (osConstants.signals as Record<string, number>)[signal] ?? 0 : 0
      this.emit('exit', code ?? (sigNum ? 128 + sigNum : 0))
    })
    this.child.on('error', (err) => this.emit('error', 'FatalError', String(err), ''))
    this.child.on('message', (msg: unknown) => {
      const m = msg as { __promaPort?: boolean; __promaParent?: boolean; __promaPortClose?: boolean; data?: unknown }
      if (m?.__promaPort) {
        this.transferredPort?.peer?.deliver({ data: m.data, ports: [] })
      } else if (m?.__promaPortClose) {
        this.transferredPort?.peer?.close()
      } else if (m?.__promaParent) {
        this.emit('message', m.data)
      }
    })
  }
  get pid(): number | undefined { return this.child.pid }
  postMessage(data: unknown, transfer?: MessagePortMain[]): void {
    const port = transfer?.[0]
    if (port) {
      port.remote = this.child
      this.transferredPort = port
      this.child.send({ __promaTransfer: true, data })
      return
    }
    this.child.send({ __promaParent: true, data })
  }
  kill(): boolean { return this.child.kill() }
}

export const utilityProcess = {
  fork(modulePath: string, args?: string[], options?: ConstructorParameters<typeof ShimUtilityProcess>[2]): ShimUtilityProcess {
    return new ShimUtilityProcess(modulePath, args, options)
  },
}
export type UtilityProcess = ShimUtilityProcess

// ─────────────────────────────── 其他 ───────────────────────────────

export const contextBridge = { exposeInMainWorld: (): void => {} }
export const ipcRenderer = new EventEmitter()
export const webUtils = { getPathForFile: (): string => '' }

import { constants as osConstants } from 'node:os'
import { installAndroidOverrides } from '../android/overrides'
installAndroidOverrides({ dialog, shell, clipboard, Notification: Notification as never, safeStorage, nativeTheme: nativeTheme as never })

const electron = {
  app, BrowserWindow, BrowserView, WebContentsView, WebContents, ipcMain, dialog, shell, clipboard, Notification, screen,
  nativeTheme, nativeImage, Menu, MenuItem, Tray, globalShortcut, powerMonitor, powerSaveBlocker, systemPreferences,
  safeStorage, protocol, session, net, utilityProcess, MessageChannelMain, MessagePortMain, crashReporter, autoUpdater,
  contentTracing, desktopCapturer, inAppPurchase, webFrameMain, contextBridge, ipcRenderer, webUtils,
}
export default electron
