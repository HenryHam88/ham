/**
 * WebSocket 网关：把浏览器/安卓 App 的 IPC 调用转发给 ipcMain 处理器，
 * 并把主进程事件广播给所有设备。
 *
 * 协议（JSON 文本帧）：
 *   C→S {t:'hello', token, clientId, lastSeq?, protocol, device?}
 *   S→C {t:'welcome', protocol, appVersion, serverVersion, seq, replayed, resync}
 *   C→S {t:'inv', i, c, a}            → S→C {t:'res', i, ok, v | e}
 *   C→S {t:'send', c, a}
 *   S→C {t:'ev', s, c, a}             主进程 webContents.send 的事件，s 为全局递增序号
 *   S→C {t:'req', i, k, p}            需要用户操作的远程对话框 → C→S {t:'reqres', i, v}
 *   S→C {t:'notice', k, p}            一次性通知（打开链接、下载文件、系统通知…）
 *   C→S {t:'state', visible}          设备前后台状态（决定是否发送离线推送）
 *   C→S {t:'ping'} → S→C {t:'pong', now}
 *
 * 断线重连：客户端带上 lastSeq，服务器从环形缓冲区补发错过的事件；
 * 若缓冲区已不足以补齐（离线太久），返回 resync=true，客户端重新加载数据。
 */
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { WebSocketServer, WebSocket, type RawData } from 'ws'
import { emitIpcMessage, invokeIpcHandler, hasIpcHandler } from './shim/electron-main'
import type { ClientNoticeKind, ClientRequestKind, ShimHub } from './shim/hub'
import { verifyToken, type ServerConfig } from './config'
import { AuthFailureTracker, TokenBucket } from './rate-limit'
import { log } from './log'

export const PROTOCOL_VERSION = 1

const RING_MAX_EVENTS = 20000
const RING_MAX_BYTES = 48 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 15 * 60 * 1000
const HELLO_TIMEOUT_MS = 10_000

interface RingEntry { seq: number; frame: string }

interface ClientConn {
  id: string
  connId: string
  ws: WebSocket
  ip: string
  visible: boolean
  device: { name?: string; platform?: string; userAgent?: string }
  connectedAt: number
}

interface PendingRequest {
  resolve: (v: unknown) => void
  timer: NodeJS.Timeout
  targetClientId: string | undefined
  frame: string
}

export interface GatewayHooks {
  onEvent?: (channel: string, args: unknown[], anyVisible: boolean) => void
  onNotice?: (kind: ClientNoticeKind, payload: unknown, anyVisible: boolean) => void
  registerDownload: (filePath: string, fileName?: string) => string
  /** 调用前修正参数（看门狗：静默过久的运行，新消息强制 interrupt） */
  transformArgs?: (channel: string, args: unknown[]) => unknown[]
}

/** 终端相关通道：配置关闭终端时一律拒绝 */
const TERMINAL_CHANNEL_PREFIX = 'terminal:'

export class Gateway {
  readonly wss: WebSocketServer
  private clients = new Map<string, ClientConn>()
  private ring: RingEntry[] = []
  private ringBytes = 0
  private seq = 0
  private pending = new Map<string, PendingRequest>()
  private msgLimiter = new TokenBucket(600, 200)

  constructor(
    private config: ServerConfig,
    private authFailures: AuthFailureTracker,
    private hooks: GatewayHooks,
    private appVersion: string,
    private serverVersion: string,
  ) {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: (config.maxUploadMB + 16) * 1024 * 1024 * 1.4, perMessageDeflate: { threshold: 4096 } })
    const heartbeat = setInterval(() => {
      for (const c of this.clients.values()) {
        const alive = (c.ws as WebSocket & { isAlive?: boolean })
        if (alive.isAlive === false) { c.ws.terminate(); continue }
        alive.isAlive = false
        try { c.ws.ping() } catch { /* 忽略 */ }
      }
    }, 25_000)
    heartbeat.unref()
  }

  get hub(): ShimHub {
    return {
      broadcast: (channel, args) => this.broadcast(channel, args),
      requestClient: (clientId, kind, payload) => this.requestClient(clientId, kind, payload),
      notifyClient: (clientId, kind, payload) => this.notifyClient(clientId, kind, payload),
      registerDownload: (p, n) => this.hooks.registerDownload(p, n),
    }
  }

  listDevices(): Array<{ clientId: string; ip: string; visible: boolean; device: ClientConn['device']; connectedAt: number }> {
    return [...this.clients.values()].map((c) => ({ clientId: c.id, ip: c.ip, visible: c.visible, device: c.device, connectedAt: c.connectedAt }))
  }

  anyVisible(): boolean {
    for (const c of this.clients.values()) if (c.visible && c.ws.readyState === WebSocket.OPEN) return true
    return false
  }

  handleUpgrade(req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer, ip: string): void {
    if (this.authFailures.isLocked(ip)) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, req, ip))
  }

  private onConnection(ws: WebSocket, req: IncomingMessage, ip: string): void {
    const connId = randomUUID()
    let conn: ClientConn | null = null
    const helloTimer = setTimeout(() => { if (!conn) ws.close(4001, 'hello timeout') }, HELLO_TIMEOUT_MS)
    ;(ws as WebSocket & { isAlive?: boolean }).isAlive = true
    ws.on('pong', () => { (ws as WebSocket & { isAlive?: boolean }).isAlive = true })

    ws.on('message', (raw: RawData) => {
      if (!this.msgLimiter.take(connId)) {
        this.sendFrame(ws, { t: 'notice', k: 'unsupported', p: { message: '请求过于频繁，已被限流' } })
        return
      }
      let msg: Record<string, unknown>
      try { msg = JSON.parse(raw.toString(), argReviver) as Record<string, unknown> } catch { return }

      if (!conn) {
        if (msg.t !== 'hello') { ws.close(4002, 'expected hello'); return }
        if (!verifyToken(this.config, msg.token)) {
          this.authFailures.fail(ip)
          log.warn(`[网关] 令牌错误，来自 ${ip}`)
          this.sendFrame(ws, { t: 'auth-failed', locked: this.authFailures.isLocked(ip), retryAfter: this.authFailures.remainingLockSeconds(ip) })
          ws.close(4003, 'unauthorized')
          return
        }
        this.authFailures.succeed(ip)
        clearTimeout(helloTimer)
        const clientId = typeof msg.clientId === 'string' && /^[\w-]{8,64}$/.test(msg.clientId) ? msg.clientId : randomUUID()
        const device = (msg.device && typeof msg.device === 'object' ? msg.device : {}) as ClientConn['device']
        device.userAgent = String(req.headers['user-agent'] ?? '').slice(0, 200)
        const previous = this.clients.get(clientId)
        if (previous && previous.ws !== ws) {
          try { previous.ws.close(4004, 'replaced') } catch { /* 忽略 */ }
        }
        conn = { id: clientId, connId, ws, ip, visible: msg.visible !== false, device, connectedAt: Date.now() }
        this.clients.set(clientId, conn)
        log.info(`[网关] 设备已连接 ${clientId.slice(0, 8)} (${device.platform ?? '未知'}) 来自 ${ip}，在线 ${this.clients.size} 台`)
        this.welcome(conn, typeof msg.lastSeq === 'number' ? msg.lastSeq : undefined)
        return
      }
      void this.onMessage(conn, msg)
    })

    ws.on('close', () => {
      clearTimeout(helloTimer)
      if (conn && this.clients.get(conn.id)?.connId === connId) {
        this.clients.delete(conn.id)
        log.info(`[网关] 设备断开 ${conn.id.slice(0, 8)}，在线 ${this.clients.size} 台`)
      }
    })
    ws.on('error', (err) => log.warn('[网关] WebSocket 错误:', err.message))
  }

  private welcome(conn: ClientConn, lastSeq: number | undefined): void {
    let resync = false
    const replay: string[] = []
    if (lastSeq !== undefined && lastSeq < this.seq) {
      const oldest = this.ring[0]?.seq ?? this.seq + 1
      if (lastSeq + 1 < oldest) {
        resync = true
      } else {
        for (const e of this.ring) if (e.seq > lastSeq) replay.push(e.frame)
      }
    } else if (lastSeq !== undefined && lastSeq > this.seq) {
      // 服务器重启过（序号回到 0），客户端需要重新加载
      resync = true
    }
    this.sendFrame(conn.ws, {
      t: 'welcome',
      protocol: PROTOCOL_VERSION,
      appVersion: this.appVersion,
      serverVersion: this.serverVersion,
      seq: this.seq,
      replayed: replay.length,
      resync,
      bootId: BOOT_ID,
      terminalEnabled: this.config.enableTerminal,
    })
    for (const frame of replay) conn.ws.send(frame)
    // 补发仍在等待该设备响应的对话框（例如断线前弹出的文件选择框）
    for (const p of this.pending.values()) {
      if (!p.targetClientId || p.targetClientId === conn.id) conn.ws.send(p.frame)
    }
  }

  private async onMessage(conn: ClientConn, msg: Record<string, unknown>): Promise<void> {
    switch (msg.t) {
      case 'inv': {
        const id = msg.i
        const channel = String(msg.c ?? '')
        let args = Array.isArray(msg.a) ? msg.a : []
        try { if (this.hooks.transformArgs) args = this.hooks.transformArgs(channel, args) } catch (error) { log.warn('[网关] 参数修正失败:', error) }
        if (!this.config.enableTerminal && channel.startsWith(TERMINAL_CHANNEL_PREFIX)) {
          this.sendFrame(conn.ws, { t: 'res', i: id, ok: false, e: { message: '服务器管理员已关闭终端功能（server.json 中 enableTerminal=false）' } })
          return
        }
        try {
          const value = await invokeIpcHandler(conn.id, channel, args)
          this.sendFrame(conn.ws, { t: 'res', i: id, ok: true, v: value })
        } catch (error) {
          const err = error instanceof Error ? error : new Error(String(error))
          if (!hasIpcHandler(channel)) log.warn(`[网关] 未注册的通道: ${channel}`)
          this.sendFrame(conn.ws, { t: 'res', i: id, ok: false, e: { message: `Error invoking remote method '${channel}': ${err.name}: ${err.message}`, name: err.name } })
        }
        return
      }
      case 'send': {
        const channel = String(msg.c ?? '')
        if (!this.config.enableTerminal && channel.startsWith(TERMINAL_CHANNEL_PREFIX)) return
        try { emitIpcMessage(conn.id, channel, Array.isArray(msg.a) ? msg.a : []) } catch (error) { log.warn(`[网关] send ${channel} 失败:`, error) }
        return
      }
      case 'reqres': {
        const p = this.pending.get(String(msg.i))
        if (p) {
          this.pending.delete(String(msg.i))
          clearTimeout(p.timer)
          p.resolve(msg.v)
          // 通知其他设备关闭同一个对话框
          this.broadcastRaw({ t: 'req-done', i: msg.i })
        }
        return
      }
      case 'state': {
        conn.visible = msg.visible !== false
        return
      }
      case 'ping': {
        this.sendFrame(conn.ws, { t: 'pong', now: Date.now() })
        return
      }
      default:
        return
    }
  }

  private sendFrame(ws: WebSocket, frame: unknown): void {
    if (ws.readyState !== WebSocket.OPEN) return
    try { ws.send(serialize(frame)) } catch (error) { log.warn('[网关] 发送失败:', error) }
  }

  private broadcastRaw(frame: unknown): void {
    const text = serialize(frame)
    for (const c of this.clients.values()) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(text)
  }

  broadcast(channel: string, args: unknown[]): void {
    const seq = ++this.seq
    let frame: string
    try {
      frame = serialize({ t: 'ev', s: seq, c: channel, a: args })
    } catch (error) {
      log.warn(`[网关] 事件 ${channel} 无法序列化:`, error)
      return
    }
    this.ring.push({ seq, frame })
    this.ringBytes += frame.length
    while (this.ring.length > RING_MAX_EVENTS || this.ringBytes > RING_MAX_BYTES) {
      const removed = this.ring.shift()
      if (!removed) break
      this.ringBytes -= removed.frame.length
    }
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN) c.ws.send(frame)
    }
    try { this.hooks.onEvent?.(channel, args, this.anyVisible()) } catch { /* 推送失败不影响主流程 */ }
  }

  requestClient(clientId: string | undefined, kind: ClientRequestKind, payload: unknown): Promise<unknown> {
    const id = randomUUID()
    const frame = serialize({ t: 'req', i: id, k: kind, p: payload })
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.broadcastRaw({ t: 'req-done', i: id })
        resolve(undefined)
      }, REQUEST_TIMEOUT_MS)
      const target = clientId && this.clients.has(clientId) ? clientId : undefined
      this.pending.set(id, { resolve, timer, targetClientId: target, frame })
      const targets = target ? [this.clients.get(target)!] : [...this.clients.values()]
      if (targets.length === 0) log.warn(`[网关] 没有在线设备可以响应 ${kind}，等待设备连接…`)
      for (const c of targets) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(frame)
    })
  }

  notifyClient(clientId: string | undefined, kind: ClientNoticeKind, payload: unknown): void {
    const frame = serialize({ t: 'notice', k: kind, p: payload })
    const target = clientId ? this.clients.get(clientId) : undefined
    const targets = target ? [target] : [...this.clients.values()]
    for (const c of targets) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(frame)
    try { this.hooks.onNotice?.(kind, payload, this.anyVisible()) } catch { /* 忽略 */ }
  }

  closeAll(): void {
    for (const c of this.clients.values()) {
      try { c.ws.close(1012, 'server restarting') } catch { /* 忽略 */ }
    }
  }
}

export const BOOT_ID = randomUUID()

/** JSON 序列化：Buffer/Uint8Array 编码为 base64，undefined 数组元素保留为 null */
export function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v && typeof v === 'object') {
      const o = v as { type?: unknown; data?: unknown }
      if (o.type === 'Buffer' && Array.isArray(o.data)) {
        return { __promaBytes: Buffer.from(o.data as number[]).toString('base64') }
      }
      if (v instanceof Uint8Array) return { __promaBytes: Buffer.from(v).toString('base64') }
      if (v instanceof Map) return Object.fromEntries(v)
      if (v instanceof Set) return [...v]
    }
    if (typeof v === 'bigint') return Number(v)
    return v
  })
}

/** 客户端发来的二进制参数（{__promaBytes: base64}）还原为 Buffer */
function argReviver(_key: string, v: unknown): unknown {
  if (v && typeof v === 'object' && (v as { __promaUndef?: unknown }).__promaUndef === 1 && Object.keys(v).length === 1) return undefined
  if (v && typeof v === 'object' && typeof (v as { __promaBytes?: unknown }).__promaBytes === 'string') {
    return Buffer.from((v as { __promaBytes: string }).__promaBytes, 'base64')
  }
  return v
}
