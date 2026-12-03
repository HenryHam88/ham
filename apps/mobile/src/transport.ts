/**
 * 与 Proma Server 的 WebSocket 连接：断线自动重连、错过事件补发、调用排队。
 * 协议说明见 apps/server/src/gateway.ts。
 */
import { getClientId, isNativeApp, type ConnectionSettings } from './settings'

export type ConnState = 'connecting' | 'online' | 'offline' | 'auth-failed'
type Listener = (...args: unknown[]) => void

interface PendingCall { channel: string; args: unknown[]; resolve: (v: unknown) => void; reject: (e: Error) => void; sent: boolean }

export interface WelcomeInfo { protocol: number; appVersion: string; serverVersion: string; bootId: string; terminalEnabled: boolean }
export interface ServerRequest { i: string; k: string; p: unknown }
export interface ServerNotice { k: string; p: Record<string, unknown> }

export const CLIENT_PROTOCOL = 1

export class Transport {
  private ws: WebSocket | null = null
  private state: ConnState = 'connecting'
  private listeners = new Map<string, Set<Listener>>()
  private pending = new Map<number, PendingCall>()
  private nextId = 1
  private lastSeq: number | undefined
  private bootId: string | undefined
  private backoff = 1000
  private reconnectTimer: number | undefined
  private pingTimer: number | undefined
  private lastPong = Date.now()
  private lastTick = Date.now()
  private probeTimer: number | undefined
  private probeAnswered = true
  private everConnected = false
  readonly clientId = getClientId()
  welcome: WelcomeInfo | null = null

  onState: (s: ConnState, detail?: string) => void = () => {}
  onRequest: (r: ServerRequest) => void = () => {}
  onRequestDone: (id: string) => void = () => {}
  onNotice: (n: ServerNotice) => void = () => {}
  /** 服务器重启或离线太久无法补发事件时调用（默认整页重新加载） */
  onResync: () => void = () => location.reload()

  constructor(public conn: ConnectionSettings) {
    window.addEventListener('online', () => this.resume('online'))
    window.addEventListener('pageshow', () => this.resume('pageshow'))
    window.addEventListener('focus', () => this.resume('focus'))
    document.addEventListener('visibilitychange', () => {
      this.sendRaw({ t: 'state', visible: document.visibilityState === 'visible' })
      if (document.visibilityState === 'visible') this.resume('visible')
    })
  }

  get base(): string { return this.conn.serverUrl }
  get connState(): ConnState { return this.state }

  /** 首次连接：成功后 resolve；令牌错误时 reject */
  start(): Promise<WelcomeInfo> {
    return new Promise((resolve, reject) => {
      const prev = this.onState
      this.onState = (s, d) => {
        prev(s, d)
        if (s === 'online' && this.welcome) resolve(this.welcome)
        if (s === 'auth-failed') reject(new Error(d || '访问令牌无效'))
      }
      this.open()
    })
  }

  private setState(s: ConnState, detail?: string): void {
    this.state = s
    this.onState(s, detail)
  }

  private open(): void {
    window.clearTimeout(this.reconnectTimer)
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return
    this.setState('connecting')
    const url = this.base.replace(/^http/i, 'ws') + '/api/ws'
    let ws: WebSocket
    try { ws = new WebSocket(url) } catch (e) { this.scheduleReconnect(String(e)); return }
    this.ws = ws
    ws.onopen = () => {
      ws.send(JSON.stringify({
        t: 'hello', token: this.conn.token, clientId: this.clientId, lastSeq: this.lastSeq, protocol: CLIENT_PROTOCOL,
        visible: document.visibilityState === 'visible',
        device: { platform: isNativeApp() ? 'android-app' : 'browser', name: navigator.userAgent.slice(0, 80) },
      }))
    }
    ws.onmessage = (e) => this.onMessage(String(e.data))
    ws.onclose = (e) => {
      if (this.ws !== ws) return
      this.handleClosed(e.code, e.reason || `连接已断开（${e.code}）`)
    }
    ws.onerror = () => { /* 由 onclose 处理 */ }
  }

  /** 连接已断（onclose，或判定为死连接后主动丢弃）：清理并按需重连 */
  private handleClosed(code: number, reason: string, reconnectImmediately = false): void {
    this.ws = null
    window.clearInterval(this.pingTimer)
    window.clearTimeout(this.probeTimer)
    // 已发出但未返回的调用无法确认结果：拒绝，让界面提示重试
    for (const [id, p] of this.pending) {
      if (p.sent) { this.pending.delete(id); p.reject(new Error('与服务器的连接中断，请求结果未知，请重试')) }
    }
    if (code === 4003) { this.setState('auth-failed', '访问令牌无效或已被重置'); return }
    if (code === 4004) { this.setState('offline', '本页面已在另一个窗口重新连接'); return }
    if (reconnectImmediately) { this.backoff = 1000; this.setState('offline', reason); this.open(); return }
    this.scheduleReconnect(reason)
  }

  /**
   * 丢弃疑似死掉的连接：不等待 onclose（Chromium 对无响应的连接关闭握手可能等很久，
   * 期间 this.ws 非空会挡住重连），立即按断线处理。
   */
  private dropSocket(reason: string, reconnectImmediately: boolean): void {
    const ws = this.ws
    if (!ws) return
    ws.onopen = null; ws.onmessage = null; ws.onclose = null; ws.onerror = null
    try { ws.close(4000, 'stale') } catch { /* 忽略 */ }
    this.handleClosed(1006, reason, reconnectImmediately)
  }

  /**
   * 回到前台 / 网络恢复：没有连接就立即重连；有连接则发 ping 探活，3 秒没有回应视为死连接并立即重连。
   */
  resume(_why = 'resume'): void {
    if (this.state === 'auth-failed') return
    if (!this.ws) { this.backoff = 1000; this.open(); return }
    if (this.ws.readyState !== WebSocket.OPEN) {
      if (this.ws.readyState === WebSocket.CONNECTING) return
      this.dropSocket('连接已关闭，正在重连', true)
      return
    }
    this.probe()
  }

  private probe(timeoutMs = 3000): void {
    if (this.probeTimer !== undefined) return
    const ws = this.ws
    this.probeAnswered = false
    try { ws?.send(JSON.stringify({ t: 'ping' })) } catch { this.dropSocket('连接已失效，正在重连', true); return }
    this.probeTimer = window.setTimeout(() => {
      this.probeTimer = undefined
      if (this.ws === ws && !this.probeAnswered) this.dropSocket('连接无响应，正在重连', true)
    }, timeoutMs)
  }

  private scheduleReconnect(reason: string): void {
    this.setState('offline', reason)
    window.clearTimeout(this.reconnectTimer)
    this.reconnectTimer = window.setTimeout(() => this.open(), this.backoff)
    this.backoff = Math.min(this.backoff * 2, 15000)
  }

  reconnectNow(): void { this.resume('reconnect') }

  private onMessage(text: string): void {
    let m: Record<string, unknown>
    try { m = JSON.parse(text, reviver) as Record<string, unknown> } catch { return }
    switch (m.t) {
      case 'welcome': {
        const w = m as unknown as WelcomeInfo & { seq: number; resync: boolean }
        const serverRestarted = this.bootId !== undefined && this.bootId !== w.bootId
        this.welcome = w
        this.bootId = w.bootId
        this.backoff = 1000
        if (this.lastSeq === undefined) this.lastSeq = w.seq
        this.setState('online')
        this.startPing()
        // 重新发送断线期间排队的调用
        for (const [id, p] of this.pending) if (!p.sent) this.dispatchCall(id, p)
        if (this.everConnected && (w.resync || serverRestarted)) this.onResync()
        this.everConnected = true
        return
      }
      case 'auth-failed': {
        const locked = m.locked === true
        this.setState('auth-failed', locked ? `尝试次数过多，请 ${m.retryAfter} 秒后再试` : '访问令牌无效')
        return
      }
      case 'ev': {
        if (typeof m.s === 'number') this.lastSeq = m.s
        const set = this.listeners.get(String(m.c))
        if (set) for (const l of [...set]) { try { l({ sender: null }, ...(m.a as unknown[])) } catch (err) { console.error('[transport] 事件处理失败', m.c, err) } }
        return
      }
      case 'res': {
        const p = this.pending.get(m.i as number)
        if (!p) return
        this.pending.delete(m.i as number)
        if (m.ok) p.resolve(m.v)
        else p.reject(new Error(String((m.e as { message?: string })?.message ?? '未知错误')))
        return
      }
      case 'req': this.onRequest(m as unknown as ServerRequest); return
      case 'req-done': this.onRequestDone(String(m.i)); return
      case 'notice': this.onNotice(m as unknown as ServerNotice); return
      case 'pong':
        this.lastPong = Date.now()
        this.probeAnswered = true
        if (this.probeTimer !== undefined) { window.clearTimeout(this.probeTimer); this.probeTimer = undefined }
        return
    }
  }

  private startPing(): void {
    window.clearInterval(this.pingTimer)
    this.lastPong = Date.now()
    this.lastTick = Date.now()
    this.pingTimer = window.setInterval(() => {
      const now = Date.now()
      const paused = now - this.lastTick > 30000
      this.lastTick = now
      // 页面在后台被暂停过：积压的 pong 可能还没处理，不能据此判死；改为立即探活
      if (paused) { this.probe(); return }
      if (now - this.lastPong > 45000) { this.dropSocket('心跳超时，正在重连', false); return }
      this.sendRaw({ t: 'ping' })
    }, 15000)
  }

  private sendRaw(frame: unknown): boolean {
    if (this.ws?.readyState === WebSocket.OPEN && this.state === 'online') {
      this.ws.send(JSON.stringify(frame))
      return true
    }
    return false
  }

  private dispatchCall(id: number, p: PendingCall): void {
    if (this.sendRaw({ t: 'inv', i: id, c: p.channel, a: p.args })) p.sent = true
  }

  invoke(channel: string, args: unknown[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const p: PendingCall = { channel, args: sanitizeArgs(args), resolve, reject, sent: false }
      this.pending.set(id, p)
      this.dispatchCall(id, p)
    })
  }

  send(channel: string, args: unknown[]): void {
    this.sendRaw({ t: 'send', c: channel, a: sanitizeArgs(args) })
  }

  respond(id: string, value: unknown): void {
    this.sendRaw({ t: 'reqres', i: id, v: value })
  }

  /** ipcRenderer.sendSync：同步 XHR（只用于退出前保存设置/草稿等极少数场景） */
  sendSync(channel: string, args: unknown[]): unknown {
    try {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `${this.base}/api/ipc-sync`, false)
      xhr.setRequestHeader('Content-Type', 'application/json')
      xhr.setRequestHeader('Authorization', `Bearer ${this.conn.token}`)
      xhr.send(JSON.stringify({ clientId: this.clientId, c: channel, a: sanitizeArgs(args) }))
      if (xhr.status !== 200) return undefined
      return (JSON.parse(xhr.responseText, reviver) as { v: unknown }).v
    } catch {
      return undefined
    }
  }

  on(channel: string, l: Listener): void {
    let set = this.listeners.get(channel)
    if (!set) { set = new Set(); this.listeners.set(channel, set) }
    set.add(l)
  }
  off(channel: string, l: Listener): void { this.listeners.get(channel)?.delete(l) }
  removeAll(channel?: string): void { if (channel) this.listeners.delete(channel); else this.listeners.clear() }

  absoluteUrl(path: string): string {
    return /^https?:/i.test(path) ? path : `${this.base}${path.startsWith('/') ? '' : '/'}${path}`
  }

  async fetchApi(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set('Authorization', `Bearer ${this.conn.token}`)
    return fetch(this.absoluteUrl(path), { ...init, headers })
  }
}

let currentBase = ''
export function setRewriteBase(base: string): void { currentBase = base }

/** 服务器返回的数据：还原二进制；把 proma-file:// 预览链接改写为服务器 HTTP 地址 */
function reviver(_key: string, v: unknown): unknown {
  if (typeof v === 'string' && v.includes('proma-file://')) {
    return v.replace(/proma-file:\/\//g, `${currentBase}/proma-file/`)
  }
  if (v && typeof v === 'object' && typeof (v as { __promaBytes?: unknown }).__promaBytes === 'string') {
    const bin = atob((v as { __promaBytes: string }).__promaBytes)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  return v
}

/** 发往服务器的参数：把改写过的预览链接还原为 proma-file://，二进制编码为 base64 */
function sanitizeArgs(args: unknown[]): unknown[] {
  const prefix = `${currentBase}/proma-file/`
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return currentBase && v.includes(prefix) ? v.split(prefix).join('proma-file://') : v
    if (v instanceof Uint8Array) {
      let s = ''
      for (let i = 0; i < v.length; i++) s += String.fromCharCode(v[i]!)
      return { __promaBytes: btoa(s) }
    }
    if (v instanceof ArrayBuffer) return walk(new Uint8Array(v))
    if (Array.isArray(v)) return v.map((x) => (x === undefined ? { __promaUndef: 1 } : walk(x)))
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if (typeof File !== 'undefined' && v instanceof File) return { name: v.name, size: v.size, type: v.type }
      const o: Record<string, unknown> = {}
      for (const [k, val] of Object.entries(v)) if (typeof val !== 'function') o[k] = walk(val)
      return o
    }
    return v
  }
  // JSON 会把数组里的 undefined 变成 null，而很多处理器用 === undefined 判断"未传参"：
  // 去掉末尾的 undefined，中间的用标记占位，服务器端还原
  const out = args.map((a) => (a === undefined ? { __promaUndef: 1 } : walk(a)))
  while (out.length && (out[out.length - 1] as { __promaUndef?: number })?.__promaUndef === 1) out.pop()
  return out
}
