/**
 * 安卓版受管浏览器：用宿主的系统 WebView 实现 Electron WebContentsView / webContents / debugger。
 *
 * 目标是让上游 browser-controller.ts（15 个 Browser* 工具的全部语义：observe/find/click/hover/drag/
 * fill/press/wait/act/dom_action/scroll/extract/select_option/upload/evaluate/screenshot/tabs/navigate…）
 * **原样运行**，而不是重写一套近似实现：
 *
 *  - 每个 WebContentsView ⇒ 宿主里一个 android.webkit.WebView（BrowserManager.kt），按 renderer
 *    BrowserSlot 上报的 bounds 叠加在界面 WebView 之上；用户可直接触摸操作。
 *  - webContents.debugger ⇒ 真正的 Chrome DevTools Protocol：系统 WebView 开启调试后在抽象套接字
 *    `webview_devtools_remote_<pid>` 上提供与 Chromium 相同的 CDP（Accessibility / DOM / Input /
 *    Runtime / Overlay / Page），Chromium 只允许同 UID（本应用）与 adb shell 连接。
 *  - 导航事件、标题、favicon、弹窗（window.open）、下载由宿主推送 `browser.event`。
 *
 * 宿主方法：browser.create / loadUrl / goBack / goForward / reload / stop / destroy / setBounds /
 * setVisible / capture / download / devtoolsSocket。
 */
import { EventEmitter } from 'node:events'
import { connect } from 'node:net'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { host } from './host-client'

interface Rect { x: number; y: number; width: number; height: number }
interface HostBrowserEvent { viewId: string; type: string; [k: string]: unknown }

const views = new Map<string, AndroidWebContents>()
let eventsBound = false
function bindEvents(): void {
  if (eventsBound) return
  eventsBound = true
  host.on('event:browser.event', (data: HostBrowserEvent) => {
    const wc = views.get(data.viewId)
    if (wc) wc._onHostEvent(data)
    else if (data.type === 'popup') {
      // 来源 tab 已不存在：宿主会自动回收孤儿弹窗
      void host.call('browser.destroy', { viewId: String(data.popupViewId ?? '') }).catch(() => undefined)
    }
  })
  host.on('connected', () => {
    // 宿主（Activity 重建 / 进程重启）后 WebView 不复存在，通知所有 tab 销毁，由 controller 清理
    void host.call<{ viewIds: string[] }>('browser.list', {}).then((r) => {
      const alive = new Set(r?.viewIds ?? [])
      for (const [id, wc] of views) if (!alive.has(id)) wc._markDestroyed()
    }).catch(() => undefined)
  })
}

// ───────────────────────────── DevTools 套接字发现 ─────────────────────────────

interface CdpTarget { id: string; url: string; title: string; type: string; webSocketDebuggerUrl?: string; description?: string }
let devtoolsSocketName: string | null = null
const claimedTargets = new Map<string, string>() // targetId → viewId

async function getDevtoolsSocket(): Promise<string> {
  if (devtoolsSocketName) return devtoolsSocketName
  const r = await host.call<{ name: string }>('browser.devtoolsSocket', {}, 15_000)
  devtoolsSocketName = r.name
  return r.name
}

function devtoolsHttp(path: string): Promise<string> {
  return getDevtoolsSocket().then((name) => new Promise<string>((resolve, reject) => {
    const sock = connect({ path: `\0${name}` })
    let data = ''
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('DevTools 套接字无响应')) }, 5000)
    sock.on('connect', () => sock.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`))
    sock.setEncoding('utf8')
    sock.on('data', (c: string) => { data += c })
    sock.on('error', (e) => { clearTimeout(timer); reject(e) })
    sock.on('close', () => {
      clearTimeout(timer)
      const idx = data.indexOf('\r\n\r\n')
      let body = idx >= 0 ? data.slice(idx + 4) : data
      if (/transfer-encoding:\s*chunked/i.test(data.slice(0, idx))) body = dechunk(body)
      resolve(body)
    })
  }))
}

function dechunk(s: string): string {
  let out = ''
  let i = 0
  while (i < s.length) {
    const nl = s.indexOf('\r\n', i)
    if (nl < 0) break
    const len = parseInt(s.slice(i, nl), 16)
    if (!len) break
    out += s.slice(nl + 2, nl + 2 + len)
    i = nl + 2 + len + 2
  }
  return out
}

async function listTargets(): Promise<CdpTarget[]> {
  const body = await devtoolsHttp('/json/list')
  try { return (JSON.parse(body) as CdpTarget[]).filter((t) => t.type === 'page') } catch { return [] }
}

/** 串行化目标认领，避免两个新 WebView 同时出现时认错 */
let claimTail: Promise<unknown> = Promise.resolve()

async function claimTarget(viewId: string, marker: string | null, expectUrl: string | null): Promise<CdpTarget> {
  const run = async (): Promise<CdpTarget> => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const targets = (await listTargets()).filter((t) => !claimedTargets.has(t.id) && t.webSocketDebuggerUrl)
      // 1) 标记匹配（新建 tab：宿主在 about:blank 上写入 window.__promaViewMarker）
      if (marker) {
        for (const t of targets.filter((x) => x.url === 'about:blank' || x.url === '')) {
          const ok = await probeMarker(t, marker).catch(() => false)
          if (ok) { claimedTargets.set(t.id, viewId); return t }
        }
      }
      // 2) 弹窗：唯一未认领目标且 URL 吻合
      if (!marker) {
        const byUrl = targets.filter((t) => expectUrl && (t.url === expectUrl || t.url.startsWith(expectUrl)))
        const pick = byUrl.length === 1 ? byUrl[0] : targets.length === 1 ? targets[0] : undefined
        if (pick) { claimedTargets.set(pick.id, viewId); return pick }
      }
      await new Promise((r) => setTimeout(r, 150))
    }
    throw new Error('未能定位浏览器标签的调试目标')
  }
  const p = claimTail.then(run, run)
  claimTail = p.catch(() => undefined)
  return p
}

async function probeMarker(t: CdpTarget, marker: string): Promise<boolean> {
  const ws = await openWs(t)
  try {
    const r = await wsCommand(ws, 1, 'Runtime.evaluate', { expression: 'window.__promaViewMarker || ""', returnByValue: true }) as { result?: { value?: unknown } }
    const ok = r?.result?.value === marker
    if (ok) await wsCommand(ws, 2, 'Runtime.evaluate', { expression: 'delete window.__promaViewMarker' }).catch(() => undefined)
    return ok
  } finally { ws.close() }
}

async function openWs(t: CdpTarget): Promise<WebSocket> {
  const name = await getDevtoolsSocket()
  const path = new URL(t.webSocketDebuggerUrl!.replace(/^ws:\/\/\//, 'ws://localhost/')).pathname
  return new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost${path}`, {
      createConnection: () => connect({ path: `\0${name}` }),
      perMessageDeflate: false,
      maxPayload: 256 * 1024 * 1024,
    } as WebSocket.ClientOptions)
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('DevTools 连接超时')) }, 5000)
    ws.once('open', () => { clearTimeout(timer); resolve(ws) })
    ws.once('error', (e: Error) => { clearTimeout(timer); reject(e) })
  })
}

function wsCommand(ws: WebSocket, id: number, method: string, params?: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const onMsg = (raw: WebSocket.RawData): void => {
      let m: { id?: number; result?: unknown; error?: { message: string } }
      try { m = JSON.parse(raw.toString()) } catch { return }
      if (m.id !== id) return
      ws.off('message', onMsg)
      if (m.error) reject(new Error(m.error.message)); else resolve(m.result)
    }
    ws.on('message', onMsg)
    ws.send(JSON.stringify({ id, method, params: params ?? {} }))
  })
}

// ───────────────────────────── debugger（真实 CDP） ─────────────────────────────

class AndroidDebugger extends EventEmitter {
  private attached = false
  private ws: WebSocket | null = null
  private connecting: Promise<WebSocket> | null = null
  private seq = 0
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  target: CdpTarget | null = null

  constructor(private readonly wc: AndroidWebContents) { super() }

  attach(_version?: string): void {
    if (this.attached) throw new Error('Debugger is already attached to the target')
    this.attached = true
    // Electron 的 attach 是同步的；连接在第一条命令前异步完成
    this.connecting = null
  }
  isAttached(): boolean { return this.attached && !this.wc.isDestroyed() }
  detach(): void {
    this.attached = false
    this.connecting = null
    const ws = this.ws
    this.ws = null
    for (const p of this.pending.values()) p.reject(new Error('调试通道已断开'))
    this.pending.clear()
    try { ws?.close() } catch { /* ignore */ }
    this.emit('detach', {}, 'target closed')
  }

  private async connection(): Promise<WebSocket> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return this.ws
    if (!this.connecting) {
      this.connecting = (async () => {
        await this.wc._ready
        if (!this.target) this.target = await claimTarget(this.wc.viewId, this.wc._marker, this.wc._popupUrl)
        const ws = await openWs(this.target)
        ws.on('message', (raw: WebSocket.RawData) => {
          let m: { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: unknown }
          try { m = JSON.parse(raw.toString()) } catch { return }
          if (typeof m.id === 'number') {
            const p = this.pending.get(m.id)
            if (!p) return
            this.pending.delete(m.id)
            if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result ?? {})
          } else if (m.method) {
            this.emit('message', {}, m.method, m.params)
          }
        })
        ws.on('close', () => {
          if (this.ws === ws) { this.ws = null; this.connecting = null }
          for (const p of this.pending.values()) p.reject(new Error('调试通道已断开'))
          this.pending.clear()
        })
        ws.on('error', () => undefined)
        this.ws = ws
        return ws
      })()
      this.connecting.catch(() => { this.connecting = null })
    }
    return this.connecting
  }

  async sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (!this.attached) throw new Error('Debugger is not attached to the target')
    const ws = await this.connection()
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params: params ?? {} }), (err?: Error) => {
        if (err) { this.pending.delete(id); reject(err) }
      })
    })
  }

  _release(): void {
    if (this.target) claimedTargets.delete(this.target.id)
    try { this.ws?.close() } catch { /* ignore */ }
    this.ws = null
    this.attached = false
  }
}

// ───────────────────────────── webContents ─────────────────────────────

type WindowOpenHandler = (details: { url: string; frameName: string; features: string; disposition: string; referrer: { url: string; policy: string } }) =>
  { action: 'deny' } | { action: 'allow'; outlivesOpener?: boolean; createWindow?: (options: Record<string, unknown>) => AndroidWebContents; overrideBrowserWindowOptions?: unknown }

let nextWcId = 10_000

export class AndroidWebContents extends EventEmitter {
  readonly id = nextWcId++
  readonly viewId: string
  readonly debugger: AndroidDebugger
  readonly session: Record<string, unknown>
  _ready: Promise<void>
  _marker: string | null = null
  _popupUrl: string | null = null
  private destroyed = false
  private url = ''
  private title = ''
  private loading = false
  private backable = false
  private forwardable = false
  private openHandler: WindowOpenHandler | null = null
  private tail: Promise<unknown> = Promise.resolve()
  readonly mainFrame = { url: '', routingId: 1, processId: process.pid }

  constructor(session: Record<string, unknown>, adopt?: { viewId: string; url: string }) {
    super()
    this.setMaxListeners(0)
    bindEvents()
    this.session = session
    this.debugger = new AndroidDebugger(this)
    if (adopt) {
      this.viewId = adopt.viewId
      this._popupUrl = adopt.url
      this.url = adopt.url
      this._ready = Promise.resolve()
    } else {
      this.viewId = `v-${randomUUID()}`
      this._marker = randomUUID()
      this._ready = host.call('browser.create', {
        viewId: this.viewId,
        marker: this._marker,
        partition: String((session as { __partition?: string }).__partition ?? ''),
        userAgent: String((session as { __ua?: string }).__ua ?? ''),
      }, 30_000).then(() => undefined)
      this._ready.catch((e) => { console.warn('[安卓浏览器] 创建 WebView 失败:', e); this._markDestroyed() })
    }
    views.set(this.viewId, this)
  }

  /** 宿主调用串行化（保证 create → loadUrl → setBounds 的顺序） */
  private q<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.tail.then(() => this._ready).then(fn)
    this.tail = p.catch(() => undefined)
    return p
  }

  _onHostEvent(e: HostBrowserEvent): void {
    if (this.destroyed) return
    const str = (k: string): string => (typeof e[k] === 'string' ? (e[k] as string) : '')
    if (typeof e.canGoBack === 'boolean') this.backable = e.canGoBack
    if (typeof e.canGoForward === 'boolean') this.forwardable = e.canGoForward
    switch (e.type) {
      case 'did-start-loading': this.loading = true; this.emit('did-start-loading'); break
      case 'did-stop-loading': this.loading = false; if (str('url')) this.url = str('url'); this.emit('did-stop-loading'); this.emit('did-finish-load'); break
      case 'will-navigate': {
        const evt = { defaultPrevented: false, preventDefault(): void { this.defaultPrevented = true } }
        this.emit('will-navigate', evt, str('url'))
        break
      }
      case 'did-navigate': this.url = str('url'); this.mainFrame.url = this.url; this.emit('did-navigate', {}, this.url, 200, 'OK'); break
      case 'did-navigate-in-page': this.url = str('url'); this.mainFrame.url = this.url; this.emit('did-navigate-in-page', {}, this.url, true); break
      case 'page-title-updated': this.title = str('title'); this.emit('page-title-updated', { preventDefault(): void {} }, this.title, true); break
      case 'page-favicon-updated': this.emit('page-favicon-updated', {}, Array.isArray(e.urls) ? e.urls : []); break
      case 'did-fail-load': this.loading = false; this.emit('did-fail-load', {}, Number(e.errorCode ?? -2), str('description'), str('url'), true); break
      case 'focus': this.emit('focus'); break
      case 'render-process-gone': this.emit('render-process-gone', {}, { reason: str('reason') || 'crashed', exitCode: 0 }); this._markDestroyed(); break
      case 'destroyed': this._markDestroyed(); break
      case 'popup': this.handlePopup(str('popupViewId'), str('url')); break
      case 'download': this.handleDownload(e); break
      default: break
    }
  }

  private handlePopup(popupViewId: string, url: string): void {
    const deny = (): void => { void host.call('browser.destroy', { viewId: popupViewId }).catch(() => undefined) }
    if (!this.openHandler) { deny(); return }
    let decision: ReturnType<WindowOpenHandler>
    try {
      decision = this.openHandler({ url, frameName: '', features: '', disposition: 'foreground-tab', referrer: { url: this.url, policy: 'strict-origin-when-cross-origin' } })
    } catch { deny(); return }
    if (decision.action !== 'allow' || !decision.createWindow) { deny(); return }
    try {
      decision.createWindow({ __androidAdopt: { viewId: popupViewId, url } })
    } catch (err) { console.warn('[安卓浏览器] 弹窗接管失败:', err); deny() }
  }

  private handleDownload(e: HostBrowserEvent): void {
    const s = this.session as unknown as EventEmitter
    const url = String(e.url ?? '')
    const item = new AndroidDownloadItem(url, String(e.filename ?? 'download'), String(e.mimeType ?? ''), Number(e.contentLength ?? 0), String(e.userAgent ?? ''), String(e.contentDisposition ?? ''))
    if (s.listenerCount('will-download') === 0) { item.cancel(); return }
    s.emit('will-download', { preventDefault(): void { item.cancel() } }, item, this)
    // 若监听器没有暂停也没有取消，Electron 默认会开始下载
    setImmediate(() => item._autoStart())
  }

  _markDestroyed(): void {
    if (this.destroyed) return
    this.destroyed = true
    views.delete(this.viewId)
    this.debugger._release()
    this.emit('destroyed')
  }

  // —— Electron WebContents API ——
  isDestroyed(): boolean { return this.destroyed }
  destroy(): void { this.close() }
  close(): void {
    if (this.destroyed) return
    void this.q(() => host.call('browser.destroy', { viewId: this.viewId })).catch(() => undefined)
    this._markDestroyed()
  }
  getURL(): string { return this.url }
  getTitle(): string { return this.title || this.url }
  isLoading(): boolean { return this.loading }
  isLoadingMainFrame(): boolean { return this.loading }
  isCrashed(): boolean { return false }
  canGoBack(): boolean { return this.backable }
  canGoForward(): boolean { return this.forwardable }
  readonly navigationHistory = {
    canGoBack: (): boolean => this.backable,
    canGoForward: (): boolean => this.forwardable,
    goBack: (): void => this.goBack(),
    goForward: (): void => this.goForward(),
  }

  loadURL(url: string, _options?: unknown): Promise<void> {
    return this.q(async () => {
      const r = await host.call<{ ok: boolean; errorCode?: number; description?: string }>('browser.loadUrl', { viewId: this.viewId, url }, 60_000)
      if (r && r.ok === false) {
        const err = new Error(`ERR_FAILED (${r.errorCode ?? -2}) loading '${url}'${r.description ? `: ${r.description}` : ''}`) as Error & { code?: string; errno?: number }
        err.code = 'ERR_FAILED'
        err.errno = r.errorCode ?? -2
        throw err
      }
    })
  }
  goBack(): void { void this.q(() => host.call('browser.goBack', { viewId: this.viewId })).catch(() => undefined) }
  goForward(): void { void this.q(() => host.call('browser.goForward', { viewId: this.viewId })).catch(() => undefined) }
  reload(): void { void this.q(() => host.call('browser.reload', { viewId: this.viewId })).catch(() => undefined) }
  reloadIgnoringCache(): void { this.reload() }
  stop(): void { void this.q(() => host.call('browser.stop', { viewId: this.viewId })).catch(() => undefined) }
  setWindowOpenHandler(h: WindowOpenHandler): void { this.openHandler = h }

  async executeJavaScript(code: string, _userGesture?: boolean): Promise<unknown> {
    if (!this.debugger.isAttached()) this.debugger.attach('1.3')
    const r = await this.debugger.sendCommand('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: true }) as { result?: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } }
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'Script failed to execute')
    return r.result?.value
  }

  async capturePage(): Promise<import('../shim/electron-main').NativeImage> {
    const { NativeImage } = await import('../shim/electron-main')
    // 优先 CDP（与桌面同源的合成结果）；页面未挂到窗口时退回宿主绘制
    try {
      if (!this.debugger.isAttached()) this.debugger.attach('1.3')
      const r = await this.debugger.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true }) as { data?: string }
      if (r?.data) return NativeImage.createFromBuffer(Buffer.from(r.data, 'base64'))
    } catch { /* fall back */ }
    const r = await this.q(() => host.call<{ base64: string }>('browser.capture', { viewId: this.viewId }, 15_000))
    return NativeImage.createFromBuffer(Buffer.from(r?.base64 ?? '', 'base64'))
  }

  send(): void { /* 受管网页没有 preload，不接收 IPC */ }
  focus(): void { void this.q(() => host.call('browser.focus', { viewId: this.viewId })).catch(() => undefined) }
  isFocused(): boolean { return false }
  getZoomFactor(): number { return 1 }
  setZoomFactor(): void {}
  getZoomLevel(): number { return 0 }
  setZoomLevel(): void {}
  setAudioMuted(): void {}
  isAudioMuted(): boolean { return false }
  setBackgroundThrottling(): void {}
  getUserAgent(): string { return '' }
  setUserAgent(): void {}
  openDevTools(): void {}
  closeDevTools(): void {}
  isDevToolsOpened(): boolean { return false }
  getProcessId(): number { return process.pid }
  getOSProcessId(): number { return process.pid }
  insertCSS(): Promise<string> { return Promise.resolve('') }
  setIgnoreMenuShortcuts(): void {}
  invalidate(): void {}
  copy(): void {}
  paste(): void {}
  cut(): void {}
  selectAll(): void {}
  undo(): void {}
  redo(): void {}

  // 视图操作（供 WebContentsView 使用）
  _setBounds(b: Rect): void { void this.q(() => host.call('browser.setBounds', { viewId: this.viewId, ...b })).catch(() => undefined) }
  _setVisible(v: boolean): void { void this.q(() => host.call('browser.setVisible', { viewId: this.viewId, visible: v })).catch(() => undefined) }
}

class AndroidDownloadItem extends EventEmitter {
  private savePath = ''
  private state: 'pending' | 'paused' | 'progressing' | 'cancelled' | 'completed' | 'interrupted' = 'pending'
  constructor(private url: string, private filename: string, private mime: string, private total: number, private ua: string, private disposition: string) { super() }
  getURL(): string { return this.url }
  getFilename(): string { return this.filename }
  getMimeType(): string { return this.mime }
  getTotalBytes(): number { return this.total }
  getReceivedBytes(): number { return this.state === 'completed' ? this.total : 0 }
  setSavePath(p: string): void { this.savePath = p }
  getSavePath(): string { return this.savePath }
  isPaused(): boolean { return this.state === 'paused' }
  pause(): void { if (this.state === 'pending') this.state = 'paused' }
  canResume(): boolean { return this.state === 'paused' }
  getState(): string { return this.state === 'pending' || this.state === 'paused' ? 'progressing' : this.state }
  cancel(): void {
    if (this.state === 'completed' || this.state === 'cancelled') return
    this.state = 'cancelled'
    this.emit('done', {}, 'cancelled')
  }
  resume(): void { if (this.state === 'paused' || this.state === 'pending') this.start() }
  _autoStart(): void { if (this.state === 'pending') this.start() }
  private start(): void {
    this.state = 'progressing'
    host.call<{ ok: boolean; path?: string }>('browser.download', {
      url: this.url, fileName: this.savePath ? this.savePath.split('/').pop() : this.filename,
      mimeType: this.mime, userAgent: this.ua, contentDisposition: this.disposition,
    }, 30 * 60_000).then((r) => {
      this.state = r?.ok ? 'completed' : 'interrupted'
      if (r?.path) this.savePath = r.path
      this.emit('done', {}, this.state)
    }).catch(() => { this.state = 'interrupted'; this.emit('done', {}, 'interrupted') })
  }
}

// ───────────────────────────── WebContentsView ─────────────────────────────

export function createAndroidWebContentsViewClass(sessionFor: (partition: string | undefined) => Record<string, unknown>) {
  return class AndroidWebContentsView {
    readonly webContents: AndroidWebContents
    private bounds: Rect = { x: 0, y: 0, width: 0, height: 0 }
    private visible = true
    readonly __androidView = true
    constructor(options: { webPreferences?: { partition?: string }; __androidAdopt?: { viewId: string; url: string } } & Record<string, unknown> = {}) {
      const s = sessionFor(options.webPreferences?.partition)
      this.webContents = new AndroidWebContents(s, options.__androidAdopt)
    }
    setBounds(b: Rect): void { this.bounds = { ...b }; this.webContents._setBounds(this.bounds) }
    getBounds(): Rect { return { ...this.bounds } }
    setVisible(v: boolean): void { this.visible = v; this.webContents._setVisible(v) }
    getVisible(): boolean { return this.visible }
    setBackgroundColor(): void {}
    setBorderRadius(): void {}
  }
}

/** 主窗口 contentView 的 add/removeChildView 映射为叠加层显示/隐藏 */
export function isAndroidView(v: unknown): v is { webContents: AndroidWebContents; setVisible(v: boolean): void } {
  return !!v && typeof v === 'object' && (v as { __androidView?: boolean }).__androidView === true
}
